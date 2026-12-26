import { test } from "node:test";
import assert from "node:assert/strict";
import { newSince, progressLine, quote, retries } from "./msg.ts";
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

const again = (list: Message[] | undefined, working = false) => [...retries(list, working)].map(([id, q]) => [id, q.text, q.thread]);
const bad = (id: number, replyTo: number | null) => ({ ...m(id, "bot", "oops", true), replyTo }), good = (id: number, replyTo: number) => ({ ...m(id, "bot", "ok"), replyTo });
test("retry: last unanswered user message, or a failed answer; never while working", () => {
  assert.deepEqual(again([m(1, "user", "hi")]), [[1, "hi", 1]]);
  assert.deepEqual(again([m(1, "user", "hi"), bad(2, 1)]), [[2, "hi", 1]]);
  assert.deepEqual(again([m(1, "user", "hi"), good(2, 1)]), []);
  assert.deepEqual(again([m(1, "user", "first"), m(2, "user", "second"), bad(3, 1)]), [[3, "first", 1]], "the one it answered");
  // What failed answered a result, a routine, or something not loaded: no other request in its place.
  for (const to of [3, 99, null]) assert.deepEqual(again([m(1, "user", "A"), m(2, "user", "B"), m(3, "reply", "result for A"), bad(4, to)]), [], `answers ${to}`);
  assert.deepEqual(again([m(1, "user", "A"), m(3, "routine", "Every morning"), bad(3, 3)]), [], "a routine");
  assert.deepEqual(again([m(1, "user", "hi"), bad(2, 1)], true), []);
  assert.deepEqual(again(undefined), []);
});

test("retry: a failed answer keeps it when more comes after; what went again already, or got an answer later, has none", () => {
  const start = [m(1, "user", "A"), bad(2, 1)];
  for (const [next, why] of [[m(3, "peer"), "a Bot's message"], [m(3, "routine"), "a routine"], [bad(3, 99), "another failure"]] as const) assert.deepEqual(again([...start, next]), [[2, "A", 1]], why);
  assert.deepEqual(again([...start, m(3, "user", "B"), good(4, 3)]), [[2, "A", 1]], "another request, answered");
  assert.deepEqual(again([...start, m(3, "user", "B"), bad(4, 3)]), [[2, "A", 1], [4, "B", 3]], "each its own request");
  const resent = { ...m(3, "user", "A"), thread: 1 };
  assert.deepEqual(again([...start, resent, good(4, 3)]), [], "went again, and it is done");
  assert.deepEqual(again([...start, resent, bad(4, 3)]), [[4, "A", 1]], "went again, and failed again: one button");
  assert.deepEqual(again([...start, good(3, 1)]), [], "answered later");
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
