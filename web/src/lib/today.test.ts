import { test } from "node:test";
import assert from "node:assert/strict";
import { midnight, nextMidnight, results, usageSummary, working } from "./today.ts";
import type { Task, UsageRow } from "./types.ts";

const t = (id: number, status: Task["status"], finishedAt: number | null = null) => ({ id, status, finishedAt, createdAt: id, startedAt: null }) as Task;
const u = (botId: string, input: number, output: number, costUsd: number | null) => ({ botId, botName: botId, harness: "claude", input, output, costUsd }) as UsageRow;

test("working keeps open tasks; results only today's finished ones, newest first", () => {
  const board = [t(1, "running"), t(2, "done", 50), t(3, "failed", 90), t(4, "done", 5), t(5, "queued")];
  assert.deepEqual(working(board).map((x) => x.id), [1, 5]);
  assert.deepEqual(results(board, 10).map((x) => x.id), [3, 2]);
});

test("usage sums tokens and cost per Bot, top n and others", () => {
  const s = usageSummary([u("a", 10, 5, 0.5), u("a", 1, 1, 0.25), u("b", 100, 0, null), u("c", 1, 0, 1)], 2);
  assert.equal(s.tokens, 118);
  assert.ok(Math.abs(s.cost! - 1.75) < 1e-9);
  assert.deepEqual(s.top.map((x) => [x.id, x.tokens, x.cost]), [["b", 100, null], ["a", 17, 0.75]]);
  assert.deepEqual(s.others, { count: 1, tokens: 1, cost: 1 });
  assert.equal(usageSummary([]).cost, null);
});

test("midnight bounds", () => {
  const now = Date.now();
  assert.ok(midnight(now) <= now);
  assert.ok(nextMidnight(now) > now);
  assert.ok(nextMidnight(now) - midnight(now) >= 23 * 3_600_000);
});
