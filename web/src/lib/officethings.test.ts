import { test } from "node:test";
import assert from "node:assert/strict";
import { at, jobs } from "./bridge.ts";
import { hhmm } from "./format.ts";
import { absence, bars, days, due, eats, fitted, grown, growth, GROWTH, MEAL, milestones, morning, newDay, system, things, tightest, trophy, type Around } from "./officethings.ts";
import { byProject, type View } from "./office.ts";
import { past } from "./replay.ts";
import type { Bot, Health, Limits, Routine, Task } from "./types.ts";

const T = new Date(2026, 11, 23, 12, 0).getTime(), H = 3_600_000;
const bots = [["a", "Developer"], ["b", "Reviewer"]].map(([id, name]) => ({ id, name, harness: "claude", active: 0, pending: [] }) as unknown as Bot);
const task = (o: Partial<Task>) => ({ id: 1, bot: "a", asker: "z", status: "queued", createdAt: T - H, startedAt: null, finishedAt: null, after: null, priority: 0, harness: null, title: "Job", text: "SECRET", ...o }) as Task;
const view = (tasks: Task[] = [], o: Partial<View> = {}, paused = {}) => ({ d: { bots, tasks, now: at({ bots, jobs: jobs(tasks, []), cards: [] }, null, T - 24 * H, () => ""), doing: {}, harnesses: ["claude"], paused, t: T }, bots, st: {}, wires: [], night: null, ...o }) as View;
const health = (o: Partial<Health> = {}) => ({ checkedAt: T, level: "ok", disk: { free: 60e9, total: 100e9 }, mem: { available: 3e9, total: 8e9 }, backup: { lastAt: T - 8 * H }, telegram: { on: false, lastOkAt: null }, warnings: [], ...o }) as Health;
const routine = (o: Partial<Routine> = {}) => ({ id: "r", bot_id: "a", name: "Report", cron: "", instruction: "SECRET", enabled: true, last_run_at: null, next_run_at: T + 6 * H, created_at: 0, ...o }) as Routine;
const all = (v = view(), a: Partial<Around> = {}) => Object.fromEntries(things(v, { board: true, health: health(), limits: {}, plans: {}, ...a }).map((x) => [x.id, x]));
const window = (used: number, o = {}) => ({ used_percent: used, resets_at: T + H, ...o });

test("nothing known: each says so, and none raises its voice", () => {
  const x = all(view(), { board: false, health: null, limits: {}, plans: null });
  assert.deepEqual(Object.values(x).map((t) => t.label), ["Queue: unknown", "Usage: unknown", "System: unknown", "Routines: unknown", "Jobs by day: unknown", "Backup: unknown", "Finished: unknown", "Meeting: unknown"]);
  assert.ok(Object.values(x).every((t) => !t.alert && !t.rows.length && t.none)); assert.equal(Object.keys(x).length, 8);
});
test("your desk says your name and how many questions wait, never which; not looking back", () => {
  const x = (asks: number, v = view()) => all(v, { you: { name: "Ann", asks } })["#you"];
  assert.deepEqual([x(0), x(2)].map((d) => [d.label, d.alert, d.rows]), [["Ann", "", []], ["Ann: 2 to decide", "high", []]]); assert.equal(x(2, view([], { past: {} } as Partial<View>)), undefined);
});
test("the cats eat only while a real feeder's meal is just given", () => {
  assert.deepEqual([eats(null, T), eats({ at: null }, T), eats({ at: T }, T), eats({ at: T + 1000 }, T), eats({ at: T - MEAL + 1 }, T), eats({ at: T - MEAL }, T)], [false, false, true, true, true, false]);
  const x = (cats: Around["cats"], v = view()) => all(v, { cats })["#cats"];
  assert.deepEqual([x(undefined), x({ feeder: { at: T }, eat: true }, view([], { past: {} } as Partial<View>))], [undefined, undefined], "off, or looking back");
  assert.deepEqual([x({ feeder: null, eat: false }).label, x({ feeder: { at: null }, eat: false }).label, x({ feeder: { at: T - H }, eat: false }).label, x({ feeder: { at: T }, eat: true }).label], ["No feeder connected", "No meal yet", "Last meal: 11:00", "The cats are eating"]);
});
test("an update that isn't installed is a parcel, with what it brings; without one there is none", () => {
  const commits = Array.from({ length: 12 }, (_, i) => ({ sha: `${i}`, subject: `Change ${i}` })), fresh = { available: true, tip: "f", count: 12, commits, checked_at: T }, state = { phase: "idle" as const, commit: null }, x = (u: Around["update"], v = view()) => all(v, { update: u })["#update"];
  assert.deepEqual([x(undefined), x(null), x({ fresh: { ...fresh, available: false, count: 0 }, state }), x({ fresh, state }, view([], { past: {} } as Partial<View>))], [undefined, undefined, undefined, undefined]);
  const a = x({ fresh, state });
  assert.deepEqual([a.label, a.alert, a.rows.length, a.rows[0].more, a.rows[1].what, a.rows.at(-1)!.what], ["Update available: 12 changes", "", 12, "It waits for you to start it", "Change 0", "And 2 older"]);
  const b = x({ fresh, state: { phase: "preparing", commit: "f", armed: { commit: "e", count: 1, commits: commits.slice(3, 4) } } });
  assert.deepEqual([b.label, b.rows.map((r) => r.what)], ["Update ready: 1 change", ["Ready", "Change 3"]], "the armed one is what installs next");
  const done = { ...fresh, available: false, count: 0, commits: [], installed: "abcdef1".padEnd(40, "0") }, armed = { commit: "abcdef1", count: 1, commits: commits.slice(3, 4) };
  assert.equal(x({ fresh: done, state: { ...state, armed } }), undefined, "armed, then installed by the second answer: gone");
  assert.equal(x({ fresh: { ...done, available: true, count: 2, commits: commits.slice(0, 2) }, state: { ...state, armed } }).label, "Update available: 2 changes", "a newer one stays");
  assert.deepEqual(x({ fresh: null, state: { ...state, armed: { commit: "e" } } }).rows.map((r) => r.more), ["It installs as soon as no Bot is working", "It couldn't be read"]);
});
test("the queue: in the order it starts, with the reason, never the prompt", () => {
  const x = all(view([task({ id: 1, status: "running", startedAt: T - H, title: "Build" }), task({ id: 2, bot: "b", after: 1 }), task({ id: 3, title: null, waitsFor: null, waitsWhy: "memory" }), task({ id: 4, priority: 5 }), task({ id: 5, waitsFor: null, after: 1 })]))["#queue"];
  assert.equal(x.label, "Queue: 4 jobs");
  assert.deepEqual(x.rows.map((r) => [r.task, r.what, r.more]), [[4, "Job", "Developer, waiting for a free slot or folder"], [2, "Job", "Reviewer, after Build"], [3, "Task #3", "Developer, waiting for free memory"], [5, "Job", "Developer, waiting for a free slot or folder"]]);
  assert.equal(all()["#queue"].label, "Queue: empty");
  assert.match(all(view([task({})], {}, { claude: T + H }))["#queue"].rows[0].more, new RegExp(`out of usage until ${hhmm(T + H)}`));
  assert.ok(!JSON.stringify(x).includes("SECRET"));
});
test("usage: the window with the least left; one that began again since is not known", () => {
  const limits: Limits = { claude: { five_hour: window(38), week: window(20), seen_at: T }, codex: { week: window(10), seen_at: T } }, q = (l: Limits, p = {}) => all(view([], {}, p), { limits: l })["#quota"];
  assert.deepEqual([q(limits).label, q(limits).alert, q(limits).rows.length], ["Claude: 62% left", "", 3]);
  assert.deepEqual([q({ claude: { five_hour: window(80), seen_at: T } }).alert, q({ claude: { five_hour: window(95), seen_at: T } }).alert], ["high", "full"]);
  assert.equal(q({ claude: { five_hour: window(95, { resets_at: T - 1 }), seen_at: T - 2 * H } }).label, "Usage: unknown");
  assert.match(q({ claude: { five_hour: window(95, { resets_at: T - 1 }), seen_at: T } }).rows[0].more, /^—/);
  assert.equal(q({ claude: { week: window(40), seen_at: T - 2 * H } }).label, "Claude: 60% left, at 10:00", "an old reading says when");
  assert.deepEqual([q(limits, { codex: T + H }).label, q(limits, { codex: T + H }).alert], [`Codex: none until ${hhmm(T + H)}`, "full"]);
  assert.equal(tightest({}, { claude: T - 1 }, T), null);
});
test("the system and the backup speak up only for their own warnings", () => {
  const x = (o: Partial<Health>) => { const y = all(view(), { health: health(o) }); return [y["#system"].label, y["#system"].alert, y["#backup"].label, y["#backup"].alert]; };
  assert.deepEqual(x({}), ["Memory: 5.0 GB of 8.0 GB", "", "Backup: 04:00", ""]);
  assert.deepEqual(x({ warnings: ["mem_low", "backup_failed"] }), ["Memory low", "high", "Backup failed", "full"]);
  assert.deepEqual(x({ warnings: ["disk_low", "mem_low", "backup_old"], backup: { lastAt: new Date(2026, 11, 10, 4, 0).getTime() } }), ["Disk low +1", "full", "Last backup: Thu 10 Dec, 04:00", "high"]);
  assert.deepEqual(x({ warnings: ["share_down"], backup: { lastAt: null } }), ["SHARE_DIR down", "high", "No backup yet", ""]);
  assert.deepEqual(system(health()).rows.map((r) => r.more), ["3.0 GB free of 8.0 GB", "60.0 GB free of 100.0 GB"]);
});
test("the screen: each day in words, today first, and not looking back", () => {
  const l = [[4, 0], [0, 0], [100, 0], [0, 3], [7, 1], [11, 0], [0, 2]].map(([done, failed], i) => ({ from: days(T)[i], done, failed })), x = all(view(), { jobs: l })["#jobs"];
  assert.deepEqual([x.label, x.alert, x.rows.length], ["Today: 0 done, 2 failed", "", 7]);
  assert.deepEqual([0, 1, 2, 5].map((i) => [x.rows[i].what, x.rows[i].more]), [["Today", "0 done, 2 failed"], ["Yesterday", "11 done"], ["Monday 21 December", "7 done, 1 failed"], ["Friday 18 December", "0 done"]]);
  assert.deepEqual([x.rows[4].bar, x.rows[2].bar], [[100, 0], [7, 1]]);
  assert.equal(all(view([], { past: {} } as Partial<View>), { jobs: l })["#jobs"], undefined);
});
test("the screen's bars: as high as it is at most, and one alone is seen next to a hundred", () => {
  const b = (...l: [number, number][]) => bars(l.map(([done, failed], from) => ({ from, done, failed })));
  assert.deepEqual(b([100, 0], [1, 0], [0, 1], [1, 1], [0, 0], [99, 1], [1, 99], [0, 100]), [[13, 0], [1, 0], [0, 1], [1, 1], [0, 0], [12, 1], [1, 12], [0, 13]]);
  assert.deepEqual(b([0, 0]), [[0, 0]]);
});
test("a day begins at its own midnight, also where the clock changes", () => {
  const l = days(T); assert.equal(l.length, 7); assert.deepEqual([l[6], l[0]], [new Date(2026, 11, 23).getTime(), new Date(2026, 11, 17).getTime()]); assert.deepEqual(days(new Date(2026, 2, 2).getTime()).map((x) => new Date(x).getDate()), [24, 25, 26, 27, 28, 1, 2]);
  const was = process.env.TZ; process.env.TZ = "Europe/Rome"; try { const m = days(new Date(2026, 9, 27, 12).getTime()); assert.deepEqual(m.slice(1).map((x, i) => (x - m[i]) / H), [24, 24, 24, 24, 25, 24]); } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; }
});
test("the calendar: the next routine that is on, and one that failed today", () => {
  const n = (...l: Routine[]) => all(view(), { plans: { a: l, gone: [routine({ next_run_at: T + 1 })] } })["#next"];
  assert.equal(n(routine(), routine({ id: "s", name: "Off", enabled: false, next_run_at: T + H }), routine({ id: "t", name: "Later", next_run_at: T + 30 * H })).label, "Next: 18:00 Report", "not a paused one, nor a deleted Bot's");
  assert.equal(n().label, "Nothing planned"); assert.equal(n(routine({ next_run_at: null })).label, "Nothing planned");
  const bad = n(routine(), routine({ id: "t", name: "Sync", last_run: { at: T - H, status: "failed" } }));
  assert.deepEqual([bad.label, bad.alert, bad.rows.length], ["Failed: Sync", "high", 3]);
  assert.equal(n(routine({ last_run: { at: T - H, status: "skipped" } })).label, "Missed: Report"); assert.equal(n(routine({ last_run: { at: T - 25 * H, status: "failed" } })).alert, "", "a day later it is quiet again");
  assert.equal(due({ a: [routine({ next_run_at: 5 }), routine({ next_run_at: 3, enabled: false })] }), 5); assert.equal(due(null), Infinity);
  assert.ok(!JSON.stringify(bad).includes("SECRET"));
});
test("the table: who speaks, or when the last meeting was; never the question", () => {
  const bots = [{ id: "a", name: "Ann" }, { id: "b", name: "Ben" }], row = (o = {}) => ({ id: 7, question: "SECRET", bots, state: "done" as const, endedAt: T - H, ...o }), x = (meeting?: Around["meeting"], talk?: object) => { const v = view(); Object.assign(v.d, { talk }); return all(v, { meeting })["#meeting"]; };
  const talk = { id: 7, bots, speaking: "b", turn: 2, turns: 4, since: T }, now = x(row({ state: "running", endedAt: null }), talk);
  assert.deepEqual([now.label, now.rows.map((r) => `${r.what}: ${r.more}`)], ["Ben speaks, turn 2 of 4", ["Ann: In the meeting", "Ben: Speaking, turn 2 of 4"]]);
  assert.equal(x(row(), { ...talk, speaking: null, turn: 5 }).label, "Writing the minutes");
  assert.deepEqual([x(row()).label, x(row()).rows[0].what, x(row()).rows[0].more], ["Last meeting: 11:00", "Ann, Ben", "The minutes are ready, 11:00"]);
  assert.equal(x(row({ state: "stopped" })).rows[0].more, "Stopped, without minutes, 11:00");
  assert.equal(x(null).label, "No meeting yet"); assert.equal(x().label, "Meeting: unknown"); assert.ok(!JSON.stringify([now, x(row())]).includes("SECRET"));
});
test("finished jobs; looking back, only what is kept", () => {
  const v = view([task({ status: "done", finishedAt: T - H }), task({ id: 2, status: "failed", finishedAt: T - H }), task({ id: 3 })]);
  assert.equal(all(v)["#done"].label, "1 done in 24 hours"); assert.equal(all()["#done"].label, "None done in 24 hours");
  const past = all({ ...v, past: { name: "Yesterday", walk: false, moves: [] } });
  assert.deepEqual(Object.values(past).map((x) => x.label), ["Queue: 1 job", "1 done"]);
});

test("milestones: the last one with its day, how far the next is, and a trophy from the first", () => {
  const day = (m: number, d: number, y = 2026) => new Date(y, m, d, 9).getTime(), of = (count: number, ...marks: [number, number | null][]) => ({ count, marks: marks.map(([n, at]) => ({ n, at })) });
  const none = { jobs: of(37, [100, null], [500, null]), reviews: of(0, [10, null]) }, some = { jobs: of(863, [100, day(5, 2)], [500, day(11, 12)], [1000, null]), reviews: of(100, [50, day(1, 3, 2025)], [100, day(1, 4, 2025)]) };
  assert.deepEqual(milestones(none, T).map((x) => x.more), ["First at 100 jobs finished: 63 to go.", "First at 10 reviews approved: 10 to go."]);
  assert.deepEqual(milestones(some, T).map((x) => x.more), ["500 jobs finished on 12 December. Next at 1,000: 137 to go.", "100 reviews approved on 4 February 2025."]);
  assert.deepEqual([trophy(undefined, T), trophy(none, T), trophy(some, T), trophy({ ...none, jobs: some.jobs }, day(5, 1))], [false, false, true, false]); // looking back to before it, there was none
});

test("while you were away: what waits now, what failed and what was finished since you left, of who is on show", () => {
  const over = (id: number, ago: number, o: Partial<Task> = {}) => task({ id, status: "done", startedAt: T - ago - 60_000, finishedAt: T - ago, title: `Job ${id}`, ...o });
  const tasks = [over(1, 2 * H), over(2, H, { title: null }), over(3, 9 * H), over(4, H, { status: "failed", error: "SECRET" }), over(5, H, { status: "failed", dismissed: true }), over(6, H, { bot: "hidden" }), over(7, H, { status: "cancelled" }), task({ id: 8 })];
  const p = (l: Task[]) => past({ id: "away", name: "", from: T - 8 * H, to: T }, l, { runs: [], cards: [], activity: [] }), v = view(tasks);
  v.d.now.open.push({ id: 50, bot: "b", kind: "question", title: "Blue or red?", at: T - H, answer: null, thread: 1 });
  const a = absence(p(tasks), v)!;
  assert.deepEqual(a.groups.map((g) => [g.name, g.rows.map((r) => r.what)]), [["Needs you", ["Blue or red?"]], ["Failed", ["Job 4"]], ["Finished", ["Task #2", "Job 1"]]]);
  assert.ok(!JSON.stringify(a).includes("SECRET"));
  assert.equal(absence(p([over(3, 9 * H)]), view()), null, "nothing happened");
});

test("the people of each project: only those at work, by name", () => {
  const run = (id: number, bot: string, project: string | null) => task({ id, bot, project, status: "running", startedAt: T - H }), tasks = [run(1, "a", "Zeta"), run(2, "b", "Alpha"), run(3, "a", "Alpha"), run(4, "b", null), task({ id: 5, project: "Later" })];
  const v = view(tasks, { people: bots, st: { a: {}, b: {} } } as unknown as Partial<View>), all = byProject(v, (j) => { const name = tasks.find((k) => k.id === j.task)?.project; return name ? { id: name, name } : null; });
  assert.deepEqual(all.map((x) => [x.name, [...x.who].sort()]), [["Alpha", ["a", "b"]], ["Zeta", ["a"]]]);
  assert.deepEqual(byProject(v, (j) => ({ id: j.bot, name: "Same" })).map((x) => [x.id, x.name, [...x.who]]), [["a", "Same", ["a"]], ["b", "Same", ["b"]]], "two with the same name stay two");
});

test("this morning: what waits for you, what stands still and why, what was finished", () => {
  const over = (id: number, ago: number, o: Partial<Task> = {}) => task({ id, status: "done", title: `Job ${id}`, startedAt: T - ago - H, finishedAt: T - ago, ...o }), v = (code: string, note = "Which one?\nMORE") => ({ verdict: { code, note } });
  const tasks = [over(1, H), over(2, H, { bot: "gone" }), over(3, 9 * H),
    over(4, 2 * H, { status: "failed", error: "It timed out\nMORE" }), over(5, 3 * H, { status: "failed", dismissed: true }), over(6, 3 * H, { status: "failed" }), over(7, 2 * H, { status: "interrupted", error: null }), // 6 went again as 8
    over(8, H / 2, { continues: 6 }), over(9, H, { bot: "b", after: 1, ...v("blocked") }), over(10, 5 * H, { bot: "b", after: 3, ...v("changes") }), over(11, 4 * H, { continues: 3 }), // 11 are the fixes 10 asked for
    task({ id: 12, title: null }), task({ id: 13, after: 14 }), task({ id: 14, status: "running", startedAt: T - H }), task({ id: 15, waitsWhy: "memory" }), task({ id: 16, bot: "gone" })];
  const p = past({ id: "morning", name: "", from: T - 8 * H, to: T }, tasks, { runs: [{ bot: "b", run: 77, from: T - 2 * H, to: T - H - 1, costUsd: null, thread: null, failed: true }], cards: [], activity: [] }), w = view(tasks);
  w.d.now.open.push({ id: 50, bot: "b", kind: "question", title: "Blue or red?", at: T - H, answer: null, thread: 1 });
  const a = morning(p, w);
  assert.equal(a.from, T - 8 * H);
  assert.deepEqual(a.groups.map((g) => [g.name, g.rows.map((r) => [r.what, r.why].filter((x) => x !== undefined).join(": "))]), [["Needs you", ["Blue or red?"]],
    ["Stopped", ["Job 9: Asked for a decision: Which one?", "In its chat: Failed", "Job 4: Failed: It timed out", "Job 7: Failed", "Task #12: Not started: waiting for a free slot or folder", "Job: Not started: waiting for free memory"]],
    ["Finished", ["Job 8", "Job 1", "Job 11", "Job 10"]]]);
  assert.ok(!/SECRET|MORE/.test(JSON.stringify(a)));
  const again = (o: Partial<Task>) => morning(past(p.of, [tasks[3], over(20, H, { continues: 4, ...o })], { runs: [], cards: [], activity: [] }), view([])).groups.find((g) => g.name === "Stopped")?.rows.map((r) => r.task);
  assert.deepEqual([again({}), again({ status: "cancelled" }), again({ status: "failed" })], [undefined, [4], [20]], "it went on only if what goes on with it wasn't cancelled");
  assert.deepEqual(morning(past(p.of, [], { runs: [], cards: [], activity: [] }), view()).groups, [], "nothing at all");
});
test("a new day begins at 5: who works late is still in the old one", () => {
  const h = (d: number, h: number) => new Date(2026, 11, d, h).getTime();
  assert.deepEqual([newDay(undefined, T), newDay(h(22, 23), h(23, 1)), newDay(h(22, 23), h(23, 5)), newDay(h(23, 5), h(23, 23)), newDay(h(20, 9), T)], [true, false, true, false, true]);
});

test("the company grows with the jobs finished, and only from the day of each milestone", () => {
  const at = (l: (number | null)[], count: number) => ({ jobs: { count, marks: GROWTH.map(([n], i) => ({ n, at: l[i] ?? null })) }, reviews: { count: 0, marks: [] } });
  const now = at([T - 9e8, T - 5e8, T - 1000], 1075);
  assert.deepEqual([grown(undefined, T), grown(at([], 37), T), grown(now, T), grown(now, T - 2000), grown(at([1, 2, 3, 4, 5, 6], 10_001), T)], [0, 0, 1000, 500, 10_000]);
  const say = growth(now, T); assert.match(say[2].more, /^1,000 jobs finished, on /); assert.equal(say[3].more, "At 2,500 jobs finished: 1,425 to go");
});
test("the bell is only for an update that is installed for good", () => {
  const s = (phase: any, commit: string | null = "abcdef1") => fitted("abcdef1234", { phase, commit });
  assert.equal(s("done"), "abcdef1");
  for (const p of ["idle", "preparing", "failed", "up_to_date", "armed", "installing", "rolling_back", "rolled_back"]) assert.equal(s(p), null, p);
  assert.deepEqual([s("done", "1234567"), s("done", null), fitted("dev", { phase: "done", commit: "abcdef1" })], [null, null, null], "another server answers");
});
