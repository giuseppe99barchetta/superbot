import { test } from "node:test";
import assert from "node:assert/strict";
import { watch, OPEN_CHAT, BACK_MS } from "./desktop.ts";

function rig() {
  const sent: any[] = [], opened: string[] = [], on: Record<string, (e: any) => void> = {};
  Object.assign(globalThis, {
    document: { visibilityState: "hidden", hasFocus: () => false },
    addEventListener: (t: string, f: (e: any) => void) => { on[t] = f; },
    __TAURI__: { notification: { isPermissionGranted: async () => true, requestPermission: async () => "granted", sendNotification: (o: any) => sent.push(o) } },
  });
  const store: any = { apply() {}, bot: () => ({ name: "Dev" }), openChat: (id: string) => opened.push(id) };
  watch(store);
  const live = (id: string) => store.apply({ type: "message", message: { botId: id, role: "bot", text: "hi" } });
  return { sent, opened, on, live };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test("a notification carries its Bot; the shell's click event opens that chat", async () => {
  const r = rig();
  r.live("b1"); await tick();
  assert.deepEqual(r.sent[0].extra, { botId: "b1" });
  r.on[OPEN_CHAT]({ detail: "b1" });
  assert.deepEqual(r.opened, ["b1"]);
});

test("focus soon after a notification opens its chat once; late focus does not", async () => {
  const r = rig();
  r.live("b2"); await tick();
  r.on.focus({}); r.on.focus({});
  assert.deepEqual(r.opened, ["b2"]);
  const now = Date.now; r.live("b3"); await tick();
  Date.now = () => now() + BACK_MS + 1;
  try { r.on.focus({}); } finally { Date.now = now; }
  assert.deepEqual(r.opened, ["b2"]);
});
