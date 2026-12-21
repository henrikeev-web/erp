import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { authOptions } from "@/lib/auth";
import { resolveUnit } from "@/lib/api-auth";
import { clientIp, hit, tooManyRequests } from "@/lib/rate-limit";
import { getSessionPricing } from "@/lib/pricing";
import { RESELLER_INVOICE_DAYS } from "@/lib/invoice-terms";
import { createOrder, findOrCreateCustomerByPhone, OrderError } from "@/lib/order-service";
import { NO_DELIVERY_MESSAGE, quoteZone } from "@/lib/delivery-zone";

const schema = z.object({
  // Obrigatório para visitante; ignorado quando há cliente logado na unidade
  customer: z.object({
    name: z.string().trim().min(2).max(120),
    phone: z.string().min(10).max(20),
    email: z.string().email().max(160).optional().or(z.literal("")),
  }).optional(),
  savedAddressId: z.string().max(64).optional(),
  address: z.object({
    cep: z.string().max(12),
    street: z.string().max(160),
    number: z.string().max(20),
    complement: z.string().max(100).optional(),
    neighborhood: z.string().max(100),
    city: z.string().max(100),
    state: z.string().max(2).default("SP"),
  }).optional(),
  deliveryZoneId: z.string().max(64).optional(),
  type: z.enum(["DELIVERY", "PICKUP", "DINE_IN"]).default("DELIVERY"),
  notes: z.string().max(500).optional(),
  couponCode: z.string().max(40).optional(),
  paymentMethod: z.enum(["CASH", "PIX", "CREDIT_CARD", "DEBIT_CARD", "VOUCHER", "ONLINE_CREDIT", "ONLINE_PIX", "ONLINE_BOLETO", "INVOICE"]),
  invoiceDays: z.number().int().optional(), // só faturado (revendedor)
  changeAmount: z.number().min(0).max(100_000).optional(),
  items: z.array(z.object({
    productId: z.string().max(64),
    quantity: z.number().int().min(1).max(1000),
    notes: z.string().max(300).optional(),
    combo: z.array(z.object({ productId: z.string().max(64), quantity: z.number().int().min(0).max(1000) })).max(200).optional(), // escolha dentro do combo
  })).min(1).max(100),
});

// Checkout público: cliente, endereço e pedido numa única chamada validada no servidor.
// O cliente nunca informa customerId/addressId de terceiros.
export async function POST(req: NextRequest) {
  // Checkout anônimo cria cliente, endereço e pedido: limite por IP contra inundação de pedidos
  const rl = hit(`checkout:${clientIp(req.headers)}`, 20, 10 * 60_000);
  if (!rl.ok) return tooManyRequests(rl);

  const unit = await resolveUnit();
  if (unit instanceof NextResponse) return unit;

  try {
    const data = schema.parse(await req.json());

    const session = await getServerSession(authOptions);
    const loggedIn = session?.user?.role === "CUSTOMER" && session.user.unitId === unit.id;

    // Nível de preço vem da SESSÃO + banco. Nada do corpo da requisição influencia o preço.
    const { tier } = loggedIn ? await getSessionPricing(unit.id) : { tier: "RETAIL" as const };

    // Faturado: só revendedor logado, prazo dentre as opções permitidas
    if (data.paymentMethod === "INVOICE") {
      if (tier !== "RESELLER") throw new OrderError("Forma de pagamento indisponível", 403);
      if (!(RESELLER_INVOICE_DAYS as readonly number[]).includes(data.invoiceDays ?? -1)) throw new OrderError(`Prazo inválido. Opções: ${RESELLER_INVOICE_DAYS.join(", ")} dias`);
    }

    let customerId: string;
    if (loggedIn) {
      customerId = session!.user.id;
    } else {
      if (!data.customer) throw new OrderError("Informe seus dados");
      customerId = (await findOrCreateCustomerByPhone(unit, data.customer)).id;
    }

    // Entrega: a zona (e a taxa) é calculada AQUI pelo endereço. O deliveryZoneId enviado pelo navegador é ignorado,
    // e endereço que não se localiza é recusado (antes passava sem zona, com frete R$ 0).
    let addressId: string | undefined;
    let deliveryZoneId: string | undefined;
    if (data.type === "DELIVERY") {
      let addr: { cep: string; street: string; number: string; neighborhood: string; city: string; state: string };
      if (data.savedAddressId) {
        if (!loggedIn) throw new OrderError("Endereço salvo exige login");
        const saved = await prisma.customerAddress.findFirst({ where: { id: data.savedAddressId, customerId } });
        if (!saved) throw new OrderError("Endereço inválido");
        addr = saved;
      } else if (data.address) {
        addr = data.address;
      } else {
        throw new OrderError("Informe o endereço de entrega");
      }
      const q = await quoteZone(unit.id, addr);
      if (!q.zone) throw new OrderError(NO_DELIVERY_MESSAGE[q.reason as Exclude<typeof q.reason, "ok">], 422);
      deliveryZoneId = q.zone.id;
      if (data.savedAddressId) {
        addressId = data.savedAddressId;
        await prisma.customerAddress.update({ where: { id: addressId }, data: { deliveryZoneId } }); // mantém a zona salva atualizada
      } else {
        const created = await prisma.customerAddress.create({
          data: { customerId, label: "Entrega", ...data.address!, deliveryZoneId },
        });
        addressId = created.id;
      }
    }

    const order = await createOrder({
      unit,
      customerId,
      addressId,
      deliveryZoneId,
      type: data.type,
      notes: data.notes,
      couponCode: data.couponCode,
      paymentMethod: data.paymentMethod,
      changeAmount: data.changeAmount,
      items: data.items,
      source: "STOREFRONT",
      pricing: tier,
      invoiceDays: data.paymentMethod === "INVOICE" ? data.invoiceDays : undefined,
    });

    // Resposta ao cliente: SÓ o que o checkout precisa. O cliente do pedido pode ser uma conta existente
    // (visitante informa o telefone de alguém), então CPF, e-mail, notas internas etc. nunca voltam aqui.
    const o = order as Record<string, any>;
    const safe = {
      id: o.id, number: o.number, status: o.status, type: o.type, subtotal: o.subtotal, deliveryFee: o.deliveryFee,
      discount: o.discount, total: o.total, couponCode: o.couponCode, notes: o.notes, scheduledTo: o.scheduledTo,
      createdAt: o.createdAt, paymentLinkUrl: o.paymentLinkUrl, paymentLinkFailed: o.paymentLinkFailed,
      customer: { name: o.customer?.name },
      payment: o.payment ? { method: o.payment.method, status: o.payment.status, amount: o.payment.amount } : null,
      items: (o.items ?? []).map((i: any) => ({
        name: i.name, price: i.price, quantity: i.quantity, total: i.total, notes: i.notes,
        components: (i.components ?? []).map((c: any) => ({ name: c.name, quantity: c.quantity })),
      })),
    };
    return NextResponse.json(safe, { status: 201 });
  } catch (error) {
    if (error instanceof OrderError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof z.ZodError) return NextResponse.json({ error: "Dados inválidos", details: error.issues }, { status: 422 });
    console.error("[checkout]", error);
    return NextResponse.json({ error: "Erro ao criar pedido" }, { status: 500 });
  }
}
