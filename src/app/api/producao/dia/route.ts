import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/api-auth";
import { dateInWindow, dayItemSchema, schedulableWhere, toDbDate, weekdayOf } from "@/lib/production";

// Ajuste de uma data (qualquer pessoa da equipe): incluir um prato só neste dia ou tirar um prato da rotina neste dia.
export async function POST(req: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const parsed = dayItemSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos" }, { status: 400 });
  const { date, productId, action } = parsed.data;
  if (!dateInWindow(date)) return NextResponse.json({ error: "Data fora do período da agenda" }, { status: 400 });

  const unitId = auth.unit.id;
  const db = prisma as any;
  const product = await db.product.findFirst({ where: { ...schedulableWhere(unitId), id: productId }, select: { id: true } });
  if (!product) return NextResponse.json({ error: "Produto não encontrado" }, { status: 404 });

  const inRoutine = !!(await db.productionRoutine.findFirst({ where: { unitId, productId, weekday: weekdayOf(date) } }));
  const key = { unitId_productId_date: { unitId, productId, date: toDbDate(date) } };
  const entry = await db.productionEntry.findUnique({ where: key });

  if (action === "remove" && entry?.producedQty != null) {
    return NextResponse.json({ error: "Este prato já foi marcado como produzido. Desfaça a produção antes de tirar da agenda." }, { status: 409 });
  }
  if (inRoutine) {
    if (action === "remove") await db.productionEntry.upsert({ where: key, create: { unitId, productId, date: toDbDate(date), skipped: true }, update: { skipped: true, extra: false } });
    else if (entry) await db.productionEntry.update({ where: key, data: { skipped: false, extra: false } });
  } else if (action === "add") {
    await db.productionEntry.upsert({ where: key, create: { unitId, productId, date: toDbDate(date), extra: true }, update: { extra: true, skipped: false } });
  } else if (entry) {
    await db.productionEntry.delete({ where: key });
  }
  return NextResponse.json({ ok: true });
}
