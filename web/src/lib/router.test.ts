import { test } from "node:test";
import assert from "node:assert/strict";
import { capText, proposalText, quotaText, routeBadge, setEnabled, setShadow } from "./router.ts";

test("setEnabled flips the top-level line only, adds it when missing", () => {
  assert.equal(setEnabled("enabled = false\nstart = 1\n[caps]\nenabled = false", true), "enabled = true\nstart = 1\n[caps]\nenabled = false");
  assert.equal(setEnabled("# c\n  enabled=true # x\n", false), "# c\nenabled = false\n");
  assert.equal(setEnabled("[caps]\nx = 1", true), "enabled = true\n[caps]\nx = 1");
});
test("routeBadge", () => {
  const r = (o: object) => ({ level: "mid", model: "sonnet", effort: null, source: "kind", cap: null, step: 0, ...o });
  assert.equal(routeBadge({ route: null, kind: null }), null);
  assert.equal(routeBadge({ route: r({}), kind: "security" }), "sonnet · security");
  assert.equal(routeBadge({ route: r({ source: "words" }), kind: null }), "sonnet · mid");
  assert.equal(routeBadge({ route: r({ model: "opus", step: 1, source: "escalate" }), kind: "security" }), "opus · escalated");
  assert.equal(routeBadge({ route: r({ source: "manual" }), kind: null }), "manual");
});

test("router v2: shadow switch, quota text, badges", () => {
  assert.equal(setShadow("version = 2\nshadow_mode = true # log only\n[caps]\n", false), "version = 2\nshadow_mode = false\n[caps]\n");
  assert.equal(setShadow("version = 2\n", false), "shadow_mode = false\nversion = 2\n");
  const now = 10 * 60_000;
  assert.equal(quotaText("claude", "five_hour", { used: 0.51, seenAt: now - 3 * 60_000, stale: false, rejected: false }, now), "Claude 5h 51% · 3 minutes ago");
  assert.match(quotaText("codex", "seven_day", null, now), /Codex week: no data/);
  assert.match(quotaText("claude", "seven_day", { used: 1, seenAt: 0, stale: true, rejected: true }, now), /limit reached.*too old/);
  const route = { level: null, model: "opus", effort: null, source: "shadow", cap: null, step: 0 };
  assert.equal(routeBadge({ route, kind: "docs" }), "shadow");
  assert.equal(routeBadge({ route: { ...route, model: "astra", source: "fallback_switch" }, kind: "docs" }), "astra · switched");
});

test("limits and proposals in words, not in stored keys", () => {
  assert.equal(capText("claude 5h 0.83"), "Claude 5h at 83%");
  assert.equal(capText("week 0.86"), "Claude week at 86%");
  assert.equal(capText("unknown codex week"), "Codex week: no recent reading");
  assert.equal(capText("unknown pi usage"), "Pi: usage can't be read");
  assert.equal(capText("max steps"), "no more steps up in this chain");
  assert.equal(capText("group dev"), "group dev's daily limit");
  assert.equal(capText("something new"), "something new");
  const p = (target: string, from: string | null, to: string) => proposalText({ target, from, to });
  assert.equal(p("kind.docs", "mid", "low"), "Docs tasks: mid → low");
  assert.equal(p("bot_policy.Ada.start", "mid", "high"), "Ada, tasks without a kind: mid → high");
  assert.equal(p("caps.groups.dev.day_usd", "120", "140"), "Group dev, daily limit: $120 → $140");
  assert.equal(p("task_budget.hard_limit_usd", null, "18"), "Budget per chain, hard: unset → $18");
});
