import { test } from "node:test";
import assert from "node:assert/strict";
import { cronWords, lastRun, nextRun, otherZone, retryIn } from "./cron.ts";
import { when } from "./format.ts";
import type { Routine } from "./types.ts";

const clock = (h: number, m = 0) => new Date(2026, 0, 1, h, m).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
test("cronWords: the common schedules in words", () => {
  for (const [cron, words] of [
    ["0 9 * * *", `Every day at ${clock(9)}`],
    ["30 7 * * 1-5", `Weekdays at ${clock(7, 30)}`],
    ["0 9,18 * * *", `Every day at ${clock(9)} and ${clock(18)}`],
    ["0 10 * * 0,6", `Weekends at ${clock(10)}`],
    ["0 10 * * 6-7", `Weekends at ${clock(10)}`],
    ["0 9 * * 5", `Every Friday at ${clock(9)}`],
    ["0 9 * * 7", `Every Sunday at ${clock(9)}`],
    ["0 9 * * 1,4", `Every Monday and Thursday at ${clock(9)}`],
    ["0 8 1 * *", `On day 1 of the month at ${clock(8)}`],
    ["* * * * *", "Every minute"], ["*/15 * * * *", "Every 15 minutes"], ["*/15 * * * 1-5", "Weekdays, every 15 minutes"],
    ["0 * * * *", "Every hour"], ["5 * * * *", "Every hour at :05"], ["0 */6 * * *", "Every 6 hours"],
  ]) assert.equal(cronWords(cron), words, cron);
});
test("cronWords: what it can't say right stays a cron", () => {
  for (const cron of ["0 9 1 * 1", "0 9 1 1 *", "*/7 * * * *", "0 */5 * * *", "0,30 9 * * *", "*/15 9-18 * * *", "0 9 1-7 * *", "0 9 */2 * *", "0 9 * * */2", "0 0-23/2 * * *", "0 1,2,3,4,5 * * *", "", "x y", "0 9 * * * *"])
    assert.equal(cronWords(cron), null, cron);
});
const r = (o: Partial<Routine>): Routine => ({ id: "r", bot_id: "b", name: "n", cron: "0 9 * * *", instruction: "i", enabled: true, last_run_at: null, created_at: 0, condition: "always", ...o });
test("lastRun: the outcome only when it is on record", () => {
  const at = Date.now() - 1000;
  assert.deepEqual(lastRun(r({ last_run: { at, status: "done" } })), { text: `last ${when(at)}: done`, failed: false });
  assert.deepEqual(lastRun(r({ last_run: { at, status: "failed" } })), { text: `last ${when(at)}: failed`, failed: true });
  assert.deepEqual(lastRun(r({ last_run: { at, status: "skipped" } })), { text: `skipped ${when(at)}`, failed: true });
  for (const status of ["unknown", "gone"]) assert.equal(lastRun(r({ last_run: { at, status } }))!.text, `last ${when(at)}`);
  assert.equal(lastRun(r({ last_run_at: at }))!.text, `last ${when(at)}`, "an older server, or an old run");
  assert.equal(lastRun(r({ last_run_at: at, condition: "idle" })), null, "it may have been skipped");
  assert.equal(lastRun(r({})), null);
});
test("nextRun: today, tomorrow, paused, never, older server", () => {
  const t = new Date(); t.setDate(t.getDate() + 1); t.setHours(9, 0, 0, 0);
  assert.equal(nextRun(r({ next_run_at: +t })), `next Tomorrow ${clock(9)}`);
  assert.equal(nextRun(r({ next_run_at: null, enabled: false })), "paused");
  assert.equal(nextRun(r({ next_run_at: null })), "no run in the next year");
  assert.equal(nextRun(r({})), null);
  assert.equal(otherZone(r({ next_run_at: +t })), false);
  assert.equal(otherZone(r({ next_run_at: +t + 3 * 3_600_000 })), true);
  assert.equal(otherZone(r({ cron: "*/5 * * * *", next_run_at: +t })), false);
});
test("retryIn: whole seconds left, then nothing", () => {
  assert.equal(retryIn(8_000, 0), " in 8s");
  assert.equal(retryIn(7_001, 0), " in 8s");
  for (const at of [null, undefined, 0, 5]) assert.equal(retryIn(at, 5), "");
});
