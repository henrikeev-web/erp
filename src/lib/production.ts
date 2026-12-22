// Agenda de produção da cozinha: rotina semanal + ajustes por data + folgas.
// Usada pelo painel (/admin/agenda-producao, rotas /api/producao/*) e pelo site (/api/agenda-cozinha).
// Datas são "AAAA-MM-DD" no fuso de São Paulo e vão para colunas @db.Date como meia-noite UTC.
import { z } from "zod";
import { prisma } from "./prisma";

export const TZ = "America/Sao_Paulo";
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Hoje em São Paulo, "AAAA-MM-DD". */
export function todaySP(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
export const toDbDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
export const fromDbDate = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => fromDbDate(new Date(toDbDate(iso).getTime() + n * 86_400_000));
export const weekdayOf = (iso: string) => toDbDate(iso).getUTCDay();
export const isIsoDate = (s: unknown): s is string => typeof s === "string" && ISO.test(s) && fromDbDate(toDbDate(s)) === s;

/** Janela aceita nas gravações: 14 dias para trás (corrigir o lançamento) até 60 para frente. */
export function dateInWindow(iso: string, today = todaySP()): boolean {
  return iso >= addDays(today, -14) && iso <= addDays(today, 60);
}

const isoDate = z.string().refine(isIsoDate, "Data inválida");
const id = z.string().trim().min(1).max(40);

export const routineSchema = z.object({
  weekday: z.number().int().min(0).max(6),
  productIds: z.array(id).max(60),
});
export const dayItemSchema = z.object({ date: isoDate, productId: id, action: z.enum(["add", "remove"]) });
export const producedSchema = z.object({ date: isoDate, productId: id, quantity: z.number().int().min(1).max(10_000) });
export const undoProducedSchema = z.object({ date: isoDate, productId: id });
export const dayOffSchema = z.object({ date: isoDate, reason: z.string().trim().max(80).nullable().optional() });

/** Produtos que podem entrar na agenda: simples (não combo) da unidade. */
export const schedulableWhere = (unitId: string) => ({ unitId, kind: "SIMPLE" });

export type AgendaItem = {
  productId: string;
  name: string;
  active: boolean;
  fromRoutine: boolean;
  extra: boolean;
  skipped: boolean;
  entryId: string | null;
  producedQty: number | null;
  producedAt: string | null;
};
export type AgendaDay = { date: string; weekday: number; dayOff: { reason: string | null } | null; items: AgendaItem[] };

/**
 * Monta os dias [from, from+days). Inclui os itens pulados (o painel mostra para poder voltar);
 * o site filtra com publicAgenda().
 */
export async function buildAgenda(unitId: string, from: string, days: number): Promise<AgendaDay[]> {
  const to = addDays(from, days - 1);
  const db = prisma as any;
  const [routines, entries, offs] = await Promise.all([
    db.productionRoutine.findMany({ where: { unitId }, include: { product: { select: { id: true, name: true, active: true } } } }),
    db.productionEntry.findMany({
      where: { unitId, date: { gte: toDbDate(from), lte: toDbDate(to) } },
      include: { product: { select: { id: true, name: true, active: true } } },
    }),
    db.productionDayOff.findMany({ where: { unitId, date: { gte: toDbDate(from), lte: toDbDate(to) } } }),
  ]);

  const out: AgendaDay[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    const weekday = weekdayOf(date);
    const off = offs.find((o: any) => fromDbDate(o.date) === date);
    const dayEntries = entries.filter((e: any) => fromDbDate(e.date) === date);
    const byProduct = new Map<string, AgendaItem>();
    for (const r of routines.filter((r: any) => r.weekday === weekday)) {
      byProduct.set(r.productId, {
        productId: r.productId, name: r.product.name, active: r.product.active,
        fromRoutine: true, extra: false, skipped: false, entryId: null, producedQty: null, producedAt: null,
      });
    }
    for (const e of dayEntries) {
      const base = byProduct.get(e.productId);
      if (!base && !e.extra && e.producedQty == null) continue; // registro órfão (rotina removida depois)
      byProduct.set(e.productId, {
        productId: e.productId, name: e.product.name, active: e.product.active,
        fromRoutine: !!base, extra: !base, skipped: !!base && e.skipped,
        entryId: e.id, producedQty: e.producedQty, producedAt: e.producedAt ? e.producedAt.toISOString() : null,
      });
    }
    const items = [...byProduct.values()].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    out.push({ date, weekday, dayOff: off ? { reason: off.reason } : null, items });
  }
  return out;
}

/** O que o site pode ver: sem pulados, só produtos ativos, sem quantidades nem autor. */
export function publicAgenda(days: AgendaDay[]) {
  return days.map((d) => ({
    date: d.date,
    dayOff: d.dayOff ? { reason: d.dayOff.reason } : null,
    productIds: d.dayOff ? [] : d.items.filter((i) => !i.skipped && i.active).map((i) => i.productId),
    // já saiu da cozinha neste dia (sem a quantidade): o site não promete "volta hoje" para o que já foi feito e esgotou
    doneIds: d.dayOff ? [] : d.items.filter((i) => !i.skipped && i.active && i.producedQty != null).map((i) => i.productId),
  }));
}

/** O produto está na agenda desta data (rotina não pulada ou extra)? */
export async function isScheduled(unitId: string, date: string, productId: string): Promise<boolean> {
  const [day] = await buildAgenda(unitId, date, 1);
  return !day.dayOff && day.items.some((i) => i.productId === productId && !i.skipped);
}
