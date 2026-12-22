// Baixa no estoque os pedidos do Goomer (tempo real) que chegaram DEPOIS da última contagem de cada produto.
// Uso (simulação, não grava):  npx tsx scripts/goomer-baixa-estoque.ts [--desde 2026-12-21T10:39:00-03:00]
//      gravando:               npx tsx scripts/goomer-baixa-estoque.ts --aplicar
// Regra por produto: baixa os pedidos posteriores ao último AJUSTE (contagem) desse produto e nunca anteriores a
// --desde (início da contagem geral). Pedido que já tem movimentação de estoque (baixado pelo app ou por uma rodada
// anterior) é pulado: pode rodar de novo sem baixar duas vezes. Item em "Legado Goomer" é casado de novo pelo nome.
import { prisma } from "../src/lib/prisma";
import { productMatcher } from "../src/lib/goomer-od-map";
import { deductGoomerStock } from "../src/lib/goomer-od";

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const APLICAR = process.argv.includes("--aplicar");
const DESDE = new Date(arg("--desde") ?? "2026-12-21T10:39:00-03:00");
const SLUG = arg("--unidade") ?? process.env.GOOMER_OD_UNIT_SLUG ?? "matriz";

(async () => {
  if (isNaN(DESDE.getTime())) throw new Error("--desde inválido");
  const db: any = prisma;
  const unit = await db.unit.findFirst({ where: { slug: SLUG }, select: { id: true } });
  if (!unit) throw new Error(`unidade ${SLUG} não encontrada`);
  const products = await db.product.findMany({ where: { unitId: unit.id }, select: { id: true, name: true, active: true } });
  const match = productMatcher(products);
  const legado = products.find((p: any) => p.name === "Legado Goomer")?.id ?? null;
  const nameOf = new Map(products.map((p: any) => [p.id, p.name]));

  const stocks = await db.stockItem.findMany({ where: { product: { unitId: unit.id } }, select: { id: true, productId: true, quantity: true } });
  const stockByProduct = new Map(stocks.map((s: any) => [s.productId, s]));
  const lastAdj = await db.stockMovement.groupBy({ by: ["stockItemId"], where: { type: "ADJUSTMENT", stockItemId: { in: stocks.map((s: any) => s.id) } }, _max: { createdAt: true } });
  const cutoff = new Map<string, Date>(stocks.map((s: any) => [s.id, DESDE]));
  for (const a of lastAdj) if (a._max.createdAt > cutoff.get(a.stockItemId)!) cutoff.set(a.stockItemId, a._max.createdAt);

  const orders = await db.order.findMany({
    where: { unitId: unit.id, source: "goomer", historico: false, status: { not: "CANCELLED" }, createdAt: { gte: DESDE } },
    orderBy: { createdAt: "asc" },
    select: { id: true, number: true, createdAt: true, items: { select: { id: true, productId: true, name: true, quantity: true } } },
  });
  const done = new Set((await db.stockMovement.findMany({ where: { reference: { in: orders.map((o: any) => o.id) } }, select: { reference: true } })).map((m: any) => m.reference));

  const porProduto = new Map<string, number>();
  const semPar = new Map<string, number>();
  let pedidos = 0, pulados = 0, remapeados = 0;
  for (const o of orders) {
    if (done.has(o.id)) { pulados++; continue; }
    const fix: { id: string; productId: string }[] = [];
    const baixar: { productId: string; quantity: number }[] = [];
    for (const i of o.items) {
      let pid = i.productId;
      if (pid === legado) {
        const m = match(i.name);
        if (m && m !== legado) { fix.push({ id: i.id, productId: m }); pid = m; }
        else { semPar.set(i.name, (semPar.get(i.name) ?? 0) + i.quantity); continue; }
      }
      const s: any = stockByProduct.get(pid);
      if (!s || o.createdAt <= cutoff.get(s.id)!) continue; // sem controle de estoque, ou vendido antes da contagem
      baixar.push({ productId: pid, quantity: i.quantity });
    }
    remapeados += fix.length;
    if (!baixar.length && !fix.length) continue;
    if (APLICAR) {
      await db.$transaction(async (tx: any) => {
        for (const f of fix) await tx.orderItem.update({ where: { id: f.id }, data: { productId: f.productId } });
        const r = await deductGoomerStock(tx, o.id, baixar);
        for (const x of r) { const pid = stocks.find((s: any) => s.id === x.stockItemId).productId; porProduto.set(pid, (porProduto.get(pid) ?? 0) + x.quantity); }
      });
    } else for (const b of baixar) porProduto.set(b.productId, (porProduto.get(b.productId) ?? 0) + b.quantity);
    if (baixar.length) pedidos++;
  }

  console.log(`${APLICAR ? "APLICADO" : "SIMULAÇÃO (nada gravado)"} — pedidos Goomer desde ${DESDE.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}: ${orders.length}; com baixa: ${pedidos}; já baixados antes: ${pulados}; itens casados de novo: ${remapeados}\n`);
  console.log("produto | saldo antes | baixa | saldo depois");
  for (const [pid, q] of [...porProduto].sort((a, b) => String(nameOf.get(a[0])).localeCompare(String(nameOf.get(b[0]))))) {
    const s: any = stockByProduct.get(pid);
    console.log(`${nameOf.get(pid)} | ${s.quantity} | ${q} | ${s.quantity - q}${s.quantity - q < 0 ? "  ← negativo" : ""}`);
  }
  if (semPar.size) {
    console.log("\nsem produto no catálogo (não baixa):");
    for (const [n, q] of [...semPar].sort((a, b) => b[1] - a[1])) console.log(`  ${q}x ${n}`);
  }
  await prisma.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
