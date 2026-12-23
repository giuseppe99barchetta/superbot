// Phone: the chat pane slides in from the right on open and out on Back (Web Animations on the panes, no View Transitions); less motion only fades.
// Mock API + SSE over the built app. Needs `npm run build` first; Playwright path via env. BROWSER=webkit: the iPhone's engine, which makes one of two back() asked together.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const engines = (await import(process.env.PW ?? "playwright")).default ?? await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = (o = {}) => ({ id: "b1", name: "Ada", color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [], ...o });
const msg = (id, role, text) => ({ id, botId: "b1", role, text, question: null, error: false, fromBot: null, replyTo: null, at: Date.now() });
const thread = [msg(1, "bot", "hello")]; let sse, dead = false, signed = true; const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (dead && (u === "/api/projects" || u === "/api/threads")) return; // a phone that just woke up: these get no answer
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); sse = r; return; }
  if (u === "/api/session") return json(r, { password: !signed, ok: signed });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot(), bot({ id: "b2", name: "Ben", primary: false })], paused: {} });
  if (u === "/api/bots/b1/messages") return json(r, thread);
  if (u === "/api/bots/b2/messages") return json(r, [{ ...msg(9, "bot", "hello from Ben"), botId: "b2" }]);
  if (u.endsWith("/models")) return json(r, []);
  if (/^\/api\/bots\/b\d\/away/.test(u)) return json(r, null);
  if (/^\/api\/(limits|health|version|projects)$/.test(u)) return r.writeHead(404, { "content-type": "application/json" }).end("{}"); // {} is no answer the app could draw again after a login
  if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
const push = (e) => { if (e.message) thread.push(e.message); sse.write(`data: ${JSON.stringify(e)}\n\n`); };
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };

const br = await engines[process.env.BROWSER ?? "chromium"].launch();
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
// debug off: history is the browser's own (the log costs nothing)
ok(await p.evaluate(() => history.pushState.toString().includes("[native code]")), "log off: history not patched");
// an in-app Back that moved nothing (no entry behind) must not make the next system Back slide a second time
await p.evaluate(() => { window.__realBack = history.back; history.back = () => {}; });
await p.getByRole("button", { name: "Back to Bots" }).click();
await p.evaluate(() => { history.back = window.__realBack; window.__anim = 0; }); await p.waitForTimeout(1100);
await p.goBack(); await settle(); s = await pane();
ok(s.pane === "list" && await p.evaluate(() => window.__anim) === 0, "stale in-app Back: the next system Back does not slide");
// fast Backs one after the other: the panes end where history is, nothing left sliding
await p.locator(".bot-row").first().click(); await settle();
await p.getByRole("button", { name: "Details" }).first().click(); await settle();
await p.evaluate(() => { history.back(); setTimeout(() => history.back(), 30); }); await settle();
s = await pane(); const left = await p.evaluate(() => ({ a: document.getAnimations().filter((x) => x.effect?.getTiming().iterations !== Infinity).length, /* the avatars' idle loops stay */ slide: document.querySelector(".app")?.hasAttribute("data-slide"), panel: !!document.querySelector(".app > .panel") }));
ok(s.pane === "list" && s.st?.depth === 0 && !left.a && !left.slide && !left.panel, "two fast Backs: list, no animation left, panel closed " + JSON.stringify(left));
// an SSE update right before and during a Back: the Back still lands, the update is kept
await p.locator(".bot-row").first().click(); await settle();
push({ type: "message", message: msg(2, "bot", "while going back") });
await p.evaluate(() => history.back()); push({ type: "message", message: msg(3, "bot", "during the back") }); await settle();
s = await pane(); ok(s.pane === "list" && s.st?.depth === 0, "SSE around a Back: list");
await p.locator(".bot-row").first().click(); await settle();
ok(await p.getByText("during the back").count() === 1, "SSE around a Back: the message is there once");
// a system Back while the chat is still sliding in: the list takes a tap 50 ms later, nothing left stacked or inert
await p.goBack(); await settle();
const hit = await p.evaluate(async () => {
  document.querySelector(".bot-row").click();
  await new Promise((r) => requestAnimationFrame(r)); // the slide is running
  const popped = new Promise((r) => addEventListener("popstate", r, { once: true }));
  history.back(); await popped; await new Promise((r) => setTimeout(r, 50));
  const app = document.querySelector(".app"), b = document.querySelector(".bot-row").getBoundingClientRect();
  const at = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
  const r = { view: app.dataset.view, onRow: !!at?.closest(".bot-row"), slide: app.hasAttribute("data-slide"), inert: app.querySelectorAll(":scope > [inert]").length };
  await new Promise((r) => setTimeout(r, 50));
  r.inert100 = document.querySelectorAll("[inert]").length; r.slide100 = app.hasAttribute("data-slide");
  return r;
});
ok(hit.view === "list" && hit.onRow && !hit.slide && !hit.inert && !hit.inert100 && !hit.slide100, "system Back during a slide: the list takes a tap at +50ms " + JSON.stringify(hit));
await p.locator(".bot-row").first().click({ timeout: 2000 }); await settle(); s = await pane(); ok(s.pane === "main", "and the tap opens the chat");
// two dialogs closed at once (a notification tapped over Settings and its confirm): the next system Back still goes to the list
await p.evaluate(() => { const two = [1, 2].map((i) => { const d = document.createElement("dialog"); d.textContent = i; document.body.append(d); d.showModal(); return d; }); two.reverse().forEach((d) => d.close()); }); await settle();
s = await pane(); ok(s.st?.depth === 1 && !s.st?.dlg, "two dialogs closed at once: both entries given back " + JSON.stringify(s.st));
await p.goBack(); await settle(); s = await pane(); ok(s.pane === "list" && s.st?.depth === 0, "then one Back -> list " + JSON.stringify(s));
// the session ends with Settings open: its dialog goes with the page, and after the login every Back is still followed
await p.locator(".side").getByRole("button", { name: "Settings", exact: true }).click(); await settle(); signed = false;
await p.evaluate(() => dispatchEvent(new Event("online"))); await p.locator("#login-password").fill("pw"); signed = true; await p.locator("button.go").click(); await p.locator(".bot-row").first().waitFor(); await settle();
for (const n of [1, 2]) { await p.locator(".bot-row").first().click(); await settle(); await p.goBack(); await settle(); s = await pane(); ok(s.pane === "list" && s.st?.depth === 0, `login with Settings open: Back ${n} -> list ` + JSON.stringify(s)); if (s.pane !== "list") break; }
// back in the foreground with reads that get no answer, a system Back, and a chat not opened before: it shows, it doesn't stay loading
await p.locator(".bot-row").first().click(); await settle(); dead = true;
await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await settle(); await p.goBack(); await settle();
await p.locator(".bot-row", { hasText: "Ben" }).click();
ok(await p.getByText("hello from Ben").waitFor({ timeout: 3000 }).then(() => true, () => false), "reads without an answer: the chat opened after a Back shows"); dead = false;
await p.close(); const nap = () => new Promise((r) => setTimeout(r, 450));
// Diagnostics on (?debug=1): the navigation log shows the Back, the store's choice, the work and the root sentinel's push
const d = await ctx.newPage(); await d.goto(url + "?debug=1"); await d.locator(".bot-row").first().waitFor();
await d.getByRole("button", { name: "Move" }).click(); // the card sits over the list otherwise
await d.locator(".bot-row").first().click(); await nap();
await d.goBack(); await nap(); await d.goBack(); await nap(); await nap();
const log = await d.locator(".dbg pre.nav").textContent();
ok(/popstate d1→d0/.test(log) && /store follows, app slide false/.test(log) && /popstate work [\d.]+ms/.test(log), "debug log: popstate, choice, work");
ok(/popstate d0→base/.test(log) && /pushState base→d0 .*inside popstate/.test(log), "debug log: root sentinel push inside popstate");
await d.locator(".bot-row").first().click(); await nap(); // the first touch after the last Back
const log2 = await d.locator(".dbg pre.nav").textContent();
ok(/pointerdown \+\d+ms on .* ok/.test(log2) && /longest frame gap [\d.]+ms/.test(log2), "debug log: first touch after Back and frame gap");
ok(await d.getByRole("button", { name: "Copy log" }).count() === 1, "debug panel: Copy log button");
await d.screenshot({ path: process.env.SHOT ?? "/tmp/back-debug.png" });
await br.close(); srv.close(); console.log(fails ? `${fails} FAIL` : "all ok"); process.exit(fails ? 1 : 0);
