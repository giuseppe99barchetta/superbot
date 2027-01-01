// The store's ordering rules, on the real store with a fake server: load, live updates during a read,
// message order, reconnect and retry, task lists.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import type { Bot, Message, Task } from "./types.ts";

// ---- A fake server: path -> JSON (or a promise of it), recorded calls ----
let routes: Record<string, unknown> = {};
const calls: string[] = [];
const bodies: any[] = []; // the JSON of every request with a body
globalThis.fetch = (async (path: string, init?: RequestInit) => {
  calls.push(`${init?.method ?? "GET"} ${path}`);
  if (typeof init?.body === "string") bodies.push(JSON.parse(init.body));
  path = path.replace(/since=\d+/, "since=").replace(/name=pasted-text-[\d-]+\.txt/, "name=pasted");
  if (!(path in routes)) return { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
  const body = await routes[path];
  if (body instanceof TypeError) throw body; // no answer at all: the request may or may not have arrived
  if (body instanceof Error) return { ok: false, status: (body as Error & { status?: number }).status ?? 500, json: async () => ({ error: body.message, project: (body as { project?: unknown }).project }) };
  return { ok: true, status: 200, json: async () => body };
}) as typeof fetch;

const saved = new Map<string, string>();
(globalThis as any).localStorage = { get length() { return saved.size; }, key: (i: number) => [...saved.keys()][i] ?? null, getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k) };
const refuse = (status: number, text = "nope") => Object.assign(new Error(text), { status });

// The live stream's silence timer (15 or 75 s) must not keep this test process alive.
const later = globalThis.setTimeout;
globalThis.setTimeout = ((f: () => void, ms?: number) => { const t = later(f, ms); return (ms ?? 0) >= 15_000 ? t.unref() : t; }) as typeof setTimeout;

class FakeES {
  static CLOSED = 2;
  static all: FakeES[] = [];
  readyState = 1;
  onopen?: () => void;
  onmessage?: (ev: { data: string }) => void;
  onerror?: () => void;
  constructor(_url: string) { FakeES.all.push(this); }
  send(e: object) { this.onmessage!({ data: JSON.stringify(e) }); }
  close() { this.readyState = FakeES.CLOSED; }
}
(globalThis as any).EventSource = FakeES;

const { Store, groupTasks, botState, urgency, replyTo } = await import("./store.svelte.ts");

test("message pins are scoped to a chat and toggle independently", () => {
  const s = new Store();
  s.togglePin("a", 12);
  s.togglePin("b", 13);
  s.togglePin("a", 14);
  s.togglePin("a", 12);
  assert.deepEqual(s.pins, [{ bot: "a", id: 14 }, { bot: "b", id: 13 }]);
});

test("robots stand for the Bots until people are asked for, and that is kept", () => {
  assert.equal(new Store().avatars, "robots");
  new Store().setAvatars("people");
  assert.equal(new Store().avatars, "people");
  new Store().setAvatars("robots");
  assert.equal(saved.has("avatars"), false);
});

test("who you see for each Bot is kept, and only people have a full staff", () => {
  const s = new Store();
  assert.equal(s.cast, "people");
  s.staff = 3;
  for (const c of ["robots", "none"] as const) {
    s.setCast(c);
    assert.deepEqual([new Store().cast, s.fullStaff], [c, 0]);
  }
  s.setCast("people");
  assert.deepEqual([saved.has("cast"), s.fullStaff], [false, 3]);
});

test("closing details before phone history is ready leaves the main pane visible", () => {
  const s = new Store();
  s.pane = "panel";
  s.panel = "details";
  s.closePanel();
  assert.equal(s.panel, null);
  assert.equal(s.pane, "main");
});

const bot = (id: string, more: Partial<Bot> = {}): Bot => ({
  id, name: id, color: "#3b82f6", shape: "waddle", harness: "claude", model: null, effort: null, primary: false, hidden: false,
  unread: false, preview: "", working: false, active: 0, pending: [], ...more,
});
const msg = (id: number, botId = "p", more: Partial<Message> = {}): Message => ({
  id, botId, role: "bot", text: `m${id}`, question: null, error: false, fromBot: null, replyTo: null, thread: id, at: id, ...more,
});
const state = (bots: Bot[]) => ({ me: { name: "Ann" }, harnesses: ["claude"], defaultHarness: "claude", bots, paused: {} });
const tick = () => new Promise((r) => setImmediate(r));
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => (resolve = r)); return { promise, resolve }; }

function fresh() {
  routes = { "/api/state": state([bot("p", { primary: true }), bot("b")]), "/api/bots/p/messages": [msg(1)], "/api/bots/b/messages": [msg(5, "b")], "/api/session": { password: true, ok: true } };
  calls.length = 0;
  saved.clear();
  FakeES.all = [];
  return new Store();
}

test("attachment upload holds its Bot's draft until finished, even after switching Bots", async () => {
  const s = fresh();
  await s.load();
  s.setDraft("p", "Read this");
  s.setDraft("b", "Another conversation");
  const pending = deferred<unknown>();
  routes["/api/bots/p/attachments?name=notes.txt"] = pending.promise;
  const upload = s.attachFiles("p", [new File(["notes"], "notes.txt")]);
  assert.equal(s.uploading.p, true);
  assert.equal(await s.send("p"), false);
  await s.open("b");
  pending.resolve({ name: "notes.txt", path: "/data/bots/p/attachments/notes.txt" });
  await upload;
  assert.equal(s.uploading.p, undefined);
  assert.match(s.draftOf("p"), /Read this\s+Attachment: notes.txt/);
  assert.equal(s.input, "Another conversation");
});

test("load: state, then the open Bot's messages; opens the primary Bot", async () => {
  const s = fresh();
  await s.load();
  assert.equal(s.me.name, "Ann");
  assert.deepEqual(s.bots.map((b) => b.id), ["p", "b"]);
  assert.equal(s.activeId, "p");
  assert.deepEqual(s.messages.p.map((m) => m.id), [1]);
  assert.equal(s.stale, false);
  assert.ok(s.syncedAt);
});

test("load earlier: one page at a time on top, down to the start; a reconnect reads as far back", async () => {
  const s = fresh(), rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => msg(from + i));
  await s.load();
  assert.deepEqual(s.past.p, { more: false }); // a short chat has nothing before
  routes["/api/bots/p/messages"] = rows(251, 450);
  await s.load();
  assert.equal(s.past.p.more, true);

  await s.loadEarlier("p"); // no answer
  assert.deepEqual([s.messages.p.length, s.past.p.busy, s.toasts.length], [200, false, 1]);

  const page = deferred<unknown>();
  routes["/api/bots/p/messages?before=251"] = page.promise;
  calls.length = 0;
  s.connect();
  const loading = s.loadEarlier("p"), twice = s.loadEarlier("p");
  await tick();
  FakeES.all[0].send({ type: "message", message: msg(451), bot: bot("p", { primary: true }) });
  page.resolve(rows(51, 250));
  await Promise.all([loading, twice]);
  assert.deepEqual(s.messages.p.map((m) => m.id), rows(51, 451).map((m) => m.id));
  assert.deepEqual(calls.filter((c) => c.includes("before=")), ["GET /api/bots/p/messages?before=251"]);

  // A page at a time, the messages missed meanwhile too, and not further back than what was loaded.
  routes["/api/bots/p/messages"] = rows(253, 452);
  routes["/api/bots/p/messages?before=253"] = rows(53, 252);
  routes["/api/bots/p/messages?before=53"] = rows(1, 52);
  calls.length = 0;
  await s.load();
  assert.deepEqual(calls.filter((c) => c.includes("/p/messages")), ["", "?before=253", "?before=53"].map((x) => `GET /api/bots/p/messages${x}`));
  assert.deepEqual(s.messages.p.map((m) => m.id), rows(51, 452).map((m) => m.id));
  routes["/api/bots/p/messages?before=253"] = rows(253, 452); // a server rolled back to one that doesn't know `before`
  await s.load();
  assert.equal(s.messages.p.length, 200);
  // The oldest one loaded is gone (an older database was restored): the page ends before it, one request and no more.
  routes["/api/bots/p/messages?before=253"] = rows(1, 50);
  calls.length = 0;
  await s.load();
  assert.equal(s.messages.p.length, 200);
  assert.equal(calls.filter((c) => c.includes("before=")).length, 1);
  routes["/api/bots/p/messages?before=253"] = rows(53, 252);
  await s.load();
  assert.equal(s.messages.p.length, 402);
  assert.equal(s.past.p.more, true);

  routes["/api/bots/p/messages?before=51"] = rows(1, 50);
  await s.loadEarlier("p");
  assert.equal(s.messages.p[0].id, 1);
  assert.equal(s.past.p.more, false);
});

test("updates that cross a read wait for it and go on top", async () => {
  const s = fresh();
  await s.load();
  const slow = deferred<unknown>();
  routes["/api/state"] = slow.promise;
  routes["/api/bots/p/messages"] = [msg(1)]; // read before the new message
  const loading = s.load();
  s.connect();
  FakeES.all[0].send({ type: "message", message: msg(2), bot: bot("p", { primary: true, preview: "m2" }) });
  await tick();
  assert.deepEqual(s.messages.p.map((m) => m.id), [1], "held back while reading");
  slow.resolve(state([bot("p", { primary: true }), bot("b")]));
  await loading;
  assert.deepEqual(s.messages.p.map((m) => m.id), [1, 2]);
  assert.equal(s.bot("p")!.preview, "m2");
});

test("messages stay in id order; a known id is replaced (answered card)", async () => {
  const s = fresh();
  await s.load();
  s.apply({ type: "message", message: msg(4) });
  s.apply({ type: "message", message: msg(3) });
  s.apply({ type: "message", message: msg(3, "p", { text: "answered" }) });
  assert.deepEqual(s.messages.p.map((m) => [m.id, m.text]), [[1, "m1"], [3, "answered"], [4, "m4"]]);
  s.apply({ type: "message", message: msg(9, "b") }); // chat not loaded: nothing to keep
  assert.equal(s.messages.b, undefined);
});

test("a task's progress joins the open task's list and never ends the Bot's draft", async () => {
  const s = fresh();
  await s.load();
  s.apply({ type: "draft", botId: "p", text: "hal" });
  s.taskMessages[7] = [];
  const p = msg(5, "p", { progress: true, replyTo: 7 });
  s.apply({ type: "message", message: p });
  s.apply({ type: "message", message: p });
  assert.deepEqual([(s.taskMessages[7] as unknown[]).length, s.drafts.p], [1, "hal"]);
});

test("a run that stepped aside leaves the live answer alone, and its stop goes with it", async () => {
  const s = fresh();
  await s.load();
  const aside = [{ run: 7, thread: 7, title: "build it", status: "Working", since: 1 }];
  s.apply({ type: "status", botId: "p", working: true, status: "Thinking", run: 7, active: 1 });
  s.apply({ type: "draft", botId: "p", text: "of 7" });
  s.apply({ type: "status", botId: "p", working: true, status: "Thinking", run: 8, active: 2 });
  assert.equal(s.drafts.p, undefined, "a new run starts with nothing written");
  s.apply({ type: "bot", bot: bot("p", { working: true, run: 8, active: 2, aside }) });
  s.apply({ type: "draft", botId: "p", text: "hal" });
  s.apply({ type: "message", message: msg(20, "p", { replyTo: 7 }) });
  assert.equal(s.drafts.p, "hal");
  s.apply({ type: "message", message: msg(21, "p", { replyTo: 8 }) });
  assert.equal(s.drafts.p, undefined);
  s.stops["7"] = true;
  assert.equal(s.runs(7), true);
  s.apply({ type: "bot", bot: bot("p", { working: true, run: 8, active: 1, aside: [] }) });
  assert.deepEqual([s.stops["7"], s.runs(7)], [undefined, false]);
});

test("status ends a draft and the chat's stop; a Bot's state shows a waiting card first", async () => {
  const s = fresh();
  await s.load();
  s.apply({ type: "draft", botId: "p", text: "hal" });
  s.stops["chat-p"] = true;
  s.apply({ type: "status", botId: "p", working: false, active: 0 });
  assert.equal(s.drafts.p, undefined);
  assert.equal(s.stops["chat-p"], undefined);
  assert.equal(botState(bot("x", { working: true, attention: "wait" })), "wait");
  assert.equal(botState(bot("x", { active: 1, attention: "err" })), "work");
  assert.equal(botState(bot("x", { attention: "err" })), "err");
});

test("on a phone who waits for you comes first, then who failed; one at work again waits for nobody", () => {
  const l = [bot("lead"), bot("err", { attention: "err" }), bot("again", { attention: "err", working: true }), bot("wait", { attention: "wait" })];
  assert.deepEqual([...l].sort((a, b) => urgency(a) - urgency(b)).map((b) => b.id), ["wait", "err", "lead", "again"]);
});

test("the last words in a chat are a Bot's: a reply can go on there; not after yours, and an unfinished job's progress is not an answer", () => {
  const m = (id: number, role: string, o = {}) => ({ id, botId: "p", role, text: "x", at: id, thread: 1, ...o }) as Message;
  const ask = m(2, "bot"), peer = m(3, "peer");
  assert.equal(replyTo([m(1, "user"), ask]), ask); assert.equal(replyTo([m(1, "user"), ask, m(4, "bot", { progress: true })]), ask);
  assert.deepEqual([replyTo(undefined), replyTo([]), replyTo([ask, m(3, "user")]), replyTo([ask, m(3, "routine")]), replyTo([ask, peer])], [undefined, undefined, undefined, undefined, peer]);
});

test("a failed load marks the state stale and tries again in 2 s; resync loads", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const s = fresh();
    routes["/api/state"] = new Error("down");
    await s.load();
    assert.equal(s.stale, true);
    assert.equal(s.loadError, "down");
    routes["/api/state"] = state([bot("p", { primary: true })]);
    mock.timers.tick(2000);
    await tick(); await tick(); await tick();
    assert.equal(s.stale, false);
    assert.equal(s.activeId, "p");
    s.connect();
    const before = calls.filter((c) => c === "GET /api/state").length;
    FakeES.all[0].send({ type: "resync" });
    await tick();
    assert.equal(calls.filter((c) => c === "GET /api/state").length, before + 1);
  } finally { mock.timers.reset(); }
});

test("a closed stream reconnects after 2 s and reloads on open", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const s = fresh();
    s.connect();
    const es = FakeES.all[0];
    es.readyState = FakeES.CLOSED;
    es.onerror!();
    assert.equal(s.online, false);
    assert.equal(s.loadError, "trying again…", "nothing loaded yet: say so");
    mock.timers.tick(2000);
    await tick(); await tick(); // the session check comes first
    assert.equal(FakeES.all.length, 2);
    FakeES.all[1].onopen!();
    assert.equal(s.online, true);
    await tick(); await tick();
    assert.ok(calls.includes("GET /api/state"));
  } finally { mock.timers.reset(); }
});

test("task updates read the list once for all that came together", async () => {
  const s = fresh();
  await s.load();
  s.view = "workspace";
  const slow = deferred<unknown>();
  routes["/api/state"] = slow.promise;
  const loading = s.load(); // keeps the reads busy
  routes["/api/tasks?all=1&since="] = [];
  for (let i = 0; i < 3; i++) s.apply({ type: "task", id: i, bot: "b", status: "running" });
  await tick();
  slow.resolve(state([bot("p", { primary: true })]));
  await loading;
  await tick();
  assert.equal(calls.filter((c) => c.startsWith("GET /api/tasks?all=1")).length, 2, "one in load, one for the three updates");
});

test("a card answered on the Bridge; a failed send opens it again", async () => {
  const s = fresh();
  routes["/api/state"] = state([bot("p", { primary: true, attention: "wait", pending: [{ id: 1, title: "Deploy?", options: ["Approve", "Reject"], approval: true, expiresAt: 5 }] })]);
  routes["/api/bots/p/messages"] = [msg(1, "p", { question: { title: "Deploy?", options: ["Approve", "Reject"], approval: true } })];
  await s.load();
  assert.deepEqual(s.cards.map((c) => [c.botId, c.id]), [["p", 1]]);
  routes["/api/bots/p/messages"] = new Error("nope");
  assert.equal(await s.answer("p", 1, 0), false);
  assert.equal(s.messages.p[0].question!.picked, null);
  assert.equal(s.toasts.length, 1);
  routes["/api/bots/p/messages"] = {};
  assert.equal(await s.answer("p", 1, 0), true);
  assert.equal(s.messages.p[0].question!.picked, 0);
  assert.equal(await s.answer("p", 1, 1), false, "never twice");
});

test("task lists: running, queued by priority then age, finished newest first", () => {
  const t = (id: number, status: Task["status"], more: Partial<Task> = {}) => ({ id, status, priority: 0, finishedAt: null, ...more }) as Task;
  const g = groupTasks([t(1, "queued"), t(2, "queued", { priority: 5 }), t(3, "running"), t(4, "done", { finishedAt: 10 }), t(5, "failed", { finishedAt: 20 }), t(6, "queued"), t(7, "queued", { top: 1, priority: -1 })], false);
  assert.deepEqual(g.active.map((x) => x.id), [3]);
  assert.deepEqual(g.queued.map((x) => x.id), [7, 2, 1, 6]);
  assert.deepEqual(g.recent.map((x) => x.id), [5, 4]);
  const many = Array.from({ length: 60 }, (_, i) => t(i, "done", { finishedAt: i }));
  assert.equal(groupTasks(many, false).recent.length, 5);
  assert.equal(groupTasks(many, true).recent.length, 50);
});

test("a Bot update without `attention` clears the old one (the server leaves the field out when nothing waits)", async () => {
  const s = fresh();
  routes["/api/state"] = state([bot("p", { primary: true, attention: "wait" })]);
  await s.load();
  assert.equal(botState(s.bots[0]), "wait");
  s.apply({ type: "bot", bot: bot("p", { primary: true }) });
  assert.equal(botState(s.bots[0]), "");
});

// ---- Review A ----
test("sending is per Bot: the reply clears only the text that was sent, even after switching Bot", async () => {
  const s = fresh();
  await s.load();
  s.setDraft("b", "private note for b");
  s.input = "hello p";
  const slow = deferred<unknown>();
  routes["/api/bots/p/messages"] = slow.promise;
  const sending = s.send();
  assert.equal(s.sending.p?.state, "busy");
  await s.open("b"); // the composer now shows b
  assert.equal(s.input, "private note for b");
  assert.equal(s.sending.b, undefined, "b isn't busy");
  slow.resolve(msg(9, "p", { role: "user", text: "hello p" }));
  assert.equal(await sending, true);
  assert.equal(s.draftOf("p"), "", "p's sent text is gone");
  assert.equal(saved.get("draft:p"), undefined);
  assert.equal(s.inputs.b, "private note for b", "b's draft untouched");
  assert.equal(saved.get("draft:b"), "private note for b");
  assert.equal(s.sending.p, undefined);
});

test("Retry sends only the text that failed, for that Bot; never another Bot's draft", async () => {
  const s = fresh();
  await s.load();
  s.setDraft("b", "b secret");
  s.input = "for p";
  routes["/api/bots/p/messages"] = refuse(400, "Text is required");
  assert.equal(await s.send(), false);
  assert.equal(s.sending.p?.state, "failed");
  await s.open("b");
  calls.length = 0;
  assert.equal(await s.resend("b"), false, "nothing failed on b");
  assert.equal(calls.length, 0);
  routes["/api/bots/p/messages"] = msg(9, "p", { role: "user", text: "for p" });
  assert.equal(await s.resend("p"), true);
  assert.deepEqual(calls, ["POST /api/bots/p/messages"]);
  assert.equal(s.inputs.b, "b secret");
  assert.equal(s.draftOf("p"), "");
});

test("no answer after the POST: unsure, nothing sent again by itself, text kept", async () => {
  const s = fresh();
  await s.load();
  s.input = "deploy now";
  routes["/api/bots/p/messages"] = new TypeError("Failed to fetch");
  assert.equal(await s.send(), false);
  assert.equal(s.sending.p?.state, "unsure");
  assert.match(s.sending.p!.error, /Not sure it was sent: check the chat first/);
  assert.equal(s.input, "deploy now");
  await tick(); await tick();
  assert.equal(calls.filter((c) => c.startsWith("POST")).length, 1, "no automatic resend");
  routes["/api/bots/p/messages"] = msg(9, "p", { role: "user", text: "deploy now" });
  assert.equal(await s.resend("p"), true, "Send again is the user's choice");
  assert.equal(calls.filter((c) => c.startsWith("POST")).length, 2);
});

test("after an unsure send, Enter or Send never POST it again; only Send again does", async () => {
  const s = fresh();
  await s.load();
  s.input = "deploy now";
  routes["/api/bots/p/messages"] = new TypeError("Failed to fetch");
  assert.equal(await s.send(), false);
  routes["/api/bots/p/messages"] = msg(9, "p", { role: "user", text: "deploy now" });
  assert.equal(await s.send(), false, "a held Enter repeats the ordinary send");
  assert.equal(await s.send(), false);
  assert.equal(calls.filter((c) => c.startsWith("POST")).length, 1, "no second POST without Send again");
  assert.equal(s.sending.p?.state, "unsure");
  assert.equal(await s.resend("p"), true);
  assert.equal(calls.filter((c) => c.startsWith("POST")).length, 2);
});

test("Send again posts the same clientId, so botd keeps one message; a new message gets a new one", async () => {
  const s = fresh();
  await s.load();
  bodies.length = 0;
  s.input = "deploy now";
  routes["/api/bots/p/messages"] = new TypeError("Failed to fetch");
  assert.equal(await s.send(), false);
  routes["/api/bots/p/messages"] = refuse(502); // a proxy: still unsure
  assert.equal(await s.resend("p"), false);
  routes["/api/bots/p/messages"] = msg(9, "p", { role: "user", text: "deploy now" });
  assert.equal(await s.resend("p"), true);
  const ids = bodies.map((b) => b.clientId);
  assert.equal(ids.length, 3);
  assert.match(ids[0], /^[0-9a-f]{32}$/);
  assert.deepEqual(new Set(ids).size, 1, "the same id every time");
  s.input = "deploy now";
  assert.equal(await s.send(), true);
  assert.notEqual(bodies.at(-1).clientId, ids[0], "the same words later are another message");
});

/** The app closed and opened again: only what the browser stores is left. */
const reopen = async () => {
  const path = "/api/bots/p/messages", was = routes[path];
  routes[path] = [msg(1)]; // the load reads the same path: it must not fail, or it tries again for ever
  const s = new Store(); s.activeId = "p"; await s.load();
  routes[path] = was;
  return s;
};
/** What is stored of messages that may have arrived. */
const kept = () => [...saved.keys()].filter((k) => k.startsWith("sent:p")).length;
const lost = () => (routes["/api/bots/p/messages"] = new TypeError("Failed to fetch"));
const taken = () => (routes["/api/bots/p/messages"] = msg(9, "p", { role: "user", text: "deploy now" }));

test("app closed after an unsure send: it opens unsure again, and Send again posts the same id", async () => {
  let s = fresh();
  await s.load();
  bodies.length = 0;
  s.input = "deploy now";
  lost();
  await s.send();
  taken();
  for (let i = 0; i < 2; i++) {
    s = await reopen();
    assert.equal(s.sending.p?.state, "unsure");
    assert.match(s.sending.p!.error, /Not sure it was sent/);
    assert.equal(await s.send(), false, "Send alone never repeats it");
  }
  assert.equal(bodies.length, 1);
  assert.equal(await s.resend("p"), true);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].clientId, bodies[0].clientId);
  s = await reopen();
  assert.deepEqual([s.input, s.sending.p, kept()], ["", undefined, 0], "settled: nothing comes back");
});

test("app closed while the message is on its way: unsure when it opens, same id", async () => {
  let s = fresh();
  await s.load();
  bodies.length = 0;
  s.input = "deploy now";
  routes["/api/bots/p/messages"] = new Promise(() => {}); // no answer before it closes
  void s.send();
  await tick();
  taken();
  s = await reopen();
  assert.equal(s.sending.p?.state, "unsure");
  assert.equal(await s.resend("p"), true);
  assert.deepEqual([bodies.length, bodies[1].clientId], [2, bodies[0].clientId]);
});

test("a message refused for sure, or never sent, doesn't open unsure", async () => {
  let s = fresh();
  await s.load();
  s.input = "deploy now";
  assert.equal((await reopen()).sending.p, undefined, "only a draft");
  routes["/api/bots/p/messages"] = refuse(400);
  await s.send();
  assert.equal(s.sending.p?.state, "failed");
  s = await reopen();
  assert.deepEqual([s.input, s.sending.p], ["deploy now", undefined]);
  lost(); await s.resend("p"); // the key of this text
  const key = [...saved.keys()].find((k) => k.startsWith("sent:p"))!;
  for (const bad of ["{", "null", "7", '{"sum":1}']) { for (const k of ["sent:p", key]) saved.set(k, bad); assert.equal((await reopen()).sending.p, undefined, bad); }
});

test("an unsure text changed is another message; changed back it is the unsure one again; emptied it is forgotten", async () => {
  let s = fresh();
  await s.load();
  bodies.length = 0;
  s.input = "deploy now";
  lost();
  await s.send();
  s.input = "deploy now!";
  assert.ok(!("p" in s.sending));
  s = await reopen();
  assert.ok(!("p" in s.sending));
  s.input = "deploy now";
  assert.deepEqual([s.sending.p?.state, s.sending.p?.clientId], ["unsure", bodies[0].clientId]);
  s.input = ""; s.input = "deploy now";
  assert.equal(s.sending.p, undefined, "written anew: another message");
  taken();
  assert.equal(await s.send(), true);
  assert.notEqual(bodies[1].clientId, bodies[0].clientId);
});

test("two tabs on the same draft: the second never posts what the first has on its way, and its warning goes when that arrives", async () => {
  const a = fresh();
  await a.load();
  const b = await reopen();
  bodies.length = 0;
  a.input = "deploy now";
  b.followDraft({ key: "draft:p", newValue: "deploy now" } as StorageEvent);
  const slow = deferred<unknown>();
  routes["/api/bots/p/messages"] = slow.promise;
  const going = a.send();
  const second = b.send();
  await tick();
  assert.equal(bodies.length, 1, "one POST");
  assert.equal(await second, false);
  assert.deepEqual([bodies.length, b.sending.p?.state, b.sending.p?.clientId], [1, "unsure", bodies[0].clientId]);
  slow.resolve(msg(9, "p", { role: "user", text: "deploy now" }));
  assert.equal(await going, true);
  b.followDraft({ key: "draft:p", newValue: null } as StorageEvent);
  assert.deepEqual([b.input, b.sending.p], ["", undefined]);
});

const BIG = "x".repeat(100_001), UPLOAD = "/api/bots/p/attachments?name=pasted";

test("two tabs on the same long draft: one id from before the upload, and the one botd turns away keeps its text", async () => {
  const a = fresh();
  await a.load();
  a.input = BIG;
  const b = await reopen(), slow = deferred<unknown>();
  bodies.length = 0;
  routes[UPLOAD] = slow.promise;
  const going = a.send(), second = b.send();
  slow.resolve({ path: "/f/a.txt" });
  taken();
  assert.equal(await second, false);
  assert.equal(b.sending.p?.state, "unsure");
  assert.equal(await going, true);
  assert.equal(bodies.length, 1);
  b.followDraft({ key: "draft:p", newValue: null } as StorageEvent);
  // The user presses Send again in the second while the first still uploads: botd has one message, with the other file.
  a.input = BIG; b.input = BIG;
  const slow2 = deferred<unknown>();
  routes[UPLOAD] = slow2.promise;
  const late = a.send();
  routes[UPLOAD] = { path: "/f/b.txt" };
  await b.send();
  assert.equal(await b.resend("p"), true);
  routes["/api/bots/p/messages"] = refuse(409, "This clientId was already used for another message");
  slow2.resolve({ path: "/f/a.txt" });
  assert.equal(await late, false);
  assert.equal(bodies.at(-1).clientId, bodies.at(-2).clientId, "one id: botd keeps one");
  assert.deepEqual([a.input, a.sending.p?.state], [BIG, "unsure"], "a refusal never takes the text away");
  assert.match(a.sending.p!.error, /already in the chat/);
});

test("an upload in one tab never forgets another message sent from a second tab meanwhile, nor the other way round", async () => {
  const a = fresh();
  await a.load();
  a.input = BIG;
  const b = await reopen(), slow = deferred<unknown>();
  bodies.length = 0;
  routes[UPLOAD] = slow.promise;
  const going = a.send();
  b.input = "deploy now";
  lost();
  await b.send();
  slow.resolve({ path: "/f/a.txt" });
  await going;
  assert.deepEqual([bodies.length, a.sending.p?.state], [2, "unsure"]);
  const c = await reopen();
  assert.deepEqual([c.input, c.sending.p?.state, c.sending.p?.clientId], ["deploy now", "unsure", bodies[0].clientId]);
  // The second tab's message settles, and with it the stored draft: the first, still open, touches its own and closes.
  taken();
  assert.equal(await b.resend("p"), true);
  a.input = `${BIG}!`; a.input = BIG;
  assert.deepEqual([a.sending.p?.state, a.sending.p?.clientId], ["unsure", bodies[1].clientId]);
  assert.equal((await reopen()).sending.p?.clientId, bodies[1].clientId);
});

test("two texts with one fingerprint: botd's refusal of the second never passes for its arrival", async () => {
  const s = fresh();
  await s.load();
  s.input = "zmpvbace";
  lost();
  await s.send();
  s.input = "vqqamwmt";
  routes["/api/bots/p/messages"] = refuse(409, "This clientId was already used for another message");
  assert.equal(await s.resend("p"), false);
  assert.deepEqual([s.input, saved.get("draft:p"), s.sending.p?.state], ["vqqamwmt", "vqqamwmt", "unsure"]);
  s.input = ""; s.input = "vqqamwmt"; // as the message says
  taken();
  assert.equal(await s.send(), true);
  assert.notEqual(bodies.at(-1).clientId, bodies.at(-2).clientId);
});

test("a text left behind is forgotten when the next message arrives: the same words later are another message", async () => {
  const s = fresh();
  await s.load();
  s.input = "yes";
  lost();
  await s.send();
  s.input = "yes, do it";
  taken();
  assert.equal(await s.send(), true);
  assert.equal(kept(), 0);
  s.input = "yes";
  assert.equal(s.sending.p, undefined);
});

test("two tabs on the same long draft: an upload that fails in one never forgets what the other sent", async () => {
  const a = fresh();
  await a.load();
  a.input = BIG;
  const b = await reopen(), slow = deferred<unknown>();
  bodies.length = 0;
  routes[UPLOAD] = slow.promise;
  const going = a.send();
  await b.send();
  routes[UPLOAD] = { path: "/f/b.txt" };
  lost();
  assert.equal(await b.resend("p"), false);
  slow.resolve(refuse(500));
  assert.equal(await going, false);
  assert.equal(a.sending.p?.state, "failed");
  assert.equal(await a.send(), false);
  assert.deepEqual([bodies.length, a.sending.p?.state, a.sending.p?.clientId], [1, "unsure", bodies[0].clientId]);
  assert.equal((await reopen()).sending.p?.clientId, bodies[0].clientId);
});

test("an upload that fails on Send again leaves the message unsure; on a first try nothing opens unsure", async () => {
  const s = fresh();
  await s.load();
  s.input = BIG;
  routes[UPLOAD] = refuse(500);
  await s.send();
  assert.equal(s.sending.p?.state, "failed");
  assert.equal((await reopen()).sending.p, undefined);
  routes[UPLOAD] = new Promise(() => {}); // closed while it uploads
  void s.resend("p");
  const t = await reopen();
  assert.equal(t.sending.p?.state, "unsure");
  routes[UPLOAD] = refuse(500);
  await t.resend("p");
  assert.deepEqual([t.sending.p?.state, kept()], ["unsure", 1]);
});

test("browser storage full: a draft that would come back without its id isn't sent, and Retry sends it once there is room", async () => {
  const s = fresh(), store = globalThis.localStorage, set = store.setItem;
  await s.load();
  bodies.length = 0;
  s.input = "deploy now";
  taken();
  store.setItem = () => { throw new Error("QuotaExceededError"); };
  try {
    assert.equal(await s.send(), false);
    assert.equal(await s.resend("p"), false);
    assert.deepEqual([bodies.length, s.input, s.sending.p?.state], [0, "deploy now", "failed"]);
    assert.match(s.sending.p!.error, /storage is full/);
  } finally { store.setItem = set; }
  assert.equal(await s.resend("p"), true);
  assert.equal(bodies.length, 1);
  // Nothing can be kept, the draft neither: nothing comes back, so it goes.
  store.setItem = () => { throw new Error("SecurityError"); };
  try { s.input = "hello"; assert.equal(await s.send(), true); } finally { store.setItem = set; }
});

test("once it arrived the draft leaves the storage before its id: closed in between, it opens unsure", async () => {
  const s = fresh(), gone: string[] = [], store = globalThis.localStorage, remove = store.removeItem;
  await s.load();
  s.input = "deploy now";
  taken();
  store.removeItem = (k) => { gone.push(k); remove(k); };
  try { await s.send(); } finally { store.removeItem = remove; }
  assert.deepEqual(gone.filter((k) => /^(draft|sent):/.test(k)).map((k) => k.split(":")[0]), ["draft", "sent"]);
});

test("Send again stops before botd forgets the id: it would make a second message", async () => {
  let s = fresh();
  await s.load();
  s.input = "deploy now";
  lost();
  await s.send();
  taken();
  const n = bodies.length;
  mock.timers.enable({ apis: ["Date"], now: Date.now() + 6.5 * 86_400_000 });
  try {
    s = await reopen();
    assert.equal(await s.resend("p"), false);
    assert.equal(bodies.length, n);
    assert.equal(s.sending.p?.state, "unsure");
    assert.match(s.sending.p!.error, /too long ago/);
  } finally { mock.timers.reset(); }
});

test("two tabs: the confirmed send clears only what still holds the sent text", async () => {
  const s = fresh();
  await s.load();
  s.input = "hello";
  const slow = deferred<unknown>();
  routes["/api/bots/p/messages"] = slow.promise;
  const sending = s.send();
  saved.set("draft:p", "new draft"); // the other tab wrote it meanwhile
  slow.resolve(msg(9, "p", { role: "user", text: "hello" }));
  assert.equal(await sending, true);
  assert.equal(saved.get("draft:p"), "new draft", "the other tab's draft stays in storage");
  assert.equal(new Store().draftOf("p"), "new draft", "after a reload it is in the field");
});

for (const [label, reply] of [["202", msg(9, "p", { role: "user", text: "first" })], ["503", refuse(503)]] as const) {
  test(`review A ter: Enter held in tab 1, tab 2 writes a private draft, ${label}: never a second POST`, async () => {
    const s = fresh();
    await s.load();
    s.input = "first";
    const slow = deferred<unknown>();
    routes["/api/bots/p/messages"] = slow.promise;
    s.enterHeld = "p"; // the key went down: this gesture captured "first"
    const sending = s.send("p", "first");
    saved.set("draft:p", "private draft"); // the other tab
    s.followDraft({ key: "draft:p", newValue: "private draft" } as StorageEvent);
    assert.equal(s.inputs.p, "first", "no overwrite while sending");
    slow.resolve(reply);
    await sending;
    s.followDraft({ key: "draft:p", newValue: "private draft" } as StorageEvent);
    assert.notEqual(s.inputs.p, "private draft", "nor while Enter is still down");
    assert.equal(await s.send("p", "first"), false, "the old gesture's text is not what is in the field now");
    assert.equal(await s.send("p", "private draft"), label === "202", "a fresh gesture on the new text is fine");
    assert.equal(calls.filter((c) => c.startsWith("POST") && c.includes("/p/")).length, label === "202" ? 2 : 1);
    s.enterHeld = null;
  });
}

test("a 2xx that isn't botd's confirmation (a proxy's login page) is unsure: text kept", async () => {
  const s = fresh();
  await s.load();
  s.input = "lost";
  routes["/api/bots/p/messages"] = {}; // what a 200 HTML page parses to
  assert.equal(await s.send(), false);
  assert.equal(s.sending.p?.state, "unsure");
  assert.equal(s.input, "lost");
  assert.equal(saved.get("draft:p"), "lost");
});

test("a refusal (4xx) is certain: a normal Retry", async () => {
  const s = fresh();
  await s.load();
  s.input = "x";
  routes["/api/bots/p/messages"] = refuse(403, "Forbidden");
  await s.send();
  assert.equal(s.sending.p?.state, "failed");
  assert.match(s.sending.p!.error, /Couldn't send: Forbidden/);
});

test("editing the text drops the old error and its Retry", async () => {
  const s = fresh();
  await s.load();
  s.input = "x";
  routes["/api/bots/p/messages"] = refuse(400);
  await s.send();
  s.input = "xy";
  assert.equal(s.sending.p, undefined);
});

const LONG = "é".repeat(100_001);
const up = (n: number) => calls.filter((c) => c.startsWith("POST /api/bots/p/attachments")).length;

test("over 100,000 characters: uploaded as a .txt, a short attachment message goes, draft emptied", async () => {
  const s = fresh();
  await s.load();
  s.input = LONG;
  routes["/api/bots/p/attachments?name=pasted"] = { name: "x", path: "/data/p/pasted.txt" };
  routes["/api/bots/p/messages"] = msg(9, "p");
  bodies.length = 0;
  assert.equal(await s.send(), true);
  assert.match(bodies[0].text, /^Attachment: pasted-text-\d{8}-\d{6}\.txt\nFile path: \/data\/p\/pasted\.txt\n.*100,000/s);
  assert.ok(bodies[0].text.length < 600);
  assert.equal(s.input, "");
  assert.equal(s.sending.p, undefined);
  assert.match(s.toasts.at(-1)!.text, /sent as a text file/);
});

test("long text: a retry after the upload worked does not upload again, same clientId", async () => {
  const s = fresh();
  await s.load();
  s.input = LONG;
  routes["/api/bots/p/attachments?name=pasted"] = { name: "x", path: "/data/p/pasted.txt" };
  routes["/api/bots/p/messages"] = refuse(503);
  bodies.length = 0;
  calls.length = 0;
  assert.equal(await s.send(), false);
  assert.equal(s.sending.p?.state, "unsure");
  routes["/api/bots/p/messages"] = msg(9, "p");
  assert.equal(await s.resend("p"), true);
  assert.equal(up(0), 1);
  assert.equal(bodies[0].clientId, bodies[1].clientId);
  assert.equal(bodies[0].text, bodies[1].text);
});

test("long text: a failed upload keeps the draft and offers Retry", async () => {
  const s = fresh();
  await s.load();
  s.input = LONG;
  routes["/api/bots/p/attachments?name=pasted"] = refuse(500, "disk full");
  calls.length = 0;
  assert.equal(await s.send(), false);
  assert.equal(s.sending.p?.state, "failed");
  assert.match(s.sending.p!.error, /disk full/);
  assert.equal(calls.some((c) => c.includes("/messages")), false);
  assert.equal(s.input, LONG);
});

test("over 10 MB even as a file: refused with a clear error, nothing uploaded or sent", async () => {
  const s = fresh();
  await s.load();
  const huge = "a".repeat(10 * 1024 * 1024 + 1);
  s.input = huge;
  calls.length = 0;
  assert.equal(await s.send(), false);
  assert.equal(calls.length, 0);
  assert.equal(s.sending.p?.state, "toolong");
  assert.match(s.sending.p!.error, /10 MB/);
  assert.equal(s.input, huge);
});

test("a normal text is sent as it is, no upload", async () => {
  const s = fresh();
  await s.load();
  s.input = "hello";
  routes["/api/bots/p/messages"] = msg(9, "p");
  bodies.length = 0;
  calls.length = 0;
  assert.equal(await s.send(), true);
  assert.equal(bodies[0].text, "hello");
  assert.equal(up(0), 0);
});

test("a suggestion never overwrites a draft or a text being sent", async () => {
  const s = fresh();
  await s.load();
  s.input = "my draft";
  assert.equal(s.prefill("Your job: "), false);
  assert.equal(s.input, "my draft");
  s.input = "";
  assert.equal(s.prefill("Your job: "), true);
  assert.equal(s.input, "Your job: ");
  routes["/api/bots/p/messages"] = deferred<unknown>().promise;
  s.input = "going";
  void s.send();
  assert.equal(s.prefill("Your job: "), false, "busy");
  assert.equal(s.input, "going");
});

test("a card answered elsewhere (409): this one reloads and says so; confirmed answers leave `answering`", async () => {
  const s = fresh();
  const q = { title: "Which?", options: ["A", "B"] };
  routes["/api/bots/p/messages"] = [msg(1, "p", { question: q })];
  await s.load();
  routes["/api/bots/p/messages"] = refuse(409, "This card was already answered");
  const before = calls.filter((c) => c === "GET /api/state").length;
  routes["/api/state"] = state([bot("p", { primary: true }), bot("b")]);
  assert.equal(await s.answer("p", 1, 0), false);
  await tick(); await tick();
  assert.equal(calls.filter((c) => c === "GET /api/state").length, before + 1, "reads the card again");
  assert.match(s.toasts.at(-1)!.text, /already answered/);
  assert.equal(s.answering[1], undefined);
  // A successful answer, then the server's update with the card picked: nothing stays in `answering`.
  s.messages.p = [msg(2, "p", { question: { ...q } })];
  routes["/api/bots/p/messages"] = {};
  assert.equal(await s.answer("p", 2, 1), true);
  assert.equal(s.answering[2], 1);
  s.apply({ type: "message", message: msg(2, "p", { question: { ...q, picked: 1 } }) });
  assert.equal(s.answering[2], undefined);
});

test("Retry now during the 2 s wait: one new stream, the old timer opens none, old callbacks are ignored", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const s = fresh();
    s.connect();
    const old = FakeES.all[0];
    old.readyState = FakeES.CLOSED;
    old.onerror!();
    s.retry();
    assert.equal(FakeES.all.length, 2);
    mock.timers.tick(2000);
    assert.equal(FakeES.all.length, 2, "the old timer was cancelled");
    s.retry();
    assert.equal(FakeES.all.length, 2, "one stream is open: no second one");
    FakeES.all[1].onopen!();
    s.online = false;
    old.onopen!();
    assert.equal(s.online, false, "the old stream's callback does nothing");
    old.onerror!();
    mock.timers.tick(2000);
    assert.equal(FakeES.all.length, 2);
  } finally { mock.timers.reset(); }
});

// ---- Login ----

test("a stream closed by the end of the session shows the login instead of reconnecting", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const s = fresh();
    s.enter();
    routes["/api/session"] = { password: true, ok: false };
    const es = FakeES.all[0];
    es.readyState = FakeES.CLOSED;
    es.onerror!();
    mock.timers.tick(2000);
    await tick(); await tick();
    assert.equal(s.auth, "login");
    assert.equal(FakeES.all.length, 1, "no new stream");
    // Server down instead: it can't tell, so it tries again as before.
    const t = fresh();
    t.enter();
    routes["/api/session"] = new TypeError("Failed to fetch");
    FakeES.all[0].readyState = FakeES.CLOSED;
    FakeES.all[0].onerror!();
    mock.timers.tick(2000);
    await tick(); await tick();
    assert.equal(t.auth, "in");
    assert.equal(FakeES.all.length, 2);
  } finally { mock.timers.reset(); }
});

test("resume replaces a sleeping stream and reloads without duplicating messages", async () => {
  const s = fresh();
  s.enter();
  await tick(); await tick();
  routes["/api/bots/p/messages"] = [msg(1), msg(2)];
  const before = calls.filter((c) => c === "GET /api/state").length;
  await s.resume();
  FakeES.all[1].onopen!();
  await tick(); await tick();
  assert.equal(calls.filter((c) => c === "GET /api/state").length, before + 1, "one load, once the stream is open");
  assert.equal(FakeES.all[0].readyState, FakeES.CLOSED, "the old stream is closed");
  assert.equal(FakeES.all.length, 2);
  assert.deepEqual(s.messages.p.map((m) => m.id), [1, 2]);
  // Session over while away: the login, no new stream.
  routes["/api/session"] = { password: true, ok: false };
  await s.resume();
  assert.equal(s.auth, "login");
  assert.equal(FakeES.all.length, 2);
});

test("a stream that goes silent is lost: the banner, and a new stream; the server's ping keeps it", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const s = fresh();
    s.enter();
    FakeES.all[0].onopen!();
    mock.timers.tick(74_000);
    FakeES.all[0].send({ type: "ping" });
    mock.timers.tick(74_000);
    assert.equal(s.online, true, "something came less than 75 s ago");
    mock.timers.tick(1000);
    assert.equal(s.online, false);
    await tick(); await tick();
    assert.equal(FakeES.all.length, 2, "a new stream");
    mock.timers.tick(15_000); // this one never even opens
    await tick(); await tick();
    assert.equal(FakeES.all.length, 3, "tried again sooner");
    FakeES.all[2].onopen!();
    assert.equal(s.online, true);
    s.loggedOut();
    mock.timers.tick(200_000);
    await tick(); await tick();
    assert.equal(FakeES.all.length, 3, "nothing after the session ended");
  } finally { mock.timers.reset(); }
});

test("a message with no answer in 20 s may have arrived: the text stays, and it can go again", async () => {
  const s = fresh();
  s.enter();
  await s.load();
  const was = globalThis.fetch, limit = AbortSignal.timeout, asked: number[] = [];
  AbortSignal.timeout = (ms) => { asked.push(ms); return AbortSignal.abort(new DOMException("timed out", "TimeoutError")); };
  globalThis.fetch = (async (_: string, init?: RequestInit) => { if (init?.signal?.aborted) throw init.signal.reason; return new Promise(() => {}); }) as typeof fetch;
  try {
    s.setDraft("p", "hello");
    assert.equal(await Promise.race([s.send("p"), new Promise((r) => later(() => r("stuck"), 50))]), false);
    assert.deepEqual([s.sending.p?.state, s.draftOf("p"), asked], ["unsure", "hello", [20_000]]);
  } finally { globalThis.fetch = was; AbortSignal.timeout = limit; }
});

test("Update waits while a message or a note is on its way or may have arrived, and says why; a refusal or another text frees it", async () => {
  const s = fresh(), path = "/api/bots/p/messages", list = routes[path];
  await s.load();
  const who = s.bot("p")!.name;
  assert.equal(s.updateWait, "");
  s.setDraft("p", "hello"); assert.equal(s.updateWait, "", "a draft is kept in the browser");
  let answer = deferred<unknown>(); routes[path] = answer.promise;
  let going = s.send("p"); assert.equal(s.updateWait, `Update waits: sending to ${who}`);
  answer.resolve(new TypeError("Failed to fetch")); await going;
  assert.equal(s.updateWait, `Update waits: check ${who}'s chat`);
  s.followDraft({ key: "draft:p", newValue: "from another tab" } as StorageEvent);
  assert.equal(s.updateWait, "", "its text is gone: nothing to send again");
  s.setDraft("p", "hello"); assert.notEqual(s.updateWait, "", "the same text again: it may have arrived");
  s.setDraft("p", "other"); routes[path] = refuse(400); await s.send("p");
  assert.deepEqual([s.sending.p?.state, s.updateWait], ["failed", ""], "refused: it isn't there");
  routes[path] = new TypeError("Failed to fetch"); await s.resend("p"); assert.notEqual(s.updateWait, "");
  routes[path] = { id: 9, botId: "p" }; assert.equal(await s.resend("p"), true); assert.equal(s.updateWait, "");
  routes[path] = list;

  const note = () => { s.noteDrafts[5] = { bot: "p", text: "stop at ten", open: true }; }, at = "/api/runs/5/notes";
  routes["/api/bots/p/notes"] = [];
  note(); answer = deferred<unknown>(); routes[at] = answer.promise;
  going = s.sendNote(5, "p", "live"); assert.equal(s.updateWait, `Update waits: sending to ${who}`);
  answer.resolve(refuse(502)); await going; assert.equal(s.updateWait, `Update waits: check your note to ${who}`);
  s.noteDrafts[5]!.open = false; assert.equal(s.updateWait, "", "closed and its run over: no way to reach it, so it can't hold Update");
  s.noteDrafts[5]!.open = true; s.noteEdited(5); assert.equal(s.updateWait, "");
  routes[at] = new TypeError("Failed to fetch"); await s.sendNote(5, "p", "live"); assert.notEqual(s.updateWait, "");
  routes[at] = refuse(409); await s.sendNote(5, "p", "live"); assert.equal(s.updateWait, "", "the run ended first: it isn't there");
});

test("a job handed on waits in the draft, under what was there, and opens a request of its own, whatever the draft was for", async () => {
  const s = fresh(), path = "/api/bots/p/messages", list = routes[path]; await s.load();
  s.projects = [{ id: "imp", name: "Import tool", archivedAt: null }] as unknown as typeof s.projects;
  s.setDraft("p", "Half a thought\n"); s.setTo("p", 7); // an answer, in a thread that may have an approval
  const before = calls.length; s.handOn("p", "Go on from task #403.", "imp");
  assert.deepEqual([s.draftOf("p"), s.toOf("p"), s.toProjectOf("p"), calls.length], ["Half a thought\n\nGo on from task #403.\n\n", null, "imp", before], "nothing is sent");
  assert.deepEqual(["draft:p", "to:p", "in:p"].map((k) => saved.get(k)), [s.draftOf("p"), undefined, "imp"], "a reload keeps it");
  s.activeId = "p"; s.showThread(7); s.handOn("p", "And #404.", null); assert.deepEqual([s.only, s.toOf("p"), s.toProjectOf("p")], [null, null, null], "a thread shown alone doesn't take it");
  routes[path] = { id: 9, botId: "p" }; assert.equal(await s.send("p"), true);
  assert.deepEqual([bodies.at(-1).thread, bodies.at(-1).answer], [undefined, undefined]); routes[path] = list;
});

test("a note closed while it goes is still the one going: its answer settles it, and until then it isn't written as a message", async () => {
  const s = fresh(), at = "/api/runs/5/notes"; await s.load(); routes["/api/bots/p/notes"] = [];
  s.openNote(5, "p", true); s.noteDrafts[5]!.text = "stop at ten";
  const answer = deferred<unknown>(); routes[at] = answer.promise;
  const going = s.sendNote(5, "p", "live"), id = s.noteDrafts[5]!.clientId;
  s.openNote(5, "p", false); s.noteToMessage("p", "stop at ten", null, 5);
  assert.deepEqual([s.draftOf("p"), s.updateWait], ["", `Update waits: sending to ${s.bot("p")!.name}`]);
  answer.resolve(new TypeError("Failed to fetch")); await going;
  assert.deepEqual([s.noteDrafts[5]?.busy, s.noteDrafts[5]?.unsure, s.noteDrafts[5]?.clientId], [false, true, id]);
  s.taskStatus[5] = "running"; assert.equal(s.updateWait, `Update waits: check your note to ${s.bot("p")!.name}`, "closed, but its task still runs: known in any view");
  s.taskStatus[5] = "done"; assert.equal(s.updateWait, "");
  s.taskStatus[5] = "running"; s.openNote(5, "p", true); routes[at] = { id: 1 };
  assert.equal(await s.sendNote(5, "p", "live"), true); assert.equal(bodies.at(-1).clientId, id, "the same note"); assert.equal(s.updateWait, "");
});

test("a workflow on its way or without an answer keeps its id away from its page, and holds Update until it is settled or changed", async () => {
  const s = fresh(), at = "/api/workflows/run", project = { id: "x", name: "Shop", archivedAt: null, revision: 1 };
  await s.load(); s.projects = [project as any];
  const steps = [{ instruction: "Draw", bot: "", after: -1 }, { instruction: "Check", bot: "b", after: 0 }];
  let answer = deferred<unknown>(); routes[at] = answer.promise;
  const going = s.runFlow("x", steps, "[]"); assert.equal(s.updateWait, "Update waits: starting Shop's workflow");
  const { client, ...sent } = bodies.at(-1);
  assert.deepEqual(sent, { project: "x", steps: [{ instruction: "Draw", bot: null, after: null }, { instruction: "Check", bot: "b", after: 0 }] });
  const n = bodies.length; assert.equal(await s.runFlow("x", steps, "[]"), null); assert.equal(bodies.length, n, "never twice at once");
  answer.resolve(new TypeError("Failed to fetch")); assert.equal(await going, null);
  assert.equal(s.updateWait, "Update waits: check Shop's workflow"); assert.equal(s.flows.x!.base, "[]", "with the server's plan its steps were written from");
  s.flows.x!.edited = true; assert.equal(s.updateWait, "", "changed: another workflow"); s.flows.x!.edited = false;
  routes[at] = refuse(400); await s.runFlow("x", steps, "[]"); assert.notEqual(s.updateWait, "", "refused now, but the first try may have started");
  routes[at] = { tasks: [7, 8] }; assert.deepEqual(await s.runFlow("x", steps, "[]"), [7, 8]);
  assert.deepEqual([bodies.at(-1).client, s.updateWait, s.flows.x], [client, "", undefined]);
  await s.runFlow("x", steps, "[]"); assert.notEqual(bodies.at(-1).client, client, "run again once started: a new run");
  routes[at] = refuse(400, "Too many"); await s.runFlow("x", steps, "[]"); assert.deepEqual([s.updateWait, s.flows.x?.error], ["", "Too many"], "refused for sure");
  routes[at] = refuse(502); await s.runFlow("x", steps, "[]"); s.projects = [{ ...project, archivedAt: 1 } as any];
  assert.equal(s.updateWait, "", "archived: its workflow can't be reached");
});

test("a draft from before a reload leaves the field once sent", async () => {
  const s = fresh(), path = "/api/bots/p/messages", list = routes[path];
  saved.set("draft:p", "from before"); await s.load();
  routes[path] = { id: 9, botId: "p" };
  const going = s.send("p"); assert.equal(s.inputs.p, "from before", "the field follows memory: storage alone doesn't tell it");
  assert.equal(await going, true); routes[path] = list;
  assert.equal(s.draftOf("p"), "");
});

test("a 401 shows the login and keeps the draft and the text that didn't go", async () => {
  const s = fresh();
  s.enter();
  await s.load();
  s.setDraft("p", "half written");
  routes["/api/bots/p/messages"] = refuse(401, "Login required");
  assert.equal(await s.send("p", "half written"), false);
  assert.equal(s.auth, "login");
  assert.equal(s.sending.p?.state, "failed", "Retry after the login");
  assert.equal(s.draftOf("p"), "half written");
  assert.equal(saved.get("draft:p"), "half written", "kept in this browser too");
  assert.equal(FakeES.all[0].readyState, FakeES.CLOSED, "the stream is closed");
});

test("a logout anywhere makes every tab check its session", async () => {
  const s = fresh();
  s.enter();
  await s.load();
  routes["/api/session"] = { password: true, ok: false };
  calls.length = 0;
  FakeES.all[0].send({ type: "session" });
  await tick(); await tick();
  assert.deepEqual(calls, ["GET /api/session"]);
  assert.equal(s.auth, "login");
});

// ---- Ondata 4 ----
const { taskDraft } = await import("./taskdraft.svelte.ts");

test("messageGone: a routine with nothing to say leaves the chat, and only that", () => {
  const s = fresh(), m = (id: number) => ({ id, botId: "b", role: "routine", text: "x", question: null, error: false, fromBot: null, replyTo: null, thread: id, progress: false, at: id }) as any;
  s.messages.b = [m(1), m(2), m(3)];
  s.apply({ type: "messageGone", botId: "b", id: 2 });
  s.apply({ type: "messageGone", botId: "other", id: 3 });
  assert.deepEqual(s.messages.b.map((x) => x.id), [1, 3]);
});
test("taskDraft: set by events, \"\" replaces (final), cleared when the task ends; chat drafts untouched", async () => {
  const s = fresh();
  await s.load();
  for (const k of Object.keys(taskDraft)) delete taskDraft[+k];
  s.apply({ type: "taskDraft", id: 7, bot: "b", text: "…tail" });
  assert.equal(taskDraft[7], "…tail");
  assert.equal(s.drafts.b, undefined, "the chat's draft is the Bot's own");
  s.apply({ type: "taskDraft", id: 7, bot: "b", text: "" });
  assert.equal(taskDraft[7], "");
  s.apply({ type: "taskDraft", id: 7, bot: "b", text: "again" });
  s.apply({ type: "task", id: 7, bot: "b", status: "done" });
  assert.equal(7 in taskDraft, false);
  s.apply({ type: "taskDraft", id: 8, bot: "b", text: "x" });
  s.apply({ type: "task", id: 8, bot: "b", status: "running" });
  assert.equal(taskDraft[8], "x", "a running update keeps the live text");
});

test("retryTask: posts the new text (or {}), toasts, and leaves what is open alone; a refusal throws its message", async () => {
  const s = fresh();
  await s.load();
  routes["/api/tasks/5/retry"] = { id: 9 };
  s.tasksSel = 7; // opened while the answer was on its way
  assert.equal(await s.retryTask(5), 9);
  assert.equal(s.tasksSel, 7);
  assert.ok(s.toasts.at(-1)!.text.includes("#9"));
  routes["/api/tasks/6/retry"] = refuse(409, "Task is still open");
  await assert.rejects(s.retryTask(6, "new text"), /still open/);
  assert.equal(s.tasksSel, 7);
});

test("dismissFailed: the Bot's own failure goes at once, the day and the tasks are read again; a refusal throws its message", async () => {
  const s = fresh();
  await s.load();
  s.bots[0].failed = { run: 7, at: 1 };
  const j = { bot: s.bots[0].id, run: 7 } as Parameters<typeof s.dismissFailed>[0][0];
  routes["/api/failed/dismiss"] = refuse(403, "Only the user");
  await assert.rejects(s.dismissFailed([j]), /Only the user/);
  assert.ok(s.bots[0].failed);
  Object.assign(routes, { "/api/failed/dismiss": { ok: true }, "/api/day?since=": { runs: [], cards: [] }, "/api/tasks?all=1&since=": [{ id: 7, status: "failed", dismissed: true }] });
  await s.dismissFailed([j]);
  assert.equal(s.bots[0].failed, undefined); assert.equal(s.board?.[0].dismissed, true);
});

test("budget: PUT updates the Bot (also clearing to null); the budget event is a toast with the Bot's name", async () => {
  const s = fresh();
  await s.load();
  routes["/api/bots/b/budget"] = bot("b", { budgetUsd: 3 });
  await s.setBudget("b", 3);
  assert.equal(s.bot("b")!.budgetUsd, 3);
  routes["/api/bots/b/budget"] = bot("b", { budgetUsd: null });
  await s.setBudget("b", null);
  assert.equal(s.bot("b")!.budgetUsd, null);
  routes["/api/bots/b/budget"] = refuse(400, "Budget must be between 0.01 and 10000");
  await assert.rejects(s.setBudget("b", 99999), /between 0.01/);
  assert.equal(s.bot("b")!.budgetUsd, null);
  s.apply({ type: "budget", botId: "b", spentUsd: 3.17, budgetUsd: 3 });
  assert.equal(s.toasts.at(-1)!.text, "Budget alert: b used $3.17 of API-equivalent cost today, over its $3.00 daily budget. A subscription is not billed this way.");
});

const { away, awayLines } = await import("./away.svelte.ts");
const AWAY = { since: 1797500000000, tasks: { done: 3, failed: 1, cancelled: 0, items: [{ id: 123, title: "Fix login", status: "failed" as const }] }, approvalsExpired: 1, errors: 0, newMessages: 5, costUsd: 0.42 };

test("away: asked when a Bot opens, before the visit is recorded; failure = no card; dismiss; same Bot again is not asked", async () => {
  const s = fresh();
  for (const k of Object.keys(away)) delete away[k];
  routes["/api/state"] = state([bot("p", { primary: true, unread: true }), bot("b")]);
  routes["/api/bots/p/away"] = AWAY;
  routes["/api/bots/p/read"] = { ok: true };
  await s.load();
  const iAway = calls.indexOf("GET /api/bots/p/away"), iRead = calls.indexOf("POST /api/bots/p/read");
  assert.ok(iAway >= 0 && iRead > iAway, `away (${iAway}) before read (${iRead})`);
  assert.equal(away.p?.tasks.failed, 1);
  await s.open("p");
  assert.equal(calls.filter((c) => c === "GET /api/bots/p/away").length, 1, "same Bot: no second read (the card stays)");
  routes["/api/bots/b/away"] = new TypeError("down");
  await s.open("b");
  assert.equal(away.b, undefined, "an error is silent");
  s.dismissAway("p");
  assert.equal(away.p, null);
  routes["/api/bots/p/away"] = null; // the server saw the visit: nothing the next time
  await s.open("b"); await s.open("p");
  assert.equal(away.p, null);
});

test("awayLines: only what is above 0, plural right", () => {
  assert.deepEqual(awayLines(AWAY), ["4 tasks: 3 done, 1 failed", "1 approval expired", "5 new messages", "≈ $0.42 API-equivalent"]);
  assert.deepEqual(awayLines({ ...AWAY, tasks: { done: 0, failed: 1, cancelled: 0, items: [] }, approvalsExpired: 0, newMessages: 1, errors: 2, costUsd: null }), ["1 task: 1 failed", "2 errors", "1 new message"]);
  assert.deepEqual(awayLines({ since: 1, tasks: { done: 0, failed: 0, cancelled: 0, items: [] }, approvalsExpired: 0, errors: 0, newMessages: 0, costUsd: null }), []);
});

// ---- Threads ----
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
const thread = (id: number, more = {}) => ({ id, botId: "p", title: `T${id}`, at: id, lastAt: id, state: "closed", tasks: 0, openTasks: 0, cards: 0, bots: ["p"], costUsd: null, ...more });
async function chat() {
  saved.clear(); bodies.length = 0;
  routes = { "/api/state": state([bot("p", { primary: true }), bot("q")]), "/api/bots/p/messages": [msg(1, "p", { role: "user" }), msg(2, "p", { role: "user" }), msg(3, "p", { thread: 1 })],
    "/api/bots/q/messages": [], "/api/threads?bot=p": [thread(2), thread(1)], "/api/threads?bot=q": [], "/api/bots/p/messages?thread=1": [msg(1, "p", { role: "user" }), msg(3, "p", { thread: 1 })] };
  const s = new Store();
  await s.load(); await flush();
  return s;
}

test("destination: per Bot, kept with the draft in this browser; sending with everything shown goes back to a new thread", async () => {
  const s = await chat();
  assert.deepEqual(s.threadList.map((x) => [x.t.id, x.color]), [[2, 2], [1, 1]]);
  s.input = "go on"; s.aim(1);
  assert.equal(new Store().toOf("p"), 1, "a reload finds it");
  assert.equal(s.toOf("q"), null);
  routes["/api/bots/p/messages"] = { id: 9, botId: "p" };
  assert.equal(await s.send(), true);
  assert.deepEqual([bodies.at(-1).text, bodies.at(-1).thread, s.toOf("p"), saved.has("to:p")], ["go on", 1, null, false]);
  s.input = "new one"; await s.send();
  assert.ok(!("thread" in bodies.at(-1)));
});

test("a message that may have arrived goes again only by Send again, to its own thread and with its id, wherever you went meanwhile", async () => {
  const s = await chat();
  const posts = () => calls.filter((c) => c === "POST /api/bots/p/messages").length;
  s.showThread(1); await flush();
  s.input = "hi";
  routes["/api/bots/p/messages"] = refuse(502);
  const before = posts();
  await s.send();
  const first = s.sending.p!.clientId;
  // A, B, A; everything; another tab's choice; the composer's own menu; Retry on the same words.
  for (const go of [() => { s.showThread(2); s.showThread(1); }, () => s.showThread(2), () => s.showThread(null), () => s.followDraft({ key: "to:p", newValue: "2" } as StorageEvent), () => s.aim(null)]) {
    go(); await flush();
    assert.deepEqual([s.input, s.sending.p?.state, s.sending.p?.thread, s.sending.p?.clientId], ["hi", "unsure", 1, first]);
    assert.equal(await s.send(), false);
  }
  assert.equal(await s.retryText("p", "hi", 2), false);
  assert.equal(posts() - before, 1, "one POST");
  routes["/api/bots/p/messages"] = refuse(403, "Log in first");
  await s.resend("p");
  assert.equal(s.sending.p?.state, "unsure", "a refusal now says nothing of the first try");
  assert.match(s.sending.p!.error, /Log in first/);
  routes["/api/bots/p/messages"] = { id: 9, botId: "p" };
  assert.equal(await s.resend("p"), true);
  assert.deepEqual(bodies.slice(-3).map((x) => [x.thread, x.clientId]), [[1, first], [1, first], [1, first]]);
  assert.deepEqual([s.input, s.sending.p, s.toOf("p")], ["", undefined, null]);
});

test("a refused message can go to another thread: it's another message", async () => {
  const s = await chat();
  s.input = "hi"; s.aim(1);
  routes["/api/bots/p/messages"] = refuse(400);
  await s.send();
  const first = s.sending.p!.clientId;
  s.aim(2);
  assert.equal(s.sending.p, undefined, "the old error is about another message");
  await s.send();
  assert.deepEqual([bodies.at(-1).thread, bodies.at(-1).clientId === first], [2, false], "botd refuses one id for two threads");
});

test("one thread alone: its messages and destination; leaving it keeps the thread of a draft, and only then", async () => {
  const s = await chat();
  s.showThread(1); await flush();
  assert.deepEqual([s.onlyList?.map((m) => m.id), s.toOf("p"), s.shows(msg(4, "p", { thread: 1 })), s.shows(msg(5))], [[1, 3], 1, true, false]);
  s.apply({ type: "message", message: msg(6, "p", { thread: 2 }) }); s.apply({ type: "message", message: msg(7, "p", { thread: 1 }) });
  assert.deepEqual({ ...s.news }, { 2: 1 });
  routes["/api/bots/p/messages"] = { id: 9, botId: "p" };
  s.input = "more"; await s.send();
  assert.deepEqual([bodies.at(-1).thread, s.toOf("p")], [1, 1], "still in it, so the next one goes there too");
  s.input = "half a"; s.showThread(null);
  assert.deepEqual([s.only, s.toOf("p"), s.input, { ...s.news }], [null, 1, "half a", {}]);
  s.showThread(1); s.input = ""; s.showThread(null);
  assert.equal(s.toOf("p"), null);
  s.showThread(1); s.openChat("q");
  assert.equal(s.only, null, "another chat shows everything");
});

test("quote, retry and dismiss go to the thread of what they are about", async () => {
  const s = await chat();
  routes["/api/bots/p/messages"] = { id: 9, botId: "p" };
  s.addQuote("words", 2);
  assert.equal(s.toOf("p"), 2);
  s.input = "";
  await s.retryText("p", "again", 1);
  assert.deepEqual([bodies.at(-1).text, bodies.at(-1).thread], ["again", 1]);
  await s.dismissCard("p", 3);
  assert.deepEqual(bodies.at(-1), { text: "", answer: { messageId: 3, dismiss: true } });
  routes["/api/bots/p/messages"] = refuse(400, "no");
  await s.dismissCard("p", 3);
  assert.match(s.toasts.at(-1)!.text, /Couldn't dismiss: no/);
});

test("an approval for the whole request: the confirm says how far it goes, and it can be withdrawn", async () => {
  const s = await chat();
  const { askApprove, confirmState, WORK, WORK_DAYS } = await import("./confirm.svelte.ts");
  void askApprove("Dev", { title: "Push x" });
  assert.equal(confirmState.req!.text, "Push x");
  assert.equal(confirmState.req!.note, undefined);
  void askApprove("Dev", { title: `Push x\n\n${WORK}`, work: true }); // a Bot's text that looks like ours stays in the Bot's part
  assert.deepEqual([confirmState.req!.title, confirmState.req!.text, confirmState.req!.note, confirmState.req!.ok], ["Approve the whole request?", `Push x\n\n${WORK}`, WORK, "Approve for 3 days"]);
  // The yes says what the user was told; a no and an ordinary yes don't.
  routes["/api/bots/p/messages"] = { id: 9, botId: "p" };
  const sent = async (work: boolean, k: number) => {
    s.messages.p = [msg(5, "p", { question: { title: "Push x", options: ["Approve", "Deny"], approval: true, work } })]; s.answering = {};
    await s.answer("p", 5, k); return bodies.at(-1).answer;
  };
  assert.deepEqual([await sent(true, 0), await sent(true, 1), await sent(false, 0)], [{ messageId: 5, option: 0, workDays: WORK_DAYS }, { messageId: 5, option: 1 }, { messageId: 5, option: 0 }]);
  confirmState.req = null;
  routes["/api/messages/3/withdraw"] = {};
  assert.equal(await s.withdraw(3), true);
  routes["/api/messages/3/withdraw"] = refuse(409, "This approval is over already");
  assert.equal(await s.withdraw(3), false);
  assert.equal(s.toasts.at(-1)!.text, "This approval is over already");
});

test("the chat without the threads list works as before", async () => {
  const s = await chat();
  routes["/api/threads?bot=p"] = {}; // an odd answer; and a failed read
  s.threads = {}; await s.fetchThreads();
  delete routes["/api/threads?bot=p"]; await s.fetchThreads();
  assert.deepEqual([s.threadList, s.stale], [[], false]);
});

test("the Bridge shows one panel at a time, and a part of it with none", () => {
  const s = new Store(), open = () => [s.view, s.peek, s.tasksSel, s.usageOpen, s.nowOpen];
  s.loadBoard = s.loadDay = async () => {};
  s.openTask(5); assert.deepEqual(open(), ["bridge", null, 5, false, false]);
  s.openPeek("a"); assert.deepEqual(open(), ["bridge", "a", null, false, false]);
  s.openUsage(); assert.deepEqual(open(), ["bridge", null, null, true, false]);
  s.openNow(); assert.deepEqual(open(), ["bridge", null, null, false, true]);
  s.bridge("tasks", { st: "fail" }); assert.deepEqual([...open(), s.part, s.taskFilter], ["bridge", null, null, false, false, "tasks", { st: "fail", bot: "", week: false }]);
  s.taskFilter = { st: "fail", bot: "a", week: true };
  s.bridge("tasks", { st: "done" }); assert.deepEqual(s.taskFilter, { st: "done", bot: "", week: false }, "a number shows what it counts: every Bot, today");
  s.openTask(6); s.go("chat"); assert.deepEqual(open(), ["chat", null, null, false, false]);
  s.decisions(); assert.deepEqual([s.view, s.part, s.wantDecisions], ["bridge", "decide", true]);
});

test("your desk: the questions come in the order they were asked, not by when they expire; opening the Office reads what is to do", async () => {
  const s = new Store(), ask = (id: number, expiresAt?: number) => ({ id, title: "Go on?", options: ["Yes"], expiresAt });
  s.bots = [bot("a", { pending: [ask(3, 5)] as any }), bot("b", { pending: [ask(1), ask(2, 9)] as any })];
  assert.deepEqual([s.cards.map((c) => c.id), s.oldest.map((c) => c.id)], [[3, 2, 1], [1, 2, 3]]);
  routes["/api/pending"] = { items: [{ id: 4, state: "open", updatedAt: 1 }] };
  s.view = "office"; await s.loadOffice(); await flush(); assert.equal(s.pending?.items.length, 1);
});

test("the pending list: read again on its update and after every change, and a refused one says so", async () => {
  const s = new Store(), reads = () => calls.filter((c) => c === "GET /api/pending").length, item = { id: 4, state: "open", updatedAt: 1 };
  routes["/api/pending"] = { items: [item] }; // no grants: not the user's
  s.apply({ type: "pending" }); await s.read(async () => {}); const none = reads();
  assert.equal(s.pending, null, "only while the Bridge or the Office shows");
  s.view = "office"; s.apply({ type: "pending" }); await s.read(async () => {}); assert.deepEqual([reads() - none, s.pending!.items], [1, [item]]); s.pending = null;
  s.view = "bridge"; s.apply({ type: "pending" }); await s.read(async () => {});
  assert.deepEqual([reads() - none, s.pending], [2, { items: [item], grants: [] }]);
  routes["/api/pending/4"] = refuse(409, "x");
  assert.equal(await s.actPending(item as any, { action: "do" }), null);
  assert.deepEqual([reads() - none, s.toasts.at(-1)!.text], [3, "It was already changed elsewhere."]);
  routes["/api/pending/4"] = { ...item, state: "doing" };
  assert.equal((await s.actPending(item as any, { action: "do" }))!.state, "doing");
  assert.deepEqual(bodies.at(-1), { action: "do", seen: 1 }, "with the version it showed");
  routes["/api/pending"] = {}; await s.loadPending();
  assert.deepEqual([s.pending!.items.length, s.pendingFailed, s.stale], [1, true, false], "an odd answer keeps the last list");
  delete routes["/api/pending"]; delete routes["/api/pending/4"];
});

test("the Bridge shows a project only while it is active", () => {
  const s = new Store(), p = (id: string, archivedAt: number | null = null) => ({ id, archivedAt }) as never, on = (v: string) => { s.onlyProject = v; return s.bridgeProject; };
  assert.deepEqual([on("a"), on("none")], ["", ""], "no menu, no filter");
  s.projects = [p("a"), p("b", 5)];
  assert.deepEqual([on("a"), on("b"), on("none"), on("")], ["a", "", "none", ""]);
  s.onlyProject = "a"; s.projects = [p("a", 9), p("b")]; assert.equal(s.bridgeProject, "", "archived meanwhile: all of them");
});

test("on the Bridge the day is read again when a chat run starts or ends, not at every step of it", async () => {
  const s = fresh();
  await s.load();
  s.view = "bridge"; s.upsertBot(bot("p", { primary: true }) as never);
  let days = 0; s.fetchDay = async () => { days++; };
  const step = async (working: boolean, status?: string) => { s.apply({ type: "status", botId: "p", working, status }); await tick(); await tick(); return days; };
  assert.deepEqual([await step(true, "Thinking"), await step(true, "Reading"), await step(false)], [1, 1, 2]);
});

// ---- Projects ----
const proj = (id: string, more = {}) => ({ id, name: id.toUpperCase(), folder: null, notes: "", bots: [], files: [], plan: null, archivedAt: null, revision: 1, createdAt: 1, updatedAt: 1, requests: 0, lastAt: null, costUsd: null, ...more });
const stale = (project: object) => Object.assign(refuse(409, "changed"), { project });

test("projects: at every start this browser's are sent, one by one, and its copy is never written; one that fails stops no other", async () => {
  await chat();
  const text = JSON.stringify([{ name: "Old", bots: [], files: [], tasks: [] }, { name: "Two", bots: [] }]);
  saved.set("projects.v1", text); saved.set("plan:Old", "[]");
  const before = [...saved];
  routes["/api/projects"] = { projects: [proj("a")], threads: { 1: "a" } };
  const start = async (answer: unknown) => { bodies.length = 0; routes["/api/projects/import"] = answer; const s = new Store(); await Promise.all([s.load(), s.load()]); await flush(); return s; };
  let s = await start(refuse(500, "broken"));
  assert.deepEqual(bodies.map((b) => b.name), ["Old", "Two"], "two loads at the start, sent once");
  assert.match(s.fromBrowser.join(), /“Old” is still only in this browser: broken.*“Two”/);
  s = await start(new TypeError("offline"));
  assert.equal(bodies.length, 1, "no answer for one: the others wait too");
  assert.match(s.fromBrowser[0], /^2 projects are still only in this browser/);
  s = await start({ outcome: "already", project: proj("a"), skipped: { files: 0, tasks: 0, steps: 0 } });
  assert.deepEqual([bodies.length, s.fromBrowser.length, s.toasts.length], [2, 0, 0]);
  assert.deepEqual([...saved], before);
  saved.set("projects.v1", '[{"name":{"toString":1}},{"name":"Good"}]');
  s = await start({ outcome: "created", project: proj("a"), skipped: { files: 0, tasks: 0, steps: 0 } });
  assert.deepEqual([bodies.length, bodies[1]?.name], [2, "Good"], "a name that is no text stops no other");
  const get = localStorage.getItem;
  try {
    localStorage.getItem = (k) => { if (k === "projects.v1") throw new Error("denied"); return get(k); };
    s = await start(refuse(500));
    assert.deepEqual([bodies.length, s.fromBrowser], [0, ["Can't read the projects kept in this browser. Nothing was changed there."]]);
  } finally { localStorage.getItem = get; }
});

test("a new thread's project: kept with the draft, sent once, then none; Send again uses the first try's", async () => {
  const s = await chat();
  routes["/api/projects"] = { projects: [proj("a"), proj("b"), proj("z", { archivedAt: 5 })], threads: { 1: "a" } };
  await s.fetchProjects();
  s.setToProject("p", "a");
  const again = new Store(); again.projects = s.projects;
  assert.equal(again.toProjectOf("p"), "a", "a reload finds it");
  s.setToProject("p", "z");
  assert.equal(s.toProjectOf("p"), null, "archived: none");
  s.setToProject("p", "a");
  s.input = "hi";
  routes["/api/bots/p/messages"] = refuse(400);
  await s.send();
  const first = bodies.at(-1);
  assert.equal(first.project, "a");
  await s.resend("p");
  assert.equal(bodies.at(-1).clientId, first.clientId, "same words, same place: same message");
  s.setToProject("p", "b");
  routes["/api/bots/p/messages"] = refuse(502);
  await s.send();
  const unsure = bodies.at(-1);
  assert.equal(unsure.project, "b"); assert.notEqual(unsure.clientId, first.clientId);
  s.setToProject("p", "a");
  routes["/api/bots/p/messages"] = { id: 9, botId: "p" };
  assert.equal(await s.resend("p"), true);
  assert.deepEqual([bodies.at(-1).project, bodies.at(-1).clientId], ["b", unsure.clientId]);
  assert.deepEqual([s.toProjectOf("p"), saved.has("in:p")], [null, false]);
  s.setToProject("p", "a"); s.aim(1); s.input = "in the thread"; await s.send();
  assert.ok(!("project" in bodies.at(-1)), "a thread that is there has its own");
});

test("a project changed elsewhere: the change is made again on theirs; past requests are asked again", async () => {
  const s = await chat();
  routes["/api/projects"] = { projects: [proj("a")], threads: {} };
  await s.fetchProjects();
  const seen: string[][] = [];
  routes["/api/projects/a"] = stale(proj("a", { revision: 7, bots: ["q"] }));
  await assert.rejects(s.editProject("a", (p) => { seen.push([...p.bots]); return seen.length > 1 ? (routes["/api/projects/a"] = refuse(400, "enough"), { bots: [...p.bots, "p"] }) : { bots: ["p"] }; }), /enough/);
  assert.deepEqual([seen, bodies.at(-1)], [[[], ["q"]], { bots: ["q", "p"], revision: 7 }]);
  routes["/api/projects/a"] = proj("a", { revision: 8, folder: "/x", earlier: 3 });
  await s.setFolder("a", "/x");
  routes["/api/projects/a/adopt"] = stale(proj("a", { revision: 9, folder: "/y" }));
  await s.adopt("a");
  assert.equal(bodies.at(-1).revision, 8);
  assert.deepEqual({ ...s.earlier.a }, { count: null, folder: "/y", revision: 9, again: true });
  routes["/api/projects/a/adopt"] = { threads: [1, 2] };
  await s.adopt("a");
  assert.equal(bodies.at(-1).revision, 9);
  assert.equal(s.earlier.a, undefined);
});

const drafts = () => [...saved.keys()].filter((k) => k.startsWith("notes:") && "text" in JSON.parse(saved.get(k)!)); // the marks of settled ones aside
test("notes: one request at a time, a conflict keeps both texts, and what isn't saved survives a reload", async () => {
  const { store } = await import("./store.svelte.ts");
  const { ProjectNotes } = await import("./projectnotes.svelte.ts");
  await chat(); // its routes: a store of an earlier test that still tries to load must succeed, or it tries for ever
  store.projects = [proj("n", { notes: "old" })] as any;
  routes["/api/projects"] = { projects: [proj("n", { notes: "old" })], threads: {} };
  const n = new ProjectNotes(store.projects![0]);
  const slow = deferred<unknown>();
  routes["/api/projects/n"] = slow.promise;
  n.write("mine"); const save = n.save();
  await tick();
  n.write("mine, longer"); void n.save();
  await tick();
  assert.equal(bodies.length, 1);
  routes["/api/projects/n"] = stale(proj("n", { revision: 5, notes: "theirs" }));
  routes["/api/projects"] = { projects: [proj("n", { revision: 5, notes: "theirs" })], threads: {} };
  slow.resolve(proj("n", { revision: 2, notes: "mine" }));
  await save;
  assert.deepEqual([bodies.map((b) => b.notes), n.theirs, n.text], [["mine"], "theirs", "mine, longer"]);
  const later = new ProjectNotes(proj("n", { revision: 5, notes: "theirs" }) as any);
  assert.equal(later.text, "mine, longer", "after a reload it is still here");
  await flush();
  assert.equal(later.theirs, "theirs");
  routes["/api/projects/n"] = proj("n", { revision: 6, notes: "mine, longer" });
  await later.keepMine();
  assert.deepEqual([later.st, later.theirs, drafts()], ["saved", null, []]);
  later.follow(proj("n", { revision: 7, notes: "newer" }) as any);
  assert.equal(later.text, "newer");
});

test("notes: a read that fails after a save is no conflict", async () => {
  const { store } = await import("./store.svelte.ts");
  const { ProjectNotes } = await import("./projectnotes.svelte.ts");
  await chat();
  store.projects = [proj("n", { notes: "old" })] as any;
  routes["/api/projects"] = { projects: store.projects, threads: {} };
  const n = new ProjectNotes(store.projects![0]);
  const slow = deferred<unknown>();
  routes["/api/projects/n"] = slow.promise;
  n.write("mine"); const save = n.save(); await flush();
  routes["/api/projects"] = refuse(500);
  slow.resolve(proj("n", { revision: 2, notes: "mine" }));
  await save;
  n.follow(store.projects![0]);
  assert.deepEqual([n.st, n.theirs, n.text], ["saved", null, "mine"]);
  n.write("more"); await n.save();
  assert.deepEqual([n.st, n.theirs, n.kept, drafts().length], ["failed", null, true, 1], "it can't tell what is there: nothing is sent, the text stays");
});

for (const revision of [2, 3]) test(`notes: after a restore the server's text, at revision ${revision}, is never replaced without asking`, async () => {
  const { store } = await import("./store.svelte.ts");
  const { ProjectNotes } = await import("./projectnotes.svelte.ts");
  await chat();
  const page = proj("n", { notes: "new base", revision: 3 }), restored = proj("n", { notes: "original", revision });
  store.projects = [page] as any;
  routes["/api/projects"] = { projects: [page], threads: {} };
  routes["/api/projects/n"] = new TypeError("offline");
  const n = new ProjectNotes(page as any);
  n.write("draft"); await n.save();
  assert.equal(n.st, "failed");
  // Restored, and the page still has what it read before
  routes["/api/projects"] = { projects: [restored], threads: {} };
  routes["/api/projects/n"] = proj("n", { notes: "draft", revision: revision + 1 });
  bodies.length = 0;
  await n.save();
  const reloaded = new ProjectNotes(restored as any); await flush();
  for (const x of [n, reloaded]) assert.deepEqual([bodies.length, x.theirs, x.text], [0, "original", "draft"]);
});

test("notes: each page keeps its own unsaved text; a reload finds them all, one after the other", async () => {
  const { store } = await import("./store.svelte.ts");
  const { ProjectNotes } = await import("./projectnotes.svelte.ts");
  await chat();
  const at = (notes: string, revision: number) => { const p = proj("n", { notes, revision }); routes["/api/projects"] = { projects: [p], threads: {} }; store.projects = [p] as any; return p as any; };
  const p = at("old", 1), a = new ProjectNotes(p), b = new ProjectNotes(p);
  const slow = deferred<unknown>();
  routes["/api/projects/n"] = slow.promise;
  a.write("from A"); const save = a.save(); await flush();
  b.write("from B");
  slow.resolve(at("from A", 2)); await save;
  assert.equal(drafts().length, 1, "A is saved: only its own is gone");
  const c = new ProjectNotes(at("from A", 2)); await flush();
  assert.deepEqual([c.text, c.theirs], ["from B", "from A"]);
  c.write("from B, and C"); // the one it came from is taken over, not asked about again
  const d = new ProjectNotes(at("from A", 2)); await flush();
  assert.deepEqual([d.text, d.theirs], ["from B, and C", "from A"]);
  d.takeTheirs(); await flush();
  assert.deepEqual([d.text, d.theirs, drafts()], ["from A", null, []]);
  // Two that nobody saved: both come back
  routes["/api/projects/n"] = new TypeError("offline");
  const e = new ProjectNotes(p), f = new ProjectNotes(p);
  e.write("one"); await tick(); await new Promise((r) => setTimeout(r, 3)); f.write("two");
  const g = new ProjectNotes(at("from A", 2)); await flush();
  assert.equal(g.text, "two"); g.takeTheirs(); await flush();
  assert.deepEqual([g.text, g.theirs], ["one", "from A"]); g.takeTheirs();
  const set = localStorage.setItem;
  try { localStorage.setItem = () => { throw new Error("full"); }; g.write("x"); assert.equal(g.kept, false, "not kept here: it isn't promised"); } finally { localStorage.setItem = set; }
});

/** Notes on a server that keeps them, and pages of one browser. `lost`: a write arrives, its answer doesn't. */
async function notesWorld(notes: string) {
  const { store } = await import("./store.svelte.ts");
  const { ProjectNotes } = await import("./projectnotes.svelte.ts");
  await chat();
  const w = { notes, revision: 1, down: false, lost: false, patches: 0, hear: [] as ((e: object) => void)[] };
  const now = () => proj("n", { notes: w.notes, revision: w.revision }) as any;
  Object.defineProperty(routes, "/api/projects", { enumerable: true, configurable: true, get: () => (w.down ? new TypeError("offline") : { projects: [now()], threads: {} }) });
  Object.defineProperty(routes, "/api/projects/n", { enumerable: true, configurable: true, get: () => {
    w.patches++;
    const b = bodies.at(-1);
    if (b.revision !== w.revision) return stale(now());
    w.notes = b.notes; w.revision++;
    return w.lost ? new TypeError("no answer") : now();
  } });
  const page = async () => {
    (globalThis as any).addEventListener = (type: string, f: (e: object) => void) => { if (type === "storage") w.hear.push(f); };
    store.projects = [now()];
    const n = new ProjectNotes(now()); delete (globalThis as any).addEventListener;
    await flush();
    return n;
  };
  /** What the other pages hear of the changes `f` makes to the browser's storage. */
  const heard = async (f: () => unknown) => {
    const before = new Map(saved); await f(); await flush();
    for (const k of new Set([...before.keys(), ...saved.keys()])) if (before.get(k) !== saved.get(k)) for (const h of w.hear) h({ key: k, oldValue: before.get(k) ?? null, newValue: saved.get(k) ?? null });
    await flush();
  };
  const set = (text: string) => { w.notes = text; w.revision++; }; // another device
  return { w, page, heard, set, now };
}

for (const events of [true, false]) for (const last of ["online", "new"]) test(`notes: a draft another tab settled is over in its own tab too (${events ? "told" : "asleep meanwhile"}, then "${last}")`, async () => {
  const { w, page, heard, now } = await notesWorld("online");
  const a = await page();
  w.down = true; a.write("draft"); await a.save(); w.down = false;
  if (!events) w.hear.length = 0;
  let b!: typeof a;
  await heard(async () => { b = await page(); });
  assert.deepEqual([w.notes, b.st, a.text === "draft"], ["draft", "saved", !events], "opened after, it goes on with the draft and saves it");
  await heard(async () => { b.write(last); await b.save(); });
  w.patches = 0;
  await heard(() => a.save()); a.follow(now()); // back on line
  const c = await page();
  assert.deepEqual([w.notes, w.patches, a.text, a.theirs, a.st === "failed", c.text, c.theirs], [last, 0, last, null, false, last, null]);
});

test("notes: what was typed after another tab took the draft over is kept, and asked about", async () => {
  const { w, page, heard, now } = await notesWorld("online");
  const a = await page();
  w.down = true; a.write("draft"); await a.save(); w.down = false;
  const hear = w.hear.splice(0);
  await page(); // saves "draft"
  a.write("draft and more"); w.hear = hear;
  const b = await page();
  assert.deepEqual([b.text, b.theirs], ["draft and more", "draft"]);
  await heard(() => b.takeTheirs()); a.follow(now());
  assert.deepEqual([a.text, a.theirs, w.notes], ["draft", null, "draft"], "decided there: over here");
});

test("notes: typed on a draft that was settled, with the first text back on the server: asked, not written", async () => {
  const { w, page } = await notesWorld("online");
  const a = await page();
  w.down = true; a.write("draft"); await a.save(); w.down = false; w.hear.length = 0;
  const b = await page(); b.write("online"); await b.save();
  w.patches = 0;
  a.write("draft and more"); await a.save();
  assert.deepEqual([w.patches, w.notes, a.theirs, a.text], [0, "online", "online", "draft and more"]);
});

test("notes: saved but the answer was lost, then put back elsewhere: neither the page nor a reload writes it again by itself", async () => {
  const { w, page, set } = await notesWorld("online");
  const a = await page();
  w.lost = true; a.write("draft"); await a.save(); w.lost = false;
  assert.deepEqual([w.notes, a.st], ["draft", "failed"]);
  set("online"); w.patches = 0;
  await a.save(); const b = await page();
  for (const x of [a, b]) assert.deepEqual([x.text, x.theirs, w.patches, w.notes], ["draft", "online", 0, "online"]);
  await b.keepMine();
  assert.equal(w.notes, "draft", "the user's choice is written");
});

test("notes: a lost answer and nothing else: it is there, no second write", async () => {
  const { w, page } = await notesWorld("online");
  const a = await page();
  w.lost = true; a.write("draft"); await a.save(); w.lost = false; w.patches = 0;
  await a.save();
  assert.deepEqual([w.patches, a.st, a.theirs, drafts()], [0, "saved", null, []]);
});

test("notes: a draft of a page that is gone is saved when nothing changed; another field changed while typing asks nothing", async () => {
  const { w, page } = await notesWorld("online");
  const a = await page();
  w.down = true; a.write("draft"); await a.save(); w.down = false; w.hear.length = 0;
  const b = await page();
  assert.deepEqual([w.notes, b.st, b.theirs], ["draft", "saved", null]);
  b.write("draft 2"); w.revision += 3; await b.save(); // its Bots, say
  assert.deepEqual([w.notes, b.st, b.theirs], ["draft 2", "saved", null]);
});

test("messages that changed thread: the chat, the thread shown alone and the draft follow", async () => {
  const s = await chat();
  s.messages.p = [msg(1, "p"), msg(2, "p"), msg(3, "p", { thread: 2 })];
  s.showThread(2); s.input = "a draft"; await flush();
  s.apply({ type: "threads", moved: { 2: 1, 3: 1 } }); await flush();
  assert.deepEqual([s.messages.p.map((m) => m.thread), s.only, s.toOf("p"), s.input], [[1, 1, 1], 1, 1, "a draft"]);
  s.apply({ type: "threads", moved: { 3: 3 } }); await flush();
  assert.deepEqual([s.messages.p.map((m) => m.thread), s.only], [[1, 1, 3], 1]);
});

test("a chat that isn't loaded yet doesn't wait for a load that gets no answer, nor for its threads; updates still go on top", async () => {
  const s = fresh(); await s.load(); s.connect();
  const never = new Promise(() => {}), stuck = deferred<object>();
  Object.assign(routes, { "/api/projects": stuck.promise, "/api/threads?bot=b": never });
  void s.load(); await tick(); // after a wake: it hangs, and what comes next used to stay in line behind it
  void s.open("b"); await tick();
  FakeES.all.at(-1)!.send({ type: "message", message: msg(6, "b"), bot: bot("b") });
  await new Promise((r) => later(r, 1100));
  assert.deepEqual(s.messages.b?.map((m) => m.id), [5]);
  stuck.resolve({ projects: [], threads: {} }); await tick(); await tick();
  assert.deepEqual(s.messages.b?.map((m) => m.id), [5, 6]);
});

test("a task's result that gets no answer ends in 'failed', with its Try again", async () => {
  const s = fresh(), real = AbortSignal.timeout, over = new AbortController(), fetched = globalThis.fetch;
  AbortSignal.timeout = () => over.signal;
  globalThis.fetch = ((_: string, i?: RequestInit) => new Promise((_ok, no) => i?.signal?.addEventListener("abort", () => no(new Error("timeout"))))) as typeof fetch;
  try { const read = s.loadResult(9); assert.equal(s.results[9], "loading"); over.abort(); await Promise.race([read, new Promise((r) => later(r, 50))]); assert.equal(s.results[9], "failed"); }
  finally { AbortSignal.timeout = real; globalThis.fetch = fetched; }
});

test("the Office: a run that stepped aside tells what it does from the first load, and the calendar is read again only when a routine changes", async () => {
  const s = fresh(), r = (name: string) => [{ id: "r", name, enabled: true, next_run_at: 9 }], reads = () => asked.filter((u) => u.endsWith("/routines")).length, asked: string[] = [], fetched = globalThis.fetch;
  routes["/api/state"] = { ...state([bot("p", { primary: true, working: true, active: 2, run: 5, does: "reading", doesSince: 3, aside: [{ run: 4, thread: null, status: "", since: 1, does: "testing", doesSince: 2 }] }), bot("b")]), office: true };
  Object.assign(routes, { "/api/tasks?all=1&since=": [], "/api/day?since=": { runs: [], cards: [] }, "/api/bots/p/routines": r("One"), "/api/bots/b/routines": [] });
  globalThis.fetch = ((u: string, i?: RequestInit) => { asked.push(String(u)); return fetched(u, i); }) as typeof fetch;
  try {
    await s.load(); s.connect(); assert.deepEqual([s.doing[5].does, s.doing[4].does, s.doing[4].since], ["reading", "testing", 2]);
    s.go("office"); await s.loadOffice(); await flush(); assert.deepEqual([s.plans?.p[0].name, s.plans?.b, reads()], ["One", [], 2]);
    FakeES.all[0].send({ type: "activity", bot: "p", run: 5, task: false, does: "coding", since: 6 }); await flush(); assert.equal(reads(), 2);
    routes["/api/bots/p/routines"] = r("Two"); FakeES.all[0].send({ type: "routine", botId: "p", id: "r", enabled: true }); await flush(); await flush(); assert.equal(s.plans?.p[0].name, "Two");
    routes["/api/bots/b/routines"] = { error: "a proxy's page" }; await s.fetchPlans(); assert.equal(s.plans, null, "one that can't be read: the next one isn't known");
  } finally { globalThis.fetch = fetched; delete routes["/api/bots/p/routines"]; delete routes["/api/bots/b/routines"]; }
});

test("the Office: what a run does comes from the stream, and a task's change is heard once, whoever tells it first", async () => {
  const s = fresh(), job = (status: string) => ({ id: 7, bot: "b", asker: "p", status, createdAt: 1, startedAt: 1, finishedAt: null });
  routes["/api/state"] = { ...state([bot("p", { primary: true }), bot("b")]), office: true };
  Object.assign(routes, { "/api/tasks?all=1&since=": [job("queued")], "/api/day?since=": { runs: [], cards: [] } });
  await s.load(); s.connect(); s.go("office"); await s.loadOffice(); await flush();
  assert.equal(s.office, true); s.moved = [];
  routes["/api/tasks?all=1&since="] = [job("running")];
  await s.fetchBoard(); // the read is faster than the update
  FakeES.all[0].send({ type: "task", id: 7, bot: "b", status: "running" }); FakeES.all[0].send({ type: "task", id: 7, bot: "b", status: "running" });
  assert.deepEqual(s.moved, [{ id: 7, status: "running" }]);
  FakeES.all[0].send({ type: "activity", bot: "b", run: 7, task: true, does: "testing", since: 5 });
  await flush(); // updates wait for the reads they cross
  assert.deepEqual([s.doing[7].does, s.doing[7].since], ["testing", 5]);
  FakeES.all[0].send({ type: "task", id: 7, bot: "b", status: "done" });
  await flush();
  assert.equal(s.doing[7], undefined, "over: nothing is left of it");
  await flush();
});

test("a meeting that started by itself is told once, not at its turns nor after a reconnection", async () => {
  const s = fresh(), at = (m: object | null) => { routes["/api/state"] = { ...state([bot("p", { primary: true })]), meeting: m }; };
  at(null);
  await s.load();
  s.connect();
  const send = (e: object) => FakeES.all[0].send({ type: "meeting", state: "running", turn: 1, turns: 4, ...e }), told = () => s.toasts.filter((t) => t.text === "A meeting started by itself.").length;
  send({ id: 6, auto: null });
  assert.equal(told(), 0, "you started that one");
  send({ id: 6, auto: "asked" });
  assert.deepEqual(s.toasts.map((t) => t.text), [`${s.primary!.name} opened a meeting for you.`]);
  s.toasts = [];
  send({ id: 7, auto: "before" });
  assert.equal(told(), 1);
  s.toasts[0].action?.run();
  assert.deepEqual([s.meetingOpen, s.meetingId], [true, 7]);
  s.meetingOpen = false; s.toasts = [];
  send({ id: 7, auto: "before" }); send({ id: 7, auto: "before", turn: 2 });
  at({ id: 7, turn: 2, turns: 4, auto: "before" });
  await s.load();
  send({ id: 7, auto: "before", turn: 3 });
  assert.equal(told(), 0);
  at({ id: 9, turn: 2, turns: 4, auto: "stuck" }); // it began while this page was away: its start is no news any more
  await s.load();
  send({ id: 9, auto: "stuck", turn: 3 });
  assert.equal(told(), 0);
});

test("a meeting: where it is comes with the state and the updates; its end is told, unless it's on show", async () => {
  const s = fresh();
  routes["/api/state"] = { ...state([bot("p", { primary: true })]), meeting: { id: 7, turn: 2, turns: 4 } };
  await s.load();
  s.connect();
  assert.deepEqual({ ...s.meeting }, { id: 7, turn: 2, turns: 4 }, "also after a reload");
  const send = (e: object) => FakeES.all[0].send({ type: "meeting", id: 7, turns: 4, ...e }), rev = s.meetingRev;
  send({ state: "running", turn: 3 });
  assert.equal(s.meeting?.turn, 3);
  assert.equal(s.meetingRev, rev + 1, "the window reads again");
  s.openMeeting();
  assert.deepEqual([s.meetingOpen, s.meetingId], [true, 7]);
  send({ state: "done", turn: 5 });
  assert.equal(s.meeting, null);
  assert.equal(s.toasts.length, 0);
  s.meetingOpen = false;
  send({ state: "running", turn: 1 });
  send({ state: "done", turn: 5 });
  assert.equal(s.toasts[0].action?.label, "Open");
  s.toasts[0].action?.run();
  assert.deepEqual([s.meetingOpen, s.meetingId], [true, 7]);
});

test("the page beside the chat: asked for by a message sent there while it is open, and gone with the view", async () => {
  const s = fresh(); await s.load();
  routes["/api/bots/p/messages"] = { ...msg(9), at: 777 }; routes["/api/bots/b/messages"] = { ...msg(10, "b"), at: 888 };
  s.setDraft("p", "before"); await s.send("p"); s.openPage(3, "Prices");
  assert.deepEqual([s.panel, s.pageOpen?.id, s.pageAsked], ["page", 3, null], "what was written before doesn't count");
  s.setDraft("b", "to another"); await s.send("b"); assert.equal(s.pageAsked, null);
  s.setDraft("p", "sort it"); await s.send("p"); assert.equal(s.pageAsked, 777, "the server's time");
  s.openPage(3, "Prices"); assert.equal(s.pageAsked, 777); await s.open("b"); s.openPage(3, "Prices"); assert.equal(s.pageAsked, null, "from another chat"); await s.open("p"); s.openPage(3, "Prices"); s.setDraft("p", "again"); await s.send("p"); s.openPage(4, "Other"); assert.equal(s.pageAsked, null, "another page");
  s.messages.p = [{ ...msg(8), question: { options: ["Yes", "No"], picked: null } } as unknown as Message]; assert.equal(await s.answer("p", 8, 0), true); assert.equal(s.pageAsked, 777, "a card answered is asking too");
  s.showDetails(); assert.deepEqual([s.panel, s.pageOpen], ["details", null]);
  s.openPage(3, "Prices"); assert.equal(s.panel, "page"); s.closePanel(); assert.deepEqual([s.panel, s.pageOpen], [null, null]);
  s.openPage(3, "Prices"); s.pageOver = true; assert.equal(s.chatVisible(), false, "a chat under it is not read"); s.pageOver = false; s.go("bridge"); assert.equal(s.pageOpen, null);
});

test("a page asked about goes in the draft of that chat, which the panel then follows; not over a message on its way", async () => {
  const s = fresh(); await s.load(); const page = { id: 3, name: "Prices" }, line = "Attachment: Prices\nFile path: /pages/3/Prices.html\n";
  s.setDraft("b", "Sort it"); s.openPage(3, "Prices"); await s.open("b"); const opened = s.pageOpen;
  assert.equal(s.askPage("b", page), true); assert.deepEqual([s.draftOf("b"), s.toWrite, s.pageOpen?.chat], [`Sort it\n\n${line}`, true, "b"]); assert.equal(s.pageOpen, opened, "its link was not pressed");
  routes["/api/bots/b/messages"] = { ...msg(12, "b"), at: 999 }; assert.equal(await s.send("b"), true); assert.deepEqual([s.pageAsked, bodies.at(-1).text], [999, `Sort it\n\n${line}`.trim()]);
  s.toWrite = false;
  for (const state of ["busy", "unsure"] as const) { s.setDraft("p", "x"); s.sending.p = { text: "x", state, error: "" }; assert.equal(s.askPage("p", page), false); assert.deepEqual([s.draftOf("p"), s.toWrite], ["x", false]); delete s.sending.p; }
  assert.equal(s.askPage("nobody", page), false);
});

test("the bell of an update: kept on this device, and with a full storage it still doesn't ring twice", () => {
  const s = new Store(), set = localStorage.setItem; s.officeBell = "aaaaaaa"; assert.equal(new Store().officeBell, "aaaaaaa");
  try { localStorage.setItem = () => { throw new Error("full"); }; s.officeBell = "bbbbbbb"; assert.equal(s.officeBell, "bbbbbbb"); } finally { localStorage.setItem = set; }
});

test("halted: told by the state, follows a \"settings\" update, and Resume turns it off", async () => {
  const s = fresh(), on = { ...(routes["/api/state"] as object), halted: true };
  routes["/api/state"] = on;
  await s.load();
  assert.equal(s.halted, true);
  routes["/api/state"] = { ...on, halted: false };
  s.apply({ type: "settings" });
  await tick();
  assert.equal(s.halted, false);
  routes["/api/state"] = on;
  s.apply({ type: "settings" });
  await tick();
  assert.equal(s.halted, true);
  await s.unhalt(); // refused: still on, and said
  assert.deepEqual([s.halted, s.toasts.length], [true, 1]);
  routes["/api/settings"] = { settings: [], telegram: { on: false } };
  await s.unhalt();
  assert.equal(s.halted, false);
});
