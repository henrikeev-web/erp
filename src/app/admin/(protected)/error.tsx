"use client";

import ErrorScreen from "@/components/ErrorScreen";

// Erro numa página do painel: o menu lateral continua e só a área da página mostra a mensagem.
export default function AdminPageError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorScreen error={error} retry={retry} area="painel" />;
}
