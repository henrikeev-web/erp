import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveUnit } from "@/lib/api-auth";
import { buildAgenda, publicAgenda, todaySP } from "@/lib/production";

// Público (site): próximos 7 dias da cozinha, SÓ os dias que a equipe lançou (com prato ou folga) — dia vazio não aparece.
// Só prato e dia — sem quantidades, sem quem lançou, sem itens pulados.
export async function GET() {
  const unit = await resolveUnit();
  if (unit instanceof NextResponse) return unit;
  const today = todaySP();
  const days = publicAgenda(await buildAgenda(unit.id, today, 7)).filter((d) => d.dayOff || d.productIds.length > 0);
  const ids = [...new Set(days.flatMap((d) => d.productIds))];
  const products = ids.length
    ? await (prisma as any).product.findMany({
        where: { unitId: unit.id, id: { in: ids }, active: true },
        select: {
          id: true, name: true, price: true,
          category: { select: { name: true } },
          images: { where: { isMain: true }, take: 1, select: { url: true } },
          stockItem: { select: { quantity: true } },
        },
      })
    : [];
  return NextResponse.json(
    {
      today,
      days,
      products: products.map((p: any) => ({
        id: p.id, name: p.name, price: p.price, category: p.category?.name ?? null,
        image: p.images[0]?.url ?? null,
        inStock: !p.stockItem || p.stockItem.quantity > 0, // só sim/não (sem StockItem = não controla estoque, como no cardápio)
      })),
    },
    { headers: { "Cache-Control": "public, max-age=60" } },
  );
}
