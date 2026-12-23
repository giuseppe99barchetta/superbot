import test from "node:test";
import assert from "node:assert/strict";
import { nameError, oneLine, shape, tell } from "./secrets.ts";

test("a secret's name is put in shape as it is typed, and checked like the server does", () => {
  assert.equal(shape("tmdb-api key2"), "TMDB_API_KEY2");
  assert.equal(shape("straße").length, 6, "same length: the caret stays");
  for (const good of ["AB", "TMDB_KEY", "PATHS", "HOME_2", "A".repeat(64)]) assert.equal(nameError(good), "", good);
  for (const bad of ["", "A", "1A", "_A", "tmdb", "É1", "A".repeat(65), "AB\n"]) assert.match(nameError(bad), /capitals/, bad);
  for (const bad of ["PATH", "HOME", "LD_PRELOAD", "BOT_TOKEN"]) assert.match(nameError(bad), /reserved/, bad);
});

test("only one line, spaces around it aside", () => {
  assert.ok(oneLine("  abc\n"));
  for (const t of ["a\nb", "a\r\nb", "-----BEGIN\nx\n"]) assert.ok(!oneLine(t));
});

test("the Bot is told on a line of its own, at the end of the draft", () => {
  assert.equal(tell("", "A_KEY"), "Secret saved: A_KEY (use it with botctl secret run)");
  assert.equal(tell("Hi", "A_KEY"), "Hi\nSecret saved: A_KEY (use it with botctl secret run)");
  assert.equal(tell("Hi\n", "A_KEY"), tell("Hi", "A_KEY"));
});
