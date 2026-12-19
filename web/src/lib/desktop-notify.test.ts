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
  assert.deepEqual(r.opened, []); // sw.ts opens it: a second openChat here would run twice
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

import { summarize, STATUS_MS } from "./desktop.ts";
import { toShow } from "./notify.ts";

const bot = (o: any) => ({ hidden: false, pending: [], working: false, active: 0, unread: false, ...o });
test("summary: waiting beats working beats quiet; unread counts only unread, visible Bots", () => {
  const read = (b: any) => !b.unread;
  assert.deepEqual(summarize([], read), { unread: 0, state: "idle" });
  assert.deepEqual(summarize([bot({ working: true, unread: true }), bot({ unread: true, hidden: true })], read), { unread: 1, state: "work" });
  assert.deepEqual(summarize([bot({ active: 1 })], read).state, "work");
  assert.equal(summarize([bot({ working: true }), bot({ pending: [{ id: 1 }] })], read).state, "wait");
  assert.equal(summarize([bot({ attention: "wait" })], read).state, "wait");
});

test("the shell hears only changes, and a failed delivery is tried again", async () => {
  const calls: any[] = []; let fail = true, timer: any;
  Object.assign(globalThis, { __TAURI__: { core: { invoke: async (c: string, a: any) => { calls.push([c, a]); if (fail) throw new Error("x"); } } }, setInterval: (f: any, ms: number) => { assert.equal(ms, STATUS_MS); timer = f; return 1; } });
  const store: any = { apply() {}, bots: [bot({ working: true })], isRead: () => true };
  watch(store);
  await tick();
  assert.deepEqual(calls[0], ["set_status", { unread: 0, state: "work" }]);
  fail = false; timer(); await tick(); timer(); await tick();
  assert.equal(calls.length, 2); // retried once after the failure, then silent
});

test("an approval card says so in the notification", () => {
  const e: any = { type: "message", message: { botId: "b", role: "bot", text: "t" }, bot: { name: "Dev", pending: [{ id: 1, title: "Run X?", options: [], approval: true }] } };
  assert.deepEqual(toShow(e, () => "Dev"), { id: "b", title: "Dev asks for your approval", body: "Run X?" });
  e.bot.pending[0].approval = false;
  assert.equal(toShow(e, () => "Dev")!.title, "Dev needs you");
});
