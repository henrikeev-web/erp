import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/api-auth";
import { buildAgenda, isIsoDate, schedulableWhere, todaySP } from "@/lib/production";

// Painel: agenda de [de, de+dias) com os itens pulados e as quantidades produzidas, a rotina e os produtos que podem entrar.
export async function GET(req: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const sp = new URL(req.url).searchParams;
  const de = sp.get("de");
  const from = isIsoDate(de) ? de : todaySP();
  const dias = Math.min(14, Math.max(1, Number(sp.get("dias")) || 7));
  const db = prisma as any;
  const [days, routine, products] = await Promise.all([
    buildAgenda(auth.unit.id, from, dias),
    db.productionRoutine.findMany({ where: { unitId: auth.unit.id }, select: { weekday: true, productId: true } }),
    db.product.findMany({
      where: schedulableWhere(auth.unit.id),
      select: { id: true, name: true, active: true, category: { select: { name: true } }, stockItem: { select: { quantity: true } } },
      orderBy: { name: "asc" },
    }),
  ]);
  return NextResponse.json({
    today: todaySP(),
    days,
    routine,
    products: products.map((p: any) => ({ id: p.id, name: p.name, active: p.active, category: p.category?.name ?? null, stock: p.stockItem?.quantity ?? null })),
  });
}
