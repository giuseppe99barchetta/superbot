import { test } from "node:test";
import assert from "node:assert/strict";
import { newName } from "./names.ts";

test("a new name is never one that is taken, even when the list is used up", () => {
  const taken: string[] = [];
  for (let i = 0; i < 200; i++) taken.push(newName(taken));
  assert.equal(new Set(taken.map((n) => n.toLowerCase())).size, 200);
  assert.ok(taken.every((n) => n.length <= 40), "the server takes 40 characters");
  assert.notEqual(newName(["ADA"], (() => { const r = [0.5, 0]; return () => r.shift()!; })()), "Ada", "in any case");
});
test("jokes are the minority", () => {
  const jokes = Array.from({ length: 400 }, (_, i) => newName([], () => i / 400)).filter((n) => n.includes(" ")).length;
  assert.equal(jokes, 100);
});
