import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/api-auth";
import { dateInWindow, dayOffSchema, toDbDate } from "@/lib/production";

// Folga da cozinha numa data (o site mostra o motivo). POST marca, DELETE desmarca.
export async function POST(req: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const parsed = dayOffSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos" }, { status: 400 });
  const { date } = parsed.data;
  const reason = parsed.data.reason || null;
  if (!dateInWindow(date)) return NextResponse.json({ error: "Data fora do período da agenda" }, { status: 400 });
  const unitId = auth.unit.id;
  const db = prisma as any;
  await db.productionDayOff.upsert({
    where: { unitId_date: { unitId, date: toDbDate(date) } },
    create: { unitId, date: toDbDate(date), reason },
    update: { reason },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const parsed = dayOffSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos" }, { status: 400 });
  await (prisma as any).productionDayOff.deleteMany({ where: { unitId: auth.unit.id, date: toDbDate(parsed.data.date) } });
  return NextResponse.json({ ok: true });
}
