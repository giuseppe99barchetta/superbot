import { test } from "node:test";
import assert from "node:assert/strict";
import { at, jobs, merge } from "./bridge.ts";
import { hhmm } from "./format.ts";
import { flow, threadOf } from "./officeflow.ts";
import type { Data } from "./office.ts";
import type { Bot, Day, Task } from "./types.ts";

const T = new Date(2026, 11, 23, 12, 0).getTime(), H = 3_600_000, M = 60_000;
const bots = [["lead", "SuperBot"], ["arch", "Architect"], ["dev", "Developer"], ["rev", "Reviewer"], ["des", "Designer"]].map(([id, name]) => ({ id, name, harness: "claude", active: 0, pending: [], primary: id === "lead" }) as unknown as Bot);
const task = (id: number, bot: string, o: Partial<Task> = {}) => ({ id, bot, asker: "lead", thread: 1, status: "queued", createdAt: T - 2 * H, startedAt: null, finishedAt: null, after: null, priority: 0, harness: null, kind: null, title: `Job ${id}`, text: "SECRET", error: null, verdict: null, ...o }) as Task;
const run = (id: number, bot: string, o: Partial<Task> = {}) => task(id, bot, { status: "running", startedAt: T - 20 * M, ...o });
const over = (id: number, bot: string, ago: number, o: Partial<Task> = {}) => task(id, bot, { status: "done", startedAt: T - (ago + 10) * M, finishedAt: T - ago * M, ...o });
const data = (tasks: Task[], o: { ask?: [bot: string, thread: number | null, ago?: number]; day?: Day["runs"]; paused?: Record<string, number>; chat?: string } = {}): Data => ({
  bots, tasks, doing: {}, harnesses: ["claude"], paused: o.paused ?? {}, t: T,
  now: at({ bots, jobs: jobs(tasks, o.chat ? [{ bot: o.chat, run: 9, from: T - M, to: null, costUsd: null, thread: 1, failed: false }] : o.day ?? []), cards: merge(o.ask ? [{ id: 5, bot: o.ask[0], kind: "question", title: "Which one?", at: T - (o.ask[2] ?? 0) * M, answer: null, thread: o.ask[1] }] : [], o.ask ? [{ id: 5, botId: o.ask[0], title: "Which one?", options: [], thread: o.ask[1] } as never] : [], T) }, null, T - 24 * H, () => ""),
});
const ids = (l: { task: number | null }[]) => l.map((s) => s.task);

test("who has it, who comes next, what was done; other requests stay out, and so do the prompts", () => {
  const f = flow(1, data([over(1, "arch", 60), run(2, "dev", { after: 1 }), task(3, "rev", { after: 2, waitsFor: 2 }), task(4, "des", { after: 3, waitsFor: 3 }), run(8, "arch", { thread: 2 })]))!;
  assert.equal(f.said, "Developer has it, then Reviewer"); assert.equal(f.tone, "");
  assert.deepEqual([ids(f.now), ids(f.next), ids(f.done)], [[2], [3, 4], [1]]);
  assert.deepEqual([f.now[0].more, f.next[0].more, f.done[0].more], ["Thinking, started 20m ago", "after Job 2", `10m, ended ${hhmm(T - 60 * M)}`]);
  assert.deepEqual([...f.team], ["dev", "rev", "des"]); assert.ok(!JSON.stringify(f).includes("SECRET"));
  assert.equal(flow(7, data([run(2, "dev")])), null, "a request with nothing to show");
});
test("next is the order they start in: nobody comes before what it waits for", () => {
  const f = flow(1, data([task(3, "rev", { after: 9, waitsFor: 9, priority: 5 }), task(4, "des", { waitsFor: null }), task(9, "dev", { waitsFor: null, waitsWhy: "memory" })]))!;
  assert.deepEqual(ids(f.next), [4, 9, 3]);
  assert.equal(f.said, "Designer is next, waiting for a free slot or folder");
});
test("where it stands still: at you first, then at what the next one waits for", () => {
  assert.deepEqual([flow(1, data([run(2, "dev"), run(3, "rev")], { ask: ["rev", 1, 3] }))!].map((f) => [f.said, f.tone, f.now[0].more, [...f.team][0]]), [["Reviewer waits for you", "you", "Needs you, 3m", "rev"]], "since it asked, not since it works; and it comes first");
  const alone = flow(1, data([over(1, "arch", 9)], { ask: ["arch", 1] }))!;
  assert.deepEqual([alone.now[0].what, alone.now[0].task, [...alone.team]], ["Which one?", null, ["arch"]], "the job is over, the question isn't");
  assert.equal(flow(1, data([run(2, "dev")], { ask: ["dev", 2] }))!.tone, "", "a question of another request");
  assert.equal(flow(1, data([task(2, "dev", { waitsFor: null })], { paused: { claude: T + H } }))!.said, `Developer is next, out of usage until ${hhmm(T + H)}`);
});
test("nothing open: it says so, with what failed or was sent back and never went on", () => {
  const said = (...t: Task[]) => { const f = flow(1, data(t))!; return [f.said, f.tone]; };
  assert.deepEqual(said(over(1, "dev", 30), over(2, "rev", 10)), [`Nothing is open. The last job ended ${hhmm(T - 10 * M)}`, ""]);
  assert.deepEqual(said(over(1, "dev", 30, { status: "failed", error: "Timed out\nSECRET" }), over(2, "rev", 30, { status: "cancelled", startedAt: null, after: 1 })), [`Nothing is open. Developer failed at ${hhmm(T - 30 * M)}`, "fail"]);
  assert.equal(said(over(1, "dev", 50, { status: "failed" }), over(2, "dev", 10))[1], "", "it went again, and well");
  const v = (code: string) => ({ verdict: { code, note: "SECRET" } });
  assert.deepEqual(said(over(1, "dev", 50), over(2, "rev", 10, v("changes"))), ["Nothing is open. Reviewer asked for changes", "fail"]);
  assert.deepEqual(said(over(2, "rev", 10, v("blocked"))), ["Nothing is open. Reviewer asked for a decision", "fail"]);
  assert.equal(said(over(1, "rev", 50, v("changes")), over(2, "dev", 30), over(3, "rev", 10, v("approved")))[1], "", "fixed and approved");
  assert.equal(said(over(1, "rev", 50, v("changes")), over(2, "dev", 30), over(3, "arch", 10, v("approved")))[1], "", "by somebody else too");
  assert.deepEqual(said(over(1, "dev", 30, { status: "cancelled" })), [`Nothing is open. The last job was cancelled at ${hhmm(T - 30 * M)}`, ""]);
  const f = flow(1, data([over(1, "dev", 30, { status: "failed", error: "Timed out\nSECRET" })]))!; assert.equal(f.done[0].more, `failed at ${hhmm(T - 30 * M)}: Timed out`); assert.ok(!JSON.stringify(f).includes("SECRET"));
});
test("many at once are counted; the chat's run has no number; the last five done, the others only counted", () => {
  const f = flow(1, data([run(2, "dev"), run(3, "rev"), run(4, "des"), run(5, "dev"), ...Array.from({ length: 7 }, (_, i) => over(20 + i, "arch", 10 + i))], { chat: "lead" }))!;
  assert.equal(f.said, "Developer, Reviewer and 2 more have it"); assert.deepEqual(ids(f.now), [2, 3, 4, 5, null]);
  assert.deepEqual([f.done.length, f.done[0].task, f.earlier], [5, 20, 2]);
});
test("only an answer in the chat: it stays when it is over, and says if it failed", () => {
  const chat = (failed: boolean) => { const f = flow(1, data([], { day: [{ bot: "lead", run: 9, from: T - 5 * M, to: T - M, costUsd: null, thread: 1, failed }] }))!; return [f.said, f.tone, ids(f.done)]; };
  assert.deepEqual(chat(false), [`Nothing is open. The last job ended ${hhmm(T - M)}`, "", [null]]); assert.deepEqual(chat(true), [`Nothing is open. SuperBot failed at ${hhmm(T - M)}`, "fail", [null]]);
});
test("the card's name", () => { assert.deepEqual([threadOf("#r12"), threadOf("#queue"), threadOf("r12"), threadOf(null)], [12, null, null, null]); });
