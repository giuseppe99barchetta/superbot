// Phone: the chat pane slides in from the right on open and out on Back (Web Animations on the panes, no View Transitions); less motion only fades.
// Mock API + SSE over the built app. Needs `npm run build` first; Playwright path via env.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = (await import(process.env.PW ?? "playwright")).default ?? await import(process.env.PW ?? "playwright");
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname;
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
  if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
const push = (e) => { if (e.message) thread.push(e.message); sse.write(`data: ${JSON.stringify(e)}\n\n`); };
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const OUT = process.env.OUT; const br = await chromium.launch();
const probe = (p) => p.evaluate(async () => { // sample the running pane animations for ~320 ms
  const seen = new Set(); const t0 = performance.now(); const x = [];
  while (performance.now() - t0 < 320) { for (const a of document.getAnimations()) if (a.constructor === Animation) seen.add(a.effect.target.className.split(" ")[0] + ":" + a.effect.getKeyframes().map((k) => k.transform).join(">"));
    x.push(document.documentElement.dataset.vt ?? ""); await new Promise(requestAnimationFrame); }
  return { seen: [...seen], vt: [...new Set(x)] };
});
for (const calm of [false, true]) {
  const p = await (await br.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: calm ? "reduce" : "no-preference" })).newPage();
  await p.goto(url); await p.locator(".bot-row").first().waitFor();
  const tag = calm ? "calma" : "anim";
  if (OUT && !calm) await p.screenshot({ path: `${OUT}/0-lista.png` });
  const pr = probe(p); await p.locator(".bot-row").first().click(); let r = await pr;
  const names = r.seen.join(" ");
  if (calm) ok(r.seen.length > 0 && !/translate/.test(names) && r.vt.join("") === "", "less motion open: a fade only, no data-vt (" + names + ")");
  else { ok(r.vt.join("") === "", "open uses no view transition"); ok(/main:translateX\(100%\)>+none/.test(names) && /side:none>translateX\(-25%\)/.test(names), "open: chat slides in, list nudged (" + names + ")"); }
  await p.waitForTimeout(400);
  ok(await p.evaluate(() => document.querySelector(".app").dataset.slide === undefined && document.querySelector(".app").dataset.view === "main"), tag + ": open ends clean, chat shown");
  ok(await p.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Back to Bots"), tag + ": Back gets focus (existing behavior)");
  ok(await p.evaluate(() => { const s = document.querySelector(".messages"); return s ? s.scrollHeight - s.scrollTop - s.clientHeight < 4 : true; }), tag + ": chat at the end");
  const pr2 = probe(p); await p.getByRole("button", { name: "Back to Bots" }).click(); r = await pr2;
  const n2 = r.seen.join(" ");
  if (calm) ok(r.seen.length > 0 && !/translate/.test(n2), "less motion back: a fade only (" + n2 + ")");
  else { ok(r.vt.join("") === "", "back uses no view transition"); ok(/main:none>+translateX\(100%\)/.test(n2) && /side:translateX\(-25%\)>none/.test(n2), "back: chat slides out (" + n2 + ")"); }
  await p.waitForTimeout(400);
  ok(await p.evaluate(() => document.querySelector(".app").dataset.slide === undefined && document.querySelector(".app").dataset.view === "list"), tag + ": back ends clean, list shown");
  if (!calm) { // frames mid-slide
    for (const [i, act] of [["1-push", async () => p.locator(".bot-row").first().click()], ["2-pop", async () => p.getByRole("button", { name: "Back to Bots" }).click()]]) {
      await act(); await p.waitForTimeout(90); if (OUT) await p.screenshot({ path: `${OUT}/${i}-meta.png` }); await p.waitForTimeout(400);
    }
  }
}
// A second move before the first slide ends: the panes must still land where a slow one leaves them.
{
  const p = await (await br.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })).newPage();
  await p.goto(url); await p.locator(".bot-row").first().waitFor();
  const x = () => p.locator(".bot-row").first().evaluate((e) => Math.round(e.getBoundingClientRect().x));
  const rest = await x();
  await p.locator(".bot-row").first().click(); await p.waitForTimeout(80); // Details while the chat still slides in
  await p.evaluate(() => [...document.querySelectorAll("#main header button")].find((e) => /details/i.test(e.getAttribute("aria-label") ?? e.title))?.click()); await p.waitForTimeout(800);
  for (let i = 0; i < 2; i++) { await p.evaluate(() => history.back()); await p.waitForTimeout(800); }
  ok(await x() === rest, `quick Details, Back, Back: the list is in its place (${await x()} against ${rest})`);
  ok(await p.evaluate(() => document.querySelectorAll(".app > .panel[inert]").length === 0 && document.querySelector(".app").dataset.slide === undefined), "no copy of the panel left");
}
await br.close(); srv.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
