import { test } from "node:test";
import assert from "node:assert/strict";
import { healthLabel } from "./health.svelte.ts";
import { ago, gb } from "./format.ts";
import type { Health } from "./types.ts";

const H = (warnings: Health["warnings"], level: Health["level"] = "ok"): Health =>
  ({ checkedAt: 1, level, disk: { free: 75e9, total: 105e9 }, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings });

test("healthLabel: ok, counted warnings, unknown", () => {
  assert.equal(healthLabel(H([])), "System: ok");
  assert.equal(healthLabel(H(["backup_old"], "warn")), "System: 1 warning");
  assert.equal(healthLabel(H(["disk_low", "telegram_down"], "bad")), "System: 2 warnings");
  assert.equal(healthLabel(null), "System: unknown");
});
test("ago and gb", () => {
  const now = 10_000_000_000;
  assert.equal(ago(now - 10_000, now), "just now");
  assert.equal(ago(now - 60_000, now), "1 minute ago");
  assert.equal(ago(now - 2 * 86_400_000, now), "2 days ago");
  assert.equal(gb(75e9), "75.0 GB");
});
