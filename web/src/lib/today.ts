import type { Task, UsageRow } from "./types.ts";
import { sumCost } from "./format.ts";

export const midnight = (now = Date.now()) => new Date(now).setHours(0, 0, 0, 0);
export const nextMidnight = (now = Date.now()) => { const d = new Date(now); d.setHours(24, 0, 0, 0); return +d; };

const live = (t: Task) => t.status === "running" || t.status === "queued";
/** Open tasks, and the ones that finished since `since`. */
export const working = (board: Task[]) => board.filter(live).sort((a, b) => (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt));
export const results = (board: Task[], since: number) => board.filter((t) => !live(t) && (t.finishedAt ?? 0) >= since).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));

/** Totals, and the Bots by tokens (top `n`, the rest in `others`). Cost is null when no row has one. */
export function usageSummary(rows: UsageRow[], n = 5) {
  const by = new Map<string, { id: string; name: string; tokens: number; cost: number | null }>();
  for (const r of rows) {
    const e = by.get(r.botId) ?? { id: r.botId, name: r.botName ?? "Bot", tokens: 0, cost: null };
    e.tokens += r.input + r.output;
    e.cost = sumCost([e.cost, r.costUsd]);
    by.set(r.botId, e);
  }
  const all = [...by.values()].sort((a, b) => b.tokens - a.tokens);
  const rest = all.slice(n);
  return {
    tokens: all.reduce((s, e) => s + e.tokens, 0),
    cost: sumCost(all.map((e) => e.cost)),
    top: all.slice(0, n),
    others: rest.length ? { count: rest.length, tokens: rest.reduce((s, e) => s + e.tokens, 0), cost: sumCost(rest.map((e) => e.cost)) } : null,
  };
}
