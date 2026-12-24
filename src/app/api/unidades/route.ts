/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentUnit } from "@/lib/unit";
import { unitOrigin } from "@/lib/admin-home";
import { HQ_SLUG } from "@/lib/unit-host";

export const dynamic = "force-dynamic";

// A matriz ainda não tem cidade cadastrada no banco: é a loja de São José do Rio Preto.
const HQ_CITY = { city: "São José do Rio Preto", state: "SP" };

/**
 * Pop-up "De onde você está pedindo?" do cardápio (público). Devolve só o que a tela mostra:
 * matriz + franquias ATIVAS com "Aparece no site" ligado, cada uma com o endereço do seu cardápio.
 * Com menos de duas unidades o pop-up não aparece.
 */
export async function GET(req: NextRequest) {
  const current = await getCurrentUnit();
  if (!current) return NextResponse.json({ error: "Unidade não encontrada" }, { status: 404 });

  const rows: any[] = await prisma.unit.findMany({
    where: { brandId: current.brandId, active: true, OR: [{ type: "HQ" }, { listed: true }] },
    select: { slug: true, type: true, name: true, city: true, state: true },
  });

  const units = rows
    .map((u) => {
      const hq = u.type === "HQ";
      const origin = unitOrigin(u.slug, req.headers);
      return {
        slug: u.slug,
        city: u.city || (hq ? HQ_CITY.city : u.name),
        state: u.state || (hq ? HQ_CITY.state : null),
        url: origin ? `${origin}/cardapio` : null,
        hq,
      };
    })
    .filter((u) => u.url)
    .sort((a, b) => Number(b.hq) - Number(a.hq) || a.city.localeCompare(b.city, "pt-BR"))
    .map(({ hq: _hq, ...u }) => u);

  const main = unitOrigin(HQ_SLUG, req.headers);
  return NextResponse.json(
    { current: current.slug, units, chooserUrl: main ? `${main}/cardapio?trocar=1` : null },
    { headers: { "Cache-Control": "no-store" } },
  );
}
