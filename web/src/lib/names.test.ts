import { test } from "node:test";
import assert from "node:assert/strict";
import { nameFor, newName } from "./names.ts";

test("a new name is never one that is taken, even when the list is used up", () => {
  const taken: string[] = [];
  for (let i = 0; i < 200; i++) taken.push(newName(taken));
  assert.equal(new Set(taken.map((n) => n.toLowerCase())).size, 200);
  assert.ok(!taken.some((n) => /\d/.test(n)), "never a number");
  assert.ok(taken.every((n) => n.length <= 40), "the server takes 40 characters");
  assert.notEqual(newName(["ADA"], (() => { const r = [0.5, 0]; return () => r.shift()!; })()), "Ada", "in any case");
});
test("jokes are the minority", () => {
  const jokes = Array.from({ length: 400 }, (_, i) => newName([], () => i / 400)).filter((n) => n.includes(" ")).length;
  assert.equal(jokes, 100);
});
test("who has no name from the user always gets the same one, never a first name that is taken, and always one", () => {
  const taken: string[] = ["greta"]; for (let i = 0; i < 90; i++) taken.push(nameFor(`b${i}`, "development", taken));
  assert.equal(new Set(taken.map((n) => n.toLowerCase())).size, 91); assert.equal(new Set(taken.slice(0, 40).map((n) => n.toLowerCase().split(" ")[0])).size, 40);
  assert.equal(nameFor("dev#2", "development", []), nameFor("dev#2", "development", [])); assert.notEqual(nameFor("dev#2", "development", []), nameFor("dev#3", "development", []));
});
