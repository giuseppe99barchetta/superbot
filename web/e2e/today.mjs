// Today view: mock API + SSE over the built app. Needs `npm run build`; Playwright via env PW. Screenshots to $SHOTS (default ./shots).
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS ?? "shots"; fs.mkdirSync(shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const now = Date.now(), json = (r, v, s = 200) => r.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(v));
const card = { id: 7, title: "Deploy to production", options: ["Approve", "Deny"], approval: true, expiresAt: now + 600_000 };
const bot = (id, name, o = {}) => ({ id, name, color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: id === "b1", hidden: false, unread: false, preview: "", working: false, active: 0, pending: [], ...o });
const task = (id, status, o = {}) => ({ id, bot: "b1", botName: "Ada", status, title: `Task ${id}`, text: null, error: null, createdAt: now - 7e6, startedAt: now - 3e6, finishedAt: null, ...o });
let mode = "full", usageFail = false, usageCalls = 0, answers = 0, sse;
const bots = () => mode === "empty" ? [bot("b1", "Ada")] : [bot("b1", "Ada", { pending: [card], budgetUsd: 2 }), bot("b2", "Bob", { working: true, active: 1, status: "Thinking" })];
const tasks = () => mode === "empty" ? [] : [task(1, "running"), task(2, "done", { finishedAt: Date.now() - 600_000 }), task(3, "failed", { finishedAt: Date.now() - 300_000, error: "exit 1: build broke\nmore" })];
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); sse = r; return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: bots(), paused: {} });
  if (u === "/api/usage") { usageCalls++; return usageFail ? json(r, { error: "x" }, 500) : json(r, mode === "empty" ? [] : [{ botId: "b1", botName: "Ada", harness: "claude", runs: 3, input: 90_000, output: 10_000, cached: 0, costUsd: 1.5, ms: 1 }, { botId: "b2", botName: "Bob", harness: "claude", runs: 1, input: 2000, output: 500, cached: 0, costUsd: 0.1, ms: 1 }]); }
  if (u === "/api/tasks") return json(r, tasks());
  if (u === "/api/limits") return json(r, { claude: { five_hour: { used_percent: 42, resets: "Dec 19, 9pm" }, week: { used_percent: 18 }, seen_at: Date.now() } });
  if (u.endsWith("/messages") && q.method === "POST") { answers++; return json(r, {}); }
  if (u.endsWith("/messages")) return json(r, []);
  if (u.endsWith("/models")) return json(r, []);
  if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const [name, vp] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]]) for (const scheme of ["light", "dark"]) {
  const tag = `${name}-${scheme}`;
  for (const m of ["full", "empty", "usage-error"]) {
    mode = m === "empty" ? "empty" : "full"; usageFail = m === "usage-error";
    const p = await (await br.newContext({ viewport: vp, colorScheme: scheme, hasTouch: name === "phone" })).newPage();
    await p.goto(url);
    if (name === "phone") await p.locator(".side-nav .nav-item", { hasText: "Today" }).click(); else await p.getByRole("button", { name: /^Today/ }).first().click();
    await p.getByRole("heading", { name: "Today", level: 1 }).waitFor();
    await p.waitForTimeout(500);
    if (m === "full") {
      ok(await p.getByText("Deploy to production").count() > 0, `${tag}: approval card shown`);
      ok(await p.getByText("Thinking").count() > 0, `${tag}: working Bot shown`);
      ok(await p.locator("#t-res ~ *, #t-res").getByText("Failed").count() > 0 && await p.getByText("exit 1: build broke").count() === 1, `${tag}: failed result with one-line error`);
      ok(await p.getByText("API-equivalent cost").count() === 1 && await p.getByText(/% of \$2\.00 budget/).count() === 1, `${tag}: usage with budget`);
      ok(await p.getByText("42%").count() > 0, `${tag}: limits shown`);
      ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag}: no horizontal scroll`);
      if (name === "desktop") { const [a, b] = await p.locator(".today-col").evaluateAll((es) => es.map((e) => e.getBoundingClientRect().left)); ok(b > a + 300, `${tag}: two columns`); }
      else { const [a, b] = await p.locator(".today-col").evaluateAll((es) => es.map((e) => e.getBoundingClientRect().left)); ok(a === b, `${tag}: one column`); }
    }
    if (m === "empty") ok(await p.getByText("Quiet day so far.").count() === 1 && await p.getByRole("button", { name: "Open chat" }).count() === 1, `${tag}: empty state`);
    if (m === "usage-error") ok(await p.getByText("Usage unavailable").count() === 1, `${tag}: usage error row`);
    await p.screenshot({ path: path.join(shots, `today-${tag}-${m}.png`), fullPage: false });
    if (m === "full" && scheme === "light") {
      // live: a working Bot ends -> usage read again within ~6 s
      const before = usageCalls;
      sse.write(`data: ${JSON.stringify({ type: "status", botId: "b2", working: false, active: 0 })}\n\n`);
      await p.waitForTimeout(6500);
      ok(usageCalls > before, `${tag}: usage refreshed after a run ended`);
      // Tab reaches Approve with a visible focus ring
      await p.keyboard.press("Tab"); let seen = false;
      for (let i = 0; i < 40 && !seen; i++) { await p.keyboard.press("Tab"); seen = await p.evaluate(() => (document.activeElement?.textContent ?? "").includes("Approve") && (getComputedStyle(document.activeElement).outlineStyle !== "none" || getComputedStyle(document.activeElement).boxShadow !== "none")); }
      ok(seen, `${tag}: Tab reaches Approve with focus ring`);
      await p.getByRole("button", { name: "Deny" }).first().click(); await p.waitForTimeout(300);
      ok(answers === (name === "desktop" ? 1 : 2), `${tag}: Deny sends one answer`);
    }
    await p.context().close();
  }
}
await br.close(); srv.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
