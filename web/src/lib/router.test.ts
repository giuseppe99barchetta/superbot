import { test } from "node:test";
import assert from "node:assert/strict";
import { routeBadge, setEnabled } from "./router.ts";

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
