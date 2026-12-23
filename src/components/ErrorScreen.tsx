"use client";

import { useEffect } from "react";
import { describeError, reportClientError } from "@/lib/report-client-error";

// Tela mostrada no lugar da "tela branca" quando um erro de JavaScript derruba a página.
// Mostra o que falhou (para a equipe repassar), registra no log do servidor e oferece tentar de novo.
export default function ErrorScreen({ error, retry, area }: { error: unknown; retry?: () => void; area: string }) {
  useEffect(() => { reportClientError("render", error, area); }, [error, area]);
  const { message, digest } = describeError(error);

  return (
    <div className="min-h-[60vh] flex items-center justify-center p-6">
      <div className="max-w-lg w-full bg-white rounded-2xl border border-red-100 p-6 space-y-4 shadow-sm">
        <div>
          <h2 className="text-lg font-bold text-zinc-900">Algo deu errado nesta tela</h2>
          <p className="text-sm text-zinc-500 mt-1">
            O erro já foi registrado para a equipe técnica. Você pode tentar de novo ou recarregar a página.
            Se continuar, mande um print desta mensagem.
          </p>
        </div>
        <div className="bg-red-50 text-red-700 text-xs rounded-xl p-3 font-mono break-words">
          {message}
          {digest && <div className="mt-1 text-red-400">código: {digest}</div>}
        </div>
        <div className="flex gap-2 flex-wrap">
          {retry && (
            <button onClick={() => retry()} className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-medium">
              Tentar de novo
            </button>
          )}
          <button onClick={() => location.reload()} className="px-4 py-2 rounded-xl border border-zinc-200 hover:bg-zinc-50 text-sm font-medium text-zinc-700">
            Recarregar página
          </button>
        </div>
      </div>
    </div>
  );
}
