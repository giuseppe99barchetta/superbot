import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bot, DayCard, Task } from "./types.ts";
import { inProject, HUB, YOU, askedBy, at, bez, dayStart, events, intent, jobs, merge, pack, pile, placed, seats, wires, type Job } from "./bridge.ts";

const H = 3_600_000, T0 = new Date(2026, 11, 22).getTime(), h = (n: number) => T0 + n * H;
const bot = (id: string, o = {}) => ({ id, name: id, primary: id === "lead", hidden: false, working: false, active: 0, pending: [], ...o }) as unknown as Bot;
const task = (id: number, b: string, start: number | null, end: number | null, o = {}) => ({ id, bot: b, asker: "lead", status: end ? "done" : start ? "running" : "queued", title: `Job ${id}`, text: null, error: null, createdAt: start ?? h(9), startedAt: start, finishedAt: end, phase: null, after: null, thread: 1, costUsd: end ? 1 : null, ...o }) as unknown as Task;
const card = (id: number, b: string, t: number, o = {}): DayCard => ({ id, bot: b, kind: "approval", title: `Card ${id}`, at: t, answer: null, thread: 1, ...o });

const all = jobs([
  task(1, "a", h(8), h(9)), task(2, "b", h(9), h(10), { status: "failed", error: "No room\nmore", costUsd: 0.5 }), task(3, "a", h(10), null, { asker: "a" }),
  task(4, "b", null, null, { after: 3 }), task(5, "c", null, h(11), { status: "cancelled", createdAt: h(10.5), costUsd: null }),
], [{ bot: "lead", from: h(8.5), to: h(8.6), costUsd: 0.25, thread: 1, failed: false }, { bot: "lead", from: h(11.5), to: null, costUsd: null, thread: null, failed: false }]);
const cards = [card(20, "a", h(8.2), { answeredAt: h(8.4), answer: "Approve" }), card(21, "a", h(11)), card(22, "b", h(9.1), { kind: "question", closedAt: h(9.2) })];
const data = { bots: ["lead", "a", "b", "c"].map((id) => bot(id)), jobs: all, cards };
const see = (t: number | null) => { const n = at(data, t, h(0), () => ""); return { run: n.running.map((j) => j.key), queued: n.queued.map((j) => j.task), open: n.open.map((c) => c.id), spent: n.spent, st: Object.values(n.bots).map((b) => b.st).join() }; };

test("three times of one day: jobs, queue, cards, states and what it had cost by then", () => {
  assert.deepEqual(see(h(8.3)), { run: ["t1"], queued: [], open: [20], spent: 0, st: ",wait,," });
  assert.deepEqual(see(h(9.5)), { run: ["t2"], queued: [4], open: [], spent: 1.25, st: ",,work," });
  assert.deepEqual(see(h(10.7)), { run: ["t3"], queued: [4, 5], open: [], spent: 1.75, st: ",work,err," });
});
test("live follows the status, not this device's clock, and the app's own Bot state", () => {
  const n = at(data, null, h(0), (b) => (b.id === "c" ? "work" : ""));
  assert.deepEqual([n.running.map((j) => j.key), n.queued.map((j) => j.task), n.open.map((c) => c.id), n.bots.c.st, n.bots.a.st], [["t3", `clead-${h(11.5)}`], [4], [21], "work", ""]);
});
test("what is over by a time, the last first: what the numbers count is what the list shows", () => {
  const over = (t: number | null) => at(data, t, h(0), () => "").ended.map((j) => `${j.key} ${j.st}`);
  assert.deepEqual(over(h(9.5)), ["t1 done", `clead-${h(8.5)} done`]);
  assert.deepEqual(over(null), ["t5 stop", "t2 fail", "t1 done", `clead-${h(8.5)} done`]);
  assert.deepEqual(at(data, null, h(9.5), () => "").ended.map((j) => j.key), ["t5", "t2"], "since the day started");
});
test("the job a card comes from: only when it can be just one, a task before the chat", () => {
  const run = jobs([task(1, "a", h(1), null), task(2, "a", h(1), null, { thread: 7 }), task(3, "a", h(1), null, { thread: 7 }), task(4, "b", h(1), null)], [{ bot: "b", from: h(1), to: null, costUsd: null, thread: 1, failed: false }, { bot: "c", from: h(1), to: null, costUsd: null, thread: null, failed: false }]);
  const day = [card(20, "a", h(2)), card(21, "a", h(2), { thread: 7 }), card(22, "b", h(2)), card(23, "c", h(2), { thread: null })];
  assert.equal(askedBy(20, run, day)?.task, 1);
  assert.equal(askedBy(21, run, day), undefined);
  assert.equal(askedBy(22, run, day)?.task, 4);
  assert.equal(askedBy(23, run, day)?.key, `cc-${h(1)}`);
});
test("each run of a chat is its own: a note or a Stop goes to that one", () => {
  const run = (id: number | null, from: number) => ({ bot: "b", run: id, from, to: null, costUsd: null, thread: 1, failed: false });
  assert.deepEqual(jobs([task(4, "b", h(1), null)], [run(7, h(2)), run(9, h(3)), run(null, h(4))]).map((j) => [j.task, j.run]), [[4, 4], [null, 7], [null, 9], [null, null]]);
});
test("a turn in a meeting isn't the Bot's chat", () => {
  const run = (id: number) => ({ bot: "b", run: id, from: h(1), to: null, costUsd: null, thread: null, failed: false });
  assert.deepEqual(jobs([], [run(-3), run(3)]).map((j) => j.title), ["In a meeting", "In its chat"]);
});
test("a card outlives its stopped task: the retry after it, and a task next to it, didn't ask", () => {
  const day = [card(20, "a", h(2))], old = task(1, "a", h(1), h(3), { status: "cancelled" });
  assert.equal(askedBy(20, jobs([old, task(9, "a", h(4), null)], []), day)?.task, 1);
  assert.equal(askedBy(20, jobs([task(9, "a", h(4), null)], []), day), undefined);
  assert.equal(askedBy(20, jobs([old, task(3, "a", h(1), null)], []), day), undefined, "two could have asked");
  assert.equal(askedBy(20, jobs([task(1, "a", h(1), null)], []), []), undefined, "the server didn't say when it asked yet");
});
test("a job a Bot gave itself has no asker; a chat run ends as done", () => {
  assert.equal(all.find((j) => j.task === 3)!.from, null);
  assert.equal(all.find((j) => j.key.startsWith("clead"))!.st, "done");
});
test("the live cards win over the day's", () => {
  const open = { id: 21, botId: "a", title: "Card 21", options: [], approval: true, thread: 1 }, fresh = { ...open, id: 30, handoff: true, approval: false };
  const m = merge([...cards, card(23, "c", h(11))], [open, fresh], h(12));
  assert.deepEqual(m.filter((c) => !c.answeredAt && !c.closedAt).map((c) => [c.id, c.at, c.kind]), [[21, h(11), "approval"], [30, h(12), "handoff"]]);
  assert.equal(m.find((c) => c.id === 23)!.closedAt, h(12)); // answered a moment ago: not open any more
});
test("the day starts at midnight, or at the hour of the first thing that happened", () => {
  assert.equal(dayStart(h(12), all, cards), h(8));
  assert.equal(dayStart(h(12), jobs([task(1, "a", h(-2), h(1))], []), []), h(0));
  assert.equal(dayStart(h(12), [], []), h(11));
  assert.equal(dayStart(h(0.1), [], []), h(0.1) - H);
});
test("the log says what started, ended, was asked and answered, in order", () => {
  const e = events(all, cards, h(8));
  assert.deepEqual(e.map((x) => x.t), e.map((x) => x.t).sort((a, b) => a - b));
  const text = e.map((x) => `${x.kind}: ${x.text}`);
  for (const want of ["start: started “Job 1”", "ask: asked you: Card 20", "answer: got your answer: Approve", "done: finished “Job 1”, 1h, $1.00", "fail: failed “Job 2”: No room", "stop: was stopped: “Job 5”", "stop: closed its question: Card 22", "done: answered in its chat, 6m, $0.25"])
    assert.ok(text.some((x) => x.startsWith(want)), `${want} in\n${text.join("\n")}`);
});
test("overlapping jobs of a Bot get rows of their own", () => {
  const list = jobs([task(1, "a", h(1), h(3)), task(2, "a", h(2), h(4)), task(3, "a", h(3), h(5))], []);
  assert.deepEqual(pack(list, h(9)).map((x) => x.row), [0, 1, 0]);
});

test("seats never overlap, from 1 to the most", () => {
  for (const wide of [true, false]) for (let n = 1; n <= 9; n++) {
    const s = seats(n, wide);
    assert.equal(s.length, n);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) assert.ok(Math.abs(s[i][0] - s[j][0]) >= 14 || Math.abs(s[i][1] - s[j][1]) >= 11, `${n} ${wide} ${s[i]} ${s[j]}`);
  }
});
test("over the seats the idle Bots yield first, the ones that need you last", () => {
  const bots = [bot("lead"), ...Array.from({ length: 14 }, (_, i) => bot(`x${i}`))];
  const now = at({ bots, jobs: [], cards: [] }, null, 0, (b) => (b.id === "x13" ? "wait" : b.id === "x12" ? "work" : ""));
  const p = placed(bots, now, true);
  assert.equal(p.rest.length, 6);
  assert.ok(p.pos.x13 && p.pos.x12 && p.pos.x0 && !p.pos.x11);
  const busy = placed(bots, at({ bots, jobs: [], cards: [] }, null, 0, () => "work"), false);
  assert.equal(Object.keys(busy.pos).length, 8 + 2); // still no more than the seats
});
test("one wire per pair and kind; the chip stays clear of Bots, You and other chips", () => {
  const bots = ["lead", "a", "b", "c", "d"].map((id) => bot(id));
  const list: Job[] = jobs([task(1, "a", h(1), null), task(2, "a", h(1), null, { thread: 7 }), task(3, "b", null, null, { after: 1 }), task(4, "d", h(1), null, { asker: "gone" })], []);
  const now = at({ bots, jobs: list, cards: [card(9, "c", h(1))] }, null, 0, () => "");
  for (const wide of [true, false]) {
    const { pos } = placed(bots, now, wide), w = wires(now, pos, list, wide);
    assert.deepEqual(w.map((x) => [x.kind, x.from, x.to, x.jobs.length]), [["run", "lead", "a", 2], ["next", "a", "b", 1], ["you", "c", "you", 0]]);
    assert.deepEqual(bez(w[0], 0), pos.lead);
    assert.deepEqual(bez(w[0], 1), pos.a);
  }
});

test("a wire to You from right above goes around the lead", () => {
  const w = wires({ running: [], queued: [], open: [card(9, "a", h(1))] } as never, { a: [50, 11], lead: HUB, you: YOU }, [], true)[0];
  for (let t = 0; t <= 1; t += 0.05) { const [x, y] = bez(w, t); assert.ok(Math.abs(x - HUB[0]) > 9 || Math.abs(y - HUB[1]) > 12, `${x} ${y}`); }
});

test("later goes last, in the order it was set aside", () => {
  assert.deepEqual(pile([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }], [3, 1]).map((c) => c.id), [2, 4, 3, 1]);
});
test("what a swipe does: right never answers a question, only an approval is denied", () => {
  const of = (r: number) => (["approval", "question", "handoff"] as const).map((k) => intent(r * 300, 300, k));
  assert.deepEqual(of(0.4), ["go", null, "go"]);
  assert.deepEqual(of(0.3), [null, null, null]);
  assert.deepEqual(of(-0.2), [null, null, null]);
  assert.deepEqual(of(-0.3), ["later", "later", "later"]);
  assert.deepEqual(of(-0.7), ["deny", "later", "later"]);
});

test("the active projects and none make the total, whatever a thread is in", () => {
  const active = [{ id: "a" }, { id: "b" }], of = ["a", "b", "a", null, "archived", "gone"];
  const n = (show: string) => of.filter((p) => inProject(show, p, active)).length;
  assert.deepEqual([n(""), n("a"), n("b"), n("none")], [6, 2, 1, 3]);
});
test("with one project on show a live Bot's state is what it does there", () => {
  const bots = [bot("a", { attention: "wait" }), bot("c")], none = at({ bots, jobs: [], cards: [] }, null, 0), ask = at({ bots, jobs: [], cards: [card(9, "c", h(1))] }, null, 0);
  assert.deepEqual([none.bots.a.st, ask.bots.c.st, ask.bots.a.st], ["", "wait", ""]);
});
