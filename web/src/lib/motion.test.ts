import { test } from "node:test";
import assert from "node:assert/strict";
import { calm, move } from "./motion.ts";

test("without a browser (or when calm) move() changes the state at once, exactly once", () => {
  assert.equal(calm(), true);
  let n = 0;
  move("view", () => n++);
  assert.equal(n, 1);
});
