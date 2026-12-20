// Phone: the chat pane slides in from the right on open and out on Back (Web Animations on the panes, no View Transitions); less motion only fades.
// Mock API + SSE over the built app. Needs `npm run build` first; Playwright path via env.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = (await import(process.env.PW ?? "playwright")).default ?? await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = (o = {}) => ({ id: "b1", name: "Ada", color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [], ...o });
const msg = (id, role, text) => ({ id, botId: "b1", role, text, question: null, error: false, fromBot: null, replyTo: null, at: Date.now() });
const thread = [msg(1, "bot", "hello")]; let sse; const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); sse = r; return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot()], paused: {} });
  if (u === "/api/bots/b1/messages") return json(r, thread);
  if (u.endsWith("/models")) return json(r, []);
  if (u.startsWith("/api/bots/b1/away")) return json(r, null);
  if (u.startsWith("/api/")) return json(r, {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
const push = (e) => { if (e.message) thread.push(e.message); sse.write(`data: ${JSON.stringify(e)}\n\n`); };
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };

const br = await chromium.launch();
const ctx = await br.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
await ctx.addInitScript(() => { Object.defineProperty(navigator, "standalone", { value: true }); }); // installed iPhone app: the sentinel is on
const p = await ctx.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
await p.goto(url); await p.locator(".bot-row").first().waitFor();
const pane = () => p.evaluate(() => ({ list: !!document.querySelector(".app[data-pane=list], [data-pane=list]"), pane: document.querySelector(".app")?.getAttribute("data-view"), dlg: !!document.querySelector("dialog[open]"), n: history.length, st: history.state }));
const settle = () => p.waitForTimeout(450);
const s0 = await pane(); console.log(JSON.stringify(s0));
ok(s0.st?.depth === 0 && s0.n >= 2, "boot: sentinel under the list");
await p.locator(".bot-row").first().click(); await settle();
let s = await pane(); ok(s.st?.depth === 1 && s.pane === "main", "chat open: " + JSON.stringify(s));
await p.goBack(); await settle(); s = await pane(); ok(s.st?.depth === 0 && s.pane === "list", "chat, Back -> list");
await p.locator(".bot-row").first().click(); await settle();
await p.getByRole("button", { name: "Details" }).first().click(); await settle(); s = await pane();
ok(s.st?.depth === 2 && s.st?.panel === "details", "details open: " + JSON.stringify(s.st));
await p.goBack(); await settle(); s = await pane(); ok(s.st?.depth === 1 && s.pane === "main", "details, Back -> chat");
// a dialog over the chat: Back closes it, the chat stays
await p.evaluate(() => { const d = document.createElement("dialog"); d.id = "t"; d.textContent = "x"; document.body.append(d); d.showModal(); });
s = await pane(); ok(s.dlg && s.st?.dlg === 1 && s.st?.depth === 1, "dialog open has its entry");
await p.goBack(); await settle(); s = await pane(); ok(!s.dlg && s.st?.depth === 1 && s.pane === "main", "dialog, Back -> closed, still in the chat");
// a dialog closed by its own button leaves no stray entry
await p.evaluate(() => { const d = document.getElementById("t"); d.showModal(); }); await p.evaluate(() => document.getElementById("t").close()); await settle();
s = await pane(); ok(s.st?.depth === 1 && !s.st?.dlg, "dialog closed by the app: entry given back");
await p.goBack(); await settle(); s = await pane(); ok(s.pane === "list", "then one Back -> list (no stray entry)");
// the root: repeated Backs change nothing and the UI answers
for (let i = 0; i < 4; i++) { await p.goBack().catch(() => {}); await settle(); }
s = await pane(); ok(new URL(p.url()).origin === new URL(url).origin && s.pane === "list" && s.st?.depth === 0, "root: repeated Back stays on the list " + JSON.stringify(s.st));
await p.locator(".bot-row").first().click(); await settle(); s = await pane(); ok(s.pane === "main", "the list still answers after Backs at the root");
// system swipe: no pane animation of ours on a plain popstate
await p.evaluate(() => { window.__anim = 0; const o = Element.prototype.animate; Element.prototype.animate = function (...a) { window.__anim++; return o.apply(this, a); }; });
await p.goBack(); await settle(); ok(await p.evaluate(() => window.__anim) === 0, "system Back: no second animation");
await p.locator(".bot-row").first().click(); await settle();
// bfcache-style return: pageshow persisted restores the entry and keeps the page
const before = errs.length; // the mock answers {} to routes it does not know: those errors are older
await p.evaluate(() => { const e = new Event("pageshow"); e.persisted = true; window.dispatchEvent(e); }); await settle();
s = await pane(); ok(s.pane === "main" && errs.length === before, "pageshow persisted: same view, no new errors");
await br.close(); srv.close(); console.log(fails ? `${fails} FAIL` : "all ok"); process.exit(fails ? 1 : 0);
