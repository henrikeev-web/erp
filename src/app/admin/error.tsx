"use client";

import ErrorScreen from "@/components/ErrorScreen";

// Erro no próprio layout do painel (menu lateral, avisos): a página inteira mostra a mensagem.
export default function AdminLayoutError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="min-h-screen bg-zinc-50">
      <ErrorScreen error={error} retry={retry} area="painel (layout)" />
    </div>
  );
}
