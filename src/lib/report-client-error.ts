// Envia ao servidor um erro que aconteceu no navegador, para aparecer no log do app (`[erro-navegador]`).
// Melhor esforço: nunca lança, no máximo 10 relatos por carga de página e sem repetir o mesmo erro.
"use client";

const sent = new Set<string>();
let count = 0;

export type ClientErrorKind = "render" | "global" | "window" | "promise" | "action";

export function describeError(err: unknown): { message: string; stack?: string; digest?: string } {
  if (err instanceof Error) {
    return { message: err.message || err.name, stack: err.stack, digest: (err as Error & { digest?: string }).digest };
  }
  if (typeof err === "string") return { message: err };
  try { return { message: JSON.stringify(err) }; } catch { return { message: String(err) }; }
}

export function reportClientError(kind: ClientErrorKind, err: unknown, context?: string) {
  try {
    if (typeof window === "undefined") return;
    const d = describeError(err);
    const key = `${kind}|${d.message}|${context ?? ""}`;
    if (sent.has(key) || count >= 10) return;
    sent.add(key);
    count++;
    const body = JSON.stringify({
      kind,
      message: d.message.slice(0, 1000),
      stack: d.stack?.slice(0, 4000),
      digest: d.digest?.slice(0, 100),
      context: context?.slice(0, 500),
      url: location.pathname + location.search,
    });
    fetch("/api/erros-navegador", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
  } catch {
    /* nunca derrubar a tela por causa do relato */
  }
}
