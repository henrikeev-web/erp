// Agenda de produção ponta a ponta: rotas do painel (/api/producao/*) e do site (/api/agenda-cozinha) num servidor real.
// Precisa de banco de teste com o seed e do servidor no ar. Uso: BASE=http://localhost:3998 npx tsx scripts/test-agenda-producao.ts
// Cria um usuário STAFF de teste e apaga tudo o que criou ao final.
import bcrypt from "bcryptjs";
import { prisma } from "../src/lib/prisma";
import { addDays, todaySP, weekdayOf, isIsoDate, toDbDate } from "../src/lib/production";

const BASE = process.env.BASE ?? "http://localhost:3998";
const db = prisma as any;
let bad = 0;
const t = (name: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`); };

class Jar {
  c = new Map<string, string>();
  header() { return [...this.c].map(([k, v]) => `${k}=${v}`).join("; "); }
  take(r: Response) { for (const s of r.headers.getSetCookie?.() ?? []) { const [kv] = s.split(";"); const i = kv.indexOf("="); this.c.set(kv.slice(0, i), kv.slice(i + 1)); } }
}
async function login(email: string, password: string) {
  const j = new Jar();
  let r = await fetch(`${BASE}/api/auth/csrf`); j.take(r);
  const { csrfToken } = await r.json();
  r = await fetch(`${BASE}/api/auth/callback/credentials`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", cookie: j.header() }, body: new URLSearchParams({ csrfToken, email, password, json: "true" }) });
  j.take(r);
  return j;
}
async function call(j: Jar | null, method: string, path: string, body?: unknown) {
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", ...(j ? { cookie: j.header() } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}
const dayOf = (pub: any, date: string) => pub.days.find((d: any) => d.date === date);
const stockOf = async (productId: string) => (await db.stockItem.findUnique({ where: { productId } }))?.quantity ?? null;

(async () => {
  // datas puras
  t("data inválida 2026-02-30", isIsoDate("2026-02-30"), false);
  t("data válida", isIsoDate("2026-12-23"), true);
  t("dia da semana 23/12/2026 = quarta (3)", weekdayOf("2026-12-23"), 3);
  t("virada de ano", addDays("2026-12-31", 1), "2027-01-01");
  t("hoje em SP às 01h UTC ainda é o dia anterior", todaySP(new Date("2026-12-23T01:00:00Z")), "2026-12-22");

  const hq = await db.unit.findFirst({ where: { slug: "matriz" } });
  const prods = await db.product.findMany({ where: { unitId: hq.id, kind: "SIMPLE", active: true }, take: 4, orderBy: { name: "asc" } });
  const [A, B, C, D] = prods;
  const today = todaySP(), tomorrow = addDays(today, 1), wd = weekdayOf(today);
  const staffEmail = `agenda.staff.${Date.now()}@teste.local`;
  const staff = await db.user.create({ data: { email: staffEmail, name: "Staff Agenda", role: "STAFF", unitId: hq.id, passwordHash: await bcrypt.hash("Staff-agenda-123", 10) } });
  const savedRoutine = await db.productionRoutine.findMany({ where: { unitId: hq.id } });
  try {
    await db.productionRoutine.deleteMany({ where: { unitId: hq.id } });
    await db.productionEntry.deleteMany({ where: { unitId: hq.id } });
    await db.productionDayOff.deleteMany({ where: { unitId: hq.id } });

    // sem login
    t("sem login: agenda do painel 401", (await call(null, "GET", "/api/producao/agenda")).status, 401);
    t("sem login: produzido 401", (await call(null, "POST", "/api/producao/produzido", { date: today, productId: A.id, quantity: 1 })).status, 401);
    t("sem login: rotina 401", (await call(null, "PUT", "/api/producao/rotina", { weekday: wd, productIds: [A.id] })).status, 401);

    const admin = await login("admin@banguelas.com.br", "admin123");
    const st = await login(staffEmail, "Staff-agenda-123");
    t("staff logado", (await call(st, "GET", "/api/producao/agenda")).status, 200);
    t("staff não mexe na rotina", (await call(st, "PUT", "/api/producao/rotina", { weekday: wd, productIds: [A.id] })).status, 401);

    // rotina
    t("admin grava rotina de hoje (A, B)", (await call(admin, "PUT", "/api/producao/rotina", { weekday: wd, productIds: [A.id, B.id, A.id] })).status, 200);
    t("rotina sem duplicar", await db.productionRoutine.count({ where: { unitId: hq.id, weekday: wd } }), 2);
    t("rotina recusa produto inexistente", (await call(admin, "PUT", "/api/producao/rotina", { weekday: wd, productIds: ["naoexiste"] })).status, 400);
    t("rotina recusa dia da semana 7", (await call(admin, "PUT", "/api/producao/rotina", { weekday: 7, productIds: [] })).status, 400);
    const combo = await db.product.findFirst({ where: { unitId: hq.id, kind: "COMBO" } });
    if (combo) t("rotina recusa combo", (await call(admin, "PUT", "/api/producao/rotina", { weekday: wd, productIds: [combo.id] })).status, 400);

    let ag = (await call(st, "GET", `/api/producao/agenda?de=${today}&dias=7`)).json;
    t("painel: hoje tem A e B da rotina", ag.days[0].items.map((i: any) => [i.productId, i.fromRoutine]).sort(), [[A.id, true], [B.id, true]].sort());
    t("painel: 7 dias", ag.days.length, 7);
    t("painel: semana seguinte repete a rotina", ag.days.length === 7 && (await call(st, "GET", `/api/producao/agenda?de=${addDays(today, 7)}&dias=1`)).json.days[0].items.length, 2);

    // ajustes do dia
    t("staff tira B de hoje", (await call(st, "POST", "/api/producao/dia", { date: today, productId: B.id, action: "remove" })).status, 200);
    let pub = (await call(null, "GET", "/api/agenda-cozinha")).json;
    t("site: hoje só A (B pulado)", dayOf(pub, today).productIds, [A.id]);
    ag = (await call(st, "GET", `/api/producao/agenda?de=${today}&dias=1`)).json;
    t("painel: B aparece como pulado", ag.days[0].items.find((i: any) => i.productId === B.id)?.skipped, true);
    t("staff volta B", (await call(st, "POST", "/api/producao/dia", { date: today, productId: B.id, action: "add" })).status, 200);
    pub = (await call(null, "GET", "/api/agenda-cozinha")).json;
    t("site: B voltou", [...dayOf(pub, today).productIds].sort(), [A.id, B.id].sort());
    let pub0 = (await call(null, "GET", "/api/agenda-cozinha")).json;
    t("site: só dias lançados (amanhã vazio não aparece)", pub0.days.map((d: any) => d.date).includes(tomorrow), false);
    t("site: dia da semana que vem com rotina aparece", pub0.days.every((d: any) => d.dayOff || d.productIds.length > 0), true);
    t("staff inclui C só amanhã", (await call(st, "POST", "/api/producao/dia", { date: tomorrow, productId: C.id, action: "add" })).status, 200);
    pub = (await call(null, "GET", "/api/agenda-cozinha")).json;
    t("site: amanhã tem C", dayOf(pub, tomorrow).productIds.includes(C.id), true);
    t("site: traz nome e preço de C", !!pub.products.find((p: any) => p.id === C.id && p.name === C.name && p.price === C.price), true);
    t("site: sem quantidades nem quem lançou", /producedQty|producedBy|"quantity"|"stock"/.test(JSON.stringify(pub)), false);
    t("data inválida recusada", (await call(st, "POST", "/api/producao/dia", { date: "2026-02-30", productId: C.id, action: "add" })).status, 400);
    t("data fora da janela recusada", (await call(st, "POST", "/api/producao/dia", { date: addDays(today, 90), productId: C.id, action: "add" })).status, 400);
    t("produto inexistente: 404", (await call(st, "POST", "/api/producao/dia", { date: today, productId: "naoexiste", action: "add" })).status, 404);

    // produzido
    const before = await stockOf(A.id);
    t("produzido no futuro recusado", (await call(st, "POST", "/api/producao/produzido", { date: tomorrow, productId: C.id, quantity: 5 })).status, 400);
    t("produzido de prato fora da agenda recusado", (await call(st, "POST", "/api/producao/produzido", { date: today, productId: D.id, quantity: 5 })).status, 400);
    t("produzido com quantidade 0 recusado", (await call(st, "POST", "/api/producao/produzido", { date: today, productId: A.id, quantity: 0 })).status, 400);
    const [r1, r2] = await Promise.all([
      call(st, "POST", "/api/producao/produzido", { date: today, productId: A.id, quantity: 12 }),
      call(st, "POST", "/api/producao/produzido", { date: today, productId: A.id, quantity: 12 }),
    ]);
    t("dois cliques ao mesmo tempo: um passa, outro 409", [r1.status, r2.status].sort(), [200, 409]);
    t("estoque de A subiu 12", (await stockOf(A.id))! - before!, 12);
    const entry = await db.productionEntry.findFirst({ where: { unitId: hq.id, productId: A.id, date: toDbDate(today) } });
    const mov = await db.stockMovement.findMany({ where: { reference: entry.id } });
    t("movimento PRODUCTION +12 com autor", mov.map((m: any) => [m.type, m.quantity, m.createdBy]), [["PRODUCTION", 12, staff.id]]);
    t("não tira da agenda prato já produzido", (await call(st, "POST", "/api/producao/dia", { date: today, productId: A.id, action: "remove" })).status, 409);
    t("desfazer produção", (await call(st, "DELETE", "/api/producao/produzido", { date: today, productId: A.id })).status, 200);
    t("estoque de A voltou", await stockOf(A.id), before);
    t("desfazer de novo: 404", (await call(st, "DELETE", "/api/producao/produzido", { date: today, productId: A.id })).status, 404);
    t("produz de novo depois de desfazer", (await call(st, "POST", "/api/producao/produzido", { date: today, productId: A.id, quantity: 3 })).status, 200);
    t("estoque de A +3", (await stockOf(A.id))! - before!, 3);
    pub = (await call(null, "GET", "/api/agenda-cozinha")).json;
    t("site: sabe que A já saiu hoje (sem a quantidade)", dayOf(pub, today).doneIds, [A.id]);

    // folga
    t("folga amanhã", (await call(st, "POST", "/api/producao/folga", { date: tomorrow, reason: "Natal: a cozinha descansa" })).status, 200);
    pub = (await call(null, "GET", "/api/agenda-cozinha")).json;
    t("site: folga sem pratos e com motivo", [dayOf(pub, tomorrow).productIds, dayOf(pub, tomorrow).dayOff?.reason], [[], "Natal: a cozinha descansa"]);
    t("desmarca folga", (await call(st, "DELETE", "/api/producao/folga", { date: tomorrow })).status, 200);
    await call(st, "POST", "/api/producao/folga", { date: today, reason: null });
    t("não marca produzido em dia de folga", (await call(st, "POST", "/api/producao/produzido", { date: today, productId: B.id, quantity: 2 })).status, 400);
    await call(st, "DELETE", "/api/producao/folga", { date: today });
    pub = (await call(null, "GET", "/api/agenda-cozinha")).json;
    t("site: amanhã volta a ter C", dayOf(pub, tomorrow).productIds.includes(C.id), true);

    // produto inativo some do site, mas continua no painel
    await db.product.update({ where: { id: B.id }, data: { active: false } });
    pub = (await call(null, "GET", "/api/agenda-cozinha")).json;
    t("site: produto inativo não aparece", dayOf(pub, today).productIds.includes(B.id), false);
    ag = (await call(st, "GET", `/api/producao/agenda?de=${today}&dias=1`)).json;
    t("painel: produto inativo continua listado", ag.days[0].items.some((i: any) => i.productId === B.id && !i.active), true);
    await db.product.update({ where: { id: B.id }, data: { active: true } });

    // outra unidade não enxerga
    const other = await db.unit.findFirst({ where: { slug: { not: "matriz" } } });
    if (other) {
      const op = await db.product.findFirst({ where: { unitId: other.id, kind: "SIMPLE" } });
      if (op) t("produto de outra unidade recusado", (await call(admin, "PUT", "/api/producao/rotina", { weekday: wd, productIds: [op.id] })).status, 400);
    }
  } finally {
    const entries = await db.productionEntry.findMany({ where: { unitId: hq.id }, select: { id: true } });
    await db.stockMovement.deleteMany({ where: { reference: { in: entries.map((e: any) => e.id) } } });
    await db.productionEntry.deleteMany({ where: { unitId: hq.id } });
    await db.productionDayOff.deleteMany({ where: { unitId: hq.id } });
    await db.productionRoutine.deleteMany({ where: { unitId: hq.id } });
    if (savedRoutine.length) await db.productionRoutine.createMany({ data: savedRoutine });
    await db.session?.deleteMany?.({ where: { userId: staff.id } }).catch(() => {});
    await db.user.delete({ where: { id: staff.id } }).catch(() => {});
  }
  console.log(bad ? `\n${bad} FALHA(S)` : "\ntudo ok");
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
