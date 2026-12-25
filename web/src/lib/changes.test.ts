import test from "node:test"; import assert from "node:assert/strict";
import { at, changed, fixText, same, type LineComment } from "./changes.ts";
import type { Task } from "./types.ts";

test("comments become one text, by file and line", () => {
  const c = (path: string, line: number, text: string, o: Partial<LineComment> = {}): LineComment => ({ path, line, gone: false, code: "  let x = 1;", text, ...o });
  assert.equal(fixText([c("b.rs", 2, "why?"), c("a.rs", 30, " rename it "), c("a.rs", 4, "keep it", { gone: true, code: "" })]),
    "a.rs:4 (a line you removed)\n> (empty line)\nkeep it\n\na.rs:30\n> let x = 1;\nrename it\n\nb.rs:2\n> let x = 1;\nwhy?");
});
test("a removed line and the new one with its number are two lines", () => {
  const gone = { k: "-", old: 5, new: null, text: "a" } as const, now = { k: "+", old: null, new: 5, text: "b" } as const;
  const c: LineComment = { path: "a", ...at(gone), code: "a", text: "x" };
  assert.ok(same(c, "a", gone) && !same(c, "a", now) && !same(c, "b", gone));
});

const task = (id: number, dir: string, o: Partial<Task> = {}) => ({ id, dir, repo: null, continues: null, thread: 1, startedAt: id, finishedAt: null, ...o }) as Task;
test("the work of a request: one task for each folder made for it, the newest first", () => {
  const all = [
    task(9, "/w/1", { continues: 4 }), task(4, "/w/1", { continues: 1 }), task(1, "/w/1", { repo: "/code" }), // one chain, in the order of no one
    task(2, "/w/1"), task(3, "/w/1", { continues: 2 }), // its review, twice: told to work there, not its own
    task(5, "/w/5", { repo: "/code" }), task(6, "/w/6", { repo: "/code", startedAt: null }), task(7, "/w/7"), task(8, "/w/8", { repo: "/code", thread: 2 }),
    task(10, "/w/0", { continues: 0 }), // goes on with one that isn't in the list any more
    task(12, "/w/1", { continues: 9, startedAt: null }), // it waits: the one before is still the last that worked
  ];
  const ids = (of: (t: Task) => boolean) => changed(all, of).map((t) => t.id);
  assert.deepEqual(ids((t) => t.thread === 1), [9, 5]);
  assert.deepEqual(ids((t) => t.thread === 2), [8]);
  assert.deepEqual(ids((t) => t.dir === "/w/1"), [9], "a review leads to the work it looked at");
  assert.deepEqual(ids((t) => t.dir === "/w/7"), []);
});
