import { test } from "node:test";
import assert from "node:assert/strict";
import { midnight, nextMidnight, usageSummary } from "./today.ts";
import type { UsageRow } from "./types.ts";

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
