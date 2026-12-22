import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/api-auth";
import { routineSchema, schedulableWhere } from "@/lib/production";

// Rotina fixa da semana: só gerente/dono. Substitui a lista de pratos de um dia da semana.
export async function PUT(req: NextRequest) {
  const auth = await requireStaff(["SUPER_ADMIN", "ADMIN"]);
  if (auth instanceof NextResponse) return auth;
  const parsed = routineSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos" }, { status: 400 });
  const { weekday } = parsed.data;
  const ids = [...new Set(parsed.data.productIds)];
  const db = prisma as any;
  const ok = await db.product.count({ where: { ...schedulableWhere(auth.unit.id), id: { in: ids } } });
  if (ok !== ids.length) return NextResponse.json({ error: "Produto inválido para a agenda" }, { status: 400 });

  await db.$transaction([
    db.productionRoutine.deleteMany({ where: { unitId: auth.unit.id, weekday, productId: { notIn: ids } } }),
    ...ids.map((productId) =>
      db.productionRoutine.upsert({
        where: { unitId_productId_weekday: { unitId: auth.unit.id, productId, weekday } },
        create: { unitId: auth.unit.id, productId, weekday },
        update: {},
      }),
    ),
  ]);
  return NextResponse.json({ weekday, productIds: ids });
}
