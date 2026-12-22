// Baixa de estoque dos pedidos do Goomer (src/lib/goomer-od.ts) e casamento de nomes. Precisa de banco: cria e
// apaga uma unidade de teste. Não chama o Goomer (o pedido Open Delivery é sintético). Uso: npx tsx scripts/test-goomer-estoque.ts
import { prisma } from "../src/lib/prisma";
import { productMatcher } from "../src/lib/goomer-od-map";

let bad = 0;
const t = (name: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`); };
const brl = (value: number) => ({ value, currency: "BRL" });

// casamento de nomes (puro)
const cat = [
  { id: "a", name: "Carne de panela e mix de legumes", active: true }, { id: "b", name: "Creme mandioquinha", active: true },
  { id: "c", name: "Papinha de grão de bico e frango", active: true }, { id: "d", name: "Papinha peixinho", active: false },
  { id: "e", name: "\"Pê-efinho\" de carne moída", active: true }, { id: "f", name: "Risotinho de carne", active: false },
  { id: "g", name: "Bolo de banana", active: true }, { id: "h", name: "Bolo com banana", active: true },
];
const m = productMatcher(cat);
t("nome exato com aspas", m('Pê-efinho" de carne moída'), "e");
t("sem 'de' no meio", m("Carne de panela e mix legumes"), "a");
t("'Creme de Mandioquinha'", m("Creme de Mandioquinha"), "b");
t("marca de promoção + sem 'de'", m("*APENAS 04 UNIDS* Papinha de grão bico e frango"), "c");
t("apelido: Papinha Peixinho - amassadinha", m("*Apenas 02 unids* Papinha Peixinho - amassadinha"), "d");
t("apelido: Risotinho de Carne e cabotiã", m("Risotinho de Carne e cabotiã"), "f");
t("chave solta ambígua não casa", m("Bolo banana"), null);
t("sem par", m("Arroz Natalino com lombo suíno"), null);
const m2 = productMatcher([{ id: "esc", name: "Escovinha Banguelas", active: true }, { id: "bab", name: "Babador de silicone", active: false }]);
t("marca com ponto: '*Apenas 10 unids.* Escovinha'", m2("*Apenas 10 unids.* Escovinha Banguelas"), "esc");
t("sufixo 'ULTIMAS PEÇAS'", m2("Babador de silicone - ULTIMAS PEÇAS"), "bab");

(async () => {
  const db: any = prisma;
  const hq = await db.unit.findFirst({ where: { type: "HQ" } });
  const slug = "goomer-estoque-" + Date.now();
  const unit = await db.unit.create({ data: { brandId: hq.brandId, type: "FRANCHISE", name: "Goomer estoque teste", slug } });
  process.env.GOOMER_OD_UNIT_SLUG = slug;
  delete process.env.GOOMER_OD_MERCHANT_ID;
  const { ingestOrder, cancelOrder } = await import("../src/lib/goomer-od");
  const mk = async (name: string, qty: number | null, extra: any = {}) => {
    const p = await db.product.create({ data: { brandId: hq.brandId, unitId: unit.id, name, price: 10, ...extra } });
    if (qty !== null) await db.stockItem.create({ data: { productId: p.id, quantity: qty } });
    return p;
  };
  const saldo = async (p: any) => (await db.stockItem.findUnique({ where: { productId: p.id } })).quantity;
  try {
    const pe = await mk("\"Pê-efinho\" de carne moída", 5);
    const creme = await mk("Creme mandioquinha", 1);
    const semEst = await mk("Bolsa térmica", null);
    const combo = await mk("Combo 10", 4, { comboSize: 10 });
    const od = (id: string, items: [string, number][]) => ({
      id, type: "DELIVERY", displayId: "#1", createdAt: new Date().toISOString(), merchant: { id: "20863" },
      items: items.map(([name, quantity], k) => ({ id: String(k), name, quantity, unitPrice: brl(10), totalPrice: brl(10 * quantity) })),
      total: { itemsPrice: brl(10 * items.reduce((s, i) => s + i[1], 0)), otherFees: brl(0), discount: brl(0), orderAmount: brl(10 * items.reduce((s, i) => s + i[1], 0)) },
      customer: { name: "Teste Estoque", phone: { number: "17999990088" } },
      payments: { prepaid: 1, pending: 0, methods: [{ type: "PREPAID", method: "PIX" }] },
    }) as any;

    const r1 = await ingestOrder(od("od-est-1", [['Pê-efinho" de carne moída', 2], ["Creme de Mandioquinha", 3], ["Bolsa térmica", 1], ["Combo 10", 1], ["Arroz Natalino", 1]]));
    t("pedido gravado", r1.created, true);
    t("baixa do produto (5 → 3)", await saldo(pe), 3);
    t("estoque pode ficar negativo, venda já aconteceu (1 → -2)", await saldo(creme), -2);
    t("combo do Goomer não baixa", await saldo(combo), 4);
    const movs = await db.stockMovement.findMany({ where: { reference: r1.orderId }, orderBy: { quantity: "asc" } });
    t("movimentações OUT 'Pedido Goomer' com o id do pedido", movs.map((x: any) => [x.type, x.quantity, x.reason]), [["OUT", 2, "Pedido Goomer"], ["OUT", 3, "Pedido Goomer"]]);
    const leg = await db.orderItem.findFirst({ where: { orderId: r1.orderId, name: "Arroz Natalino" }, include: { product: true } });
    t("item sem par vai para Legado Goomer", leg.product.name, "Legado Goomer");
    t("produto sem controle de estoque ignorado", await db.stockItem.findUnique({ where: { productId: semEst.id } }), null);

    const r1b = await ingestOrder(od("od-est-1", [['Pê-efinho" de carne moída', 2]]));
    t("evento repetido não grava nem baixa de novo", [r1b.created, await saldo(pe)], [false, 3]);

    await cancelOrder("od-est-1");
    t("cancelamento devolve o que baixou", [await saldo(pe), await saldo(creme)], [5, 1]);
    await cancelOrder("od-est-1");
    t("cancelar de novo não devolve duas vezes", [await saldo(pe), await saldo(creme)], [5, 1]);

    // pedido gravado ANTES da baixa existir (sem movimentação): cancelar não pode inventar estoque
    const r2 = await ingestOrder(od("od-est-2", [['Pê-efinho" de carne moída', 1]]));
    await db.stockMovement.deleteMany({ where: { reference: r2.orderId } });
    await db.stockItem.update({ where: { productId: pe.id }, data: { quantity: 5 } });
    await cancelOrder("od-est-2");
    t("pedido antigo sem baixa: cancelamento não soma estoque", await saldo(pe), 5);
  } finally {
    const ids = (await db.order.findMany({ where: { unitId: unit.id }, select: { id: true, customerId: true } }));
    await db.order.deleteMany({ where: { unitId: unit.id } });
    await db.customer.deleteMany({ where: { id: { in: ids.map((o: any) => o.customerId) } } });
    await db.product.deleteMany({ where: { unitId: unit.id } });
    await db.unit.delete({ where: { id: unit.id } });
  }
  console.log(bad ? `\n${bad} FALHA(S)` : "\ntudo ok");
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
