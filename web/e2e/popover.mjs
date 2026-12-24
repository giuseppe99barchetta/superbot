// Model popover position: next to its pill (above when there is room), inside the viewport; desktop 1280x800 and phone 390x844.
// Needs `npm run build`; DIST/PW via env.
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
// The popover must sit next to its pill: above it when there is room, else below, always inside the viewport.
async function check(p, label, open, pill, phone) {
  await open(); await p.locator(`${pill} ~ .mp-pop:popover-open`).waitFor(); await p.waitForTimeout(400);
  await p.locator(`${pill} ~ .mp-pop`).evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished.catch(() => {})))); // past the enter animation, however long it takes here
  const m = await p.evaluate((pill) => { const b = document.querySelector(pill).getBoundingClientRect(), r = document.querySelector(pill + " ~ .mp-pop").getBoundingClientRect();
    return { b, r, w: innerWidth, h: innerHeight }; }, pill);
  const { b, r, w, h } = m;
  ok(r.left >= -1 && r.top >= -1 && r.right <= w + 1 && r.bottom <= h + 1, `${label}: inside the viewport`);
  ok(r.width > 100 && r.height > 60, `${label}: has a real size (${Math.round(r.width)}x${Math.round(r.height)})`);
  if (phone) ok(Math.abs(r.bottom - h) <= 2 || r.bottom <= h, `${label}: bottom sheet`);
  else {
    ok(r.bottom <= b.top + 1 || r.top >= b.bottom - 1, `${label}: does not cover the pill`);
    ok(Math.abs((r.bottom <= b.top + 1 ? b.top - r.bottom : r.top - b.bottom)) <= 12, `${label}: touches the pill (gap ${Math.round(r.bottom <= b.top + 1 ? b.top - r.bottom : r.top - b.bottom)})`);
    ok(r.left <= b.right && r.right >= b.left, `${label}: horizontally over the pill`);
  }
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);
}
for (const [W, H, mobile] of [[1280, 800, false], [390, 844, true]]) {
  const ctx = await br.newContext({ viewport: { width: W, height: H }, hasTouch: mobile, isMobile: mobile });
  const p = await ctx.newPage();
  await p.goto(url); await p.getByText("Ada").first().click();
  await p.locator(".composer-bar .mp").waitFor(); await p.waitForFunction(() => !/Loading/.test(document.querySelector(".composer-bar .mp").textContent)); await p.waitForTimeout(300);
  await check(p, `${W} composer`, () => p.locator("#cmp-model").click(), "#cmp-model", mobile);
  await check(p, `${W} composer, second open`, () => p.locator("#cmp-model").click(), "#cmp-model", mobile);
  // Bot panel
  await p.getByRole("button", { name: "Details" }).click(); await p.locator("#tab-settings").click(); await p.locator("#d-model-model").waitFor();
  await check(p, `${W} Bot panel`, () => p.locator("#d-model-model").click(), "#d-model-model", mobile);
  // Settings (a modal dialog: the popover must still land by its pill)
  await p.goto(url); await p.waitForTimeout(500); if (mobile && !(await p.getByRole("button", { name: "Settings" }).first().isVisible())) await p.getByRole("button", { name: /back/i }).first().click();
  await p.getByRole("button", { name: "Settings" }).first().click(); await p.locator("#set-go-bots").click(); await p.locator("#set-b1-model").waitFor();
  await check(p, `${W} Settings`, () => p.locator("#set-b1-model").click(), "#set-b1-model", mobile);
  await ctx.close();
}
await br.close(); srv.close(); process.exit(fails ? 1 : 0);
