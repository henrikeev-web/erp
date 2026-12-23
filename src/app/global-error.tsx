"use client";

import { useEffect } from "react";
import { describeError, reportClientError } from "@/lib/report-client-error";

// Último recurso: erro no layout raiz. Substitui o documento inteiro, então não tem os estilos do site
// (por isso o estilo é inline).
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { reportClientError("global", error, "layout raiz"); }, [error]);
  const { message, digest } = describeError(error);
  const btn = { padding: "8px 16px", borderRadius: 12, fontSize: 14, cursor: "pointer", border: "1px solid #e4e4e7" } as const;
  return (
    <html lang="pt-BR">
      <body style={{ fontFamily: "system-ui, sans-serif", background: "#f4f4f5", margin: 0, minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <title>Erro — Banguelas</title>
        <div style={{ maxWidth: 480, width: "100%", background: "#fff", borderRadius: 16, padding: 24, border: "1px solid #fee2e2" }}>
          <h2 style={{ margin: 0, fontSize: 18, color: "#18181b" }}>Algo deu errado</h2>
          <p style={{ color: "#71717a", fontSize: 14 }}>O erro já foi registrado. Tente de novo ou recarregue a página.</p>
          <div style={{ background: "#fef2f2", color: "#b91c1c", fontSize: 12, borderRadius: 12, padding: 12, fontFamily: "monospace", wordBreak: "break-word" }}>
            {message}{digest ? ` (código: ${digest})` : ""}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <button onClick={() => retry()} style={{ ...btn, background: "#f97316", color: "#fff", border: "none" }}>Tentar de novo</button>
            <button onClick={() => location.reload()} style={{ ...btn, background: "#fff" }}>Recarregar página</button>
          </div>
        </div>
      </body>
    </html>
  );
}
