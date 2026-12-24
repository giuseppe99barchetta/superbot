import { test } from "node:test";
import assert from "node:assert/strict";
import { colors, folded, ordered, segments, stateOf, titleOf } from "./threads.ts";
import type { Message, Thread } from "./types.ts";

const DAY = 86_400_000, noon = new Date(2026, 0, 5, 12).getTime();
const m = (id: number, thread: number, role: Message["role"], o: Partial<Message> = {}): Message =>
  ({ id, botId: "b", role, text: `t${id}`, question: null, error: false, fromBot: null, replyTo: null, thread, at: noon + id, ...o });
const t = (id: number, state: Thread["state"], o: Partial<Thread> = {}): Thread =>
  ({ id, botId: "b", title: `T${id}`, at: id, lastAt: id, state, tasks: 0, openTasks: 0, cards: 0, bots: ["b"], costUsd: null, ...o });

test("state: a card first, then work, then a message waiting for its turn", () => {
  const busy = { working: true, thread: 2 };
  assert.equal(stateOf(t(1, "waits", { openTasks: 1 }), busy), "wait");
  assert.equal(stateOf(t(1, "running"), busy), "next", "the Bot writes in another thread");
  assert.equal(stateOf(t(2, "running"), busy), "work", "it writes in this one");
  assert.equal(stateOf(t(1, "running", { openTasks: 2 }), busy), "work", "its tasks run meanwhile");
  assert.equal(stateOf(t(1, "running"), { working: false }), "work");
  assert.equal(stateOf(t(1, "running"), { ...busy, aside: [{ run: 1, thread: 1, status: "Working", since: 1 }] }), "work", "its run stepped aside and goes on");
  assert.equal(stateOf(t(1, "running"), undefined), "work");
  assert.equal(stateOf(t(1, "closed"), busy), "done");
  const st = (["done", "next", "wait", "work"] as const).map((s, id) => ({ id, st: s }));
  assert.deepEqual(ordered(st).map((x) => x.id), [2, 1, 3, 0], "same rank keeps the server's order");
});

test("colours rotate by request and never change once given", () => {
  const a = colors({}, [30, 10, 20]);
  assert.deepEqual(a, { 10: 1, 20: 2, 30: 3 });
  const b = colors(a, [20, 30, 40, 50, 60]); // 10 fell off the list
  assert.deepEqual(b, { 10: 1, 20: 2, 30: 3, 40: 4, 50: 5, 60: 1 });
});

test("title: the first line of the user's own words; a routine's name", () => {
  assert.equal(titleOf(m(1, 1, "user", { text: "> quoted\n\nDo it\nnow" })), "Do it");
  assert.equal(titleOf(m(1, 1, "routine", { text: "Morning summary: tell me: all" })), "Morning summary");
  assert.equal(titleOf(m(1, 1, "user", { text: "x".repeat(200) })).length, 80);
  assert.equal(titleOf(m(1, 1, "user", { text: "word ".repeat(20) })), "word ".repeat(15) + "word…");
  assert.equal(titleOf(undefined), "Earlier thread");
});

test("folded: what is between a request and its answer; never the user, a card, an error, or a turn's last bubble", () => {
  const q = { title: "Which?", options: ["A"] };
  const list = [
    m(1, 1, "user"), m(2, 1, "bot", { replyTo: 1 }), m(3, 1, "bot", { replyTo: 1 }), // 2 is not the last of its turn
    m(4, 1, "reply", { replyTo: 90 }), m(5, 1, "reply", { replyTo: 91, error: true }), m(6, 1, "bot", { replyTo: 1, question: q }),
    m(7, 1, "peer"), m(8, 1, "bot", { progress: true, replyTo: 90 }), m(9, 1, "bot", { progress: true, replyTo: 90, error: true }),
    m(10, 1, "bot", { question: { ...q, picked: 0 } }), m(11, 1, "bot", { replyTo: 4 }), m(12, 1, "bot"),
  ];
  assert.deepEqual([...folded(list)], [2, 3, 4, 7, 8], "3 folds too: the card that ends the turn comes after it");
});

test("a routine folds with its own answer, not with what you ask after it", () => {
  const list = [m(1, 1, "routine"), m(2, 1, "bot", { replyTo: 1 }), m(3, 1, "user"), m(4, 1, "bot", { replyTo: 3 }), m(5, 5, "routine"), m(6, 5, "bot", { replyTo: 5, error: true })];
  assert.deepEqual([...folded(list)], [1, 2, 5]);
  const s = segments(list, folded(list));
  assert.deepEqual(s.map((x) => [x.thread, x.routine, x.blocks.map((b) => [b.steps, b.rows.length])]), [
    [1, true, [[true, 2], [false, 2]]], [5, true, [[true, 1], [false, 1]]]], "its row folds even alone; its error stays out");
});

test("segments: cut at each thread and day, steps together, one alone in full unless a result, every message once and in order", () => {
  const list = [
    m(1, 1, "user"), m(2, 1, "bot", { replyTo: 1 }), m(3, 3, "user"), m(4, 1, "reply"), m(5, 1, "reply"), m(6, 1, "bot", { replyTo: 5 }),
    m(7, 3, "reply"), m(8, 3, "bot", { replyTo: 7 }), m(9, 3, "bot", { at: noon + DAY }),
  ];
  const s = segments(list, folded(list));
  assert.deepEqual(s.map((x) => [x.key, x.thread, x.day != null]), [["1", 1, true], ["3", 3, false], ["4", 1, false], ["7", 3, false], ["9", 3, true]]);
  assert.deepEqual(s[2].blocks.map((b) => [b.key, b.steps, b.rows.length]), [[4, true, 2], [6, false, 1]]);
  assert.deepEqual(s[3].blocks.map((b) => b.steps), [true, false], "a result alone is one line");
  const asked = [m(1, 1, "user"), m(2, 1, "peer"), m(3, 1, "bot", { replyTo: 1 })];
  assert.ok(segments(asked, folded(asked))[0].blocks.every((b) => !b.steps), "any other step alone stays in full");
  assert.deepEqual(s.flatMap((x) => x.blocks.flatMap((b) => b.rows.map((r) => r.id))), list.map((r) => r.id));
  assert.equal(segments(list, new Set(), { live: 3 }).at(-1)!.live, true, "the live answer goes on in its thread");
  const live = segments(list, new Set(), { live: 1 }).at(-1)!;
  assert.deepEqual([live.key, live.thread, live.live, live.blocks.length], ["live", 1, true, 0]);
  assert.deepEqual(segments(list, new Set(), { split: false, cut: 3 }).map((x) => x.key), ["1", "3", "9"]);
  assert.deepEqual(segments([], new Set()), []);
});
