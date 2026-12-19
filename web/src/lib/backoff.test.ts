import { test } from "node:test";
import assert from "node:assert/strict";
import { backoffMs } from "./backoff.ts";

test("reconnect pauses grow and stop at 30 s", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 99].map(backoffMs), [2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});
