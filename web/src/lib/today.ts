import type { Bot, DayCard, Routine, Task, UsageRow } from "./types.ts";
import { at, jobs } from "./bridge.ts";
import { sumCost } from "./format.ts";

export const midnight = (now = Date.now()) => new Date(now).setHours(0, 0, 0, 0);
export const nextMidnight = (now = Date.now()) => { const d = new Date(now); d.setHours(24, 0, 0, 0); return +d; };

export interface Tally { done: number; failed: number; answers: number }
/** Today in three numbers. The jobs are those of the Bridge's "done" and "failed", with the failures dismissed in the Office. */
export function tally(tasks: Task[], cards: DayCard[], now = Date.now()): Tally {
  const since = midnight(now), { ended } = at({ bots: [], jobs: jobs(tasks, []), cards: [] }, null, since), count = (st: string) => ended.filter((j) => j.st === st).length;
  return { done: count("done"), failed: count("fail"), answers: cards.filter((c) => (c.answeredAt ?? 0) >= since).length };
}

/** Totals, and the Bots by cost, then by tokens. Cost is null when no row has one; `unknown`: runs that told none. */
export function usageSummary(rows: UsageRow[]) {
  const by = new Map<string, { id: string; name: string; tokens: number; runs: number; unknown: number; cost: number | null }>();
  for (const r of rows) {
    const e = by.get(r.botId) ?? { id: r.botId, name: r.botName ?? "Bot", tokens: 0, runs: 0, unknown: 0, cost: null };
    e.tokens += r.input + r.output;
    e.runs += r.runs;
    e.unknown += r.costUnknownRuns ?? 0;
    e.cost = sumCost([e.cost, r.costUsd]);
    by.set(r.botId, e);
  }
  const bots = [...by.values()].sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || b.tokens - a.tokens);
  return { tokens: bots.reduce((s, e) => s + e.tokens, 0), cost: sumCost(bots.map((e) => e.cost)), bots };
}

/** The routines that still run before midnight, each once with its next time, the soonest first. */
export const laterToday = (bots: Bot[], plans: Record<string, Routine[]>, now = Date.now()) =>
  bots.flatMap((bot) => (plans[bot.id] ?? []).flatMap((r) => (r.enabled && r.next_run_at && r.next_run_at > now && r.next_run_at < nextMidnight(now) ? [{ bot, r, at: r.next_run_at }] : []))).sort((a, b) => a.at - b.at);
