import { test } from "node:test";
import assert from "node:assert/strict";

const calls: string[] = [];
let reply: (m: string, p: string, body: unknown) => { status: number; body: unknown } = () => ({ status: 200, body: {} });
globalThis.fetch = (async (path: string, init?: RequestInit) => {
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push(`${init?.method ?? "GET"} ${path} ${body ? JSON.stringify(body) : ""}`.trim());
  const r = reply(init?.method ?? "GET", path, body);
  return { ok: r.status < 400, status: r.status, json: async () => r.body };
}) as typeof fetch;
const { slashWord, filterPrompts, preview, validName, prompts, promptsOf, loadPrompts, savePrompt, editPrompt, removePrompt } = await import("./prompts.svelte.ts");
const P = (id: number, name: string, text = "t"): any => ({ id, botId: "a", name, text, updatedAt: id });

test("slashWord: only a whole field of /word; // and spaces are not a command", () => {
  assert.equal(slashWord("/rev"), "rev");
  assert.equal(slashWord("/"), "");
  assert.equal(slashWord("/code-review_2"), "code-review_2");
  for (const no of ["//rev", "/rev now", "/rev\nmore", " /rev", "rev", "", "/a/b"]) assert.equal(slashWord(no), null, no);
});
test("filterPrompts: prefix first, then contains, case-insensitive, at most 8", () => {
  const l = [P(1, "draft-review"), P(2, "review"), P(3, "Reviewer-notes"), P(4, "other")];
  assert.deepEqual(filterPrompts(l, "rev").map((p) => p.name), ["review", "Reviewer-notes", "draft-review"]);
  assert.deepEqual(filterPrompts(l, "").length, 4);
  assert.deepEqual(filterPrompts(l, "zzz"), []);
  assert.equal(filterPrompts(Array.from({ length: 20 }, (_, i) => P(i, `p${i}`)), "p").length, 8);
});
test("preview and validName", () => {
  assert.equal(preview("\n  first line \nsecond"), "first line");
  assert.ok(validName("a-b_9") && !validName("a b") && !validName("") && !validName("x".repeat(41)) && !validName("é"));
});
test("CRUD keeps the list sorted; bad input never reaches the server; 404 on delete = gone", async () => {
  reply = (m, p) => (m === "GET" ? { status: 200, body: [P(2, "zeta"), P(1, "alpha")] } : { status: 200, body: {} });
  await loadPrompts("a");
  assert.deepEqual(promptsOf("a").map((p) => p.name), ["zeta", "alpha"]); // the server's order is kept on read
  calls.length = 0; await loadPrompts("a"); assert.equal(calls.length, 0, "read once per Bot");
  reply = () => ({ status: 201, body: P(3, "mid", "x") });
  await savePrompt("a", "mid", "x");
  assert.deepEqual(promptsOf("a").map((p) => p.name), ["alpha", "mid", "zeta"]);
  calls.length = 0;
  await assert.rejects(savePrompt("a", "bad name", "x"), /no spaces/);
  await assert.rejects(savePrompt("a", "ok", "   "), /1 to 20,000/);
  assert.equal(calls.length, 0);
  reply = () => ({ status: 409, body: { error: "That name is taken" } });
  await assert.rejects(savePrompt("a", "mid", "y"), /taken/);
  reply = () => ({ status: 200, body: P(3, "aaa", "x") });
  await editPrompt("a", 3, { name: "aaa" });
  assert.equal(promptsOf("a")[0].name, "aaa");
  reply = () => ({ status: 404, body: { error: "Not found" } });
  await removePrompt("a", 3);
  assert.ok(!promptsOf("a").some((p) => p.id === 3));
  reply = () => ({ status: 404, body: {} });
  await loadPrompts("b");
  assert.equal(prompts.b, "failed");
  assert.deepEqual(promptsOf("b"), []);
});
