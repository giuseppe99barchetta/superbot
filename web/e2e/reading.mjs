// The chat opens at the first unread message; a retry of the harness counts down; a routine reads in plain words. Mock API + SSE over the built app.
// Needs `npm run build`; Playwright via env PW. Screenshots to $SHOTS.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const json = (r, v, s = 200) => r.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(v));
let fails = 0; const ok = (c, m, extra = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : extra); };
const MIN = 60_000, LONG = "The import now accepts both formats, and the older rows were left as they were. ".repeat(9);

/** Ann: 20 read messages, then `unread` new ones. Ben: the same, all read. */
function world({ unread = 6, seen = true } = {}) {
  const T = Date.now() - 200 * MIN, w = { clients: new Set(), read: [] };
  const bot = (id, name, o = {}) => ({ id, name, color: id === "b1" ? "#4aa3ff" : "#f59e0b", shape: "bean", harness: "claude", model: null, effort: null, primary: id === "b1", hidden: false, unread: false, seenAt: T + 20.5 * MIN, preview: "", working: false, active: 0, pending: [], ...o });
  const m = (b, n, role, text) => ({ id: (b === "b1" ? 0 : 1000) + n, botId: b, role, text, question: null, error: false, fromBot: null, replyTo: role === "bot" ? (b === "b1" ? 0 : 1000) + 1 : null, thread: (b === "b1" ? 0 : 1000) + 1, at: T + n * MIN });
  const chat = (b, extra) => Array.from({ length: 20 + extra }, (_, i) => m(b, i + 1, i ? "bot" : "user", i < 20 ? `Read ${i + 1}. ${LONG}` : `NEW ${i - 19}. ${LONG}`));
  w.msgs = { b1: chat("b1", unread), b2: chat("b2", 0) };
  w.bots = [bot("b1", "Ann", { unread: unread > 0, ...(seen ? {} : { seenAt: null }) }), bot("b2", "Ben")];
  const day = (d, h) => { const x = new Date(); x.setDate(x.getDate() + d); x.setHours(h, 0, 0, 0); return +x; };
  const r = (id, name, cron, o) => ({ id, bot_id: "b1", name, cron, instruction: "x", enabled: true, last_run_at: null, created_at: 1, condition: "always", next_run_at: day(1, 9), last_run: null, ...o });
  w.routines = [
    r("r1", "Morning summary", "0 9 * * *", { last_run: { at: day(-1, 9), status: "done" } }),
    r("r2", "Backup check", "30 7 * * 1-5", { next_run_at: day(1, 7) + 30 * MIN, last_run: { at: day(-1, 7), status: "failed" } }),
    r("r3", "Weekly report", "0 9 * * 5", { enabled: false, next_run_at: null, last_run: { at: day(-5, 9), status: "unknown" } }),
    r("r4", "Quarter close", "0 9 1 1,4,7,10 *", { next_run_at: day(9, 9) }),
  ];
  w.send = (e) => w.clients.forEach((c) => c.write(`data: ${JSON.stringify(e)}\n\n`));
  w.add = (n) => { const x = { ...m("b1", 500 + n, "bot", `LATER ${n}. ${LONG}`), at: Date.now() }; w.msgs.b1.push(x); w.bots[0].unread = true; w.send({ type: "message", message: x, bot: w.bots[0] }); };
  w.srv = http.createServer((q, res) => {
    const u = new URL(q.url, "http://x").pathname, b = u.split("/")[3];
    if (u === "/api/events") { res.writeHead(200, { "content-type": "text/event-stream" }); res.write(":\n\n"); w.clients.add(res); q.on("close", () => w.clients.delete(res)); return; }
    if (u === "/api/session") return json(res, { password: false, ok: true });
    if (u === "/api/state") return json(res, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: w.bots, paused: {} });
    if (u.endsWith("/read")) { w.read.push(b); Object.assign(w.bots.find((x) => x.id === b), { unread: false, seenAt: Date.now() }); json(res, { ok: true }); return w.send({ type: "bot", bot: w.bots.find((x) => x.id === b) }); }
    if (u.endsWith("/messages")) return json(res, w.msgs[b]);
    if (u.endsWith("/routines")) return json(res, w.routines);
    if (u.endsWith("/away")) return json(res, null);
    if (u === "/api/health") return json(res, { error: "x" }, 500);
    if (/\/(threads|models|prompts|usage|notes|projects|tasks)$/.test(u)) return json(res, []);
    if (u.startsWith("/api/")) return json(res, {});
    const f = path.join(dist, u === "/" ? "index.html" : u);
    fs.readFile(f, (e, d) => e ? res.writeHead(404).end() : res.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
  }).listen(0);
  w.url = `http://127.0.0.1:${w.srv.address().port}/`;
  return w;
}
const br = await chromium.launch({ executablePath: process.env.CHROME });
async function open(w, vp, scheme = "dark") {
  const phone = vp.width < 720, ctx = await br.newContext({ viewport: vp, colorScheme: scheme, hasTouch: phone, isMobile: phone, locale: "en-US" });
  const p = await ctx.newPage(); p.setDefaultTimeout(15000); p.errors = []; p.on("pageerror", (e) => p.errors.push(String(e.stack).slice(0, 400)));
  await p.goto(w.url); await p.locator(".messages .msg").first().waitFor({ state: "attached" }).catch(async (e) => { console.log(p.errors, (await p.locator("body").innerText()).slice(0, 300)); throw e; });
  return p;
}
const settle = (p) => p.waitForTimeout(450);
/** Where a message starts, from the top of the chat; and how far the chat is from its end. */
const top = (p, id) => p.evaluate((id) => Math.round(document.querySelector(`[data-mid="${id}"]`).getBoundingClientRect().top - document.querySelector(".messages").getBoundingClientRect().top), id);
const below = (p) => p.locator(".messages").evaluate((e) => Math.round(e.scrollHeight - e.scrollTop - e.clientHeight));
const atStart = (t) => t >= 0 && t < 120;
const row = (p, name) => p.locator(".bot-row", { hasText: name }).first();
const VIEWS = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } };

const runs = Object.entries(VIEWS).map(async ([name, vp]) => {
  const phone = name === "phone";
  { // unread, then live, then another Bot and back
    const w = world(), p = await open(w, vp); if (phone) await row(p, "Ann").click(); await settle(p);
    ok(atStart(await top(p, 21)), `${name}: opens at the first unread message`, await top(p, 21));
    ok(w.read.includes("b1") && await p.locator(".jump").isVisible(), `${name}: the visit is recorded, the way to the end is there`);
    if (shots) await p.screenshot({ path: path.join(shots, `unread-${name}.png`) });
    const was = await top(p, 21); w.add(1); await settle(p);
    ok(await top(p, 21) === was, `${name}: a new message doesn't move what you read`);
    await p.locator(".jump").click(); await p.waitForFunction(() => { const e = document.querySelector(".messages"); return e.scrollHeight - e.scrollTop - e.clientHeight < 5; });
    w.add(2); await settle(p);
    ok(await below(p) < 5, `${name}: at the end, what comes under your eyes is followed`, await below(p));
    if (phone) await p.getByRole("button", { name: "Back to Bots" }).click();
    await row(p, "Ben").click(); await settle(p);
    ok(await below(p) < 5, `${name}: a chat with nothing unread opens at its end`, await below(p));
    if (phone) await p.getByRole("button", { name: "Back to Bots" }).click(); await settle(p);
    w.add(3); w.add(4); await settle(p);
    await row(p, "Ann").click(); await settle(p);
    ok(atStart(await top(p, 503)), `${name}: back to a chat loaded before: the first unread one`, await top(p, 503));
    if (phone) { // the same chat, under the list while it came
      await p.locator(".messages").evaluate((e) => (e.scrollTop = 0)); await p.getByRole("button", { name: "Back to Bots" }).click(); await settle(p);
      w.add(5); w.add(6); await settle(p); await row(p, "Ann").click(); await settle(p);
      ok(atStart(await top(p, 505)), "phone: the same chat again: the first unread one", await top(p, 505));
      await p.locator(".messages").evaluate((e) => (e.scrollTop = 300)); await p.getByRole("button", { name: "Back to Bots" }).click(); await settle(p); await row(p, "Ann").click(); await settle(p);
      ok(await p.locator(".messages").evaluate((e) => Math.round(e.scrollTop)) === 300, "phone: nothing new: where you were");
    }
    ok(!p.errors.length, `${name}: no script errors`, p.errors.join("|")); await p.context().close(); w.srv.close();
  }
  { // one short unread, and a Bot whose last visit isn't on record
    const w = world({ unread: 1 }); w.msgs.b1.at(-1).text = "NEW short"; const p = await open(w, vp); if (phone) await row(p, "Ann").click(); await settle(p);
    ok(await below(p) < 5, `${name}: one short unread message: the end`, await below(p)); await p.context().close(); w.srv.close();
    const w2 = world({ seen: false }), p2 = await open(w2, vp); if (phone) await row(p2, "Ann").click(); await settle(p2);
    ok(await below(p2) < 5, `${name}: no visit on record: the end, as before`, await below(p2)); await p2.context().close(); w2.srv.close();
  }
  { // came while the page was hidden
    const w = world({ unread: 0 }), p = await open(w, vp); if (phone) await row(p, "Ann").click(); await settle(p);
    await p.evaluate(() => { Object.defineProperty(document, "hidden", { get: () => window.hid, configurable: true }); window.hid = true; dispatchEvent(new Event("blur")); document.dispatchEvent(new Event("visibilitychange")); });
    w.add(1); w.add(2); w.add(3); await settle(p);
    await p.evaluate(() => { window.hid = false; document.dispatchEvent(new Event("visibilitychange")); dispatchEvent(new Event("focus")); }); await settle(p);
    ok(atStart(await top(p, 501)), `${name}: came with the page hidden: its first one`, await top(p, 501)); await p.context().close(); w.srv.close();
  }
  for (const scheme of ["dark", "light"]) { // retry, routines
    const w = world({ unread: 0 }), p = await open(w, vp, scheme), tag = `${name}-${scheme}`; if (phone) await row(p, "Ann").click(); await settle(p);
    w.send({ type: "status", botId: "b1", working: true, status: "Thinking", thread: 1, run: 1, active: 1 });
    w.send({ type: "status", botId: "b1", working: true, status: "Retry 2 of 10", retryAt: Date.now() + 8000 });
    const tool = p.locator(".msg.live .tool"); await p.waitForFunction(() => /in \d+s/.test(document.querySelector(".msg.live .tool")?.textContent ?? ""));
    const a = await tool.innerText(); if (shots) await p.screenshot({ path: path.join(shots, `retry-${tag}.png`) }); await p.waitForTimeout(1300); const c = await tool.innerText();
    ok(/Retry 2 of 10 in [78]s/.test(a) && parseInt(c.split(" in ")[1]) < parseInt(a.split(" in ")[1]), `${tag}: the retry counts down`, `${a} -> ${c}`);
    ok(/Retry 2 of 10$/.test((await p.locator(".messages > [aria-live]").textContent()).trim()), `${tag}: a screen reader hears it once, without the seconds`);
    w.send({ type: "status", botId: "b1", working: true, status: "Thinking" }); await settle(p);
    ok((await tool.innerText()).trim() === "Thinking", `${tag}: over with the answer`);
    w.send({ type: "status", botId: "b1", working: false, active: 0 });
    await p.getByRole("button", { name: "Details" }).first().click(); await p.locator(".routine-when").first().waitFor(); await settle(p);
    const [r1, r2, r3, r4] = (await p.locator(".routine-when").allInnerTexts()).map((t) => t.replace(/\u202f/g, " "));
    ok(r1 === "Every day at 9:00 AM · next Tomorrow 9:00 AM · last Yesterday 9:00 AM: done", `${tag}: in words, next, last`, r1);
    ok(/^Weekdays at 7:30 AM · .*: failed$/.test(r2) && /^Every Friday at 9:00 AM · paused · last [^:]+:00 AM$/.test(r3) && r4.startsWith("0 9 1 1,4,7,10 * · next "), `${tag}: failed, paused, unknown, a cron too odd for words`, [r2, r3, r4].join(" | "));
    await p.locator(".routine-when").first().scrollIntoViewIfNeeded(); if (shots) await p.screenshot({ path: path.join(shots, `routines-${tag}.png`) });
    w.routines[0].last_run = { at: Date.now(), status: "failed" }; w.send({ type: "status", botId: "b1", working: false, active: 0 });
    await p.locator(".routine-when", { hasText: /Every day.*last Today.*failed/ }).waitFor().then(() => ok(true, `${tag}: the outcome comes when the run ends`), () => ok(false, `${tag}: the outcome comes when the run ends`));
    ok(!p.errors.length, `${tag}: no script errors`, p.errors.join("|")); await p.context().close(); w.srv.close();
  }
});
await Promise.all(runs); await br.close(); console.log(fails ? `${fails} failed` : "all ok"); process.exit(fails ? 1 : 0);
