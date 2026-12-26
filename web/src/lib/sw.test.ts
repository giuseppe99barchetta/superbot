import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { canRegister, offerOn, open } from "./sw.ts";

// Runs the real public/sw.js against a fake worker scope.
const ORIGIN = "https://bots.example";
function boot(net: (u: string, signal?: AbortSignal) => Promise<Response>, wait: (f: () => void, ms: number) => unknown = () => 0) {
  const on: Record<string, (e: any) => void> = {};
  const store = new Map<string, Map<string, Response>>();
  const posted: unknown[] = [], opened: string[] = [], shown: [string, any][] = [];
  const caches = {
    open: async (n: string) => { const m = store.get(n) ?? store.set(n, new Map()).get(n)!; return { put: async (k: string, r: Response) => void m.set(k, r) }; },
    keys: async () => [...store.keys()],
    delete: async (n: string) => store.delete(n),
    match: async (k: string, o: { cacheName: string }) => store.get(o.cacheName)?.get(k)?.clone(),
  };
  const win = { url: ORIGIN + "/", visibilityState: "hidden", focus: async () => { if (self.refuse) throw new Error("not allowed"); }, postMessage: (m: unknown) => posted.push(m) };
  const self: any = {
    addEventListener: (t: string, f: (e: any) => void) => (on[t] = f), location: { origin: ORIGIN }, registration: { showNotification: async (t: string, o: any) => void shown.push([t, o]), getNotifications: async () => shown.map(([, o]) => o) }, navigator: { setAppBadge: async (n: number) => (self.badge = n) }, skipWaiting: () => (self.skipped = true),
    clients: { claim: async () => {}, matchAll: async () => (self.noWindow ? [] : [win]), openWindow: async (u: string) => void opened.push(u) },
  };
  const code = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8").replace("__BUILD__", "v1");
  vm.runInNewContext(code, { self, caches, fetch: (r: Request | string, o?: RequestInit) => net(typeof r === "string" ? r : r.url, o?.signal ?? undefined), Request: Req, Response, URL, URLSearchParams, Promise, Error, AbortController, clearTimeout() {}, setTimeout: wait });
  return { on, store, self, posted, opened, shown, win };
}
const req = (path: string, o: { mode?: string; method?: string } = {}) => ({ url: ORIGIN + path, method: o.method ?? "GET", mode: o.mode ?? "no-cors" });
const basic = (r: Response) => Object.defineProperty(r, "type", { value: "basic" }); // what a same-origin fetch gives
const ok = (b = "x") => Promise.resolve(basic(new Response(b)));
class Req extends Request { constructor(u: string, o?: RequestInit) { super(new URL(u, ORIGIN), o); } }
async function fetchEvent(w: ReturnType<typeof boot>, request: object) {
  let p: Promise<Response> | undefined;
  w.on.fetch({ request, respondWith: (x: Promise<Response>) => (p = x) });
  return p && (await p);
}

test("only the static shell and page loads are handled: /api, other origins, writes and unknown files are left alone", async () => {
  const w = boot(() => ok());
  for (const r of [req("/api/state"), req("/api/events"), req("/api/state", { mode: "navigate" }), req("/app.js", { method: "POST" }), req("/other.js"), req("/app.js?x=1"), { ...req("/app.js"), url: "https://evil.example/app.js" }])
    assert.equal(await fetchEvent(w, r), undefined, r.url);
  assert.equal(await (await fetchEvent(w, req("/", { mode: "navigate" })))!.text(), "x");
});

test("install keeps the shell only; an install that gets an error page fails (old worker stays)", async () => {
  const w = boot((u) => ok(u));
  let done: Promise<unknown> = Promise.resolve();
  w.on.install({ waitUntil: (p: Promise<unknown>) => (done = p) });
  await done;
  assert.deepEqual([...w.store.keys()], ["shell-v1"]);
  assert.ok([...w.store.get("shell-v1")!.keys()].every((k) => !k.startsWith("/api")) && w.store.get("shell-v1")!.has("/app.js"));
  assert.equal(w.self.skipped, undefined, "no skipWaiting on its own");
  const bad = boot(() => Promise.resolve(basic(new Response("no", { status: 500 }))));
  bad.on.install({ waitUntil: (p: Promise<unknown>) => (done = p) });
  await assert.rejects(done);
});

test("navigation: network first, the offline page when it fails; shell files fall back to the cache; /api never does", async () => {
  let down = false;
  const w = boot(() => (down ? Promise.reject(new Error("offline")) : ok("fresh")));
  await fetchEvent(w, req("/app.js")); // cached on the way
  assert.ok(w.store.get("shell-v1")!.has("/app.js"));
  await fetchEvent(w, req("/api/state")); // not handled, so nothing stored
  assert.deepEqual([...w.store.get("shell-v1")!.keys()], ["/app.js"]);
  down = true;
  assert.equal(await (await fetchEvent(w, req("/app.js")))!.text(), "fresh");
  const off = (await fetchEvent(w, req("/", { mode: "navigate" })))!;
  assert.match(await off.text(), /Can't reach SuperBot/);
  assert.equal(off.status, 503);
});

test("a proxy error (server restarting) or no answer in 10 s: the waiting page, and shell files from the cache", async () => {
  let status = 200;
  const w = boot(() => Promise.resolve(basic(new Response(status === 200 ? "fresh" : "", { status }))));
  await fetchEvent(w, req("/app.js"));
  for (status of [502, 503, 504]) {
    const page = (await fetchEvent(w, req("/", { mode: "navigate" })))!;
    assert.match(await page.text(), /Can't reach SuperBot[^]*Retry/, `${status}`);
    assert.equal(await (await fetchEvent(w, req("/app.js")))!.text(), "fresh", `app.js on ${status}`);
  }
  status = 500; // the server is there: its own error shows
  assert.equal((await fetchEvent(w, req("/", { mode: "navigate" })))!.status, 500);
  const waits: number[] = [];
  const mute = boot((_, s) => new Promise((_, no) => { if (s!.aborted) no(s!.reason); }), (f, ms) => { waits.push(ms); f(); });
  assert.match(await (await fetchEvent(mute, req("/", { mode: "navigate" })))!.text(), /Can't reach SuperBot/);
  assert.deepEqual(waits, [10_000]);
});

test("error responses are not kept", async () => {
  const w = boot(() => Promise.resolve(basic(new Response("nope", { status: 500 }))));
  await fetchEvent(w, req("/app.js"));
  assert.equal(w.store.get("shell-v1")?.size ?? 0, 0);
});

test("activate drops older versions; the page decides when to take over; 'clear' empties everything", async () => {
  const w = boot(() => ok());
  w.store.set("shell-old", new Map());
  w.store.set("shell-v1", new Map());
  let done: Promise<unknown> = Promise.resolve();
  w.on.activate({ waitUntil: (p: Promise<unknown>) => (done = p) });
  await done;
  assert.deepEqual([...w.store.keys()], ["shell-v1"]);
  const said: unknown[] = [], source = { postMessage: (m: unknown) => said.push(m) };
  w.on.message({ data: { type: "page", build: "v0" }, source });
  assert.equal(JSON.stringify(said), JSON.stringify([{ type: "update" }]), "the page is older: it offers the update");
  w.on.message({ data: { type: "page", build: "v1" }, source });
  assert.deepEqual([w.self.skipped, said.length], [undefined, 1], "the page is this version already: silence, and never a takeover under a page");
  w.on.message({ data: { type: "skip-waiting" } }); // pages from before this version
  assert.equal(w.self.skipped, true);
  w.on.message({ data: { type: "clear" }, waitUntil: (p: Promise<unknown>) => (done = p) });
  await done;
  assert.equal(w.store.size, 0);
});

test("notification click: focuses the open window and tells it what to open; else opens a new one", async () => {
  const w = boot(() => ok());
  let done: Promise<unknown> = Promise.resolve(), closed = 0;
  const click = (data: object) => w.on.notificationclick({ notification: { data, close: () => closed++ }, waitUntil: (p: Promise<unknown>) => (done = p) });
  click({ chat: "b 1" });
  await done;
  assert.equal(JSON.stringify(w.posted), JSON.stringify([{ type: "open", chat: "b 1" }]));
  w.self.noWindow = true;
  click({ chat: "b 1" });
  await done;
  assert.deepEqual(w.opened, ["/?chat=b+1"]);
  assert.equal(closed, 2);
  // A browser that refuses the focus: the page has its message all the same.
  w.self.noWindow = false;
  w.self.refuse = true;
  click({ chat: "b2" });
  await done;
  assert.equal(JSON.stringify(w.posted.at(-1)), JSON.stringify({ type: "open", chat: "b2" }));
});

test("registration only where it is safe", () => {
  const sw = { serviceWorker: {} };
  assert.equal(canRegister({ isSecureContext: true, navigator: sw }, true), true);
  assert.equal(canRegister({ isSecureContext: false, navigator: sw }, true), false); // plain http on a LAN name
  assert.equal(canRegister({ isSecureContext: true, navigator: sw }, false), false); // vite dev
  assert.equal(canRegister({ isSecureContext: true, navigator: {} }, true), false);
});

test("the update is offered once, in English, and Update only reloads: the page comes from the network", () => {
  const store: any = { updateWait: "", toasts: [], toast: (text: string, action: object) => store.toasts.push({ text, action }) };
  let reloads = 0;
  offerOn(store, () => reloads++); offerOn(store, () => reloads++);
  assert.deepEqual(store.toasts.map((t: any) => [t.text, t.action.label]), [["New version ready", "Update"]]);
  const { run, wait } = store.toasts[0].action;
  assert.equal(wait(), "");
  store.updateWait = "Update waits: sending to Mara"; assert.equal(wait(), "Update waits: sending to Mara", "asked again each time");
  run();
  assert.equal(reloads, 1);
});

test("?task= opens only a positive integer", async () => {
  (globalThis as any).document = { querySelectorAll: () => [] };
  const got: number[] = [];
  const store: any = { openTask: (n: number) => got.push(n) };
  for (const task of ["abc", "0", "-3", "1.5", "", "7", 9]) await open(store, { task });
  assert.deepEqual(got, [7, 9]);
});

test("push: generic title and tag per kind, data for the click, and always a notification", async () => {
  const w = boot(() => ok());
  let done: Promise<unknown> = Promise.resolve();
  const push = async (data: unknown) => { w.on.push({ data: { json: () => (typeof data === "function" ? (data as () => never)() : data) }, waitUntil: (p: Promise<unknown>) => (done = p) }); await done; return JSON.parse(JSON.stringify(w.shown.at(-1))) as [string, any]; };
  const [t1, o1] = await push({ k: "approval", chat: "b1" });
  assert.deepEqual([t1, o1.tag, o1.data, o1.body], ["Approval needed", "approval-b1", { chat: "b1" }, "Open SuperBot to read it."]);
  const [t2, o2] = await push({ k: "failed", task: 12 });
  assert.deepEqual([t2, o2.tag, o2.data], ["Something failed", "failed-12", { task: "12" }]);
  assert.deepEqual((await push({ k: "test" }))[0], "Test notification");
  assert.equal(w.self.badge, 1, "one chat waits: a task or a test is not a chat");
  await push({ k: "reply", chat: "b1" }); await push({ k: "reply", chat: "b2" });
  assert.equal(w.self.badge, 2);
  assert.equal(JSON.stringify(w.posted.at(-1)), JSON.stringify({ type: "badge" }), "a page in the background sets its own count after it");
  w.win.visibilityState = "visible"; w.self.badge = 5; w.posted.length = 0; // what the page counted
  await push({ k: "reply", chat: "b3" });
  assert.deepEqual([w.self.badge, w.posted.length], [5, 0], "a page in view has the exact number: the worker leaves it");
  for (const bad of [() => { throw new SyntaxError("x"); }, null, 5, "x", { k: "constructor", chat: "b1" }]) { // unreadable or foreign: still shown, opens nothing
    const [t, o] = await push(bad);
    assert.deepEqual([t, o.data, o.tag], ["SuperBot", {}, undefined], String(bad));
  }
  w.on.push({ data: null, waitUntil: (p: Promise<unknown>) => (done = p) }); // a push without a body
  await done;
  assert.equal(w.shown.at(-1)![0], "SuperBot");
  // the click it leads to is the existing one
  w.on.notificationclick({ notification: { data: o1.data, close() {} }, waitUntil: (p: Promise<unknown>) => (done = p) });
  await done;
  assert.deepEqual(JSON.parse(JSON.stringify(w.posted.at(-1))), { type: "open", chat: "b1" });
});

test("read: closes those chats' notifications, never while a push is being shown (Chrome forgets it)", async () => {
  const w = boot(() => ok()), closed: string[] = [], log: string[] = [], work: Promise<unknown>[] = [];
  const waitUntil = (p: Promise<unknown>) => void work.push(p), note = (tag: string, data: object) => ({ data, close: () => closed.push(tag) });
  let release = () => {};
  w.self.registration.showNotification = async () => { log.push("showing"); await new Promise<void>((r) => (release = r)); log.push("shown"); };
  w.self.registration.getNotifications = async () => { log.push("list"); return [note("reply-b1", { chat: "b1" }), note("reply-b2", { chat: "b2" }), note("approval-b1", { chat: "b1" }), note("failed-7", { task: "7" }), note("test", {})]; };
  w.self.noWindow = true;
  w.on.push({ data: { json: () => ({ k: "failed", task: 7 }) }, waitUntil });
  w.on.message({ data: { type: "read", chats: ["b1", "b3"] }, waitUntil });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(log, ["showing"]);
  release(); await Promise.all(work);
  assert.deepEqual(log, ["showing", "shown", "list", "list"]); // the push's own count, then the read
  assert.deepEqual(closed, ["reply-b1", "approval-b1"]);
});
