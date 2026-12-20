import { test } from "node:test";
import assert from "node:assert/strict";
import { level, parseReset, relReset, resetAt } from "./limits.ts";

const now = new Date(2026, 11, 18, 15, 30).getTime(); // Dec 18, 15:30 local
const at = (mo: number, d: number, h: number, m = 0) => new Date(2026, mo, d, h, m).getTime();

test("parseReset: Claude's texts", () => {
  assert.equal(parseReset("6:50pm", now), at(11, 18, 18, 50));
  assert.equal(parseReset("9pm (Europe/Rome)", now), at(11, 18, 21));
  assert.equal(parseReset("Dec 19, 10pm (Europe/Rome)", now), at(11, 19, 22));
  assert.equal(parseReset("12am", now), at(11, 19, 0)); // already past today: tomorrow
  assert.equal(parseReset("12:05pm", now), at(11, 19, 12, 5));
  assert.equal(parseReset("20:05", now), at(11, 18, 20, 5));
  assert.equal(parseReset("Jan 2, 1am", now), new Date(2027, 0, 2, 1).getTime());
  for (const bad of ["", "soon", "13pm", "Foo 3, 1pm", "7:99pm", "25:00"]) assert.equal(parseReset(bad, now), null, bad);
});
test("relReset: same format for both harnesses", () => {
  assert.equal(relReset(now + 3 * 3600_000 + 20 * 60_000, now), "in 3h 20m");
  assert.equal(relReset(now + 2 * 3600_000, now), "in 2h");
  assert.equal(relReset(now + 12 * 60_000, now), "in 12m");
  assert.equal(relReset(now + 5_000, now), "in 1m");
  assert.equal(relReset(now - 1, now), "now");
  assert.equal(relReset(null, now), null);
  assert.match(relReset(now + 30 * 3600_000, now)!, /^Sat \d\d:\d\d$/);
  assert.equal(relReset(resetAt({ used_percent: 1, resets_at: now + 3600_000 }, now), now), "in 1h");
  assert.equal(relReset(resetAt({ used_percent: 1, resets: "6:50pm" }, now), now), "in 3h 20m");
});
test("level: ok under 75, high from 75, full from 90", () => {
  assert.deepEqual([0, 74, 75, 89, 90, 100].map(level), ["ok", "ok", "high", "high", "full", "full"]);
});
