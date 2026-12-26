import { test, mock } from "node:test";
import assert from "node:assert/strict";

// The page's input events, before api.ts listens to them.
const page = new EventTarget();
Object.assign(globalThis, { addEventListener: page.addEventListener.bind(page) });
mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
const sent: Record<string, string>[] = [];
globalThis.fetch = (async (_: string, init?: RequestInit) => {
  sent.push(init!.headers as Record<string, string>);
  return new Response("{}");
}) as typeof fetch;
const api = await import("./api.ts");

test("every request says how long ago the user's last input was: polls never look like input", async () => {
  await api.getState();
  assert.equal(sent.at(-1)!["x-superbot-idle"], "0", "the page was just loaded");
  mock.timers.tick(301_000);
  await api.getLimits();
  assert.equal(sent.at(-1)!["x-superbot-idle"], "301", "a poll without input in between");
  page.dispatchEvent(new Event("keydown"));
  mock.timers.tick(2_000);
  await api.markRead("b");
  assert.equal(sent.at(-1)!["x-superbot-idle"], "2");
  assert.equal(sent.at(-1)!["x-requested-with"], "SuperBot");
  page.dispatchEvent(new Event("pointerdown"));
  await api.login("pw", false).catch(() => {});
  assert.equal(sent.at(-1)!["x-superbot-idle"], "0");
});

test("no answer is said in plain words, not the browser's; an Esc stays an abort", async () => {
  const was = globalThis.fetch, says = (e: unknown) => { globalThis.fetch = (async () => { throw e; }) as typeof fetch; };
  try {
    for (const e of [new DOMException("signal timed out", "TimeoutError"), new TypeError("Failed to fetch")]) {
      says(e);
      await assert.rejects(api.getStats(7), (x: Error & { status?: number }) => x.message === "The server didn't answer" && x.name === e.name && x.status === undefined);
      await assert.rejects(api.stopBot("b"), { message: "The server didn't answer" });
      await assert.rejects(api.getFile("/api/files", new AbortController().signal), { message: "The server didn't answer" });
    }
    says(new DOMException("aborted", "AbortError")); await assert.rejects(api.getStats(7), { name: "AbortError", message: "aborted" });
  } finally { globalThis.fetch = was; }
});

test("a login and a file stop waiting after 15 s; a file that began to come has no limit", async () => {
  const was = globalThis.fetch, asked: number[] = [], timeout = AbortSignal.timeout, silent = (async (_: string, i?: RequestInit) => new Promise((_ok, no) => i!.signal!.addEventListener("abort", () => no(i!.signal!.reason)))) as typeof fetch;
  AbortSignal.timeout = (ms) => { asked.push(ms); return AbortSignal.abort(new DOMException("signal timed out", "TimeoutError")); };
  mock.timers.reset(); mock.timers.enable({ apis: ["setTimeout"] });
  try {
    globalThis.fetch = (async (_: string, i?: RequestInit) => { i!.signal!.throwIfAborted(); return new Response("{}"); }) as typeof fetch;
    await assert.rejects(api.login("pw", false), { name: "TimeoutError" }); assert.deepEqual(asked, [15000]);
    globalThis.fetch = silent;
    const waits = api.getFile("/f", new AbortController().signal); mock.timers.tick(15000); await assert.rejects(waits, { message: "The server didn't answer" });
    let signal: AbortSignal | undefined; globalThis.fetch = (async (_: string, i?: RequestInit) => { signal = i!.signal!; return new Response("x"); }) as typeof fetch;
    await api.getFile("/f", new AbortController().signal); mock.timers.tick(60000); assert.equal(signal!.aborted, false);
  } finally { globalThis.fetch = was; AbortSignal.timeout = timeout; mock.timers.reset(); }
});
