import { test } from "node:test";
import assert from "node:assert/strict";
import { newSince, progressLine, quote, retryTarget } from "./msg.ts";
import type { Message } from "./types.ts";

const m = (id: number, role: Message["role"], text = "t", error = false): Message =>
  ({ id, botId: "b", role, text, question: null, error, fromBot: null, replyTo: null, thread: id, at: id });

test("quote: every line, blank lines kept, cut after 20", () => {
  assert.equal(quote("a\n\nb"), "> a\n>\n> b");
  const long = Array.from({ length: 25 }, (_, i) => `l${i}`).join("\n");
  const out = quote(long).split("\n");
  assert.equal(out.length, 21);
  assert.equal(out[19], "> l19");
  assert.equal(out[20], "> …");
});

test("retry: last unanswered user message, or the failed answer; never while working", () => {
  assert.deepEqual(retryTarget([m(1, "user", "hi")], false), { id: 1, text: "hi", thread: 1 });
  assert.deepEqual(retryTarget([m(1, "user", "hi"), { ...m(2, "bot", "oops", true), replyTo: 1 }], false), { id: 2, text: "hi", thread: 1 });
  assert.equal(retryTarget([m(1, "user", "hi"), m(2, "bot", "ok")], false), null);
  const failed = { ...m(3, "bot", "oops", true), replyTo: 1 };
  assert.deepEqual(retryTarget([m(1, "user", "first"), m(2, "user", "second"), failed], false), { id: 3, text: "first", thread: 1 }, "the one it answered");
  // What failed answered a result, a routine, or something not loaded: no other request in its place.
  const err = (replyTo: number | null) => ({ ...m(4, "bot", "oops", true), replyTo });
  const list = [m(1, "user", "A"), m(2, "user", "B"), m(3, "reply", "result for A")];
  for (const to of [3, 99, null]) assert.equal(retryTarget([...list, err(to)], false), null, `answers ${to}`);
  assert.equal(retryTarget([m(1, "user", "A"), m(3, "routine", "Every morning"), err(3)], false), null, "a routine");
  assert.equal(retryTarget([m(1, "user", "hi")], true), null);
  assert.equal(retryTarget(undefined, false), null);
});

test("progressLine: spinner only for open tasks, still icon otherwise, never a spinner when unknown", () => {
  assert.equal(progressLine("running").spin, true);
  assert.equal(progressLine("queued").spin, true);
  assert.deepEqual(progressLine("done"), { spin: false, icon: "check", text: "done" });
  for (const s of ["failed", "cancelled", "interrupted"] as const) assert.deepEqual(progressLine(s), { spin: false, icon: "close", text: s });
  assert.deepEqual(progressLine(undefined), { spin: false, icon: "info", text: "progress" });
});

test("newSince: what the user hasn't seen, without their own words and the progress lines", () => {
  const list = [m(1, "bot"), m(2, "user"), m(3, "routine"), { ...m(4, "bot"), progress: true }, m(5, "bot")];
  assert.deepEqual(newSince(list, 1).map((x) => x.id), [3, 5]);
  assert.deepEqual(newSince(list, 5), []);
});
