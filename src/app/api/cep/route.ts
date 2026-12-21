import { NextRequest, NextResponse } from "next/server";
import { fetchCep } from "@/lib/cep";
import { resolveUnit } from "@/lib/api-auth";
import { clientIp, hit, tooManyRequests } from "@/lib/rate-limit";
import { quoteZone } from "@/lib/delivery-zone";

// Preenche o endereço pelo CEP e dá uma PRÉVIA da zona (sem o número). A taxa que vale é a de
// POST /api/entrega/taxa com o endereço completo, recalculada no servidor ao criar o pedido.
export async function GET(req: NextRequest) {
  const rl = hit(`cep:${clientIp(req.headers)}`, 60, 10 * 60_000); // cada consulta chama ViaCEP/geolocalização
  if (!rl.ok) return tooManyRequests(rl);
  const unit = await resolveUnit();
  if (unit instanceof NextResponse) return unit;

  const cep = new URL(req.url).searchParams.get("cep");
  if (!cep) return NextResponse.json({ error: "CEP obrigatório" }, { status: 400 });

  const address = await fetchCep(cep);
  if (!address) return NextResponse.json({ error: "CEP não encontrado" }, { status: 404 });

  const { zone } = await quoteZone(unit.id, address);
  return NextResponse.json({ ...address, deliveryZone: zone });
}
