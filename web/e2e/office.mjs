// The Office (ADR 0030): mock API + SSE over the built app, an invented team. Needs `npm run build`; Playwright via env PW, axe-core via env AXE (optional). Screenshots to $SHOTS.
// Run: node e2e/office.mjs [states|looks|small|relay|live|calm|lost|leak|quiet60|names|asks|trades|reach|card|phone|touch|fill|cpu ...]   (none = all; cpu goes last, alone)
// To look at it yourself: node e2e/office.mjs serve   (one address for each scenario, until Ctrl+C)
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import { execFileSync } from "node:child_process";
const args = process.argv.slice(2), dist = new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS ?? "shots";
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" }, MIN = 60_000;
const json = (r, v, s = 200) => r.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(v)), wait = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : JSON.stringify(x)?.slice(0, 900)); };

const SECRET = "sk-not-a-real-key-123"; // in every field the Office must never show
const TEAM = [["lead", "SuperBot", "#f5f5f5", "waddle", "claude"], ["arch", "Architect", "#3b82f6", "gem", "claude"], ["dev", "Developer", "#e8702e", "square", "codex"], ["rev", "Reviewer", "#4fb5a5", "drop", "codex"], ["des", "Designer", "#a855f7", "cloud", "claude"],
  ["sys", "SysAdmin", "#8a8f9c", "gear", "claude"], ["home", "Home", "#e64a9c", "jelly", "claude"], ["res", "Research", "#e9a23b", "peanut", "pi"], ["biz", "Business", "#e5484d", "onigiri", "claude"], ["pers", "Personal", "#9a6b3f", "bean", "claude"],
  ["x1", "Translator", "#4cc06a", "pebble", "claude"], ["x2", "Support", "#38a3d8", "jelly", "claude"], ["x3", "Archivist", "#b08968", "square", "claude"], ["x4", "Tester", "#7c6cf0", "heart", "codex"], ["x5", "Writer", "#d9775f", "drop", "claude"]];

/** A server with a day in it. Everything in `w` can change while it runs; `w.task`, `w.does` and `w.chat` also tell the page, as the real one does. */
function world(name = "day") {
  const at = Date.now(), w = { bots: [], tasks: [], cards: [], runs: [], paused: {}, harnesses: ["claude", "codex", "pi"], night: null, down: false, calls: [], sse: new Set(), office: true, say: name === "empty" ? SECRET : "All done" };
  const T = (id, asker, bot, title, ago, o = {}) => { const t = { id, asker, bot, botName: null, origin: null, thread: 1, status: ago === null ? "queued" : "running", text: SECRET, error: null, title, project: "Import tool", dir: `/x/${SECRET}`, repo: null, lock: null, model: null, harness: null, session: null, after: null, continues: null, kind: null,
    priority: 0, timeout: null, attempts: 1, nested: false, createdAt: at - ((ago ?? 0) + 1) * MIN, startedAt: ago === null ? null : at - ago * MIN, finishedAt: null, phase: SECRET, updatedAt: at, does: null, doesSince: null, ...o }; w.tasks.push(t); return t; };
  const past = (id, asker, bot, title, ago, took, o = {}) => T(id, asker, bot, title, ago + took, { status: "done", finishedAt: at - ago * MIN, phase: null, ...o });
  const at_ = (id, does, ago) => Object.assign(w.tasks.find((t) => t.id === id), { does, doesSince: at - ago * MIN });
  const chat = (bot, does, ago) => w.runs.push({ bot, from: at - (ago + 1) * MIN, to: null, costUsd: null, thread: 1, failed: false, run: 9000 + w.runs.length, does, doesSince: at - ago * MIN });
  const card = (id, bot, kind, title, ago) => w.cards.push({ id, bot, kind, title, at: at - ago * MIN, thread: 1, answer: null });
  w.team = (n, hidden = true) => { w.bots = TEAM.slice(0, n).map(([id, name, color, shape, harness]) => ({ id, name, color, shape, harness, hidden: false, person: w.people?.[id] ?? null })); if (hidden) w.bots.push({ id: "old", name: "Retired", color: "#4cc06a", shape: "gear", harness: "claude", hidden: true }); };
  const PEOPLE = { arch: "Ada", dev: "Gino Segfault", rev: "Mira", des: "Nina NullPointer", sys: "Bobby Tables", home: "Tilda", res: "Hugo", biz: "Otto Overflow", pers: "Pina Prompt", x1: "Yuki", x2: "Zoe", x3: "Emil", x4: "Rita Regex", x5: "Noor" };
  const history = () => { past(401, "lead", "res", "Compare three backup tools", 351, 29); past(402, "lead", "arch", "Spec for bulk import", 298, 44); past(403, "lead", "dev", "Build bulk import", 204, 92, { after: 402 }); past(404, "lead", "rev", "Review bulk import", 181, 21, { after: 403, kind: "review" });
    past(405, "lead", "dev", "Fix the two review notes", 138, 41, { continues: 403 }); past(410, "lead", "des", "Design review of the import page", 63, 27); past(407, "home", "home", "Weekly energy report", 326, 6, { project: null }); past(399, "lead", "biz", "Prices of five rivals", 95, 18, { project: "Spring plan" }); };
  const day = () => {
    history(); T(411, "lead", "dev", "Release 2.4: build and tag", 52); T(412, "lead", "arch", "Spec for CSV export", 30, { kind: "architecture" }); T(413, "arch", "res", "What do other tools export?", 21, { nested: true, origin: 412 }); T(415, "lead", "dev", "Build CSV export", null, { after: 412 });
    T(416, "lead", "rev", "Review the search page", 9, { kind: "review" }); T(417, "lead", "sys", "Read the router log", 11, { project: null }); T(414, "lead", "biz", "Pricing options for spring", 42, { project: "Spring plan" }); past(418, "lead", "home", "Tune the heating schedule", 0.05, 7, { project: "House" });
    chat("lead", "thinking", 2); at_(412, "waiting_agent", 21); at_(411, "testing", 3); at_(416, "reading", 9); at_(413, "browsing", 4); at_(414, "terminal", 1); at_(417, "waiting_user", 5); card(60, "sys", "handoff", "Sign in to the router page so I can read its log", 5); };
  ({
    day() { w.team(10); day(); },
    named() { w.people = PEOPLE; w.team(10); day(); }, crowdnamed() { w.people = PEOPLE; w.team(15); day(); },
    crowd() { w.team(15); day(); T(420, "lead", "x4", "Run the whole suite", 2); at_(420, "testing", 2); T(421, "lead", "x5", "Text for the price page", 6); at_(421, "writing", 6); T(422, "lead", "x2", "Read the inbox rules", 3); at_(422, "reading", 3); },
    quiet() { w.team(10); history(); }, crowdquiet() { w.team(15); history(); }, empty() { w.team(10); }, relay() { w.team(10); history(); },
    night() { w.team(10); history(); w.night = { state: "testing", jobId: 7, taskId: 601 }; T(601, "dev", "dev", "Raise test coverage of the importer", 38); at_(601, "testing", 4); T(602, "dev", "rev", "Check the new tests", 6, { kind: "review" }); at_(602, "reading", 6); },
    states() {
      w.team(15, false); history(); w.harnesses.push("resting"); w.paused.resting = at + 128 * MIN; w.bots.find((b) => b.id === "x3").harness = "resting"; w.bots.find((b) => b.id === "x2").harness = "gone";
      T(501, "arch", "arch", "Plan the export", 6, { kind: "architecture" }); at_(501, "thinking", 6); T(502, "dev", "dev", "Build the export", 14); at_(502, "coding", 4); T(503, "rev", "rev", "Review the export", 9, { kind: "review" }); at_(503, "reading", 9); T(504, "x4", "x4", "Run the whole suite", 4); at_(504, "testing", 4);
      T(505, "lead", "res", "Read three manuals", 8, { createdAt: at + 60 * MIN }); at_(505, "reading", 8); T(506, "des", "des", "Draw the export page", 12); at_(506, "thinking", 1); T(507, "biz", "biz", "Price table", 5); at_(507, "waiting_agent", 3); T(508, "biz", "x5", "Text for the price page", 3, { nested: true, origin: 507 }); at_(508, "terminal", 2);
      T(510, "home", "home", "Set the heating", 5); at_(510, "waiting_user", 3); card(61, "home", "approval", "Set the night temperature to 18° until March", 3); past(509, "lead", "sys", "Check disk growth", 2, 12, { status: "failed", error: "The disk tool timed out" }); past(511, "lead", "x1", "Translate the page", 0, 5, { finishedAt: at + 50_000 }); chat("lead", "thinking", 1); },
  })[name]();
  const open = (c) => !c.answeredAt;
  w.view = (b) => { const run = w.runs.find((r) => r.bot === b.id && !r.to), n = w.tasks.filter((t) => t.bot === b.id && t.status === "running").length, pending = w.cards.filter((c) => c.bot === b.id && open(c)).map((c) => ({ id: c.id, thread: 1, title: c.title, options: ["Done", "Skip"], approval: c.kind === "approval" || undefined, handoff: c.kind === "handoff" || undefined }));
    return { model: null, effort: null, primary: b.id === "lead", unread: false, budgetUsd: null, preview: w.say, draft: run ? SECRET : undefined, status: run ? w.say : undefined, working: !!run, active: n + +!!run, run: run?.run, does: run?.does, doesSince: run?.doesSince, thread: run ? 1 : undefined, attention: pending.length ? "wait" : undefined, pending, ...b }; };
  w.send = (e) => w.sse.forEach((r) => r.write(`data: ${JSON.stringify(e)}\n\n`));
  w.task = (id, status) => { const t = w.tasks.find((x) => x.id === id), now = Date.now(); if (status === "running") Object.assign(t, { startedAt: now, does: "thinking", doesSince: now }); else if (status !== "queued") Object.assign(t, { finishedAt: now, does: null }); t.status = status;
    w.send({ type: "status", botId: t.bot, working: w.view(w.bots.find((b) => b.id === t.bot)).working, active: w.view(w.bots.find((b) => b.id === t.bot)).active }); w.send({ type: "task", id, bot: t.bot, status, thread: 1 }); };
  w.add = (id, asker, bot, title, o = {}) => { T(id, asker, bot, title, null, { createdAt: Date.now(), ...o }); w.task(id, o.after ? "queued" : "running"); };
  w.does = (run, does) => { const t = w.tasks.find((x) => x.id === run) ?? w.runs.find((x) => x.run === run), since = Date.now(); Object.assign(t, { does, doesSince: since }); w.send({ type: "activity", bot: t.bot, run, task: !t.run, does, since }); };
  w.chat = (bot, on) => { if (on) chat(bot, "thinking", 0); else w.runs.filter((r) => r.bot === bot).forEach((r) => { r.to = Date.now(); }); const v = w.view(w.bots.find((b) => b.id === bot)); w.send({ type: "status", botId: bot, working: v.working, status: w.say, active: v.active, thread: 1, run: v.run }); return v.run; };
  /** One request goes Architect, Developer, Reviewer and back: what the server would send, nothing else. */
  w.relay = async (n = 700) => {
    w.tasks = w.tasks.filter((t) => t.id < 700);
    const run = w.chat("lead", true); await wait(1500); w.add(n + 1, "lead", "arch", "Spec for shared links", { kind: "architecture" }); w.add(n + 2, "lead", "dev", "Build shared links", { after: n + 1 }); w.add(n + 3, "lead", "rev", "Review shared links", { after: n + 2, kind: "review" });
    await wait(2200); w.does(n + 1, "reading"); w.chat("lead", false); await wait(2000); w.does(n + 1, "thinking"); await wait(1500); w.task(n + 1, "done"); w.task(n + 2, "running"); await wait(2200); w.does(n + 2, "coding"); await wait(2000); w.does(n + 2, "testing"); await wait(1800);
    w.task(n + 2, "done"); w.task(n + 3, "running"); await wait(2200); w.does(n + 3, "reading"); await wait(2500); w.task(n + 3, "done"); await wait(2500); return run; };
  w.srv = http.createServer((q, r) => {
    const url = new URL(q.url, "http://x"), u = url.pathname; w.calls.push(`${q.method} ${u}`);
    if (q.method === "PATCH" && u.startsWith("/api/bots/")) { let t = ""; q.on("data", (d) => (t += d)).on("end", async () => { await wait(w.slow ?? 0); const v = JSON.parse(t), b = w.bots.find((x) => u.endsWith(`/${x.id}`)); if (v.person && w.bots.some((x) => x !== b && x.person?.toLowerCase() === v.person.toLowerCase())) return json(r, { error: "Someone already has this name" }, 409); Object.assign(b, v); w.send({ type: "bot", bot: w.view(b) }); json(r, w.view(b)); }); return; }
    if (u === "/api/events") { if (w.down) return r.writeHead(502).end(); r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); w.sse.add(r); r.on("close", () => w.sse.delete(r)); return; }
    if (u.startsWith("/api/") && w.down) return json(r, { error: "down" }, 502);
    if (u === "/api/session") return json(r, { password: true, ok: true });
    if (u === "/api/state") return json(r, { me: { name: "Ann" }, harnesses: w.harnesses, defaultHarness: "claude", bots: w.bots.map(w.view), paused: w.paused, office: w.office });
    if (u === "/api/tasks") return json(r, w.tasks);
    if (u === "/api/day") return json(r, { runs: w.runs, cards: w.cards });
    if (u === "/api/night") return w.night ? json(r, { now: w.night }) : json(r, { error: "off" }, 500);
    if (u === "/api/usage") return json(r, url.searchParams.get("bot") === "lead" ? [] : [{ botId: "arch", botName: "Architect", harness: "claude", runs: 3, input: 612_000, output: 9000, cached: 0, costUsd: 1, ms: 1, ctxLast: 121_000 }]);
    if (u === "/api/pending") return json(r, { items: [], grants: [] });
    if (u === "/api/projects") return json(r, { projects: [], threads: {} });
    if (u.endsWith("/screen/preview")) return r.writeHead(404).end();
    if (u === "/api/health") return json(r, { error: "x" }, 500);
    if (u.endsWith("/away")) return json(r, null);
    if (/\/(messages|models|prompts|routines|threads|notes)$/.test(u)) return json(r, []);
    if (u.startsWith("/api/")) return json(r, {});
    const f = path.join(dist, u === "/" ? "index.html" : path.normalize(u));
    fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
  });
  w.ping = setInterval(() => w.send({ type: "ping" }), 20_000);
  w.listen = (port = 0) => new Promise((r) => w.srv.listen(port, "127.0.0.1", () => { w.url = `http://127.0.0.1:${w.srv.address().port}/`; r(w); }));
  w.stop = () => { clearInterval(w.ping); w.srv.closeAllConnections(); w.srv.close(); };
  return w;
}

if (args[0] === "serve") {
  const what = { day: "a normal day", relay: "a job goes Architect, Developer, Reviewer and back, again and again", states: "every state at once", named: "with people's names", crowd: "15 Bots", quiet: "nobody works", night: "Night Shift" };
  let port = +(process.env.PORT ?? 4180);
  for (const [name, text] of Object.entries(what)) { const w = await world(name).listen(port++); console.log(`${w.url}  ${text}`); if (name === "relay") (async () => { for (let n = 700; ; n += 10) { await (w.sse.size ? w.relay(n) : wait(1000)); await wait(3000); } })(); }
  console.log("Click Office in the menu. Ctrl+C stops it."); await new Promise(() => {});
}

const { chromium } = await import(process.env.PW ?? "playwright"); fs.mkdirSync(shots, { recursive: true });
const WIDE = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 }; let br = await chromium.launch();
/** Counts what the office draws, from outside: frames (one clear each), their cost, the drone's flights, screens that are lit. */
const spy = () => {
  const C = CanvasRenderingContext2D.prototype, { clearRect, drawImage } = C, raf = window.requestAnimationFrame, S = (window.spy = { frames: 0, ms: [], drone: [], people: [] });
  const main = (c) => c.canvas.parentElement?.classList.contains("of-world");
  C.clearRect = function (...a) { if (main(this)) { S.frames++; S.drone.push(null); S.people = []; } return clearRect.apply(this, a); };
  C.drawImage = function (i, ...a) { if (main(this) && i.width === 24 && i.height === 12) S.drone[S.drone.length - 1] = [a[0] + 22, performance.now() | 0, a[1] + 46, Object.fromEntries([...document.querySelectorAll(".office li[data-id]")].map((e) => [e.dataset.id, ["--x", "--y"].map((k) => +e.style.getPropertyValue(k))]))]; if (main(this) && a.length === 2 && i.width === 32) S.people.push(i); return drawImage.apply(this, [i, ...a]); };
  window.requestAnimationFrame = (f) => raf((t) => { const n = S.frames, t0 = performance.now(); f(t); if (S.frames > n) S.ms.push(performance.now() - t0); });
};
const enter = async (p) => { if (!(await p.locator(".office").count())) { const nav = p.locator(".nav-item", { hasText: "Office" }); await nav.waitFor(); await nav.click(); } await p.locator(".office .bot").first().waitFor(); };
async function open(name, vp = WIDE, { scheme = "dark", calm = false, init, ...o } = {}) {
  const w = await world(name).listen(), ph = vp.width < 720, c = await (o.br ?? br).newContext({ viewport: vp, colorScheme: scheme, hasTouch: ph, isMobile: ph, deviceScaleFactor: ph ? 3 : 1, reducedMotion: o.motion ?? "no-preference" }), p = await c.newPage(); p.setDefaultTimeout(8000);
  p.on("pageerror", (e) => ok(false, `page error (${name})`, String(e.stack).slice(0, 400))); await p.addInitScript(spy); if (init) await p.addInitScript(init);
  await p.goto(w.url); await enter(p); if (calm) await tool(p, "Low power"); await p.waitForTimeout(500);
  return { p, w, end: async () => { await c.close(); w.stop(); } };
}
const tool = (p, n) => p.getByRole("button", { name: n, exact: true }).click(), frames = (p) => p.evaluate(() => spy.frames), bot = (p, id) => p.locator(`li[data-id="${id}"] .bot`), state = (p, id) => bot(p, id).getAttribute("data-st");
const shot = (p, n) => p.screenshot({ path: `${shots}/${n}.png` });
const is = async (p, id, st, ms = 1000) => { const t = Date.now(); while (Date.now() - t < ms) { if ((await state(p, id)) === st) return true; await wait(20); } return false; };
const where = (p) => p.$$eval(".office li[data-id]", (l) => Object.fromEntries(l.map((e) => [e.dataset.id, `${e.style.getPropertyValue("--x")},${e.style.getPropertyValue("--y")}`])));
const walking = (p) => p.locator("li[data-walk]").count();
/** Names that cover each other, a sign or a face; a bubble over another one or over a face. */
const clash = (p) => p.evaluate(() => {
  const out = [], s = +getComputedStyle(document.querySelector(".of-world")).getPropertyValue("--s"), who = [...document.querySelectorAll(".office li[data-id]")].map((e) => { const r = e.getBoundingClientRect(), y = r.top, x = r.left; return { n: e.dataset.id, nm: e.querySelector(".nm").getBoundingClientRect(), bub: e.querySelector(".bub")?.getBoundingClientRect(), face: { left: x - 6 * s, right: x + 6 * s, top: y - 27 * s, bottom: y - 14 * s } }; });
  const hit = (a, b, m = 3) => a && b && a.left < b.right - m && b.left < a.right - m && a.top < b.bottom - m && b.top < a.bottom - m;
  for (const a of who) for (const b of who) { if (a.n < b.n && hit(a.nm, b.nm)) out.push(`names ${a.n}/${b.n}`); if (a.n < b.n && hit(a.bub, b.bub)) out.push(`bubbles ${a.n}/${b.n}`); if (hit(a.bub, b.face, 1)) out.push(`bubble of ${a.n} on the face of ${b.n}`); if (a !== b && hit(a.nm, b.face, 1)) out.push(`name of ${a.n} on the face of ${b.n}`); }
  return out; });
const axe = async (p, what) => { if (!process.env.AXE) return console.log("skip axe:", what); if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE });
  const v = await p.evaluate(async () => (await axe.run(document.querySelector("#main"))).violations.map((x) => [x.id, x.nodes.length, x.nodes[0].target[0], x.nodes[0].any[0]?.message])); ok(!v.length, `axe: ${what}`, v); };
const wide = (p) => p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
/** Four pages at a time: more would only make each other late. */
const each = async (l, f) => { const q = [...l]; await Promise.all([1, 2, 3, 4].map(async () => { while (q.length) await f(q.shift()); })); };
const G = {};

// AC1, AC2, V1, V9
G.states = async () => {
  const { p, w, end } = await open("states", WIDE, { scheme: "light" }), all = await p.$$eval(".office .bot", (l) => l.map((e) => [e.dataset.st, e.querySelector(".sign path")?.getAttribute("d") ?? "", e.querySelector(".bub b")?.innerText ?? ""]));
  ok(all.length === 15 && new Set(all.map((a) => a[0])).size === 15, "15 Bots, 15 different states", all.map((a) => a[0]).sort()); ok(new Set(all.map((a) => a[1])).size === 15 && new Set(all.map((a) => a[2])).size === 15, "each state has its own sign and its own word");
  const c = await clash(p); ok(!c.length, "1440, every state: nothing covers a face or another word", c); await axe(p, "every state, light"); await shot(p, "states-1440-light");
  w.tasks.find((t) => t.id === 502).title = "x"; await tool(p, "Everyone"); await p.waitForTimeout(300); ok((await p.locator(".all button").count()) === 15, "Everyone lists all of them"); await axe(p, "everyone, light"); await shot(p, "everyone-1440-light");
  ok(new Set(await p.$$eval(".all canvas", (l) => l.map((c) => { const g = c.getContext("2d"), d = g.getImageData(0, 0, 32, 32); for (let i = 0; i < d.data.length; i += 4) d.data[i] = d.data[i + 1] = d.data[i + 2] = (d.data[i] + d.data[i + 1] + d.data[i + 2]) / 3; return Array.from(d.data).join(); }))).size === 15, "15 different people even in greys");
  await end();
};
/** WCAG 2.5.3: the name a voice says or hears has what is on the screen, the label under the person and then the bubble, each whole, and always the role and the room. axe can't tell: it only looks at an aria-label. */
const misnamed = async (p, w) => { const l = await p.$$eval(".office li[data-id]", (l) => l.map((e) => [e.dataset.id, [".nm", ".bub"].map((q) => e.querySelector(q)).filter(Boolean).map((e) => { const t = document.createTreeWalker(e, NodeFilter.SHOW_TEXT), seen = []; while (t.nextNode()) { const h = t.currentNode.parentElement; let c = h; while (c !== e && !getComputedStyle(c).clipPath.startsWith("inset")) c = c.parentElement; if (c === e && h.checkVisibility()) seen.push(t.currentNode.data); } return seen.join(" ").trim(); })]));
  const words = (t) => ` ${t.replace(/[^\p{L}\p{N}+]+/gu, " ").trim()} `, out = []; for (const [id, seen] of l) { const said = (await bot(p, id).ariaSnapshot()).match(/button "(.*?)"/)?.[1] ?? "", b = w.bots.find((x) => x.id === id), at = seen.filter(Boolean).map((t) => words(said).indexOf(words(t))); if (!seen[0] || at.includes(-1) || at[1] < at[0] || !words(said).includes(words(b.name)) || !/\. [A-Z][a-z ]+$/.test(said)) out.push([seen, said]); } return out; };
const looks = (l) => each(l, async ([n, s, vp = WIDE, scheme = "dark"]) => {
  const { p, w, end } = await open(s, vp, { scheme }), c = await clash(p), bad = await misnamed(p, w); ok(!bad.length, `${n}: every Bot is called what the screen says`, bad); if (vp.width !== 768) ok(!c.length, `${n}: nothing covers a face or another word`, c); ok(!(await wide(p)), `${n}: no sideways scroll`);
  ok((await p.locator(".office", { hasText: "Retired" }).count()) === 0 && (await p.locator(".office .bot").count()) === (s.startsWith("crowd") ? 15 : 10), `${n}: everyone is there, a hidden Bot is not`); ok((await p.locator(".of-shift").count()) === (s === "night" ? 1 : 0), `${n}: Night Shift only when there is`); if (/390|1440/.test(n)) await axe(p, n); await shot(p, n); await end(); });
G.looks = () => looks([["office-1440-light", "day", WIDE, "light"], ["office-1440-dark", "day"], ["night-shift-1440", "night"], ["night-shift-1440-light-theme", "night", WIDE, "light"], ["quiet-1440-dark", "quiet"], ["crowd-1440-dark", "crowd"], ["crowdquiet-1440-light", "crowdquiet", WIDE, "light"]]);
G.small = () => looks([["office-1280-light", "day", { width: 1280, height: 800 }, "light"], ["office-1280-dark", "day", { width: 1280, height: 800 }], ["office-768-light", "day", { width: 768, height: 1024 }, "light"], ["office-390-light", "crowd", PHONE, "light"], ["office-390-dark", "day", PHONE], ["night-shift-390", "night", PHONE], ["quiet-390-light", "crowdquiet", PHONE, "light"], ["office-320-dark", "crowd", { width: 320, height: 640 }], ["office-820-light", "day", { width: 820, height: 1180 }, "light"], ["names-1440-light", "named", WIDE, "light"], ["names-crowd-1366-dark", "crowdnamed", { width: 1366, height: 768 }], ["names-390-light", "crowdnamed", PHONE, "light"], ["names-320-dark", "crowdnamed", { width: 320, height: 640 }]]);
// AC5, V4
G.relay = async () => {
  const { p, w, end } = await open("relay", WIDE, { scheme: "light" }), run = w.relay(); await wait(6900); await shot(p, "relay-1440-light"); await run;
  const near = ([x, , y, who]) => Object.entries(who).map(([id, v]) => [id, Math.hypot(v[0] - x, v[1] - y)]).sort((a, b) => a[1] - b[1])[0][0];
  const seen = await p.evaluate(() => { const out = []; for (const d of spy.drone) if (d) { const l = out.at(-1); if (l && d[1] - l.at(-1)[1] < 1000) l.push(d); else out.push([d]); } return out.map((l) => [l[0], l.at(-1), l.length, l[0][1], l.at(-1)[1]]); }), ways = seen.map(([a, b]) => [near(a), near(b)]);
  ok(ways.length === 4, "a chain: four flights, once each", [ways, seen.map((s) => s.slice(2))]); ok(ways.map((x) => x.join(">")).join() === "lead>arch,arch>dev,dev>rev,rev>lead", "in order, between the right people", ways); await end();
};
// AC3, AC4, AC8, AC9 (100 events), a task told twice, many at once
G.live = async () => {
  const { p, w, end } = await open("empty"); ok((await p.locator(".bub").count()) === 0 && (await p.$$eval(".office .bot", (l) => l.every((e) => e.dataset.st === "idle"))), "no events: everybody idle, no bubble");
  w.add(1, "lead", "dev", "First job"); w.add(2, "lead", "rev", "Second job", { kind: "review" }); w.add(3, "lead", "arch", "Third job"); ok((await is(p, "dev", "thinking")) && (await is(p, "rev", "reviewing")) && (await is(p, "arch", "thinking")), "three start at once: all three work within 1 s"); await wait(1200);
  const n = w.calls.length, t = Date.now(); w.does(1, "coding"); ok(await is(p, "dev", "coding"), "an event moves the right person within 1 s"); console.log(`      seen after ${Date.now() - t} ms`); ok((await state(p, "rev")) === "reviewing" && (await state(p, "lead")) !== "coding", "and nobody else");
  for (let i = 0; i < 100; i++) w.does(1, ["testing", "thinking", "reading", "coding"][i % 4]); await wait(1200); ok((await state(p, "dev")) === "coding" && w.calls.length === n, "100 activities: the last one shows, and no request to the server", w.calls.slice(n));
  w.does(1, "something_new"); ok(await is(p, "dev", "terminal"), "a word it doesn't know: at the terminal"); w.does(1, "reading"); w.does(1, "thinking"); await wait(400); ok((await state(p, "dev")) === "reading", "a short tool can be read"); ok(await is(p, "dev", "thinking", 1500), "then it is gone");
  await p.locator(`li[data-id="dev"] .bot`).click(); await wait(400); ok(!(await p.evaluate((s) => document.querySelector("#main").outerHTML.includes(s), SECRET)), "no prompt, draft, command or path anywhere in the Office");
  w.task(1, "done"); ok(await is(p, "dev", "completed"), "done: it shows"); w.tasks.find((x) => x.id === 2).error = "The tool timed out"; w.task(2, "failed"); ok(await is(p, "rev", "error"), "failed: it shows"); w.task(3, "cancelled"); ok(await is(p, "arch", "idle"), "stopped: back to rest");
  w.bots[1].name = "Zork"; w.bots.push({ id: "new", name: "Newcomer", color: "#123456", shape: "bean", harness: "claude", hidden: false }); w.send({ type: "bot", bot: w.view(w.bots[1]) }); w.send({ type: "bot", bot: w.view(w.bots.at(-1)) }); await wait(400); ok((await p.locator(".nm", { hasText: "Zork" }).count()) === 1 && (await bot(p, "arch").ariaSnapshot()).includes("Open space") && (await bot(p, "new").count()) === 1, "a new name and a new Bot: both have their place");
  await end();
};
// AC11
G.calm = async () => {
  const { p, w, end } = await open("day", WIDE, { calm: true }); await wait(300); const n = await frames(p); await wait(4000); ok((await frames(p)) === n, "low power: no frame without a change", (await frames(p)) - n); w.does(411, "coding"); ok(await is(p, "dev", "coding"), "the new state shows"); await wait(300); ok((await frames(p)) === n + 1, "one change, one frame", (await frames(p)) - n);
  w.add(80, "lead", "pers", "Book a table"); await wait(1500); ok((await p.evaluate(() => spy.drone.filter(Boolean).length)) === 0 && !(await walking(p)), "low power: no drone, nobody walks"); await end();
  const r = await open("day", WIDE, { motion: "reduce" }); ok((await r.p.getByRole("button", { name: "Low power" }).getAttribute("aria-pressed")) === "true", "Reduce Motion turns it on by itself"); const m = await frames(r.p); await wait(2000); ok((await frames(r.p)) === m, "and nothing moves"); await r.end();
};
// AC7, and a page that slept
G.lost = async () => {
  const { p, w, end } = await open("day"), at = await where(p); w.down = true; w.sse.forEach((r) => r.destroy()); await p.locator(".conn").waitFor({ timeout: 20_000 }); await wait(300); const n = await frames(p); await wait(2500); ok((await frames(p)) === n, "connection lost: the office is still"); ok(JSON.stringify(await where(p)) === JSON.stringify(at), "as it was last seen"); await axe(p, "not connected"); await shot(p, "lost-1440-dark");
  const drones = await p.evaluate(() => spy.drone.filter(Boolean).length); w.task(411, "done"); w.task(412, "done"); w.task(415, "running"); w.does(415, "coding"); w.add(90, "lead", "des", "New page");
  ok((await p.locator(".of-note").count()) === 0, "one warning, the app's"); await p.getByRole("button", { name: "Full screen" }).click(); ok(await p.getByText("Not connected.").waitFor().then(() => true, () => false), "full screen covers the app: there the office says it"); await p.getByRole("button", { name: "Full screen" }).click(); w.down = false; await p.locator(".conn").waitFor({ state: "detached", timeout: 40_000 }); await wait(700); ok((await state(p, "dev")) === "coding" && (await state(p, "des")) === "thinking", "back: the states are the real ones", [await state(p, "dev"), await state(p, "des")]); ok(!(await walking(p)) && (await p.evaluate(() => spy.drone.filter(Boolean).length)) === drones, "back: what was missed is not acted out"); ok(w.sse.size === 1, "one connection", w.sse.size); await end();
};
// AC9, AC10 (closed or hidden), AC12
G.leak = async () => {
  const { p, w, end } = await open("day"), c = await p.context().newCDPSession(p); await c.send("Performance.enable"); await c.send("HeapProfiler.enable");
  const size = async () => { for (let i = 0; i < 3; i++) await c.send("HeapProfiler.collectGarbage"); const m = Object.fromEntries((await c.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value])); return [m.JSHeapUsedSize / 1e6, m.JSEventListeners, m.Nodes]; };
  const bridge = () => p.locator(".nav-item", { hasText: "Bridge" }).click(), turn = async (n) => { for (let i = 0; i < n; i++) { await enter(p); await wait(60); await bridge(); await p.locator(".office").waitFor({ state: "detached" }); } await wait(800); };
  await turn(3); const a = await size(); await turn(20); const b = await size(); console.log(`      20 times open and closed: ${a[0].toFixed(1)} to ${b[0].toFixed(1)} MB, listeners ${a[1]} to ${b[1]}, nodes ${a[2]} to ${b[2]}`); ok(b[0] - a[0] < 5, "20 times open and closed: under 5 MB more", [a, b]); ok(b[1] <= a[1] + 5, "no listener left behind", [a[1], b[1]]);
  const n = await frames(p); await wait(1500); w.does(411, "coding"); await wait(500); ok((await frames(p)) === n, "closed: no frame"); await enter(p); await wait(500);
  await p.evaluate(() => { Object.defineProperty(document, "hidden", { get: () => window.gone, configurable: true }); window.gone = true; document.dispatchEvent(new Event("visibilitychange")); }); const h = await frames(p); await wait(1500); ok((await frames(p)) === h, "hidden: no frame"); w.add(91, "lead", "des", "Asked meanwhile"); await wait(500); await p.evaluate(() => { window.gone = false; document.dispatchEvent(new Event("visibilitychange")); }); ok(await is(p, "des", "thinking", 5000), "back in view: up to date"); ok((await p.evaluate(() => spy.drone.filter(Boolean).length)) === 0, "and nothing old is acted out"); await end();
};
G.quiet60 = async () => { const { p, w, end } = await open("day"); await wait(1000); const n = w.calls.length; await wait(60_000); const own = w.calls.slice(n).filter((c) => !/presence|health/.test(c)); ok(!own.length, "60 s without events: no request of the Office (the app itself says it is here, and asks how the server is)", own); await end(); };
// AC6, AC14 (keyboard, zoom, drag), V6, V7
G.card = async () => {
  const { p, w, end } = await open("day"); await bot(p, "dev").focus(); await p.keyboard.press("Enter"); await wait(400); ok((await p.evaluate(() => document.activeElement.id)) === "card-t", "Enter opens the card, focus in it"); await axe(p, "card, dark"); await shot(p, "card-1440-dark"); const t = await p.locator(".of-card").innerText();
  for (const x of ["Developer", "Development", "Testing", "Release 2.4: build and tag", "Import tool", "SuperBot", "Codex", "Tokens", "Context", "Last activity", "Last 24 hours", "Build bulk import"]) ok(t.includes(x), `card has: ${x}`, t); ok(await p.locator(".of-card .btn").evaluateAll((l) => l.every((b) => /^(Open chat|Answer in Bridge|Save)$/.test(b.innerText.trim()))), "no button acts on a Bot");
  await p.locator(".of-card .lnk").first().focus(); w.does(411, "coding"); await wait(300); ok(await p.evaluate(() => document.activeElement.matches(".of-card .lnk")), "new data: the focus stays"); await p.keyboard.press("Escape"); await wait(200); ok((await p.evaluate(() => document.activeElement.closest("li")?.dataset.id)) === "dev", "Esc closes it, focus back on the Bot");
  for (const id of ["pers", "biz", "sys", "rev", "home", "lead"]) { await bot(p, id).focus(); await p.keyboard.press("Enter"); await wait(450); const over = await p.evaluate((id) => { const a = document.querySelector(`li[data-id="${id}"] .bot`).getBoundingClientRect(), b = document.querySelector(".of-card").getBoundingClientRect(); return a.right > b.left && a.bottom > b.top && a.top < b.bottom; }, id); ok(!over, `the card doesn't cover ${id}`); if (id === "pers") ok((await p.locator(".of-card dl").first().innerText()).includes("—"), "nothing to say: a dash"); if (id === "sys") ok(await p.getByRole("button", { name: "Answer in Bridge" }).isVisible(), "who needs you: a way to the Bridge"); await p.keyboard.press("Escape"); await wait(150); }
  const s = () => p.evaluate(() => +document.querySelector(".of-world").style.getPropertyValue("--s")), pos = () => p.evaluate(() => document.querySelector(".of-world").style.transform), s0 = await s(); await p.keyboard.press("+"); ok((await s()) > s0, "+ zooms"); await shot(p, "zoom-1440-dark"); await p.keyboard.press("0"); ok((await s()) === s0, "0 shows it all"); await p.keyboard.press("+"); await p.keyboard.press("+");
  const at = await pos(), n = await frames(p), t0 = Date.now(); await p.mouse.move(700, 500); await p.mouse.down(); await p.mouse.move(500, 400, { steps: 8 }); await p.mouse.up(); ok((await pos()) !== at, "a drag moves the view"); ok((await p.locator(".of-card").count()) === 0, "a drag is no click"); ok((await frames(p)) - n <= Math.ceil((Date.now() - t0) / 100) + 1, "moving the view adds no frames");
  const a2 = await pos(); await bot(p, "dev").focus(); await p.keyboard.press("ArrowLeft"); ok((await pos()) !== a2, "arrows move it"); await tool(p, "Lines between Bots"); await wait(300); await shot(p, "lines-1440-dark"); await p.locator(".of-need").click(); await p.locator(".of-card h2", { hasText: "SysAdmin" }).waitFor(); await p.getByRole("button", { name: "Full screen" }).click(); await wait(400); ok((await p.getByRole("button", { name: "Full screen" }).getAttribute("aria-pressed")) === "true", "full screen"); await p.getByRole("button", { name: "Full screen" }).click(); await wait(300);
  await p.locator(".of-card").getByRole("button", { name: "Open chat" }).click(); await p.locator(".composer").waitFor(); ok(!w.calls.some((c) => /^(POST|PUT|DELETE|PATCH)/.test(c) && !/\/read$/.test(c)), "nothing was sent to the server", w.calls.filter((c) => !c.startsWith("GET"))); w.office = false; await enter(p); w.send({ type: "settings" }); await p.locator(".stage").first().waitFor(); ok((await p.locator(".nav-item", { hasText: "Office" }).count()) === 0, "turned off elsewhere: it is gone from the menu and from the screen"); await end();
};
/** The names of people: given to all at once, by hand, at random, taken away; nothing but the name is sent. */
G.names = async () => {
  const { p, w, end } = await open("day"), nm = (id) => bot(p, id).locator(".nm").innerText(), who = () => w.bots.map((b) => b.person).filter(Boolean);
  await tool(p, "Everyone"); await p.getByRole("button", { name: "Give everyone a name" }).click(); await p.getByRole("button", { name: "Give everyone a name" }).waitFor({ state: "detached" }); ok(who().length === 10 && new Set(who()).size === 10, "everyone has a name, no two the same", who()); await wait(100); ok((await p.evaluate(() => document.activeElement.id)) === "card-t", "the focus goes to the card's title"); ok(!w.bots.find((b) => b.hidden).person, "a hidden Bot is left alone");
  const dev = w.bots.find((b) => b.id === "dev"), first = dev.person; await bot(p, "dev").click(); ok((await p.locator("#card-t").innerText()) === `${first} · Developer`, "the card: the name and the role"); ok((await nm("dev")).startsWith(first.split(" ")[0]) && (await nm("dev")).includes("Developer"), "on the person too", await nm("dev"));
  await tool(p, "Another name"); await p.waitForFunction((x) => !document.querySelector("#card-t").innerText.startsWith(`${x} ·`), first); ok(dev.person && dev.person !== first, "another one at random"); ok((await p.evaluate(() => document.activeElement.ariaLabel)) === "Another name", "the focus stays on the button");
  const box = p.getByLabel("Name in the Office"); await box.fill("Grace Hop"); w.does(411, "coding"); w.does(416, "thinking"); await wait(400); ok((await box.inputValue()) === "Grace Hop", "news from the server doesn't undo what you type"); await box.press("Enter"); await p.locator("#card-t", { hasText: "Grace Hop · Developer" }).waitFor(); ok(dev.person === "Grace Hop" && dev.name === "Developer", "by hand; the Bot's own name stays");
  await box.fill(w.bots.find((b) => b.id === "arch").person.toUpperCase()); await box.press("Enter"); const why = p.locator(".nick #of-nick-h", { hasText: "already has this name" }), bad = () => box.getAttribute("aria-invalid"); await why.waitFor(); ok(dev.person === "Grace Hop" && (await bad()) === "true", "a name that is taken is refused, and the field says why"); ok((await p.locator(".toast").count()) === 0, "no message over the card"); await axe(p, "name refused, dark"); await shot(p, "name-taken-1440-dark");
  await box.press("End"); await p.keyboard.type("x"); ok((await bad()) === "false" && !(await why.count()), "typing takes the message away"); await box.press("Backspace"); await box.press("Enter"); await why.waitFor(); await box.fill("Grace Hopp"); await box.press("Enter"); await p.locator("#card-t", { hasText: "Grace Hopp · Developer" }).waitFor(); ok((await bad()) === "false" && !(await why.count()), "so does a name that is saved"); ok(!(await p.locator(".side").innerText()).includes("Grace"), "the side bar stays as it was"); await axe(p, "names, dark");
  w.slow = 500; await tool(p, "Another name"); await box.fill("Ada Quick"); await box.press("Enter"); ok(await p.locator("#card-t", { hasText: "Ada Quick · Developer" }).waitFor({ timeout: 5000 }).then(() => true, () => false) && dev.person === "Ada Quick", "a Save during another one isn't lost", dev.person);
  await tool(p, "Full screen"); await tool(p, "Another name"); const dup = w.bots.find((b) => b.id === "arch").person; await box.fill(dup); await box.press("Enter"); ok(await why.waitFor({ timeout: 5000 }).then(() => true, () => false) && (await box.inputValue()) === dup, "nor is its refusal, next to what was typed", await box.inputValue()); await why.scrollIntoViewIfNeeded().catch(() => {});
  ok(await p.evaluate(() => { const e = document.querySelector("#of-nick-h"), r = e.getBoundingClientRect(); return !!document.fullscreenElement && e.classList.contains("bad") && document.elementFromPoint(r.x + 5, r.y + r.height / 2) === e; }), "and in full screen it is in sight"); await shot(p, "name-taken-full-1440-dark"); await tool(p, "Full screen"); w.slow = 0;
  await box.fill(""); await box.press("Enter"); await p.waitForFunction(() => document.querySelector("#card-t").innerText === "Developer"); ok(dev.person === null, "empty: no name"); ok(w.calls.every((c) => c.startsWith("GET") || c.startsWith("PATCH /api/bots/") || /\/read$/.test(c)), "nothing else was sent"); await end();
};
/** With the card open nothing is read again, but for the end of a job. */
G.asks = async () => {
  const { p, w, end } = await open("day"), usage = () => w.calls.filter((c) => c === "GET /api/usage").length; await bot(p, "dev").click(); await wait(600); const n = usage();
  for (let i = 0; i < 40; i++) { w.does(i % 2 ? 411 : 416, ["testing", "thinking", "writing", "coding"][(i >> 1) % 4]); await wait(25); } await wait(1000); ok(n === 1 && usage() === n, "card open, 40 activities: the usage isn't read again", [n, usage()]); ok((await state(p, "dev")) === "coding", "and the last one shows"); w.does(411, "writing"); ok(await is(p, "dev", "writing"), "writing has its own state");
  w.task(411, "done"); await wait(1200); ok(usage() === n + 1, "a job ends: read once", usage() - n);
  const dl = p.locator(".of-card dl").first(), b = w.bots.find((x) => x.id === "dev"); ok((await dl.innerText()).includes("Release 2.4"), "the job that just finished"); b.attention = "err"; w.send({ type: "bot", bot: w.view(b) }); ok((await is(p, "dev", "error")) && !(await dl.innerText()).includes("Release 2.4"), "an answer in the chat failed: the last job, which went well, isn't blamed", await dl.innerText()); await end();
};
/** Only developers code: the same word of the server, on code or on documents, is another trade in another room. */
G.trades = async () => {
  const { p, w, end } = await open("empty", WIDE, { scheme: "light" }), want = { dev: "Coding", sys: "Configuring", home: "Automating", des: "Designing", res: "Writing", pers: "Writing", lead: "Writing" }, ids = Object.keys(want), said = () => p.evaluate((l) => l.map((id) => document.querySelector(`li[data-id="${id}"] .bub b`)?.innerText), ids);
  ids.forEach((id, i) => { w.add(i + 1, "x", id, "A job"); w.does(i + 1, "coding"); }); await wait(600); ok((await said()).join() === Object.values(want).join(), "coding: each its own word", await said()); await p.waitForFunction(() => !document.querySelector("li[data-walk]"), null, { timeout: 20_000 }); await shot(p, "trades-1440-light");
  for (const id of ids) { await p.keyboard.press("Escape"); await p.locator(".of-card").waitFor({ state: "detached" }); await bot(p, id).focus(); await p.keyboard.press("Enter"); await p.locator(".of-card .now", { hasText: want[id] }).waitFor(); ok((await p.locator(".of-card .now .sign path").getAttribute("d")).length > 0, `the card of ${id}: ${want[id]}, with its sign`); if (id === "sys") { await wait(400); await shot(p, "trades-card-1440-light"); } } await p.keyboard.press("Escape");
  ids.forEach((_, i) => w.does(i + 1, "writing")); await wait(600); ok((await said()).join() === ["Writing", ...Object.values(want).slice(1)].join(), "writing: only the developer's changes", await said()); await axe(p, "trades, light"); await end();
};
/** What is said to who doesn't see it, a room by a tap on its sign, a Bot that is deleted while its card is open. */
G.reach = async () => {
  const { p, w, end } = await open("empty"), said = () => p.locator("#main > .sr-only[role=status]").innerText(); w.add(1, "lead", "dev", "First job"); await wait(500); ok((await said()) === "", "a state that doesn't matter isn't announced", await said());
  w.cards.push({ id: 70, bot: "dev", kind: "approval", title: "Go on?", at: Date.now(), thread: 1, answer: null }); w.send({ type: "bot", bot: w.view(w.bots.find((b) => b.id === "dev")) }); await wait(500); ok((await said()) === "Developer needs you", "who needs you is announced", await said()); w.add(2, "lead", "rev", "Second job"); w.task(2, "failed"); await wait(600); ok((await said()) === "Reviewer failed", "a failure too, and only that", await said());
  await bot(p, "arch").click(); await wait(300); w.bots = w.bots.filter((b) => b.id !== "arch"); w.send({ type: "botDeleted", botId: "arch" }); await p.locator(".of-card").waitFor({ state: "detached" }); await wait(200); ok((await p.evaluate(() => document.activeElement.id)) === "of-all", "its Bot is gone: the card closes, the focus goes to Everyone", await p.evaluate(() => document.activeElement.outerHTML.slice(0, 100))); await end();
  const f = await open("day", PHONE), q = f.p, mid = () => q.evaluate(() => { const r = [...document.querySelectorAll(".of-sign")].find((e) => e.innerText === "Lounge").getBoundingClientRect(); return r.top / innerHeight; }), a = await mid(); await q.locator(".of-sign", { hasText: "Lounge" }).tap(); await wait(500); ok((await mid()) < a && (await mid()) > 0.2, "390: a tap on a room's sign brings it to the middle", [a, await mid()]); ok(!(await q.locator(".of-card").count()), "and opens nothing"); await f.end();
};
G.phone = async () => {
  const { p, end } = await open("crowd", PHONE, { scheme: "light" }), small = await p.$$eval(".office .bot, .of-tools button, .of-need, .of-head .btn-icon", (l) => l.map((e) => [e.ariaLabel ?? e.textContent, e.getBoundingClientRect()]).filter(([, r]) => r.width && Math.min(r.width, r.height) < 43.9).map((x) => x[0])); ok(!small.length, "390: every target is 44 px", small);
  await p.getByRole("button", { name: "Everyone" }).tap(); await wait(400); await axe(p, "390 everyone, light"); await shot(p, "everyone-390-light"); await p.locator(".all button", { hasText: "Reviewer" }).tap(); await wait(600); const r = await p.evaluate(() => [document.querySelector('li[data-id="rev"] .bot').getBoundingClientRect().bottom, document.querySelector(".of-card").getBoundingClientRect().top]); ok(r[0] < r[1], "390: the card doesn't cover its Bot", r); await axe(p, "390 card, light"); await shot(p, "card-390-light");
  await p.goBack(); await wait(500); ok((await p.locator(".of-card").count()) === 0 && (await p.locator(".office").isVisible()), "390: Back closes the card, not the Office"); await p.getByRole("button", { name: "Back" }).tap(); await wait(700); const n = await frames(p); await wait(1500); ok((await frames(p)) === n, "390: behind the menu it draws nothing", (await frames(p)) - n); await end();
};
G.touch = async () => {
  const { p, end } = await open("day", PHONE), c = await p.context().newCDPSession(p), t = (type, pts) => c.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) }), top = () => p.evaluate(() => document.querySelector(".of-world").getBoundingClientRect().top), s = () => p.evaluate(() => +document.querySelector(".of-world").style.getPropertyValue("--s"));
  const y = await top(); await t("touchStart", [[200, 600]]); for (let i = 1; i < 9; i++) await t("touchMove", [[200, 600 - i * 25]]); await t("touchEnd", []); ok((await top()) < y - 100, "one finger moves the office", [y, await top()]); const k = await s(); await t("touchStart", [[170, 400], [220, 400]]); for (let i = 1; i < 12; i++) await t("touchMove", [[170 - i * 8, 400], [220 + i * 8, 400]]); await t("touchEnd", []); ok((await s()) > k, "two fingers zoom", [k, await s()]); await wait(300); ok((await p.locator(".of-card").count()) === 0, "neither opens a card"); await end();
};
/** The whole office fills the window, whatever its size, and what is left beside it has the colour of its walls. */
G.fill = () => each([[1280, 800, "day", "light"], [1440, 900, "day", "dark"], [1920, 1080, "day", "light"], [1920, 1080, "crowd", "dark"], [2560, 1440, "night", "dark"], [3440, 1440, "day", "dark"]], async ([width, height, name, scheme]) => {
  const n = `${width} ${name} ${scheme}`, { p, end } = await open(name, { width, height }, { scheme }), look = () => p.evaluate(() => { const c = document.querySelector(".of-world canvas"), a = c.getBoundingClientRect(), b = document.querySelector(".of-stage").getBoundingClientRect(), s = +document.querySelector(".of-world").style.getPropertyValue("--s"); return { s, x: (a.width - 20 * s) / b.width, y: (a.height - 32 * s) / b.height, wall: [...c.getContext("2d").getImageData(4, 200, 1, 1).data].slice(0, 3), bg: getComputedStyle(document.querySelector(".of-stage")).backgroundColor.match(/\d+/g).map(Number) }; }), full = (v) => Math.max(v.x, v.y) > 0.97 && v.x < 1.001 && v.y < 1.03;
  const v = await look(), c = await clash(p); ok(full(v), `${n}: it fills the window, and no room is cut`, v); ok(v.wall.every((x, i) => Math.abs(x - v.bg[i]) < 3), `${n}: around it, the colour of its walls`, v); ok(!c.length, `${n}: nothing covers a face or another word`, c); await shot(p, `fill-${width}-${name}-${scheme}`);
  if (width === 1920 && name === "day") {
    await p.setViewportSize({ width: 1600, height: 1000 }); await wait(300); const r = await look(); ok(r.s < v.s && full(r), "a smaller window: it fits again", r); await p.keyboard.press("Tab"); await bot(p, "dev").focus(); await p.keyboard.press("0"); const a = (await look()).s; await p.keyboard.press("+"); const b = (await look()).s; ok(Number.isInteger(b) && b > a * 1.1, "+ goes to a whole size, and it shows", [a, b]);
    await p.setViewportSize({ width: 1920, height: 1080 }); await wait(300); ok((await look()).s === b, "zoomed by hand: a new window size leaves it alone"); await p.keyboard.press("0"); await p.keyboard.press("-"); ok((await look()).s === 2, "- too", (await look()).s); await tool(p, "Whole office"); ok(full(await look()), "Whole office fills it again"); }
  await end(); });
/** AC10. Alone, after the others: a busy machine would falsify it. */
async function cpu() {
  const used = (root) => { const ps = execFileSync("ps", ["-eo", "pid,ppid"]).toString().trim().split("\n").slice(1).map((l) => l.trim().split(/\s+/).map(Number)), set = new Set([root]); for (let g = true; g; ) { g = false; for (const [p, pp] of ps) if (set.has(pp) && !set.has(p)) { set.add(p); g = true; } } let t = 0; for (const p of set) try { const s = fs.readFileSync(`/proc/${p}/stat`, "utf8").split(") ")[1].split(" "); t += +s[11] + +s[12]; } catch {} return t / 100; };
  for (const [label, name, o, act] of [["Bridge, to compare", "day", {}, "bridge"], ["low power: the rest of the app", "day", { calm: true }, "none"], ["10 Bots and the rest of the app", "day", {}, "all"], ["10 Bots, light", "day", { scheme: "light" }], ["10 Bots, dark", "day", {}], ["15 Bots, dark", "crowd", {}], ["Night Shift", "night", {}], ["nobody works", "quiet", {}], ["low power", "day", { calm: true }], ["phone, 10 Bots", "day", { vp: PHONE }], ["relay: walks and drones", "relay", {}, "relay"]]) {
    const s = await chromium.launchServer(), b = await chromium.connect(s.wsEndpoint()), { p, w, end } = await open(name, o.vp, { ...o, br: b }), pid = s.process().pid; if (act === "bridge") await p.locator(".nav-item", { hasText: "Bridge" }).click(); if (!act) await p.addStyleTag({ content: ".side *, .side *::before, .side *::after { animation: none !important }" }); // the Office alone: the faces of the side bar move by themselves, in every view
    const run = act === "relay" ? w.relay() : null; await wait(1200); const t0 = used(pid), w0 = Date.now(); await p.evaluate(() => (spy.ms.length = 0)); await wait(3000);
    const c = ((used(pid) - t0) / ((Date.now() - w0) / 1000)) * 100, m = await p.evaluate(() => [spy.ms.length / 3, spy.ms.reduce((a, x) => a + x, 0) / (spy.ms.length || 1), Math.max(0, ...spy.ms)]); console.log(`cpu   ${label}: ${m[0].toFixed(1)} frames/s, ${m[1].toFixed(2)} ms each (worst ${m[2].toFixed(1)}), ${c.toFixed(1)}% of one core, all of Chromium`); if (!act) ok(m[1] < 2 && c <= 10, `AC10: ${label}`, [m, c]); await run; await end(); await b.close(); await s.close();
  }
}
const want = (n) => !args.length || args.includes(n);
await Promise.all(Object.keys(G).filter(want).map((n) => G[n]().catch((e) => ok(false, `${n} stopped`, String(e.stack).split("\n").slice(0, 4).join(" | "))))); await br.close(); if (want("cpu")) await cpu();
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
