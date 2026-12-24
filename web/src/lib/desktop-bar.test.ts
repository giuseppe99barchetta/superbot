import { test } from "node:test";
import assert from "node:assert/strict";
import { showTitleBar, maxLabel, followTheme } from "./desktop.ts";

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
test("the native bar on macOS follows the theme picked in Settings; a refusing or older shell is no error", async () => {
  const g = globalThis as any, nav = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
  const os = (platform: string) => Object.defineProperty(globalThis, "navigator", { value: { platform }, configurable: true });
  const calls: unknown[] = [];
  const shell = (win: object) => { g.__TAURI__ = { window: { getCurrentWindow: () => win } }; };
  try {
    os("MacIntel");
    await followTheme("dark"); // a normal browser: nothing to call
    shell({ setTheme: async (t: unknown) => { calls.push(t); } });
    for (const s of ["dark", "light", "light dark"]) await followTheme(s);
    assert.deepEqual(calls, ["dark", "light", null]);
    os("Win32"); await followTheme("dark");
    assert.equal(calls.length, 3); // the page draws its own bar there
    os("MacIntel");
    shell({ setTheme: () => Promise.reject("window.set_theme not allowed") }); await followTheme("dark");
    shell({}); await followTheme("dark");
  } finally { delete g.__TAURI__; Object.defineProperty(globalThis, "navigator", nav); }
});
