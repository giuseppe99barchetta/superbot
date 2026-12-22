// The composer keeps focus, caret, selection and text while messages and Bot updates arrive (phone and desktop).
// Mock API + SSE over the built app. Needs `npm run build` first; Playwright path via env.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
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
  if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
const push = (e) => { if (e.message) thread.push(e.message); sse.write(`data: ${JSON.stringify(e)}\n\n`); };
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const [name, vp] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 800 }]]) {
  const p = await (await br.newContext({ viewport: vp, hasTouch: name === "phone" })).newPage();
  await p.goto(url);
  await p.getByText("Ada").first().click(); // open the chat (phone: list -> chat)
  const ta = p.locator(".composer textarea"); await ta.waitFor();
  await ta.click(); await ta.fill("hello wor"); await ta.press("ArrowLeft"); await ta.press("Shift+ArrowLeft");
  await p.waitForTimeout(400); // the Back button's own focus (phone) has settled
  await ta.focus();
  const snap = () => p.evaluate(() => { const t = document.querySelector(".composer textarea"); return { f: document.activeElement === t, v: t.value, s: t.selectionStart, e: t.selectionEnd }; });
  const before = await snap();
  for (const e of [
    { type: "message", message: msg(2, "bot", "new from bot"), bot: bot({ preview: "new from bot", unread: true }) },
    { type: "message", message: msg(3, "peer", "task progress"), bot: bot({ active: 1 }) },
    { type: "bot", bot: bot({ name: "Ada", preview: "x" }) },
    { type: "resync" },
    { type: "status", botId: "b1", working: true, status: "Working", active: 1 },
  ]) { push(e); await p.waitForTimeout(250); }
  ok(await p.getByText("new from bot").count() > 0, `${name}: message shown`);
  const after = await snap();
  ok(before.f && after.f, `${name}: textarea still focused`);
  ok(after.v === before.v && after.s === before.s && after.e === before.e, `${name}: text, caret, selection unchanged`);
}
await br.close(); srv.close(); process.exit(fails ? 1 : 0);
