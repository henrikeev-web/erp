"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/report-client-error";

// Registra no log do servidor os erros de JavaScript que NÃO derrubam a tela (erro solto, promessa sem
// tratamento — ex.: um envio que falhou sem mensagem). Montado só no painel.
export default function ClientErrorLogger() {
  useEffect(() => {
    const onError = (e: ErrorEvent) => {
      // erro de script de outro domínio/extensão chega sem detalhes: não ajuda e só faz barulho
      if (!e.error && (!e.message || e.message === "Script error.")) return;
      reportClientError("window", e.error ?? e.message, e.filename ? `${e.filename}:${e.lineno}` : undefined);
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      const r = e.reason as { isAxiosError?: boolean; config?: { method?: string; url?: string }; response?: { status?: number; data?: { error?: string } }; message?: string };
      if (r?.isAxiosError) {
        const ctx = `${r.config?.method?.toUpperCase()} ${r.config?.url} -> ${r.response?.status ?? "sem resposta"}`;
        reportClientError("promise", r.response?.data?.error ?? r.message ?? "falha na requisição", ctx);
      } else {
        reportClientError("promise", e.reason);
      }
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
