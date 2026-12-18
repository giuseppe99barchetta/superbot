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
