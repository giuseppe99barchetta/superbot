import { test } from "node:test";
import assert from "node:assert/strict";
import { toShow } from "./notify.ts";
import type { Bot, Message } from "./types.ts";

const msg = (role: Message["role"]) => ({ id: 1, botId: "b1", role, text: "Long answer", question: null, error: false, fromBot: null, replyTo: null, at: 0 }) as Message;
const bot = (pending: Bot["pending"]) => ({ id: "b1", name: "Dev", preview: "Done.", pending }) as Bot;

test("only bot messages notify; a waiting card wins over the reply", () => {
  assert.equal(toShow({ type: "message", message: msg("user") }, () => "Dev"), null);
  assert.equal(toShow({ type: "status", botId: "b1", working: false }, () => "Dev"), null);
  assert.deepEqual(toShow({ type: "message", message: msg("bot"), bot: bot([]) }, () => undefined), { id: "b1", title: "Dev replied", body: "Done." });
  assert.deepEqual(toShow({ type: "message", message: msg("bot"), bot: bot([{ id: 1, title: "Deploy?", options: ["Yes"] }]) }, () => undefined), { id: "b1", title: "Dev needs you", body: "Deploy?" });
});

test("a task's progress bubble never notifies", () => {
  const m = { ...msg("bot"), progress: true, replyTo: 7 };
  assert.equal(toShow({ type: "message", message: m, bot: bot([]) }, () => undefined), null);
});

test("show: through the worker's registration when there is one, so a closed tab's click still works", async () => {
  const { show } = await import("./notify.ts");
  const g = globalThis as any, shown: unknown[][] = [];
  Object.defineProperty(g, "navigator", { configurable: true, value: { serviceWorker: { getRegistration: async () => ({ active: {}, showNotification: async (...a: unknown[]) => void shown.push(a) }) } } });
  g.Notification = function () { throw new TypeError("Illegal constructor"); };
  await show("Dev replied", { body: "Hi", tag: "b1:update" }, { chat: "b1" }, () => {});
  assert.deepEqual(shown, [["Dev replied", { body: "Hi", tag: "b1:update", data: { chat: "b1" } }]]);
  Object.defineProperty(g, "navigator", { configurable: true, value: { serviceWorker: { getRegistration: async () => undefined } } });
  await show("x", { tag: "t" }, { chat: "b1" }, () => {}); // no worker, constructor refused: no throw
});

test("a chat that was read closes its notifications, whatever their kind; the others stay", async () => {
  const { closeRead } = await import("./notify.ts");
  const g = globalThis as any, closed: string[] = [];
  const note = (tag: string, data: object) => ({ data, close: () => closed.push(tag) });
  const all = [note("reply-b1", { chat: "b1" }), note("reply-b2", { chat: "b2" }), note("approval-b1", { chat: "b1" }), note("failed-7", { task: "7" }), note("test", {})];
  Object.defineProperty(g, "navigator", { configurable: true, value: { serviceWorker: { getRegistration: async () => ({ getNotifications: async () => all }) } } });
  await closeRead(["b1", "b3"]);
  assert.deepEqual(closed, ["reply-b1", "approval-b1"]);
  Object.defineProperty(g, "navigator", { configurable: true, value: {} });
  await closeRead(["b1"]); // no worker: no throw
});
