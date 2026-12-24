// Chat progress lines: spinner only while the task is open. Needs `npm run build`; Playwright via env PW.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const now = Date.now(), json = (r, v, s = 200) => r.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(v));
const bot = { id: "b1", name: "Ada", color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] };
const prog = (id, replyTo) => ({ id, botId: "b1", role: "bot", text: `step ${id}`, question: null, error: false, fromBot: null, replyTo, progress: true, at: now - 1000 * (10 - id) });
const task = (id, status) => ({ id, bot: "b1", botName: "Ada", status, title: `Task ${id}`, text: null, error: null, createdAt: now - 7e6, startedAt: now - 3e6, finishedAt: null });
let sse;
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); sse = r; return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/api/tasks") return json(r, [task(5, "running"), task(6, "done"), task(8, "failed")]); // #7 is not there: archived
  if (u === "/api/health") return json(r, { checkedAt: now, level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
  if (u.endsWith("/away")) return json(r, null);
  if (u.endsWith("/messages")) return json(r, [prog(1, 5), prog(2, 6), prog(3, 7), prog(4, 8)]);
  if (u.startsWith("/api/")) return json(r, u.endsWith("/models") ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const reducedMotion of ["no-preference", "reduce"]) {
  const p = await (await br.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion })).newPage();
  p.on("pageerror", (e) => console.log("ERR", e.stack.split("\n").slice(0,4).join(" | ")));
  await p.goto(url);
  const line = (n) => p.locator('.event[data-kind="task"]', { hasText: `Task #${n} ` });
  await line(5).waitFor({ timeout: 15000 });
  await p.waitForFunction(() => document.querySelectorAll('.event[data-kind="task"] .spin').length <= 1 && document.body.innerText.includes("Task #6 · done"));
  ok(await line(5).locator(".spin").count() === 1, `${reducedMotion}: running task has .spin`);
  ok(await line(6).locator(".spin").count() === 0 && await line(6).locator("svg.ic").count() === 1 && /· done/.test(await line(6).innerText()), "done task: tick, no .spin, text done");
  ok(await line(8).locator(".spin").count() === 0 && /· failed/.test(await line(8).innerText()), "failed task: no .spin, text failed");
  ok(await line(7).locator(".spin").count() === 0 && await line(7).locator("svg.ic").count() === 1, "unknown task: neutral icon, no .spin");
  const anim = await line(5).locator(".spin").evaluate((e) => getComputedStyle(e).animationName);
  ok((reducedMotion === "reduce") === (anim === "none"), `${reducedMotion}: spin animation = ${anim}`);
  sse.write(`data: ${JSON.stringify({ type: "task", id: 5, bot: "b1", status: "done" })}\n\n`);
  await p.waitForFunction(() => document.body.innerText.includes("Task #5 · done"));
  ok(await p.locator('.event[data-kind="task"] .spin').count() === 0, "after the end event: no .spin left");
  await p.close();
}
await br.close(); srv.close();
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
