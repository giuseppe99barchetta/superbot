// Phone 390x844: the colour under the status bar (body background = <meta theme-color>) equals the background of the view on
// screen (list, chat, Settings; light and dark); the pane slide never changes it mid-way, never remounts, keeps the list scroll;
// the system Back (popstate) adds no animation. Needs `npm run build`; DIST/PW via env.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bots = Array.from({ length: 40 }, (_, i) => ({ id: "b" + i, name: "Bot " + i, color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: i === 0, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] }));
const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots, paused: {} });
  if (/\/messages$/.test(u)) return json(r, Array.from({ length: 40 }, (_, i) => ({ id: i + 1, botId: "b1", role: i % 2 ? "user" : "bot", text: "message " + i, question: null, error: false, fromBot: null, replyTo: null, at: Date.now() - 1e6 + i })));
  if (u.endsWith("/models")) return json(r, []);
  if (u.startsWith("/api/bots/") && u.includes("/away")) return json(r, null);
  if (u.startsWith("/api/")) return json(r, {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
const state = (p) => p.evaluate(async () => { // body background, active theme-color, background of the visible pane (as rgb)
  const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgb = (v) => { c.fillStyle = "#000"; c.fillStyle = v; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((n) => n.toString(16).padStart(2, "0")).join(""); };
  const metas = [...document.querySelectorAll('meta[name="theme-color"]')].filter((m) => matchMedia(m.media).matches);
  const app = document.querySelector(".app"), dlg = document.querySelector("dialog.dialog[open]");
  const el = dlg ?? app.querySelector({ list: ".side", main: ".main", panel: ".panel" }[app.dataset.view]);
  return { body: rgb(getComputedStyle(document.body).backgroundColor), meta: metas.map((m) => m.content.slice(1)), pane: rgb(getComputedStyle(el).backgroundColor), band: document.documentElement.hasAttribute("data-light-chrome"), img: getComputedStyle(dlg ?? document.body).backgroundImage, sb: document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.content };
});
for (const scheme of ["light", "dark"]) {
  const p = await (await br.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: scheme })).newPage();
  await p.goto(url); await p.locator(".bot-row").first().waitFor(); await p.waitForTimeout(150);
  const same = async (tag) => { await p.waitForTimeout(450); const s = await state(p); ok(s.body === s.pane && s.meta.length === 1 && s.meta[0] === s.pane, `${scheme} ${tag}: body ${s.body}, theme-color ${s.meta}, view ${s.pane}`); 
    // iOS black-translucent (white bar text): light view = dark band over the safe area, dark view = none (its own colour shows)
    ok(s.sb === "black-translucent" && s.band === (scheme === "light") && (scheme === "light") === s.img.includes("linear-gradient"), `${scheme} ${tag}: status-bar-style ${s.sb}, dark band ${s.band}`); return s; };
  const home = await same("home");
  // scroll the list, open a Bot, sample every frame of the slide, go back
  await p.evaluate(() => { document.querySelector(".bot-list").closest(".side").querySelectorAll("*").forEach((e) => { if (e.scrollHeight > e.clientHeight + 50 && getComputedStyle(e).overflowY !== "visible") e.dataset.sc = ""; }); });
  const sc = p.locator("[data-sc]").first(); await sc.evaluate((e) => (e.scrollTop = 400)); const top0 = await sc.evaluate((e) => e.scrollTop);
  ok(top0 > 100, `${scheme}: list scrolled (${top0})`);
  const sample = () => p.evaluate(async () => { const out = new Set(), vt = new Set(); const t0 = performance.now();
    while (performance.now() - t0 < 450) { out.add(getComputedStyle(document.body).backgroundColor); vt.add(document.documentElement.dataset.vt ?? ""); await new Promise(requestAnimationFrame); }
    return { colours: out.size, vt: [...vt] }; });
  let s = sample(); await p.locator(".bot-row").nth(10).click(); let r = await s;
  ok(r.colours <= 2 && r.vt.join("") === "", `${scheme} open: no data-vt, ${r.colours} body colour(s) during the slide`);
  const chat = await same("chat");
  const msgTop = await p.locator(".messages").evaluate((e) => (e.scrollTop = 100, e.scrollTop));
  s = sample(); await p.getByRole("button", { name: "Back to Bots" }).click(); r = await s;
  ok(r.colours <= 2 && r.vt.join("") === "", `${scheme} back: no data-vt, ${r.colours} body colour(s)`);
  await same("home again");
  const t1 = await sc.evaluate((e) => e.scrollTop); ok(t1 === top0, `${scheme}: list scrollTop kept after back (${t1})`);
  await p.locator(".bot-row").nth(10).click(); await p.waitForTimeout(450);
  ok(await p.locator(".messages").evaluate((e) => e.scrollTop) === msgTop, `${scheme}: chat scrollTop kept (${msgTop})`);
  // system Back: state only, no animation
  const anim = p.evaluate(async () => { let n = 0; const t0 = performance.now(); while (performance.now() - t0 < 300) { n += document.getAnimations().filter((a) => a.constructor === Animation).length + (document.querySelector(".app[data-slide]") ? 1 : 0); await new Promise(requestAnimationFrame); } return n; });
  await p.goBack(); ok(await anim === 0, `${scheme}: system Back adds no animation`);
  ok(await p.evaluate(() => document.querySelector(".app").dataset.view) === "list", `${scheme}: system Back shows the list`);
  ok(await sc.evaluate((e) => e.scrollTop) === top0, `${scheme}: list scrollTop kept after system Back`);
  await p.getByRole("button", { name: "Settings" }).click(); await same("Settings");
  await p.keyboard.press("Escape");
  await p.close();
}
// Settings changes the theme: colour follows
{ const p = await (await br.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "light" })).newPage();
  await p.goto(url); await p.locator(".bot-row").first().waitFor(); await p.waitForTimeout(150);
  const a = await state(p); await p.evaluate(() => { localStorage.setItem("color-scheme", "dark"); applyScheme("dark"); }); await p.waitForTimeout(300);
  const b = await state(p); ok(a.meta[0] !== b.meta[0] && b.body === b.meta[0] && b.meta[0] === b.pane, `theme switched in app: ${a.meta} -> ${b.meta} (body ${b.body})`); }
await br.close(); srv.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
