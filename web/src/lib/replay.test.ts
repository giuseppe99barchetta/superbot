import { test } from "node:test";
import assert from "node:assert/strict";
import { at, jobs } from "./bridge.ts";
import { passage } from "./office.ts";
import { beats, before, MOST, office, past, periods, type Period } from "./replay.ts";
import type { Bot, Day, Task } from "./types.ts";

const MIN = 60_000, T = +new Date(2026, 11, 23), of: Period = { id: "d1", name: "Yesterday", from: T, to: T + 1440 * MIN }, m = (n: number) => T + n * MIN;
const bot = (o: Partial<Bot>) => ({ name: "Developer", color: "#e8702e", shape: "bean", harness: "claude", active: 3, working: true, run: 99, pending: [{ id: 1 }], attention: "err", primary: false, hidden: false, ...o }) as Bot;
const bots = [bot({ id: "lead", name: "Lead", primary: true }), bot({ id: "dev" }), bot({ id: "rev", name: "Reviewer" })];
const task = (id: number, b: string, from: number, to: number | null, o: Partial<Task> = {}) => ({ id, bot: b, asker: "lead", status: to === null ? "running" : "done", createdAt: m(from), startedAt: m(from), finishedAt: to === null ? null : m(to), after: null, continues: null, origin: null, nested: false, kind: null, error: null, title: `Job ${id}`, text: "SECRET", thread: 1, ...o }) as Task;
const day = (o: Partial<Day> = {}): Day => ({ runs: [], cards: [], activity: [], ...o });
const st = (p: ReturnType<typeof past>, id: string, n: number) => office(p, bots, bots, m(n), false).st[id];

test("what can be looked at: the days start at midnight, the night in the evening before", () => {
  const now = +new Date(2026, 11, 25, 1, 30), l = periods(now, null), by = (id: string) => l.find((x) => x.id === id)!, h = (d: number, x: number) => +new Date(2026, 11, d, x);
  assert.deepEqual([by("today").from, by("today").to], [h(25, 0), now]);
  assert.deepEqual([by("night").from, by("night").to], [h(24, 22), now], "it isn't over yet");
  assert.deepEqual([by("d1").from, by("d1").to, by("d6").from, l.length], [h(24, 0), h(25, 0), h(19, 0), 8]);
  assert.equal(periods(+new Date(2026, 11, 25, 12), null).find((x) => x.id === "night")!.to, h(25, 8));
  assert.deepEqual([periods(now, now - MIN * 40)[0].from, periods(now, 1)[0].from], [now - MIN * 40, now - 6 * 1440 * MIN], "never more than the server gives");
});
test("a past moment has the words of then, not what the Bots do now", () => {
  const p = past(of, [task(1, "dev", 10, 60)], day({ activity: [[1, "thinking", m(10)], [1, "coding", m(20)], [1, "testing", m(40)], [1, "end", m(60)]] }));
  assert.deepEqual([5, 15, 30, 50, 60, 200].map((n) => st(p, "dev", n).st), ["idle", "thinking", "coding", "testing", "completed", "idle"]);
  assert.equal(st(p, "lead", 30).st, "idle"); assert.equal(st(p, "dev", 30).since, m(20)); assert.equal(office(p, bots, bots, m(5), false).d.tasks.length, 0, "not there yet");
});
test("a run whose words weren't kept is at work, never at something", () => {
  const p = past(of, [task(1, "dev", 10, 60)], day({ activity: undefined }));
  assert.equal(st(p, "dev", 30).st, "working"); assert.equal(st(past(of, [task(1, "dev", 10, 60)], day({ activity: [[1, "end", m(29)]] })), "dev", 30).st, "working");
  const chat = (b: string) => ({ bot: b, run: null, from: m(10), to: m(60), costUsd: null, thread: null, failed: false }), old = past(of, [], day({ runs: [chat("dev"), chat("rev")] }));
  assert.deepEqual(["dev", "rev"].map((b) => [st(old, b, 30).st, st(old, b, 30).since]), [["working", m(10)], ["working", m(10)]], "a chat run from before they had a number");
});
test("a dismissed failure isn't in the replay, the work is", () => {
  const p = past(of, [task(1, "dev", 10, 60, { status: "failed", dismissed: true }), task(2, "rev", 20, 60, { status: "failed" })], day());
  assert.deepEqual(p.log.map((e) => `${e.bot} ${e.kind}`).sort(), ["dev start", "rev fail", "rev start"]);
  assert.deepEqual([st(p, "dev", 30).st, st(p, "dev", 60).st, st(p, "rev", 60).st], ["working", "idle", "error"]);
  assert.deepEqual(office(p, bots, bots, m(80), false).d.now.ended.map((j) => j.task), [2]);
});
test("where you were needed, what failed, and night work", () => {
  const card = { id: 7, bot: "dev", kind: "approval" as const, title: "Drop it?", at: m(20), thread: 1, answer: "Yes", answeredAt: m(30) };
  const p = past(of, [task(1, "dev", 10, 60, { status: "failed", error: "Broke\nmore", night: 4 })], day({ cards: [card] }));
  assert.deepEqual([st(p, "dev", 25).st, st(p, "dev", 35).st, st(p, "dev", 70).st, st(p, "dev", 70).error, st(p, "dev", 121).st], ["waiting_user", "working", "error", "Broke", "idle"]);
  assert.deepEqual([office(p, bots, bots, m(25), false).night, office(p, bots, bots, m(70), false).night], [{ bot: "dev", title: "Job 1" }, null]);
  assert.ok(!p.log.some((e) => e.text.includes("Broke")), "the reason is in the card only");
  assert.ok(!JSON.stringify([past(of, [task(2, "dev", 1, 2, { title: null })], day()).log]).includes("SECRET"), "nor the prompt of a task with no title");
});
test("the counts are the Bridge's, at the same time", () => {
  const tasks = [task(1, "dev", 10, 60), task(2, "rev", 20, 90, { status: "failed" }), task(3, "dev", 70, null)], p = past(of, tasks, day()), v = office(p, bots, bots, m(80), false);
  const b = at({ bots, jobs: jobs(tasks, []), cards: [] }, m(80), T);
  assert.deepEqual([v.d.now.running.length, v.d.now.ended.length], [b.running.length, b.ended.length]); assert.deepEqual([b.running.length, b.ended.length], [2, 1]);
});
test("what happens gives the pace: empty hours take no time, questions and failures are never passed over", () => {
  assert.deepEqual(beats([], []), []);
  const e = (n: number, kind: "start" | "done" | "ask" | "fail") => ({ t: m(n), kind });
  assert.deepEqual(beats([e(10, "start"), e(10.5, "done"), e(600, "start")], []), [m(10.5), m(600)]);
  assert.deepEqual(beats([e(10, "ask"), e(10.1, "start"), e(10.2, "fail"), e(10.3, "start")], []), [m(10), m(10.2), m(10.3)]);
  const asks = Array.from({ length: 40 }, (_, i) => e(i * 30 + 7, "ask")), busy = beats(asks, Array.from({ length: 8000 }, (_, i) => T + i * 10_000));
  assert.ok(busy.length <= MOST && busy.length > MOST / 2, `${busy.length}`); assert.ok(asks.every((a) => busy.includes(a.t))); assert.ok(busy.every((t, i) => !i || t > busy[i - 1]));
  assert.equal(beats(Array.from({ length: 300 }, (_, i) => e(i, "ask")), []).length, 300);
});
test("work that passes on between two beats is shown, once, and only going forward", () => {
  const p = past(of, [task(1, "dev", 10, 60), task(2, "rev", 61, 90, { after: 1, createdAt: m(10) })], day()), ways = (n: number, walk: boolean) => { const v = office(p, bots, bots, m(n), walk); return v.past!.moves.map((x) => passage(x, v.d.tasks)).filter(Boolean); };
  assert.deepEqual(p.beats, [m(10), m(61), m(90)]); assert.equal(before(p, m(61)), m(10)); assert.equal(before(p, m(10)), T);
  assert.deepEqual([ways(10, true), ways(61, true), ways(90, true), ways(61, false)], [[["lead", "dev"]], [["dev", "rev"]], [["rev", "lead"]], []]);
  assert.deepEqual(office(p, bots, bots, m(30), false).wires, [{ from: "lead", to: "dev", next: false }, { from: "dev", to: "rev", next: true }]);
  assert.equal(st(p, "dev", 61).st, "completed", "done since the beat before, even if a minute has gone"); assert.equal(office(p, bots, bots.slice(0, 2), m(61), false).bots.length, 2);
});
test("looking back, two jobs of one Bot are two people, and each keeps its own from one moment to the next", () => {
  const p = past(of, [task(1, "dev", 10, 60), task(2, "dev", 20, 90), task(3, "dev", 30, 95)], day()), who = (v: ReturnType<typeof office>) => v.people.filter((x) => (x.of ?? x.id) === "dev").map((x) => `${x.id} ${v.st[x.id].job?.task ?? "-"}`);
  const a = office(p, bots, bots, m(40), true), b = office(p, bots, bots, m(70), true, a.crew), c = office(p, bots, bots, m(92), true, b.crew);
  assert.deepEqual([who(a), who(b), who(c)], [["dev 1", "dev#2 2", "dev#3 3"], ["dev -", "dev#2 2", "dev#3 3"], ["dev -", "dev#3 3"]]); assert.deepEqual(who(office(p, bots, bots, m(120), true, c.crew)), ["dev -"], "done, and gone");
});
