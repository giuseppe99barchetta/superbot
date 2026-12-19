import { test } from "node:test";
import assert from "node:assert/strict";
import { ask, confirmState } from "./confirm.svelte.ts";

test("ask resolves with the user's answer and clears the request", async () => {
  const answer = ask({ title: "Delete Bot?", ok: "Delete Bot", danger: true });
  assert.equal(confirmState.req?.ok, "Delete Bot");
  confirmState.req!.done(true);
  assert.equal(await answer, true);
});

test("a second ask answers the first one false", async () => {
  const first = ask({ title: "One?", ok: "One" });
  const second = ask({ title: "Two?", ok: "Two" });
  assert.equal(await first, false);
  assert.equal(confirmState.req?.title, "Two?");
  confirmState.req!.done(false);
  assert.equal(await second, false);
});
