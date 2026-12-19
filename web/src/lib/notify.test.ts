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
