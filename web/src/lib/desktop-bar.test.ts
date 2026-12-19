import { test } from "node:test";
import assert from "node:assert/strict";
import { showTitleBar, maxLabel } from "./desktop.ts";

test("title bar: desktop shell only, never macOS", () => {
  assert.equal(showTitleBar(true, "Win32"), true);
  assert.equal(showTitleBar(true, "Windows"), true);
  assert.equal(showTitleBar(true, "Linux x86_64"), true);
  assert.equal(showTitleBar(true, "MacIntel"), false);
  assert.equal(showTitleBar(true, "macOS"), false);
  assert.equal(showTitleBar(false, "Win32"), false);
});
test("maximize button label follows the state", () => {
  assert.equal(maxLabel(false), "Maximize");
  assert.equal(maxLabel(true), "Restore");
});
