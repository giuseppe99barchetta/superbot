import { test } from "node:test";
import assert from "node:assert/strict";
import { score, items, search, remote, parts, plain, type Ctx } from "./palette.ts";
import type { Bot, Task } from "./types.ts";

const bot = (id: string, name: string, o: Partial<Bot> = {}): Bot => ({ id, name, color: "#fff", shape: "gear", harness: "claude", model: null, effort: null, primary: false, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [], ...o });
const calls: string[] = [];
const ctx = (o: Partial<Ctx> = {}): Ctx => ({
  bots: [bot("a", "Architect"), bot("l", "Lead", { primary: true }), bot("h", "Ghost", { hidden: true })], cards: [], board: null,
  chat: (id, mid) => calls.push(`chat ${id}${mid ? ` ${mid}` : ""}`), memory: (id) => calls.push(`memory ${id}`), view: (v) => calls.push(`view ${v}`), settings: () => {}, stop: (id) => calls.push(`stop ${id}`),
  answer: (b, id, k) => calls.push(`answer ${b} ${id} ${k}`), task: (id) => calls.push(`task ${id}`), newBot: () => {}, theme: () => {}, ...o,
});

test("score: accents, prefix beats scattered letters, no subsequence = out", () => {
  assert.notEqual(score("perche", "Perché no"), null);
  assert.equal(score("zzz", "Open chat"), null);
  assert.equal(score("tca", "chat"), null); // letters out of order
  assert.ok(score("arc", "Architect")! > score("arc", "Search the cart")!);
  assert.ok(score("oc", "Open chat")! > score("oc", "Xoxxxxc")!);
  assert.ok(score("ope", "Open chat")! > score("hat", "Open chat")!); // start of the label beats the middle
});

test("items: Bots in sidebar order (lead, visible, hidden), Stop only for a working Bot", () => {
  const c = ctx({ bots: [bot("a", "Architect", { working: true }), bot("l", "Lead", { primary: true }), bot("h", "Ghost", { hidden: true })] });
  const all = items(c);
  assert.deepEqual(all.filter((i) => i.group === "Bots").map((i) => i.label), ["Open chat: Lead", "Open chat: Architect", "Open chat: Ghost (hidden)"]);
  assert.deepEqual(all.filter((i) => i.id.startsWith("stop:")).map((i) => i.label), ["Stop Architect"]);
  assert.equal(items(ctx()).some((i) => i.id.startsWith("stop:")), false);
});

test("items: Approve and Deny only for approval cards; run calls the store's answer", () => {
  const c = ctx({ cards: [{ id: 7, botId: "a", title: "rm -rf build", approval: true }, { id: 8, botId: "a", title: "Which colour?" }] });
  const all = items(c);
  assert.deepEqual(all.filter((i) => /^(ok|no):/.test(i.id)).map((i) => i.label), ["Approve: rm -rf build — Architect", "Deny: rm -rf build — Architect"]);
  calls.length = 0; all.find((i) => i.id === "ok:7")!.run(); all.find((i) => i.id === "no:7")!.run();
  assert.deepEqual(calls, ["answer a 7 0", "answer a 7 1"]);
});

test("search: arc finds Architect first; #42 offers the task even if unknown; nothing matches = empty", () => {
  const c = ctx(), all = items(c);
  assert.equal(search(all, "arc", c)[0].label, "Open chat: Architect");
  const k = ctx({ cards: [{ id: 7, botId: "a", title: "rm build", approval: true }] });
  assert.deepEqual(search(items(k), "arc", k).map((i) => i.id), ["chat:a", "v:search"]); // the new search view also matches; approval is still absent
  assert.equal(search(items(k), "approve", k)[0].id, "ok:7");
  const t = search(all, "#42", c);
  assert.equal(t[0].label, "Go to task #42");
  calls.length = 0; t[0].run(); assert.deepEqual(calls, ["task 42"]);
  assert.deepEqual(search(all, "qqqq", c), []);
});

test("search: empty query is the Bots (and active actions); tasks are the last 50, newest first", () => {
  const board = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, title: `job ${i + 1}`, text: null }) as Task);
  const c = ctx({ board }), all = items(c);
  assert.ok(search(all, "", c).every((i) => i.group === "Bots"));
  const tasks = all.filter((i) => i.id.startsWith("task:"));
  assert.equal(tasks.length, 50);
  assert.equal(tasks[0].label, "Go to task #60 job 60");
  const p = ctx({ bots: [bot("p", "Perché")] });
  assert.equal(search(items(p), "perche", p)[0].label, "Open chat: Perché");
});

test("a saved-prompt command appears only when there is something to save", () => {
  assert.equal(items(ctx()).some((i) => i.id === "save"), false);
  assert.equal(items(ctx({ save: () => {} })).some((i) => i.id === "save"), true);
});

test("parts: hits split out as text, markup stays text, stray marks do not break", () => {
  assert.deepEqual(parts("a \uE000deploy\uE001 b"), [{ t: "a ", hit: false }, { t: "deploy", hit: true }, { t: " b", hit: false }]);
  assert.deepEqual(parts("<script>x</script> \uE000y\uE001"), [{ t: "<script>x</script> ", hit: false }, { t: "y", hit: true }]);
  assert.equal(plain("a \uE000deploy\uE001 b"), "a deploy b");
  assert.deepEqual(parts("\uE001x\uE000"), [{ t: "x", hit: false }]);
});

test("remote: Messages, Tasks, Memories in that order, each opening the right thing", () => {
  calls.length = 0;
  const out = remote({ memories: [{ botId: "a", line: 3, snippet: "m" }], tasks: [{ id: 9, bot: "a", status: "done", title: "Ship", snippet: "t" }], messages: [{ id: 5, botId: "l", at: Date.now(), role: "bot", snippet: "x" }] }, ctx());
  assert.deepEqual(out.map((i) => i.group), ["Messages", "Tasks", "Memories"]);
  out.forEach((i) => i.run());
  assert.deepEqual(calls, ["chat l 5", "task 9", "memory a"]);
});
test("a meeting is offered only when the server can hold one", () => {
  const has = (o: Partial<Ctx>) => items(ctx(o)).some((i) => i.id === "meeting");
  assert.deepEqual([has({}), has({ meeting: () => {} })], [false, true]);
});

test("search: Stop only for \"stop\" or the Bot's name in full, under all the rest; never by scattered letters, never with nothing written", () => {
  const c = ctx({ bots: [bot("r", "Research", { working: true }), bot("s", "Specs"), bot("w", "Web Developer", { active: 1 })] }), stops = (q: string) => search(items(c), q, c).filter((i) => i.id.startsWith("stop:")).map((i) => i.id);
  for (const q of ["", "spec", "sto", "res", "dev", "sr", "stopwatch"]) assert.deepEqual(stops(q), [], q);
  assert.deepEqual([stops("stop"), stops("Stop res"), stops("stop developer"), stops("RESEARCH")], [["stop:r", "stop:w"], ["stop:r"], ["stop:w"], ["stop:r"]]);
  assert.deepEqual(search(items(c), "research", c).map((i) => i.id), ["chat:r", "stop:r"]);
  const k = ctx({ bots: c.bots, board: [{ id: 3, title: "stop the import", text: null } as Task] });
  assert.equal(search(items(k), "stop", k).at(-1)!.id, "stop:w", "after what else matches");
});
