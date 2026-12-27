import { test } from "node:test";
import assert from "node:assert/strict";
import { at, jobs } from "./bridge.ts";
import { botState } from "./store.svelte.ts";
import { bubble, called, chatRuns, craft, crew, deptOf, DESKS, drives, failures, HOME_AFTER, UP_AFTER, handOn, heard, HOLD, inFull, lasting, links, LONG, named, news, noteRun, passage, places, RESTS, seating, staff, STATES, turned, unnamed, urgent, wake, whose, word, type Body, type Data, type Status } from "./office.ts";
import { CUTS, sign, TONES, wears } from "./officeart.ts";
import { Chime } from "./officesound.ts";
import { build, route, type Seat, type Place } from "./officemap.ts";
import type { Bot, Day, Task } from "./types.ts";

(globalThis as any).document = { createElement: () => ({ getContext: () => ({ fillRect() {} }) }) }; // only the sizes of the drawings count here
const T = 1_800_000_000_000;
const bot = (o: Partial<Bot> = {}) => ({ id: "a", name: "A", color: "#e8702e", shape: "bean", harness: "claude", active: 0, working: false, pending: [], primary: false, hidden: false, ...o }) as Bot;
const task = (o: Partial<Task> = {}) => ({ id: 1, bot: "a", asker: "z", status: "running", createdAt: T - 60_000, startedAt: T - 50_000, finishedAt: null, after: null, continues: null, origin: null, nested: false, kind: null, error: null, title: "Job", text: "SECRET", thread: 1, ...o }) as Task;
const data = (bots: Bot[], tasks: Task[] = [], o: Partial<Data> & { runs?: Day["runs"] } = {}): Data =>
  ({ bots, tasks, now: at({ bots, jobs: jobs(tasks, o.runs ?? []), cards: [] }, null, T - 864e5, botState), doing: {}, harnesses: ["claude"], paused: {}, t: T, ...o });
const statusOf = (b: Bot, d: Data) => staff([b], d).st[b.id];
const st = (b: Bot, tasks: Task[] = [], o: Partial<Data> & { runs?: Day["runs"] } = {}) => statusOf(b, data([b], tasks, o));
const doing = (does: string, since = T - 5000) => ({ does, since, seen: since });
const done = (o: Partial<Task> = {}) => task({ status: "done", finishedAt: T - 5000, ...o });

const TEN = [["SuperBot", "#3b82f6", "gear"], ["SysAdmin", "#3b82f6", "square"], ["Home", "#4cc06a", "cloud"], ["Developer", "#8b5cf6", "gem"], ["Reviewer", "#e5484d", "onigiri"], ["Research", "#4fb5a5", "drop"], ["Business", "#e8702e", "bean"], ["Personal", "#e64a9c", "heart"], ["Architect", "#6d28d9", "jelly"], ["Designer", "#A855F7", "peanut"]].map(([name, color, shape], i) => bot({ id: name, name, color, shape, primary: !i }));

test("how long is told only after a quarter of an hour of the same work, never of a rest or an end", () => {
  const s = (st: Status["st"], since: number | null): Status => ({ st, since, job: null, others: [] });
  assert.equal(lasting(s("testing", T - LONG + 1), T), ""); assert.equal(lasting(s("testing", T - LONG), T), "15m");
  assert.equal(lasting(s("waiting_user", T - 48 * 60_000), T), "48m"); assert.equal(lasting(s("waiting_agent", T - 66 * 60_000), T), "1h 6m");
  for (const st of ["idle", "offline", "error", "completed"] as const) assert.equal(lasting(s(st, T - 2 * LONG), T), "", st);
  assert.equal(lasting(s("limited", null), T), "");
});

test("a job handed on: whose it was, how it ended and how to read it; with no title only its number", () => {
  assert.equal(handOn(403, "Build bulk import", false, "Developer"), 'Go on from task #403, "Build bulk import", done by Developer. Read its result first: botctl task 403');
  assert.equal(handOn(403, "Build bulk import", true, "Developer"), 'Go on from task #403, "Build bulk import", which failed for Developer. Read why first: botctl task 403');
  assert.equal(handOn(403, null, false, "Developer"), "Go on from task #403, done by Developer. Read its result first: botctl task 403");
});

test("a word of the server becomes a state; an unknown one is never coding", () => {
  assert.equal(word("browsing"), "reading"); assert.equal(word("something new"), "terminal"); assert.equal(word("toString"), "terminal");
  assert.equal(word("reading", "review"), "reviewing"); assert.equal(word("testing", "review"), "testing");
  assert.equal(word("thinking", "architecture"), "planning"); assert.equal(word("coding", "architecture"), "coding"); assert.equal(word("writing", "review"), "writing");
});
test("only a developer codes: the others do the work of their room, on code and on documents", () => {
  const says = (o: Partial<Bot>, does: string) => { const b = bot({ active: 1, ...o }), d = data([b], [task()], { doing: { 1: doing(does) } }), s = statusOf(b, d); assert.equal(bubble(s, d), inFull(s, d)); return bubble(s, d); };
  assert.deepEqual(["coding", "writing"].map((w) => says({ name: "Developer" }, w)), ["Coding", "Writing"]);
  for (const [o, want] of [[{ name: "SysAdmin" }, "Configuring"], [{ name: "Smart Home" }, "Automating"], [{ name: "Designer" }, "Designing"], [{ name: "Architect" }, "Designing"], [{ name: "Research" }, "Writing"], [{ name: "Assistant" }, "Writing"], [{ name: "Zork" }, "Writing"], [{ name: "Developer", primary: true }, "Writing"]] as [Partial<Bot>, string][])
    assert.deepEqual(["coding", "writing", "testing", "reading"].map((w) => says(o, w)), [want, want, "Testing", "Reading"], o.name);
  assert.equal(craft("reviewing", "server"), "reviewing");
});
test("a meeting: who speaks, who sits there, and who has work of its own meanwhile", () => {
  const talk = { id: 7, bots: [{ id: "a", name: "A" }, { id: "b", name: "B" }], speaking: "a" as string | null, turn: 1, turns: 4, since: T - 9000 }, turn = { bot: "a", run: -7, from: T - 4000, to: null, costUsd: null, thread: null, failed: false };
  const s = (b: Partial<Bot>, tasks: Task[] = [], t: Partial<typeof talk> = {}, runs: Day["runs"] = [turn]) => { const x = st(bot(b), tasks, { runs, talk: { ...talk, ...t } }); return [x.st, x.since, x.others.join()]; };
  assert.deepEqual(s({ active: 1 }), ["speaking", T - 4000, ""]); assert.deepEqual(s({}, [], {}, []), ["speaking", null, ""], "known before its run is read");
  assert.deepEqual(s({ active: 1 }, [], { speaking: "b" }), ["meeting", T - 9000, ""], "its turn just ended"); assert.equal(s({ active: 1 }, [], { speaking: null })[0], "meeting", "the minutes are nobody's turn");
  assert.equal(s({ id: "b" })[0], "meeting"); assert.equal(s({ id: "c" })[0], "idle", "not in it");
  assert.deepEqual(s({ id: "b", active: 1 }, [task({ bot: "b" })]), ["thinking", T - 50_000, ""], "it has work of its own: at its desk");
  const both = staff([bot({ active: 2 })], data([bot({ active: 2 })], [task()], { runs: [turn], talk })).st; assert.deepEqual([both.a.st, both["a#2"].st], ["thinking", "speaking"], "its work goes on at its desk, and one more of it speaks"); assert.deepEqual([s({ active: 1, attention: "wait" })[0], s({ active: 1, attention: "wait" })[2]], ["waiting_user", "speaking"]);
  assert.equal(st(bot({ active: 1 }), [], { runs: [turn] }).st, "thinking", "who is in it isn't read yet");
  assert.equal(noteRun(bot({ steers: true }), jobs([], [turn])[0], []), null, "no note goes into a turn");
  assert.deepEqual([turned({ st: "meeting" } as Status, { st: "speaking" } as Status), turned({ st: "idle" } as Status, { st: "meeting" } as Status)], [false, true], "on a wall the view goes there once, not at each turn");
});
test("the table: a meeting has it for itself, else it is for who waits for another Bot", () => {
  const spots = [0, 1, 2, 3, 4].map((x) => ({ room: "meeting", spot: true, x })) as unknown as Place[], ids = ["p", "q", "r", "s", "x"], team = ids.map((id) => bot({ id })), seat = Object.fromEntries(ids.map((id) => [id, { room: "open", id }])) as unknown as Record<string, Seat>;
  const all = (sts: string) => Object.fromEntries(ids.map((id, i) => [id, { st: ({ w: "waiting_agent", m: "meeting", s: "speaking" } as const)[sts[i] as "w"], since: T, job: null, others: [] }])) as Record<string, Status>;
  const at = (p: Record<string, Place>) => ids.map((id) => (p[id].room === "meeting" ? p[id].x : "-")).join("");
  const before = places(team, all("wwwww"), seat, spots, {}, T); assert.equal(at(before), "0123-", "four chairs");
  const now = places(team, all("mwwsm"), seat, spots, before, T); assert.equal(at(now), "2--34"); assert.equal(at(places(team, all("swwmm"), seat, spots, now, T)), "2--34", "the turn passes, nobody moves");
  assert.equal(at(places(team, all("wwwww"), seat, spots, now, T)), "2013-", "over: the chairs are free again, and who had one keeps it");
});
test("a person's name goes with what the Bot is, never in its place", () => {
  assert.equal(called({ name: "Developer", person: "Ada" }), "Ada · Developer"); assert.equal(called({ name: "Developer", person: null }), "Developer");
  assert.equal(deptOf(bot({ name: "Developer", person: "Sales Sandy" })), "development", "the room comes from the Bot's own name");
  assert.deepEqual(["Architect", "Developer", "Reviewer", "Designer"].map((name) => deptOf(bot({ name }))), ["creative", "development", "development", "creative"]);
});
test("each state at work has its sign", () => {
  const signs = Object.keys(STATES).filter((k) => k !== "idle").map(sign); assert.ok(signs.every(Boolean)); assert.equal(new Set(signs).size, signs.length);
});
test("the states, in their order", () => {
  assert.equal(st(bot()).st, "idle", "no data: idle, never an activity");
  const busy = bot({ name: "Developer", active: 1 }), run = { doing: { 1: doing("coding") } };
  assert.equal(st(busy, [task()], run).st, "coding");
  assert.equal(st(busy, [task()]).st, "thinking", "at work, nothing told yet");
  assert.equal(st(bot({ harness: "gone", active: 1 }), [task()], run).st, "offline");
  assert.equal(st(bot({ active: 1, attention: "wait" }), [task()], run).st, "waiting_user");
  assert.equal(st(busy, [task()], { ...run, paused: { claude: T + 1 } }).st, "coding", "work beats a limit");
  assert.deepEqual([st(bot(), [], { paused: { claude: T + 1 } }).st, st(bot(), [], { paused: { claude: T - 1 } }).st], ["limited", "idle"]);
  assert.equal(st(busy, [task(), task({ id: 2, asker: "a", bot: "b", createdAt: T - 1000 })], run).st, "delegating");
});
test("how the last job ended shows for a while", () => {
  assert.equal(st(bot(), [done()]).st, "completed"); assert.equal(st(bot(), [done({ finishedAt: T - 61_000 })]).st, "idle");
  const failed = st(bot(), [done({ status: "interrupted", error: "Restarted\nline two" })]);
  assert.deepEqual([failed.st, failed.error], ["error", "Restarted"]);
  assert.equal(st(bot(), [done({ status: "failed", finishedAt: T - 2 * 3_600_000 })]).st, "idle");
  assert.equal(st(bot({ attention: "err" })).st, "idle", "the app's mark stays until the next answer, the Office's doesn't"); assert.equal(st(bot(), [done({ status: "cancelled" })]).st, "idle");
});
const team = (b: Bot, tasks: Task[], o: Partial<Data> & { runs?: Day["runs"] } = {}, was?: Record<string, (string | null)[]>) => staff([b], data([b], tasks, o), was);
/** All the people a Bot can have, of every Bot: some are out until they are called, so here each is called. */
const everybody = (bots: Bot[], n: number) => bots.flatMap(({ id }) => { const l = bots.map((b) => ({ ...b, active: b.id === id ? n : 0 })); return staff(l, data(l, Array.from({ length: n }, (_, i) => task({ id: i + 1, bot: id, startedAt: T - 9000 + i })), { staff: n })).people.filter((x) => (x.of ?? x.id) === id); });
const told = ({ people, st }: ReturnType<typeof staff>) => people.map((x) => [x.id, st[x.id].job?.key ?? null, st[x.id].st, ...st[x.id].others].join(" "));
test("as many people as jobs, each with its own state; the Bot first, and always there", () => {
  const b = (o: Partial<Bot> = {}) => bot({ name: "Developer", active: 2, ...o }), two = [task({ startedAt: T - 9000 }), task({ id: 2, startedAt: T - 8000 })], doings = { 1: doing("testing"), 2: doing("coding", T - 1000) };
  assert.deepEqual(told(team(b(), two, { doing: doings })), ["a t1 testing", "a#2 t2 coding"]); assert.deepEqual(told(team(bot(), [])), ["a  idle"]);
  const [, x] = team(b({ person: "Ada" }), two).people; assert.deepEqual([called(x), named(x), x.of, deptOf(x)], [`${x.person} · Developer`, x.person, "a", "development"]); assert.ok(x.person && !/Ada|\d/.test(x.person), "a name of its own, never a number"); assert.deepEqual([x.look, x.shape === b().shape, x.color], [null, false, b().color]);
  assert.deepEqual(told(team(b({ working: true, run: 9 }), [two[0]], { runs: [{ bot: "a", run: 9, from: T - 7000, to: null, costUsd: null, thread: 1, failed: false }], doing: { 1: doing("testing"), 9: doing("reading") } })), ["a t1 testing", `a#2 ca-${T - 7000} reading`], "its chat is a job too");
  assert.deepEqual(told(team(b({ active: 3 }), two, { doing: doings })), ["a t1 testing working", "a#2 t2 coding"], "counted but not read yet: only at work, and no person made up");
  assert.deepEqual(told(team(b({ active: 1 }), two, { doing: { 2: doings[2] } })), ["a t2 coding"], "one just ended, before the list is read again"); assert.deepEqual(told(team(b({ active: 0 }), two)).length, 1, "both did");
  assert.deepEqual(told(team(b({ harness: "gone" }), two)), ["a t1 offline", "a#2 t2 offline"]); assert.equal(st(b({ active: 1 }), [], {}).others.length, 0, "the only one, not read yet, is the Bot itself");
});
test("a job stays with who has it, also when the Bot's own ends; the next one is of the first who is free", () => {
  const l = [1, 2, 3, 4].map((id) => jobs([task({ id, startedAt: T - 9000 + id })], [])[0]), go = (was: (string | null)[], ...ids: number[]) => crew([{ id: "a" }], { a: ids.map((i) => l[i - 1]) }, { a: was }).a;
  const all = go([], 3, 1, 2); assert.deepEqual(all, ["t1", "t2", "t3"]); assert.deepEqual(go(all, 1, 3), ["t1", null, "t3"]); assert.deepEqual(go(all, 2, 3), [null, "t2", "t3"]);
  assert.deepEqual(go(["t2", null, "t3"], 2, 3, 4), ["t2", "t4", "t3"]); assert.deepEqual(go(["t2", null, "t3"], 3), [null, null, "t3"]); assert.equal(go(all).findIndex(Boolean), -1);
  assert.deepEqual(go(["t2", null, "t3"], 2, 3), ["t2", null, "t3"], "asked again, the same");
});
test("with the full staff off: each of a Bot's people is who it is with it on, whoever else is there, live and after a reload", () => {
  const j = (id: number, o: Partial<Task> = {}) => task({ id, bot: "Developer", startedAt: T - 90_000 + id, ...o }), rev = (id: number) => j(id, { bot: "Reviewer" }), active = (tasks: Task[]) => TEN.map((b) => ({ ...b, active: tasks.filter((t) => t.bot === b.id && t.status === "running").length }));
  const see = (tasks: Task[], was?: Record<string, (string | null)[]>, bots = active(tasks), n = 0) => { const v = staff(bots, data(bots, tasks, { staff: n }), was); return { ...v, more: Object.fromEntries(v.people.filter((x) => x.of).map((x) => [x.id, [x.person, wears(x).join()].join()])) }; };
  const all = Object.fromEntries(everybody(TEN, 3).map((x) => [x.id, [x.person, wears(x).join()].join()])), two = see([j(1), j(2)]), four = see([j(1), j(2), rev(3), rev(4)]); assert.deepEqual(Object.keys(two.more), ["Developer#2"]);
  for (const v of [two, four]) for (const [id, x] of Object.entries(v.more)) assert.equal(x, all[id]);
  const left = [j(1, { status: "done", finishedAt: T - 5000 }), j(2)]; for (const was of [two.crew, undefined]) { const v = see(left, was); assert.deepEqual([v.st.Developer.st, v.st["Developer#2"].job?.key, v.more], ["completed", "t2", two.more], "the Bot's own ends: the other stays who it is, at its desk"); }
  const bad = see([j(1), j(2, { status: "failed", finishedAt: T - 5000, error: "No" })]); assert.equal(bad.st["Developer#2"].st, "error", "but who failed, while it is told");
  const mine = active([j(1), j(2)]).map((b) => (b.id === "Developer" ? { ...b, people: { 2: "Bobby" } } : b)); assert.equal(see([j(1), j(2)], undefined, mine).people.find((x) => x.of)!.person, "Bobby");
  const early = task({ status: "failed", startedAt: null, finishedAt: T - 5000, error: "No folder" }); assert.equal(st(bot(), [early]).st, "error", "a job that never began is told too");
});
test("one more person comes with a job, stays a while after it and goes; how it comes and goes is always the same", () => {
  const bots = Array.from({ length: 40 }, (_, i) => `b${i}`), ids = bots.map((id) => `${id}#2`), by = ids.filter(drives); assert.ok(by.length > 10 && by.length < 30, `some drive, some don't: ${by.length} of 40`); assert.deepEqual(ids.filter(drives), by);
  const car = by[0].slice(0, -2), foot = ids.find((x) => !drives(x))!.slice(0, -2);
  const see = (id: string, ago: number, o: Partial<Task> = {}, n = 0) => { const b = bot({ id, active: 1 }), l = [task({ bot: id, startedAt: T - 9e6 }), task({ id: 2, bot: id, startedAt: T - 8e6, status: "done", finishedAt: T - ago, ...o })], d = data([b], l, { staff: n }), v = staff([b], d); return { v, d, there: v.people.length > 1 }; };
  assert.deepEqual([see(car, UP_AFTER - 1).there, see(car, UP_AFTER + 1).there, see(foot, UP_AFTER + 1).there, see(foot, HOME_AFTER + 1).there], [true, false, true, false]);
  assert.equal(see(foot, UP_AFTER + 1, { status: "cancelled" }).there, true); assert.equal(see(car, UP_AFTER + 1, { status: "failed" }).v.st[`${car}#2`].st, "error", "who failed stays while it is told"); assert.equal(see(car, 3_600_001, { status: "failed" }).there, false);
  const map = build("wide"), at = (ago: number) => { const { v } = see(foot, ago), seat = seating(v.people, map.seats); return places(v.people, v.st, seat, map.spots, {}, T)[`${foot}#2`]; }; assert.ok(at(UP_AFTER - 1).desk); assert.equal(at(UP_AFTER + 1).room, "lounge", "done: it rests there, not at its desk");
  const many = Array.from({ length: DESKS }, (_, i) => bot({ id: `m${i}` })); assert.equal(staff(many, data(many, [task({ bot: "m0", startedAt: T - 9e6 }), task({ id: 2, bot: "m0", startedAt: T - 8e6, status: "done", finishedAt: T - 9000 })])).people.length, DESKS, "never in the place of a Bot");
});
test("two jobs begun in the same millisecond, or read in another order than they began: who did what stays so, and a failure is told", () => {
  const start = T - 9000, fail = { status: "failed" as const, finishedAt: T - 1000, error: "No" }, one = bot({ active: 1 }), ends = (n: number, ids = [9, 10]) => ids.map((id) => task({ id, startedAt: start, ...(id === n && fail) }));
  const see = (b: Bot, tasks: Task[], was?: ReturnType<typeof staff>, runs: Day["runs"] = []) => staff([b], { ...data([b], tasks), now: at({ bots: [b], jobs: jobs(tasks, runs), cards: [] }, null, T - 864e5, botState, true) }, was?.crew, was?.held);
  for (const ids of [[9, 10], [10, 9]]) {
    const both = see(bot({ active: 2 }), ends(0, ids)); assert.deepEqual(both.crew.a, ["t9", "t10"]);
    for (const was of [both, undefined]) {
      assert.deepEqual(told(see(one, ends(10, ids), was)), ["a t9 thinking", "a#2  error"], was ? "live" : "reloaded"); assert.deepEqual(told(see(one, ends(9, ids), was)), ["a  error", "a#2 t10 thinking"], was ? "live" : "reloaded");
      const gone = (n: number) => told(see(one, ends(n, ids).map((t) => (t.id === n ? { ...t, dismissed: true } : t)), was)); assert.deepEqual(gone(10), ["a t9 thinking"]); assert.deepEqual(gone(9), ["a  idle", "a#2 t10 thinking"]);
    }
  }
  const chat: Day["runs"] = [{ bot: "a", run: 77, from: start - 500, to: null, costUsd: null, thread: 2, failed: false }], first = see(one, ends(0, [9])), late = see(bot({ active: 2 }), ends(0, [9]), first, chat), over = see(one, ends(9, [9]), late, chat);
  assert.deepEqual(late.crew.a, ["t9", `ca-${start - 500}`], "a chat that began before is read after"); const gap = see(one, [], late, chat); // it has ended, and the list with its end isn't read yet
  for (const v of [over, see(one, ends(9, [9]), over, chat), see(one, ends(9, [9]), gap, chat)]) assert.deepEqual([v.st.a.st, v.st["a#2"].job?.run], ["error", 77], "who failed says so");
  const old = { ...late, held: { ...Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`t${i + 100}`, 1])), ...late.held } }, kept = see(one, ends(9, [9]), old, chat); assert.ok(Object.keys(kept.held).length < 600, "a page left open doesn't keep every job it ever saw"); assert.equal(kept.st.a.st, "error", "but the latest");
});
test("no more people than desks: who has one keeps it, and the Bot tells the jobs left over", () => {
  const bots = [bot({ id: "a", active: 3 }), bot({ id: "b", active: 2 })], work = { a: jobs([task(), task({ id: 2 }), task({ id: 3 })], []), b: jobs([task({ id: 4, bot: "b" }), task({ id: 5, bot: "b" })], []) };
  assert.deepEqual(crew(bots, work, {}, 3), { a: ["t1", "t2"], b: ["t4"] }); assert.deepEqual(crew(bots, work, { b: ["t4", "t5"] }, 3), { a: ["t1"], b: ["t4", "t5"] }); assert.deepEqual(crew(bots, work, {}, 1), { a: ["t1"], b: ["t4"] }, "a Bot is always there");
  const b = bot({ active: DESKS + 2 }), many = team(b, Array.from({ length: DESKS + 2 }, (_, i) => task({ id: i + 1, startedAt: T - 9000 + i }))); assert.deepEqual([many.people.length, many.st.a.others], [DESKS, ["thinking", "thinking"]]);
});
test("a question is of who waits with it; of the Bot itself when that run is over", () => {
  const b = bot({ name: "Developer", active: 2, attention: "wait" }), two = [task({ startedAt: T - 9000 }), task({ id: 2, startedAt: T - 8000, thread: 5 })], card = (id: number, thread: number, at = T - 500) => ({ id, bot: "a", kind: "approval", title: "Ok?", at, answer: null, thread }) as Day["cards"][0];
  const ask = (doing: Data["doing"], ...cards: Day["cards"]) => { const d = data([b], two, { doing }); return staff([b], { ...d, now: { ...d.now, open: cards } }); }, see = (v: ReturnType<typeof ask>) => [told(v), v.st.a.cards, v.st["a#2"].cards];
  assert.deepEqual(see(ask({ 1: doing("testing"), 2: doing("waiting_user") }, card(7, 5))), [["a t1 testing", "a#2 t2 waiting_user"], [], [7]]);
  assert.deepEqual(see(ask({ 1: doing("testing"), 2: doing("coding") }, card(7, 5))), [["a t1 waiting_user testing", "a#2 t2 coding"], [7], []], "nobody waits with it: the Bot has it, and still tells its work");
  assert.deepEqual(see(ask({ 1: doing("testing"), 2: doing("waiting_user") }, card(6, 5, T - 9000), card(7, 5))), [["a t1 waiting_user testing", "a#2 t2 waiting_user"], [6], [7]], "each question is somewhere, once");
});
test("who handed work over, and whom it waits for, is the person whose job asked", () => {
  const b = bot({ active: 2 }), c = bot({ id: "c", name: "Cat" }), two = [task({ startedAt: T - 9000 }), task({ id: 2, startedAt: T - 8000 })], sub = task({ id: 3, asker: "a", bot: "c", origin: 2, nested: true }), run = (o: Partial<Task>, doings: Data["doing"]) => { const tasks = [...two, { ...sub, ...o }], d = data([b, c], tasks, { doing: doings }), v = staff([b, c], d); return { v, tasks, d }; };
  assert.deepEqual(told(run({ createdAt: T - 100 }, {}).v).slice(0, 2), ["a t1 thinking", "a#2 t2 delegating"]);
  const { v, tasks, d } = run({}, { 1: doing("waiting_agent"), 2: doing("waiting_agent") }); assert.deepEqual([v.st.a.on, v.st["a#2"].on], [undefined, "c"]);
  assert.deepEqual(links(d.now, tasks, [b, c], whose(v)).filter((l) => l.to === "c"), [{ from: "a#2", to: "c", next: false }]);
  assert.deepEqual(passage({ id: 3, status: "running" }, tasks, whose(v)), ["a#2", "c"]); assert.deepEqual(passage({ id: 2, status: "running" }, tasks, whose(v)), ["z", "a#2"]);
  assert.deepEqual(passage({ id: 3, status: "done" }, [...two, { ...sub, status: "done", finishedAt: T }], whose(v)), ["c", "a#2"]);
});
test("who it waits for is named only when it is certain", () => {
  const a = bot({ active: 1 }), ben = bot({ id: "b", name: "Ben" }), cat = bot({ id: "c", name: "Cat" }), d = (...tasks: Task[]) => data([a, ben, cat], tasks, { doing: { 1: doing("waiting_agent") } });
  const ask = (id: number, to: string, o = {}) => task({ id, asker: "a", bot: to, ...o });
  const one = d(task(), ask(2, "b"));
  assert.equal(bubble(statusOf(a, one), one), "Waits for Ben");
  const two = d(task(), ask(2, "b"), ask(3, "c"));
  assert.equal(bubble(statusOf(a, two), two), "Waiting");
  assert.equal(statusOf(a, d(task(), ask(2, "b"), ask(3, "c", { nested: true, origin: 1 }))).on, "c");
});
test("a tool shorter than a blink stays readable, then goes", () => {
  const read = heard(undefined, { does: "reading", since: T }, T), back = heard(read, { does: "thinking", since: T + 50 }, T + 50), b = bot({ active: 1 });
  assert.equal(st(b, [task()], { doing: { 1: back }, t: T + 100 }).st, "reading"); assert.equal(st(b, [task()], { doing: { 1: back }, t: T + HOLD }).st, "thinking");
  assert.equal(heard(read, { does: "coding", since: T + 50 }, T + 50).was, undefined); assert.equal(heard(read, { does: "thinking", since: T + 2000 }, T + 2000).was, undefined);
  const d = data([b], [task()], { doing: { 1: back }, t: T + 100 });
  assert.equal(wake(d, { a: statusOf(b, d) }), HOLD - 100);
});
test("rooms and desks come from the name; nobody is left out, nobody moves for no reason", () => {
  assert.deepEqual([deptOf(bot({ name: "Zork" })), deptOf(bot({ name: "Domotica" })), deptOf(bot({ name: "Zork", primary: true }))], ["open", "homelab", "direction"]);
  const seats = (["development", "development", "open"] as const).map((room, i) => ({ room, x: i, y: 0, band: 0, via: i, desk: 1, top: 1 }) as Seat), sofa = [0, 1, 2, 3].map((x) => ({ room: "lounge", spot: true, x, y: 0, band: 0, via: x }) as Place);
  const team = ["Reviewer", "Engineer", "Developer", "Zork"].map((name) => bot({ id: name, name })), seat = seating(team, seats);
  assert.deepEqual([seat.Engineer, seat.Developer, seat.Reviewer, seat.Zork], [seats[0], seats[1], undefined, seats[2]], "who belongs to the open space keeps its desk");
  const idle = Object.fromEntries(team.map((b) => [b.id, { st: "idle", since: T - 1000 } as Status])), first = places(team, idle, seat, sofa, {}, T);
  assert.deepEqual([first.Reviewer, first.Engineer, first.Zork], [sofa[0], seats[0], seats[2]]);
  const later = places(team, { ...idle, Engineer: { ...idle.Engineer, since: T - 601_000 } }, seat, sofa, first, T);
  assert.deepEqual([later.Reviewer, later.Engineer], [sofa[0], sofa[1]]);
});
test("who asks you something goes in front of your desk: the three who have waited longest, and the next one when a place is free", () => {
  for (const kind of ["wide", "tall"] as const) for (const staffed of [false, true]) {
    const { seats, spots } = build(kind, staffed), front = spots.filter((s) => s.ask), team = ["a", "b", "c", "d"].map((id) => bot({ id, name: "Developer" })), seat = seating(team, seats), asked: Record<string, number> = { a: 1, b: 4, c: 3, d: 2 };
    const go = (asks: string[], was: Record<string, Place> = {}) => places(team, Object.fromEntries(team.map((b) => [b.id, { st: asks.includes(b.id) ? "waiting_user" : "thinking", since: T, job: null, others: [], cards: asks.includes(b.id) ? [9, asked[b.id]] : [] } as Status])), seat, spots, was, T);
    assert.equal(front.length, 3); const all = go(["a", "b", "c", "d"]); assert.deepEqual([all.b, new Set([all.a, all.c, all.d])], [seat.b, new Set(front)], "the newest waits at its own desk");
    const next = go(["b", "c", "d"], all); assert.deepEqual([next.a, next.b, next.c, next.d], [seat.a, all.a, all.c, all.d], "answered, it goes back; who was there doesn't move");
    assert.ok(Object.values(go([], next)).every((p) => !p.ask));
  }
});
test("10 Bots and 5 more people: everybody has a desk of their own, and a Bot never gives its up", () => {
  const names = ["SuperBot", "Architect", "Developer", "Reviewer", "Designer", "SysAdmin", "Home", "Research", "Business", "Personal"], bots = names.map((name, i) => bot({ id: name, name, primary: !i })), more = ["Developer", "Developer", "Reviewer", "Architect", "SuperBot"].map((of, i) => ({ ...bots.find((b) => b.id === of)!, id: `${of}#${i + 2}`, of, place: i + 2 }));
  for (const kind of ["wide", "tall"] as const) {
    const { seats } = build(kind), alone = seating(bots, seats), all = seating([...bots, ...more], seats, alone); assert.ok(seats.length >= DESKS); assert.equal(new Set(Object.values(all)).size, 15, kind);
    for (const b of bots) assert.equal(all[b.id], alone[b.id], b.id); assert.equal(all["Developer#2"].room, "development", "next to its own");
    const left = seating([...bots, ...more.slice(1)], seats, all); for (const x of more.slice(1)) assert.equal(left[x.id], all[x.id], "one goes, the others stay where they are");
  }
});
test("work passes on: asked, next in line, back for a fix, and the answer", () => {
  const spec = done({ id: 1, asker: "lead", bot: "arch" }), dev = task({ id: 2, asker: "lead", bot: "dev", after: 1 }), rev = task({ id: 3, asker: "lead", bot: "rev", after: 2, status: "queued" });
  assert.deepEqual(passage({ id: 1, status: "running" }, [task({ id: 1, asker: "lead", bot: "arch" })]), ["lead", "arch"]);
  assert.equal(passage({ id: 1, status: "done" }, [spec, dev]), null, "it goes on to the next one, not back");
  assert.deepEqual(passage({ id: 2, status: "running" }, [spec, dev, rev]), ["arch", "dev"]);
  assert.deepEqual(passage({ id: 3, status: "done" }, [done(rev)]), ["rev", "lead"]);
  const fix = task({ id: 4, asker: "lead", bot: "dev", continues: 2 });
  assert.deepEqual(passage({ id: 4, status: "running" }, [spec, dev, done({ id: 3, bot: "rev", after: 2 }), fix]), ["rev", "dev"]);
  assert.equal(passage({ id: 5, status: "done" }, [done({ id: 5, asker: "a" })]), null); assert.equal(passage({ id: 9, status: "running" }, []), null); assert.equal(passage({ id: 1, status: "failed" }, [spec]), null);
  const bots = ["lead", "dev", "rev"].map((id) => bot({ id })), all = [spec, dev, rev];
  assert.deepEqual(links(data(bots, all).now, all, bots), [{ from: "lead", to: "dev", next: false }, { from: "dev", to: "rev", next: true }]);
  assert.deepEqual(links(data(bots, all).now, all, bots.slice(1)), [{ from: "dev", to: "rev", next: true }], "not to or from a hidden Bot");
});
test("a note goes to a run at work; a Bot that can't read one while another job waits for it gets a message", () => {
  const run = (t: Partial<Task>) => { const d = data([bot({ active: 1 })], [task(t)]); return noteRun(bot(), d.now.bots.a.jobs[0], d.tasks); };
  assert.equal(run({}), 1); assert.equal(run({ nested: true }), null); assert.equal(run({ nested: true, steers: true }), 1);
  const chat = { ...data([bot({ active: 1 })], [task()]).now.bots.a.jobs[0], task: null, run: null };
  assert.equal(noteRun(bot({ run: 7 }), chat, []), 7); assert.equal(noteRun(bot({ run: 7 }), { ...chat, run: 5 }, []), 5, "one that stepped aside keeps its own"); assert.equal(noteRun(bot(), chat, []), null);
});
test("what failed stays told for the whole day: an answer in a chat too, only of who is on show", () => {
  const old = task({ status: "failed", finishedAt: T - 5 * 3_600_000 }), b = bot(), bots = [b, bot({ id: "h", hidden: true })];
  const d = data(bots, [old, task({ id: 2, status: "interrupted", finishedAt: T - 9000 }), task({ id: 3, status: "cancelled", finishedAt: T - 9000 }), done({ id: 4 }), task({ id: 5, bot: "h", status: "failed", finishedAt: T - 9000 }), task({ id: 6, status: "failed", finishedAt: T - 864e5 - 1 })],
    { runs: [{ bot: "a", from: T - 9000, to: T - 8000, failed: true, costUsd: null, thread: 1 }] as Day["runs"] });
  assert.deepEqual(failures(d.now, [b]).map((j) => j.task), [null, 2, 1]);
  assert.equal(st(b, [old]).st, "idle", "in the scene it rests after an hour");
});
test("Everyone: who needs you first, then failed, at work, limit, done, idle, offline; the same stay in their order", () => {
  const of = (st: Status["st"]) => ({ st }) as Status, was = { a: of("idle"), b: of("offline"), c: of("completed"), d: of("coding"), e: of("limited"), f: of("error"), g: of("waiting_agent"), h: of("waiting_user"), i: of("idle") };
  const bots = [..."abcdefghi", "new"].map((id) => bot({ id }));
  assert.equal(urgent(bots, was).map((b) => b.id).join(" "), "h f d g e c a i b new"); assert.equal(bots[0].id, "a", "the list itself stays as it was");
});
test("a wall goes to who starts, waits, stops or ends; not to each new word, nor to who goes to rest", () => {
  const go = (a: Status["st"] | undefined, b: Status["st"]) => turned(a && ({ st: a } as Status), { st: b } as Status);
  for (const [a, b] of [["idle", "thinking"], [undefined, "coding"], ["offline", "coding"], ["coding", "waiting_user"], ["waiting_user", "coding"], ["coding", "waiting_agent"], ["testing", "error"], ["testing", "completed"], ["coding", "limited"]] as const) assert.equal(go(a, b), true, `${a} > ${b}`);
  for (const [a, b] of [["reading", "coding"], ["thinking", "delegating"], ["completed", "idle"], ["coding", "idle"], ["idle", "offline"], [undefined, "idle"], ["waiting_user", "waiting_user"]] as const) assert.equal(go(a, b), false, `${a} > ${b}`);
});

test("a failed answer in a chat is told for an hour, and once: from the day, or from the Bot when the day hasn't it", () => {
  const b = (at: number) => bot({ attention: "err", failed: { run: 7, at } }), run = (o = {}) => ({ bot: "a", run: 7, from: T - 9000, to: T - 5000, costUsd: null, thread: 1, failed: true, ...o });
  const s = (at: number) => st(b(at), [], { runs: chatRuns([], [b(at)]) });
  assert.deepEqual([s(T - 5000).st, s(T - 5000).since, s(T - 3_600_001).st], ["error", T - 5000, "idle"]);
  assert.equal(chatRuns([run()], [b(T - 5000)]).length, 1); assert.equal(chatRuns([run({ run: 6 })], [b(T - 5000)]).length, 2); assert.equal(chatRuns([run({ failed: false })], [b(T - 5000)]).length, 2, "it ended, but couldn't answer");
  assert.equal(chatRuns([run()], [bot()]).length, 1);
});

test("what was dismissed is nowhere in the Office, and still on the Bridge", () => {
  const b = bot(), fail = (id: number, o: Partial<Task> = {}) => task({ id, status: "failed", finishedAt: T - 5000 * id, ...o }), tasks = [fail(1, { dismissed: true }), fail(2, { startedAt: T - 60_000 })], runs: Day["runs"] = [{ bot: "a", run: 9, from: T - 9000, to: T - 1000, costUsd: null, thread: 1, failed: true, dismissed: true }];
  const now = (l: Task[], office: boolean) => at({ bots: [b], jobs: jobs(l, runs), cards: [] }, null, T - 864e5, botState, office), s = (l: Task[]) => statusOf(b, { ...data([b], l), now: now(l, true) });
  assert.deepEqual(failures(now(tasks, true), [b]).map((j) => j.task), [2]); assert.deepEqual(now(tasks, false).ended.map((j) => j.key), ["ca-" + (T - 9000), "t1", "t2"]);
  assert.deepEqual([s(tasks).st, s(tasks).since], ["error", T - 10_000], "the one before is still there"); assert.equal(s([tasks[0]]).st, "idle");
  assert.equal(s([tasks[0], fail(3, { startedAt: T - 1000, finishedAt: T - 100 })]).st, "error", "a new failure shows");
  const mark = (t: number | null, l: Task[]) => at({ bots: [b], jobs: jobs(l, []), cards: [] }, t, 0).bots.a.st; // the Bridge with one project on show
  assert.deepEqual([mark(null, [tasks[0]]), mark(null, [tasks[1]]), mark(T, [tasks[0]])], ["", "err", "err"], "no mark now; back then it had failed");
  assert.equal(at({ bots: [b], jobs: jobs([done({ dismissed: true })], []), cards: [] }, null, 0, botState, true).ended.length, 1, "only a failure can be");
});

test("the full staff: each has a name and a look of its own; who has no job rests in here or is out, and nobody is made to work", () => {
  const d = data(TEN, [], { staff: 3 }), v = staff(TEN, d), more = v.people.filter((x) => x.of), all = everybody(TEN, 3), first = (n: string) => n.split(" ")[0]; assert.ok(Object.values(v.st).every((s) => s.st === "idle" && !s.job));
  assert.deepEqual(v.people.filter((x) => !x.of), TEN, "the first of each is the Bot, as it was"); assert.ok(more.length > 4 && more.every((x) => x.stays && !drives(x.id)), "who drives is out"); assert.ok(v.people.length <= RESTS);
  assert.equal(all.length, 30); assert.equal(new Set(all.filter((x) => x.of).map((x) => first(x.person!))).size, 20); assert.equal(new Set(all.map((x) => x.color.toLowerCase() + x.shape)).size, 30); assert.equal(new Set(all.map((x) => x.id)).size, 30, "no picture is kept under the same key");
  for (const x of more) assert.deepEqual([x.person, x.shape], (({ person, shape }) => [person, shape])(all.find((y) => y.id === x.id)!), "the same at rest and at work");
  assert.deepEqual(staff(TEN, d).people, v.people, "the same every time"); assert.deepEqual([named(more[0]), called(more[0])], [more[0].person, `${more[0].person} · SuperBot`]);
  const mine = staff(TEN, { ...d, bots: TEN.map((b) => (b.id === "Developer" ? { ...b, person: more[0].person, people: { 2: "Bobby" } } : b)) }).people; assert.notEqual(mine[1].person, more[0].person, "a name the user gave is nobody else's");
  assert.equal(staff([{ ...TEN[0], people: { 2: "Bobby" } }], d).people[1].person, "Bobby"); assert.equal(staff(TEN, { ...d, staff: 0 }).people.length, 10); assert.equal(staff(TEN, { ...d, staff: 1 }).people.length, 10); assert.deepEqual(everybody(TEN, 4).filter((x) => (x.place ?? 1) < 4).map((x) => [x.id, x.person, x.shape]), all.map((x) => [x.id, x.person, x.shape]), "a place more changes nobody");
  assert.equal(staff(TEN, { ...d, atWork: true }).people.length, 10, "without people nobody rests");
});
test("a look the user chose is the Bot's own; of its other people only who had it changes", () => {
  const auto = wears(TEN[3]), dev = (look: string | null, o: Partial<Bot> = {}) => TEN.map((b) => (b.id === "Developer" ? { ...b, ...o, look } : b)); assert.equal(auto[0], "gem"); assert.deepEqual(wears({ ...TEN[3], look: "bean.11" }), ["bean", 11]);
  for (const odd of [undefined, null, "", "gem", "gem.", "gem.99", "gem.-1", "gem.length", "wig.3", "constructor.3", "toString.0"]) assert.deepEqual(wears({ ...TEN[3], look: odd }), auto, `not known: ${odd}`);
  for (const [says] of Object.values(CUTS).map((c) => [`${c.says}, ${c.top}`])) assert.equal(Object.values(CUTS).filter((c) => `${c.says}, ${c.top}` === says).length, 1, says); assert.equal(new Set(TONES.map((t) => t[2])).size, TONES.length, "each has words of its own");
  const cut = (x: Body) => x.color.toLowerCase() + wears(x)[0], at = everybody;
  for (const n of [2, 3, 4]) { const was = at(TEN, n); for (const c of Object.keys(CUTS)) for (const t of [0, 11]) {
    const now = at(dev(`${c}.${t}`), n), other = now.filter((x, i) => x.of && cut(x) !== cut(was[i])); assert.equal(new Set(now.map(cut)).size, 10 * n, `${n} ${c}: nobody looks like another of the same colour`);
    assert.deepEqual(wears(now.find((x) => x.id === "Developer")!), [c, t]); assert.ok(other.length <= 1 && other.every((x) => x.of === "Developer" && wears(x)[0] === "gem"), `${n} ${c}: who had it takes the one it left`);
    assert.deepEqual(now.map((x) => x.person), was.map((x) => x.person), "the names stay");
  } }
  const same = TEN.map((b, i) => ({ ...b, color: "#3b82f6", look: i < 3 ? `${["heart", "waddle", "pebble"][i]}.1` : null })).slice(0, 4); assert.equal(new Set(at(same, 3).map(cut)).size, 12, "four Bots of one colour, 12 people, 12 haircuts");
});
test("the full staff: who has a job keeps it when another's ends, also after a reload; the last job is of who did it", () => {
  const b = bot({ active: 2 }), two = [task({ startedAt: T - 9000 }), task({ id: 2, startedAt: T - 8000 })], o = { staff: 3, doing: { 1: doing("testing"), 2: doing("coding") } }, v = team(b, two, o);
  assert.deepEqual(told(v), ["a t1 testing", "a#2 t2 writing"]); const after = [done({ startedAt: T - 9000 }), two[1]], one = bot({ active: 1 });
  for (const was of [v.crew, undefined]) assert.deepEqual(told(team(one, after, o, was)), ["a  completed", "a#2 t2 writing"], was ? "live" : "reloaded");
  assert.deepEqual(told(team(b, [...after, task({ id: 3, startedAt: T - 100 })], o, v.crew)), ["a t3 thinking", "a#2 t2 writing"], "the next job is of the first who is free");
  assert.deepEqual(told(team(bot(), [done({ startedAt: T - 9000 }), done({ id: 2, startedAt: T - 8000, status: "failed", error: "No" })], o)), ["a  completed", "a#2  error"]);
  assert.deepEqual(told(team(b, after, o, v.crew)), ["a  thinking", "a#2 t2 writing"], "one more is counted, not read yet");
  assert.deepEqual(told(team(bot({ active: 4 }), [1, 2, 3, 4].map((id) => task({ id, startedAt: T - 9000 + id })), { staff: 3 })).length, 4, "more jobs than places: one more person, while it lasts");
  assert.deepEqual(told(team(bot({ harness: "gone" }), [], o)), ["a  offline"]);
});
test("the full staff: a dismissed failure moves nobody's job, a folder leaves from who did the work, and the Bot sits at the table while another of it chats", () => {
  const M = 60_000, A = task({ status: "failed", startedAt: T - 30 * M, finishedAt: T - 10 * M }), B = task({ id: 2, status: "failed", startedAt: T - 29 * M, finishedAt: T - 1000 }), C = task({ id: 3, startedAt: T - 28 * M }), b = bot({ active: 1 });
  const see = (tasks: Task[]) => told(staff([b], { ...data([b], tasks, { staff: 3 }), now: at({ bots: [b], jobs: jobs(tasks, []), cards: [] }, null, T - 864e5, botState, true) }));
  assert.deepEqual(see([A, B, C]), ["a  error", "a#2  error", "a#3 t3 thinking"]); assert.deepEqual(see([{ ...A, dismissed: true }, B, C]), ["a  idle", "a#2  error", "a#3 t3 thinking"]);
  const over = [task({ startedAt: T - 9000 }), done({ id: 2, startedAt: T - 8000, finishedAt: T - 1000 })]; assert.deepEqual(passage({ id: 2, status: "done" }, over, whose(team(b, over, { staff: 3 }))), ["a#2", "z"]);
  const talk = { id: 5, bots: [{ id: "a", name: "A" }], speaking: "z", turn: 2, turns: 4, since: T - M }, runs = [{ bot: "a", run: 77, from: T - 5000, to: null, costUsd: null, thread: 1, failed: false }];
  assert.deepEqual(told(team(bot({ active: 1, working: true, run: 77 }), [], { staff: 3, runs, talk }, { a: [null, `ca-${T - 5000}`] })).map((x) => x.split(" ").at(-1)), ["meeting", "thinking"]);
});
test("the full staff has the usual rooms, with a desk for who works, places to rest for the others and a free way to them", () => {
  for (const kind of ["wide", "tall"] as const) {
    const map = build(kind, true), usual = build(kind), rest = map.spots.filter((p) => p.room === "lounge" || p.room === "open"), all = [...map.seats, ...map.spots]; assert.deepEqual([map.w, map.rooms.length], [usual.w, 9]); assert.ok(map.seats.length >= DESKS && rest.length >= RESTS, `${kind}: ${map.seats.length} desks, ${rest.length} places`);
    for (const s of map.seats) { const r = map.rooms.find((q) => q.id === s.room)!; assert.ok(s.desk >= r.X && s.desk + 44 <= r.X + r.W && s.top + 21 < map.aisles[r.band]); assert.ok(!map.spots.some((p) => !p.ask && p.band === s.band && Math.abs(p.x - s.desk - 22) < 36 && Math.abs(p.y - s.y) < 60 && p.room === s.room), `${kind}: nobody rests at a desk`); }
    for (const a of rest) { const r = map.rooms.find((q) => q.id === a.room)!; assert.ok(a.x - 16 >= r.X && a.x + 16 <= r.X + r.W && a.y < map.aisles[a.band]); if (a.room === "open") for (const b of rest) assert.ok(a === b || b.room !== "open" || Math.abs(a.x - b.x) >= 48 || Math.abs(a.y - b.y) >= 40, `${kind}: ${a.x} and ${b.x}`); }
    for (const a of all) for (const [x, y] of route(map, a, map.seats[0])) assert.ok(x >= 0 && x <= map.w && y > 0 && y < map.h);
    map.doors.forEach((l, i) => l.forEach((x) => { assert.ok(!map.seats.some((s) => s.band === i + 1 && s.desk < x + 12 && s.desk + 44 > x - 12), `${kind}: a door comes down on a desk`); assert.ok(!map.spots.some((p) => p.room === "open" && p.band === i + 1 && Math.abs(p.x - x) < 22), `${kind}: or on who rests`); }));
  }
});
test("the full staff: who rests is in the lounge or in the open space, never at a desk; who is called has one of its own, and leaves it when done", () => {
  for (const kind of ["wide", "tall"] as const) for (const n of [2, 3, 6]) {
    const map = build(kind, true), at = (tasks: Task[], was: { seat?: Record<string, Seat>; p?: Record<string, Place> } = {}) => { const bots = TEN.map((b) => ({ ...b, active: tasks.filter((t) => t.bot === b.id && t.status === "running").length })), v = staff(bots, data(bots, tasks, { staff: n })), seat = seating(v.people, map.seats, was.seat); return { ...v, seat, p: places(v.people, v.st, seat, map.spots, was.p ?? {}, T) }; };
    const all = at([]); assert.equal(new Set(Object.values(all.p)).size, all.people.length, `${kind} ${n}: a place each`); assert.ok(Object.values(all.p).every((p) => p.desk === undefined && (p.room === "lounge" || p.room === "open"))); assert.ok(["lounge", "open"].every((r) => Object.values(all.p).some((p) => p.room === r)));
    const jobs = [1, 2].map((id) => task({ id, bot: "SuperBot", startedAt: T - 9e6 + id })), busy = at(jobs, all), more = "SuperBot#2"; assert.ok(all.p[more].spot && busy.p[more] === busy.seat[more] && busy.p.SuperBot === busy.seat.SuperBot && busy.seat[more] !== busy.seat.SuperBot);
    for (const x of busy.people) { const p = busy.p[x.id]; assert.ok(p.desk === undefined || p === busy.seat[x.id], `${x.id}: at a desk only if it is its own`); assert.equal(!!busy.seat[x.id], !x.stays); if (x.id !== more && x.id !== "SuperBot") assert.equal(p, all.p[x.id], "nobody else moves"); }
    const done = (ago: number) => at([jobs[0], { ...jobs[1], status: "done", finishedAt: T - ago }], busy); assert.equal(done(UP_AFTER - 1).p[more], busy.seat[more]); const later = done(UP_AFTER + 1); assert.ok(later.p[more].spot && !later.seat[more], "its desk goes with it");
    const car = [1, 2].map((id) => task({ id, bot: "Developer", startedAt: T - 9e6 + id })); assert.ok(!all.p["Developer#2"] && at(car).p["Developer#2"].desk); const gone = at([car[0], { ...car[1], status: "done", finishedAt: T - UP_AFTER - 1 }]); assert.ok(!gone.p["Developer#2"], "who drives goes");
  }
  const d = data(TEN, [], { staff: 3, paused: { claude: T + 1 } }), { st: s } = staff(TEN, d); assert.deepEqual([s.SuperBot.st, s["SuperBot#2"].st], ["limited", "idle"], "a limit is told once for each Bot");
  const lots = Array.from({ length: 20 }, (_, i) => bot({ id: `m${i}` })); assert.equal(staff(lots, data(lots, [], { staff: 3 })).people.length, 20, "the Bots come first");
});
test("the full staff: who has a job gets a desk before who failed, whose failure the Bot then tells; and who is not in here comes by car", () => {
  const M = 60_000, bots = [...TEN, ...["Translator", "Support", "Tester", "Writer"].map((id) => bot({ id, name: id }))], job = (id: number, of: string, o: Partial<Task> = {}) => task({ id, bot: of, startedAt: T - 9 * M + id, ...o }), failed = (own: Partial<Task>) => [job(1, "SuperBot", own), job(2, "SuperBot", { status: "failed", finishedAt: T - 3 * M, error: "No" })];
  const see = (tasks: Task[]) => { const l = bots.map((b) => ({ ...b, active: tasks.filter((t) => t.bot === b.id && t.status === "running").length })), v = staff(l, data(l, tasks, { staff: 3 })); return { ...v, ids: v.people.filter((x) => x.of && !x.stays).map((x) => x.id) }; };
  const three = [3, 4, 5].map((id) => job(id, "Writer")), over = { status: "done" as const, finishedAt: T - 8 * M };
  for (const [own, says] of [[{}, (s: Status) => s.st === "thinking" && s.others[0] === "error"], [over, (s: Status) => s.st === "error" && s.error === "No"]] as const) {
    const v = see([...failed(own), ...three]), { seats, spots } = build("tall", true), seat = seating(v.people, seats), at = places(v.people, v.st, seat, spots, {}, T); assert.deepEqual(v.ids, ["Writer#2", "Writer#3"]); assert.ok(v.people.every((x) => !v.st[x.id].job || at[x.id] === seat[x.id]), "at 390 px too"); assert.ok(says(v.st.SuperBot), JSON.stringify(v.st.SuperBot)); }
  const room = see([...failed({}), ...three.slice(1)]); assert.deepEqual([room.ids, room.st["SuperBot#2"].st, room.st.SuperBot.others], [["SuperBot#2", "Writer#2"], "error", []], "with a desk left it tells it by itself");
  for (const end of [{ status: "failed" as const, error: "No" }, { status: "done" as const }]) for (const who of ["SuperBot", "Developer"]) { // one rests in here, one comes by car
    const two = [job(1, who), job(2, who, { ...end, finishedAt: T - M })], go = (tasks: Task[], was?: ReturnType<typeof staff>) => { const l = bots.map((b) => ({ ...b, active: tasks.filter((t) => t.bot === b.id && t.status === "running").length })), v = staff(l, data(l, tasks, { staff: 3 }), was?.crew, was?.held); return { ...v, desk: v.people.some((x) => x.id === `${who}#2` && !x.stays) }; };
    const first = go(two), taken = go([...two, ...three], first), free = go(two, taken), later = go(two, free); assert.deepEqual([first, taken, free, later].map((v) => v.desk), [true, false, false, false], `${who}, ${end.status}: it left, and a free desk doesn't bring it back`);
    if ("error" in end) for (const v of [taken, free, later]) assert.deepEqual(v.st[who].others, ["error"]); assert.equal(new Set([taken, free, later].map((v) => v.people.some((x) => x.id === `${who}#2`))).size, 1, "nor in or out of the lounge");
    assert.ok(go([two[0], two[1], job(9, who)], free).desk, "a new job does");
  }
  const inside = new Set(staff(TEN, data(TEN, [], { staff: 3 })).people.map((x) => x.id)), all = everybody(TEN, 3).filter((x) => x.of); assert.ok(all.some((x) => !inside.has(x.id) && !drives(x.id))); for (const x of all) assert.equal(!!x.car, !inside.has(x.id), x.id);
  const two = TEN.map((b) => ({ ...b, active: b.id === "SuperBot" || b.id === "Developer" ? 2 : 0 })), off = staff(two, data(two, [1, 2].flatMap((n) => [job(n, "SuperBot"), job(n + 2, "Developer")]))).people.filter((x) => x.of); assert.deepEqual(off.map((x) => [x.id, !!x.car]), [["SuperBot#2", false], ["Developer#2", true]], "with it off, by who it is");
});
test("a sound: a new question before a job that is done, and never for what was already there, failed, hidden or only in a chat", () => {
  const b = bot(), see = (tasks: Task[], cards: number[] = [], runs: Day["runs"] = [], bots = [b]) => ({ people: bots, bots, st: { a: { st: "idle", since: null, job: null, others: [], cards } as Status }, d: data([b], tasks, { runs }) });
  const first = news(see([done()], [7])); assert.equal(first.ring, null);
  const go = (...v: Parameters<typeof see>) => news(see(...v), first.marks).ring, late = { id: 2, finishedAt: T - 1000 };
  assert.equal(go([done()], [7]), null); assert.equal(go([done()], [7, 9]), "need"); assert.equal(go([done()], [9]), "need");
  assert.equal(go([done(), done(late)]), "done"); assert.equal(go([done(), done(late)], [9]), "need");
  assert.equal(go([done(), done({ ...late, status: "failed" })]), null);
  assert.equal(go([done(), done({ id: 2, finishedAt: T - 9000 })]), null, "older than the last one: a list read again");
  assert.equal(go([done(), done(late)], [], [], []), null, "nobody on show");
  assert.equal(go([done()], [], [{ bot: "a", run: 50, from: T - 4000, to: T - 1000, costUsd: null, thread: 1, failed: false }]), null, "an answer in a chat is no job");
  assert.equal(news(see([], []), first.marks).marks.ask, 7, "an answered question doesn't make the next one older");
});

test("a question that waits for its turn is not lost to a job that ends just then", (t) => {
  let now = 0; const heard: string[] = [], c = new Chime(() => true), play = c.play.bind(c);
  t.mock.method(performance, "now", () => now); t.mock.timers.enable({ apis: ["setTimeout"] }); c.play = (r) => { heard.push(r); play(r); };
  c.ring("done"); now = 200; c.ring("need"); now = 5001; c.ring("done"); assert.deepEqual(heard, ["done"]);
  t.mock.timers.tick(5000); assert.deepEqual(heard, ["done", "need"]); now = 10_002; c.ring("done"); assert.deepEqual(heard, ["done", "need", "done"]);
});
test("without people one more of a Bot goes with its job, and the Bot itself tells how it ended", () => {
  const b = bot({ active: 1 }), at2 = (o: Partial<Task>) => [task({ startedAt: T - 9000 }), task({ id: 2, startedAt: T - 8000, finishedAt: T - 1000, ...o })];
  for (const o of [{ status: "done" as const }, { status: "failed" as const, error: "No" }]) {
    const v = staff([bot({ active: 2 })], data([bot({ active: 2 })], [task({ startedAt: T - 9000 }), task({ id: 2, startedAt: T - 8000 })]));
    assert.equal(v.people.length, 2);
    const after = staff([b], data([b], at2(o), { atWork: true }), v.crew, v.held);
    assert.deepEqual([after.people.map((x) => x.id), after.st.a.last?.st], [["a"], o.status === "done" ? "done" : "fail"]);
  }
  const still = bot({ active: 1 }), failed = staff([still], data([still], at2({ status: "failed", error: "No" }), { atWork: true, doing: { 1: doing("testing") } }), { a: [`t1`, `t2`] });
  assert.deepEqual([failed.people.length, failed.st.a.st, failed.st.a.others], [1, "testing", ["error"]], "both, while the Bot goes on with its own");
  const again = [...at2({ status: "failed", error: "No" }), done({ id: 3, startedAt: T - 900, finishedAt: T - 100 })], reused = staff([still], data([still], again, { atWork: true, doing: { 1: doing("testing") } }), { a: [`t1`, `t3`] }, { t2: 2, t3: 2 });
  assert.deepEqual([reused.st.a.st, reused.st.a.others], ["testing", []], "a later success in the same place: the old failure isn't told again");
  const rest = bot(), ended = staff([rest], data([rest], [done({ startedAt: T - 9000 }), task({ id: 2, status: "failed", startedAt: T - 8000, finishedAt: T - 6000, error: "No" })], { atWork: true }));
  assert.deepEqual([ended.people.length, ended.st.a.st], [1, "error"], "a failure of one more is told on the Bot");
});
test("without people a view holds no person's name, not even for one more of a Bot", () => {
  const b = bot({ person: "Ada", people: { "2": "Bo" } }), d = data([b]), v = unnamed({ d, bots: [b], people: [b, { ...b, id: "a#2", of: "a", place: 2, person: "Bo" }] });
  assert.deepEqual([v.people.map(named), v.people.map(called), /Ada|Bo\b/.test(JSON.stringify(v))], [["A", "A"], ["A", "A"], false]);
  assert.equal(b.person, "Ada", "the Bot itself keeps it");
});
