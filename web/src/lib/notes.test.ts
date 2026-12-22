import test from "node:test";
import assert from "node:assert/strict";
import { noteState } from "./notes.ts";
import type { Note } from "./types.ts";

const n = (o: Partial<Note>): Note => ({ id: 1, run: 1, botId: "a", text: "x", mode: "live", state: "sent", next: null, at: 0, readAt: null, ...o });

test("a note says it was read only when the harness said so", () => {
  assert.equal(noteState(n({}), true), "Sent, not read yet");
  assert.equal(noteState(n({ state: "read" }), true), "Read, still working");
  assert.equal(noteState(n({ state: "read" }), false), "Read");
  assert.equal(noteState(n({ mode: "after" }), true), "Waits for this run to end");
  assert.equal(noteState(n({ mode: "after", next: 7 }), false), "Goes on in");
  assert.equal(noteState(n({ mode: "restart", state: "missed" }), false), "Didn't reach it");
});
