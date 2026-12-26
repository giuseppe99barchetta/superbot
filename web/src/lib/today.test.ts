import { test } from "node:test";
import assert from "node:assert/strict";
import { laterToday, midnight, nextMidnight, tally, usageSummary } from "./today.ts";
import type { Bot, DayCard, Routine, Task, UsageRow } from "./types.ts";

const u = (botId: string, input: number, output: number, costUsd: number | null, o = {}) => ({ botId, botName: botId, harness: "claude", runs: 1, input, output, costUsd, ...o }) as UsageRow;

test("usage sums tokens, runs and cost per Bot, the dearest first", () => {
  const s = usageSummary([u("a", 10, 5, 0.5), u("a", 1, 1, 0.25, { costUnknownRuns: 2 }), u("b", 100, 0, null), u("c", 1, 0, 1), u("d", 200, 0, null)]);
  assert.equal(s.tokens, 318);
  assert.ok(Math.abs(s.cost! - 1.75) < 1e-9);
  assert.deepEqual(s.bots.map((x) => [x.id, x.tokens, x.runs, x.unknown, x.cost]), [["c", 1, 1, 0, 1], ["a", 17, 2, 2, 0.75], ["d", 200, 1, 0, null], ["b", 100, 1, 0, null]]);
  assert.equal(usageSummary([]).cost, null);
});

test("midnight bounds", () => {
  const now = Date.now();
  assert.ok(midnight(now) <= now);
  assert.ok(nextMidnight(now) > now);
  assert.ok(nextMidnight(now) - midnight(now) >= 23 * 3_600_000);
});

test("the postcard's numbers: tasks that ended and answers you gave, from midnight on", () => {
  const now = new Date(2026, 11, 25, 21, 30).getTime(), day = midnight(now), T = (id: number, status: string, finishedAt: number | null, o = {}) => ({ id, status, finishedAt, startedAt: day - 9e6, createdAt: day - 9e6, bot: "a", asker: "b", ...o }) as Task;
  const C = (id: number, o: Partial<DayCard>) => ({ id, bot: "a", kind: "question", title: "?", at: day - 9e6, thread: 1, answer: null, ...o }) as DayCard;
  const tasks = [T(1, "done", day), T(2, "done", now), T(3, "done", day - 1), T(4, "failed", day + 5), T(5, "interrupted", day + 6, { dismissed: true }), T(6, "failed", day - 1), T(7, "cancelled", now), T(8, "running", null), T(9, "queued", null)];
  assert.deepEqual(tally(tasks, [C(1, { answeredAt: day }), C(2, { answeredAt: day - 1 }), C(3, { expiredAt: now }), C(4, { closedAt: now }), C(5, {})], now), { done: 2, failed: 2, answers: 1 });
  assert.deepEqual(tally([], [], now), { done: 0, failed: 0, answers: 0 });
});

test("later today: what still runs before midnight, the soonest first", () => {
  const now = new Date(2026, 11, 26, 16, 0).getTime(), h = 3_600_000, r = (id: string, next_run_at: number | null, enabled = true) => ({ id, next_run_at, enabled }) as Routine;
  const bots = [{ id: "a" }, { id: "b" }, { id: "c" }] as Bot[];
  const plans = { a: [r("late", now + 7 * h), r("off", now + h, false), r("past", now), r("midnight", nextMidnight(now))], b: [r("soon", now + 1), r("never", null)], gone: [r("deleted", now + h)] };
  assert.deepEqual(laterToday(bots, plans, now).map((x) => [x.bot.id, x.r.id]), [["b", "soon"], ["a", "late"]]);
});
