import test from "node:test"; import assert from "node:assert/strict";
import { at, fixText, same, type LineComment } from "./changes.ts";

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
