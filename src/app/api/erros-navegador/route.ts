import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { clientIp, hit } from "@/lib/rate-limit";

// Recebe erros de JavaScript do navegador (tela de erro do painel/site, erros soltos) e grava no log do app.
// Público de propósito (o erro pode vir com a sessão quebrada), com limite por IP, tamanho máximo e texto
// limpo (sem quebras de linha, para ninguém forjar linhas no log). Nada vai ao banco.
export const runtime = "nodejs";

const MAX_BODY = 16 * 1024;
const KINDS = new Set(["render", "global", "window", "promise", "action"]);

function clean(v: unknown, max: number): string | undefined {
  if (typeof v !== "string" || !v) return undefined;
  return v.replace(/[\r\n\t]+/g, " ⏎ ").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max);
}

export async function POST(req: NextRequest) {
  const ip = clientIp(req.headers);
  if (!hit(`erros-navegador:${ip}`, 30, 10 * 60_000).ok) return new NextResponse(null, { status: 429 });

  const text = await req.text().catch(() => "");
  if (!text || text.length > MAX_BODY) return new NextResponse(null, { status: 413 });
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(text); } catch { return new NextResponse(null, { status: 400 }); }
  if (!raw || typeof raw !== "object") return new NextResponse(null, { status: 400 });

  const session = await getServerSession(authOptions).catch(() => null);
  const user = session?.user;
  const entry = {
    tipo: KINDS.has(raw.kind as string) ? raw.kind : "desconhecido",
    mensagem: clean(raw.message, 1000) ?? "(sem mensagem)",
    contexto: clean(raw.context, 500),
    pagina: clean(raw.url, 300),
    digest: clean(raw.digest, 100),
    usuario: user ? `${user.email ?? user.id} (${user.role})` : "sem sessão",
    navegador: clean(req.headers.get("user-agent"), 300),
    ip,
    pilha: clean(raw.stack, 4000),
  };
  console.error("[erro-navegador]", JSON.stringify(entry));
  return new NextResponse(null, { status: 204 });
}
