// Team grid: cards in a row keep one height whatever the run count. Needs `npm run build`; Playwright via env PW; screenshots to $SHOTS.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS ?? "shots"; fs.mkdirSync(shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const now = Date.now(), json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const bot = (id, name, o = {}) => ({ id, name, color: "#4aa3ff", shape: "circle", harness: "claude", primary: id === "b1", hidden: false, unread: false, preview: "ok", working: false, active: 0, pending: [], ...o });
const task = (id, b, o = {}) => ({ id, bot: b, botName: b, status: "running", title: "Task", text: null, error: null, createdAt: now - 7e6, startedAt: now - 3e6, finishedAt: null, phase: "Running: export TMPDIR=./.cache/tmp; cargo build --release", ...o });
let runs = 0, live = false;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const bots = () => ["b1", "b2", "b3", "b4"].map((id, i) => bot(id, "Bot" + i, i === 0 ? { working: runs > 0, active: runs } : {}));
const tasks = () => Array.from({ length: runs }, (_, i) => task(3239 + i, "b1", i === 2 ? { status: "queued" } : {}));
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: bots(), paused: {} });
  if (u === "/api/tasks") return json(r, tasks());
  if (u === "/api/day") return json(r, { runs: [], cards: [] });
  if (live && u.endsWith("/screen/preview")) return r.writeHead(200, { "content-type": "image/png" }).end(png);
  if (u.startsWith("/api/")) return json(r, u.endsWith("/screen/preview") ? "" : []);
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const [name, vp] of [["1400", { width: 1400, height: 900 }], ["390", { width: 390, height: 844 }]]) {
  const heights = [];
  for (const [n, lv] of [[0, false], [1, false], [3, false], [3, true]]) {
    runs = n; live = lv;
    const p = await (await br.newContext({ viewport: vp, hasTouch: name === "390" })).newPage();
    await p.goto(url);
    await p.locator(".nav-item", { hasText: "Bridge" }).first().click(); await p.locator(`[aria-label="Show as list"]`).click();
    await p.locator(".team-card").first().waitFor(); await p.waitForTimeout(500);
    const hs = await p.$$eval(".team-card", els => els.map(e => Math.round(e.getBoundingClientRect().height)));
    const tops = await p.$$eval(".team-card", els => els.map(e => Math.round(e.getBoundingClientRect().top)));
    const rows = {}; hs.forEach((h, i) => (rows[tops[i]] ??= new Set()).add(h));
    ok(Object.values(rows).every(s => s.size === 1), `${name}px ${n} runs${lv ? " live" : ""}: equal heights per row ${hs}`);
    const wide = await p.$$eval(".team-card", els => els.some(e => e.scrollWidth > e.clientWidth + 1));
    ok(!wide, `${name}px ${n} runs${lv ? " live" : ""}: no horizontal overflow`);
    heights.push(hs.join()); await p.screenshot({ path: `${shots}/team-${name}-${n}runs${lv ? "-live" : ""}.png`, fullPage: true });
  }
  ok(new Set(heights).size === 1, `${name}px: heights identical for 0, 1, 3 runs and live preview (${heights[0]})`);
}
await br.close(); srv.close(); process.exit(fails ? 1 : 0);
