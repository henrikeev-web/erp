import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/api-auth";
import { addDays, isScheduled, producedSchema, todaySP, toDbDate, undoProducedSchema } from "@/lib/production";

const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

// "Produzido": grava a quantidade e sobe o estoque (movimento PRODUCTION, reference = id do ProductionEntry).
// Só para hoje ou até 14 dias atrás; nunca para o futuro.
export async function POST(req: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const parsed = producedSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos" }, { status: 400 });
  const { date, productId, quantity } = parsed.data;
  const today = todaySP();
  if (date > today) return NextResponse.json({ error: "Só dá para marcar como produzido no dia ou depois" }, { status: 400 });
  if (date < addDays(today, -14)) return NextResponse.json({ error: "Data muito antiga" }, { status: 400 });
  const unitId = auth.unit.id;
  if (!(await isScheduled(unitId, date, productId))) return NextResponse.json({ error: "Este prato não está na agenda deste dia" }, { status: 400 });

  // Dois cliques ao mesmo tempo num dia sem lançamento: os dois tentam criar a mesma linha e um leva
  // P2002 (chave única). Repete: na segunda vez a linha já existe e ele cai no 409 de "já produzido".
  let result: { status: 200; stock: number } | { status: 409 } | undefined;
  for (let attempt = 1; !result; attempt++) {
    try {
      result = await produce(unitId, productId, date, quantity, auth.userId);
    } catch (e: any) {
      if (e?.code !== "P2002" || attempt >= 3) throw e;
    }
  }
  if (result.status === 409) return NextResponse.json({ error: "Este prato já foi marcado como produzido neste dia" }, { status: 409 });
  return NextResponse.json({ ok: true, stock: result.stock });
}

function produce(unitId: string, productId: string, date: string, quantity: number, userId: string) {
  return (prisma as any).$transaction(async (tx: any) => {
    const key = { unitId_productId_date: { unitId, productId, date: toDbDate(date) } };
    const entry = await tx.productionEntry.upsert({ where: key, create: { unitId, productId, date: toDbDate(date) }, update: {} });
    // reivindica o lançamento: dois cliques ao mesmo tempo não somam o estoque duas vezes
    const claimed = await tx.productionEntry.updateMany({
      where: { id: entry.id, producedQty: null },
      data: { producedQty: quantity, producedAt: new Date(), producedBy: userId },
    });
    if (claimed.count === 0) return { status: 409 as const };
    const stock = await tx.stockItem.upsert({
      where: { productId },
      create: { productId, quantity },
      update: { quantity: { increment: quantity } },
    });
    await tx.stockMovement.create({
      data: { stockItemId: stock.id, type: "PRODUCTION", quantity, reason: `Produção ${ddmm(date)}`, reference: entry.id, createdBy: userId },
    });
    return { status: 200 as const, stock: stock.quantity as number };
  });
}

// Desfaz o "Produzido" (lançou errado): tira do estoque a mesma quantidade (pode ficar negativo, como nos pedidos).
export async function DELETE(req: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const parsed = undoProducedSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos" }, { status: 400 });
  const { date, productId } = parsed.data;
  const unitId = auth.unit.id;

  const result = await (prisma as any).$transaction(async (tx: any) => {
    const entry = await tx.productionEntry.findUnique({ where: { unitId_productId_date: { unitId, productId, date: toDbDate(date) } } });
    if (!entry || entry.producedQty == null) return { status: 404 as const };
    const qty = entry.producedQty;
    const undone = await tx.productionEntry.updateMany({ where: { id: entry.id, producedQty: qty }, data: { producedQty: null, producedAt: null, producedBy: null } });
    if (undone.count === 0) return { status: 409 as const };
    const stock = await tx.stockItem.findUnique({ where: { productId } });
    if (stock) {
      await tx.stockItem.update({ where: { id: stock.id }, data: { quantity: { decrement: qty } } });
      await tx.stockMovement.create({
        data: { stockItemId: stock.id, type: "PRODUCTION", quantity: -qty, reason: `Produção ${ddmm(date)} desfeita`, reference: entry.id, createdBy: auth.userId },
      });
    }
    return { status: 200 as const };
  });
  if (result.status === 404) return NextResponse.json({ error: "Nada produzido para desfazer" }, { status: 404 });
  if (result.status === 409) return NextResponse.json({ error: "Alterado por outra pessoa. Atualize a página." }, { status: 409 });
  return NextResponse.json({ ok: true });
}
