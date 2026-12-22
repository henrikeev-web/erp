"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import axios from "axios";
import { useSession } from "next-auth/react";
import { CalendarDays, ChevronLeft, ChevronRight, Check, Undo2, X, Plus, Coffee, RefreshCw } from "lucide-react";

interface Item {
  productId: string; name: string; active: boolean; fromRoutine: boolean; extra: boolean; skipped: boolean;
  producedQty: number | null; producedAt: string | null;
}
interface Day { date: string; weekday: number; dayOff: { reason: string | null } | null; items: Item[] }
interface Product { id: string; name: string; active: boolean; category: string | null; stock: number | null }
interface Data { today: string; days: Day[]; routine: { weekday: number; productId: string }[]; products: Product[] }

const WD = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const WD_ORDER = [1, 2, 3, 4, 5, 6, 0];
const addDays = (iso: string, n: number) => new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const errMsg = (e: unknown) => (axios.isAxiosError(e) && e.response?.data?.error) || "Não foi possível salvar. Tente de novo.";

export default function AgendaProducaoPage() {
  const { data: session } = useSession();
  const isAdmin = ["ADMIN", "SUPER_ADMIN"].includes(session?.user?.role ?? "");
  const [tab, setTab] = useState<"agenda" | "rotina">("agenda");
  const [from, setFrom] = useState<string | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (de: string | null) => {
    setLoading(true);
    try {
      const { data } = await axios.get<Data>("/api/producao/agenda", { params: { de: de ?? undefined, dias: 7 } });
      setData(data);
      if (!de) setFrom(data.today);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(from); }, [load, from]);

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key); setError(null);
    try { await fn(); await load(from); } catch (e) { setError(errMsg(e)); } finally { setBusy(null); }
  }

  const productName = useMemo(() => new Map((data?.products ?? []).map((p) => [p.id, p.name])), [data]);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto space-y-6 min-w-0">
      <div className="flex flex-col lg:flex-row lg:items-end gap-4">
        <div className="flex-1 min-w-0 pl-12 lg:pl-0">
          <h1 className="text-2xl font-bold text-zinc-900 flex items-center gap-2"><CalendarDays className="w-6 h-6 text-orange-500" /> Agenda de produção</h1>
          <p className="text-zinc-500 text-sm">O que a cozinha prepara em cada dia. O site mostra só o prato e o dia, na aba &quot;Agenda da cozinha&quot;.</p>
        </div>
        <div className="flex gap-1 bg-zinc-100 rounded-xl p-1 self-start">
          {(["agenda", "rotina"] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`px-4 py-2 rounded-lg text-sm font-medium ${tab === t ? "bg-white shadow text-zinc-900" : "text-zinc-500"}`}>
              {t === "agenda" ? "Próximos dias" : "Rotina da semana"}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-3 bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm">
          <span className="flex-1">{error}</span>
          <button onClick={() => setError(null)} aria-label="Fechar aviso"><X className="w-4 h-4" /></button>
        </div>
      )}

      {!data ? (
        <p className="text-zinc-400 text-sm">{loading ? "Carregando…" : ""}</p>
      ) : tab === "agenda" ? (
        <>
          <div className="flex items-center gap-2">
            <button className="h-9 px-3 rounded-lg border border-zinc-200 bg-white text-sm flex items-center gap-1" onClick={() => from && setFrom(addDays(from, -7))}><ChevronLeft className="w-4 h-4" /> 7 dias</button>
            <button className="h-9 px-3 rounded-lg border border-zinc-200 bg-white text-sm" onClick={() => setFrom(data.today)}>Hoje</button>
            <button className="h-9 px-3 rounded-lg border border-zinc-200 bg-white text-sm flex items-center gap-1" onClick={() => from && setFrom(addDays(from, 7))}>7 dias <ChevronRight className="w-4 h-4" /></button>
            {loading && <RefreshCw className="w-4 h-4 animate-spin text-zinc-400" />}
          </div>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {data.days.map((d) => (
              <DayCard key={d.date} day={d} today={data.today} products={data.products} busy={busy} run={run} />
            ))}
          </div>
        </>
      ) : (
        <Routine data={data} isAdmin={isAdmin} productName={productName} busy={busy} run={run} />
      )}
    </div>
  );
}

function DayCard({ day, today, products, busy, run }: {
  day: Day; today: string; products: Product[]; busy: string | null;
  run: (key: string, fn: () => Promise<unknown>) => Promise<void>;
}) {
  const [adding, setAdding] = useState("");
  const [qtyFor, setQtyFor] = useState<string | null>(null);
  const [qty, setQty] = useState("");
  const [offOpen, setOffOpen] = useState(false);
  const [reason, setReason] = useState("");
  const isToday = day.date === today;
  const canProduce = day.date <= today;
  const inDay = new Set(day.items.map((i) => i.productId));
  const k = (s: string) => `${day.date}:${s}`;

  const dayItem = (productId: string, action: "add" | "remove") =>
    run(k(productId), () => axios.post("/api/producao/dia", { date: day.date, productId, action }));

  return (
    <div className={`bg-white rounded-2xl border ${isToday ? "border-orange-300 ring-2 ring-orange-100" : "border-zinc-100"} p-4 flex flex-col gap-3 min-w-0`}>
      <div className="flex items-center gap-2">
        <p className="font-semibold text-zinc-900">{WD[day.weekday]}, {ddmm(day.date)}</p>
        {isToday && <span className="text-[11px] font-semibold bg-orange-500 text-white rounded-full px-2 py-0.5">hoje</span>}
        <div className="flex-1" />
        {day.dayOff ? (
          <button className="text-xs text-zinc-500 hover:text-zinc-800" disabled={!!busy} onClick={() => run(k("off"), () => axios.delete("/api/producao/folga", { data: { date: day.date } }))}>Desmarcar folga</button>
        ) : (
          <button className="text-xs text-zinc-500 hover:text-zinc-800 flex items-center gap-1" onClick={() => setOffOpen((o) => !o)}><Coffee className="w-3.5 h-3.5" /> Folga</button>
        )}
      </div>

      {offOpen && !day.dayOff && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run(k("off"), () => axios.post("/api/producao/folga", { date: day.date, reason: reason.trim() || null })).then(() => setOffOpen(false)); }}>
          <input id={`folga-${day.date}`} className="flex-1 min-w-0 h-9 rounded-lg border border-zinc-200 px-3 text-sm" placeholder="Motivo que aparece no site (opcional)" maxLength={80} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="h-9 px-3 rounded-lg bg-zinc-900 text-white text-sm" disabled={!!busy}>Marcar</button>
        </form>
      )}

      {day.dayOff ? (
        <div className="rounded-xl bg-zinc-50 border border-dashed border-zinc-200 px-3 py-4 text-sm text-zinc-500">
          Folga{day.dayOff.reason ? `: ${day.dayOff.reason}` : ""}. Nada aparece no site neste dia.
        </div>
      ) : (
        <>
          {day.items.length === 0 && <p className="text-sm text-zinc-400">Nenhum prato neste dia.</p>}
          <ul className="flex flex-col divide-y divide-zinc-50">
            {day.items.map((i) => (
              <li key={i.productId} className="py-2 flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <span className={`flex-1 min-w-0 text-sm ${i.skipped ? "line-through text-zinc-400" : "text-zinc-800"}`}>{i.name}</span>
                  {i.extra && <span className="text-[10.5px] font-semibold bg-sky-50 text-sky-700 rounded-full px-2 py-0.5">só neste dia</span>}
                  {!i.active && <span className="text-[10.5px] font-semibold bg-zinc-100 text-zinc-500 rounded-full px-2 py-0.5">inativo no site</span>}
                  {i.skipped ? (
                    <button className="text-xs text-orange-600 font-medium" disabled={!!busy} onClick={() => dayItem(i.productId, "add")}>Voltar</button>
                  ) : i.producedQty != null ? (
                    <>
                      <span className="text-xs font-semibold text-green-700 bg-green-50 rounded-full px-2 py-0.5 flex items-center gap-1"><Check className="w-3 h-3" /> {i.producedQty} un.</span>
                      <button title="Desfazer produção" aria-label="Desfazer produção" className="text-zinc-400 hover:text-zinc-700" disabled={!!busy}
                        onClick={() => { if (window.confirm(`Desfazer a produção de ${i.name}? O estoque volta ${i.producedQty} unidade(s).`)) run(k(i.productId), () => axios.delete("/api/producao/produzido", { data: { date: day.date, productId: i.productId } })); }}>
                        <Undo2 className="w-4 h-4" />
                      </button>
                    </>
                  ) : (
                    <>
                      {canProduce && (
                        <button className="text-xs font-medium bg-green-600 text-white rounded-lg px-2.5 py-1" onClick={() => { setQtyFor(i.productId); setQty(""); }}>Produzido</button>
                      )}
                      <button title="Tirar deste dia" aria-label="Tirar deste dia" className="text-zinc-300 hover:text-red-500" disabled={!!busy} onClick={() => dayItem(i.productId, "remove")}><X className="w-4 h-4" /></button>
                    </>
                  )}
                </div>
                {qtyFor === i.productId && (
                  <form className="flex gap-2" onSubmit={(e) => {
                    e.preventDefault();
                    const n = parseInt(qty, 10);
                    if (!(n >= 1)) return;
                    run(k(i.productId), () => axios.post("/api/producao/produzido", { date: day.date, productId: i.productId, quantity: n })).then(() => setQtyFor(null));
                  }}>
                    <input id={`qtd-${day.date}-${i.productId}`} autoFocus type="number" min={1} max={10000} inputMode="numeric" className="w-28 h-9 rounded-lg border border-zinc-200 px-3 text-sm" placeholder="Quantas un.?" value={qty} onChange={(e) => setQty(e.target.value)} />
                    <button className="h-9 px-3 rounded-lg bg-green-600 text-white text-sm" disabled={!!busy || !(parseInt(qty, 10) >= 1)}>Somar ao estoque</button>
                    <button type="button" className="h-9 px-2 text-sm text-zinc-500" onClick={() => setQtyFor(null)}>Cancelar</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
          <form className="flex gap-2 mt-auto" onSubmit={(e) => { e.preventDefault(); if (adding) dayItem(adding, "add").then(() => setAdding("")); }}>
            <select id={`add-${day.date}`} className="flex-1 min-w-0 w-0 h-9 rounded-lg border border-zinc-200 px-2 text-sm bg-white" value={adding} onChange={(e) => setAdding(e.target.value)}>
              <option value="">Incluir prato neste dia…</option>
              {products.filter((p) => !inDay.has(p.id)).map((p) => (
                <option key={p.id} value={p.id}>{p.name}{p.active ? "" : " (inativo)"}</option>
              ))}
            </select>
            <button className="h-9 w-9 rounded-lg bg-orange-500 text-white flex items-center justify-center disabled:opacity-40" disabled={!adding || !!busy} aria-label="Incluir"><Plus className="w-4 h-4" /></button>
          </form>
        </>
      )}
    </div>
  );
}

function Routine({ data, isAdmin, productName, busy, run }: {
  data: Data; isAdmin: boolean; productName: Map<string, string>; busy: string | null;
  run: (key: string, fn: () => Promise<unknown>) => Promise<void>;
}) {
  const [adding, setAdding] = useState<Record<number, string>>({});
  const idsOf = (wd: number) => data.routine.filter((r) => r.weekday === wd).map((r) => r.productId)
    .sort((a, b) => (productName.get(a) ?? "").localeCompare(productName.get(b) ?? "", "pt-BR"));
  const save = (wd: number, productIds: string[]) => run(`rotina:${wd}`, () => axios.put("/api/producao/rotina", { weekday: wd, productIds }));

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-500">
        {isAdmin
          ? "A rotina se repete toda semana. Para mudar só uma data (feriado, encomenda), use \"Próximos dias\"."
          : "A rotina se repete toda semana. Só gerente ou dono pode alterá-la; para mudar uma data, use \"Próximos dias\"."}
      </p>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {WD_ORDER.map((wd) => {
          const ids = idsOf(wd);
          return (
            <div key={wd} className="bg-white rounded-2xl border border-zinc-100 p-4 flex flex-col gap-3 min-w-0">
              <p className="font-semibold text-zinc-900">{WD[wd]} <span className="text-zinc-400 font-normal text-sm">· {ids.length} prato{ids.length === 1 ? "" : "s"}</span></p>
              <div className="flex flex-wrap gap-2">
                {ids.length === 0 && <span className="text-sm text-zinc-400">Nenhum prato</span>}
                {ids.map((id) => (
                  <span key={id} className="text-sm bg-orange-50 text-orange-800 rounded-full pl-3 pr-1.5 py-1 flex items-center gap-1">
                    {productName.get(id) ?? "Produto"}
                    {isAdmin && (
                      <button aria-label={`Tirar ${productName.get(id)}`} className="text-orange-400 hover:text-red-600" disabled={!!busy} onClick={() => save(wd, ids.filter((x) => x !== id))}><X className="w-3.5 h-3.5" /></button>
                    )}
                  </span>
                ))}
              </div>
              {isAdmin && (
                <form className="flex gap-2 mt-auto" onSubmit={(e) => { e.preventDefault(); const p = adding[wd]; if (p) save(wd, [...ids, p]).then(() => setAdding((a) => ({ ...a, [wd]: "" }))); }}>
                  <select id={`rotina-${wd}`} className="flex-1 min-w-0 w-0 h-9 rounded-lg border border-zinc-200 px-2 text-sm bg-white" value={adding[wd] ?? ""} onChange={(e) => setAdding((a) => ({ ...a, [wd]: e.target.value }))}>
                    <option value="">Adicionar prato…</option>
                    {data.products.filter((p) => !ids.includes(p.id)).map((p) => (
                      <option key={p.id} value={p.id}>{p.name}{p.active ? "" : " (inativo)"}</option>
                    ))}
                  </select>
                  <button className="h-9 w-9 rounded-lg bg-orange-500 text-white flex items-center justify-center disabled:opacity-40" disabled={!adding[wd] || !!busy} aria-label="Adicionar"><Plus className="w-4 h-4" /></button>
                </form>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
