// Composer bar: send stays at the right, the model pill shows "Sonnet 5.5 · Medium" whole (only the effort may shrink to "Med"),
// and the hidden debug panel (?debug=1). Needs `npm run build`; DIST/OUT/TAG/PW via env.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname, out = process.env.OUT, tag = process.env.TAG ?? "dopo";
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = { id: "b1", name: "Ada", color: "#4aa3ff", shape: "circle", harness: "claude", model: "sonnet-5-5", effort: "medium", primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] };
const models = [{ id: "sonnet-5-5", label: "Sonnet 5.5", efforts: ["low", "medium", "high"] }, { id: "opus-5-5", label: "Opus 5.5", efforts: ["low", "medium", "high"] }];
const thread = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, botId: "b1", role: i % 2 ? "user" : "bot", text: `Message ${i + 1}`, question: null, error: false, fromBot: null, replyTo: null, at: Date.now() - (12 - i) * 60000 }));
const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/api/bots/b1/messages") return json(r, thread);
  if (u.endsWith("/models")) return json(r, models);
  if (u.startsWith("/api/bots/b1/away")) return json(r, null);
  if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const [W, H, mobile] of [[360, 740, true], [390, 844, true], [430, 932, true], [1280, 800, false]]) {
  const ctx = await br.newContext({ viewport: { width: W, height: H }, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  await p.goto(url + (process.env.DEBUG ? "?debug=1" : "")); await p.getByText("Ada").first().click();
  await p.locator(".composer-bar .mp").waitFor(); await p.waitForFunction(() => !/Loading/.test(document.querySelector(".composer-bar .mp").textContent)); await p.waitForTimeout(300);
  const m = await p.evaluate(() => {
    const bar = document.querySelector(".composer-bar").getBoundingClientRect(), send = document.querySelector(".send").getBoundingClientRect(), mp = document.querySelector(".composer-bar .mp");
    const vis = mp.innerText.replace(/\s+/g, " ").trim();
    const span = [...mp.querySelectorAll("span")].find((s) => s.offsetParent);
    return { gap: Math.round(bar.right - send.right), sendR: Math.round(send.right), over: [...mp.querySelectorAll("span")].some((s) => s.offsetParent && s.scrollWidth > s.clientWidth + 1), text: vis, mpW: Math.round(mp.getBoundingClientRect().width), sc: document.documentElement.scrollWidth <= innerWidth };
  });
  console.log(W, JSON.stringify(m));
  ok(m.gap <= 1, `${W}: send flush right (gap ${m.gap})`);
  ok(!m.over, `${W}: pill text not cut`);
  ok(/^Sonnet 5\.5 · (Medium|Med)$/.test(m.text), `${W}: pill reads "${m.text}"`);
  if (W >= 1280) ok(m.text.endsWith("Medium"), `${W}: desktop keeps the full effort`);
  ok(m.sc, `${W}: no horizontal scroll`);
  if (out) await p.screenshot({ path: path.join(out, `${tag}-barra-${W}x${H}.png`) });
  await ctx.close();
}
// Debug panel: off by default, ?debug=1 or the Settings switch turns it on, Close hides it.
{
  const ctx = await br.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  // iOS standalone can report a short visualViewport at launch (no keyboard): the layout must not follow it.
  await ctx.addInitScript(() => { const vv = Object.assign(new EventTarget(), { height: 774, offsetTop: 0, width: innerWidth, scale: 1 }); Object.defineProperty(window, "visualViewport", { value: vv }); });
  const p = await ctx.newPage(); await p.goto(url); await p.getByText("Ada").first().click(); await p.locator(".composer").waitFor(); await p.waitForTimeout(400);
  ok(await p.locator(".dbg").count() === 0, "debug panel off by default");
  const gap = await p.evaluate(() => innerHeight - document.querySelector(".dock").getBoundingClientRect().bottom);
  ok(gap <= 1, `short visualViewport without keyboard: dock reaches the bottom (gap ${Math.round(gap)})`);
  await p.goto(url + "?debug=1"); await p.locator(".dbg").waitFor();
  await p.getByRole("button", { name: "Move" }).click(); await p.getByText("Ada").first().click(); await p.getByRole("button", { name: "Move" }).click(); await p.waitForTimeout(500);
  const t = await p.locator(".dbg pre:not(.nav)").innerText();
  ok(["innerHeight", "vv.height", "screen.height", "safe-area top", "lvh", "scrollH", "data-kb", "body", "dock", "composer", "last msg", "gap composer"].every((k) => t.includes(k)), "debug panel shows all the measures");
  if (out) await p.screenshot({ path: path.join(out, `${tag}-debug-390x844.png`) });
  await p.getByRole("button", { name: "Close" }).click(); ok(await p.locator(".dbg").count() === 0, "Close hides the panel");
  await ctx.close();
}
await br.close(); srv.close(); process.exit(fails ? 1 : 0);
