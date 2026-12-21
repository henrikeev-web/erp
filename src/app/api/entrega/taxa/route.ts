import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveUnit } from "@/lib/api-auth";
import { clientIp, hit, tooManyRequests } from "@/lib/rate-limit";
import { NO_DELIVERY_MESSAGE, quoteZone } from "@/lib/delivery-zone";

const schema = z.object({
  cep: z.string().max(12),
  street: z.string().max(160),
  number: z.string().max(20),
  neighborhood: z.string().max(100),
  city: z.string().max(100),
  state: z.string().max(2).default("SP"),
});

// Taxa de entrega do endereço completo (pública). Só orienta o cliente: o servidor recalcula ao criar o pedido.
export async function POST(req: NextRequest) {
  const rl = hit(`taxa:${clientIp(req.headers)}`, 60, 10 * 60_000); // cada consulta pode chamar o Google (pago)
  if (!rl.ok) return tooManyRequests(rl);
  const unit = await resolveUnit();
  if (unit instanceof NextResponse) return unit;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Endereço inválido" }, { status: 422 });

  const q = await quoteZone(unit.id, parsed.data);
  return NextResponse.json({ zone: q.zone, reason: q.reason, message: q.reason === "ok" ? null : NO_DELIVERY_MESSAGE[q.reason] });
}
