import assert from "node:assert/strict";
import { test } from "node:test";
import { firstLine, fromTime, logLine, nightLine, nights, toTime, type NightLine, type NightNow } from "./night.ts";

const now = (x: Partial<NightNow>): NightNow => ({ state: "waiting", why: null, until: null, jobId: null, taskId: null, ...x });

test("the state is one sentence, with the reason and until when", () => {
  const at = new Date(2026, 11, 24, 1).getTime(), why = { code: "hours", text: "Outside its hours" };
  assert.equal(nightLine(now({ state: "off" }), at), "Off");
  assert.equal(nightLine(now({ state: "working", jobId: 3 }), at), "Working on #3");
  assert.equal(nightLine(now({ state: "testing", jobId: 3 }), at), "Testing #3");
  assert.equal(nightLine(now({}), at), "Waiting");
  assert.equal(nightLine(now({ state: "observing" }), at), "Observing: a job could start now");
  assert.match(nightLine(now({ why, until: at + 2 * 3600_000 }), at), /^Waiting: outside its hours, until 0?3[:.]00/);
  assert.equal(nightLine(now({ why, until: at - 1 }), at), "Waiting: outside its hours", "a time already past says nothing");
  assert.match(nightLine(now({ why, until: at + 3 * 86400_000 }), at), /27/, "days away: with its day");
});

test("the log by night, newest first, each in its order", () => {
  const l = (night: string, event: NightLine["event"], detail: string | null, jobId: number | null = null): NightLine => ({ night, at: 0, event, code: "", detail, jobId, taskId: null, harness: null, week: null });
  const got = nights([l("20261223", "blocked", "You wrote"), l("20261224", "started", "Fix it", 3), l("20261224", "failed", "Tests failed\nFAILED a.rs", 3)]);
  assert.deepEqual(got.map(([n, x]) => [n, x.map(logLine)]), [["20261224", ["#3 started: Fix it", "#3 failed: Tests failed"]], ["20261223", ["You wrote"]]]);
});

test("small readers", () => {
  assert.deepEqual([firstLine("a\nb\nc"), firstLine("a"), firstLine(null)], [["a", "b\nc"], ["a", ""], ["", ""]]);
  assert.deepEqual([toTime(0), toTime(180), toTime(1439)], ["00:00", "03:00", "23:59"]);
  assert.deepEqual([fromTime("03:05"), fromTime("23:59:00"), fromTime("")], [185, 1439, null]);
});
