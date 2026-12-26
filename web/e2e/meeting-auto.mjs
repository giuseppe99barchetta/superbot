// Meetings that start by themselves (ADR 0036) with a stand-in for the API: Settings, a task that waits for one, the window, the notice.
// 390 and 1280 px, light and dark, keyboard, slow and failed reads, a reconnection, and no request at rest.
// Needs `npm run build`; PW = playwright path, DIST = dist folder, AXE = axe.min.js, SHOTS = screenshot folder.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const json = (r, v, c = 200) => r.writeHead(c, { "content-type": "application/json" }).end(JSON.stringify(v));
const NOW = Date.now(), WHY = "It's migration work";
const bot = (id, name, o = {}) => ({ id, name, color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: id === "p", hidden: false, unread: false, preview: "", working: false, active: 0, pending: [], talks: true, ...o });
const task = (o = {}) => ({ id: 102, bot: "dev", botName: "Developer", asker: "p", origin: 1, thread: 1, status: "queued", text: "Move the table", error: null, title: "Move the table", project: null, dir: null, repo: null, lock: null, model: null, harness: null, session: null, after: null, continues: null, priority: 0, timeout: null, attempts: 0, nested: false,
  createdAt: NOW - 6e4, startedAt: null, finishedAt: null, phase: null, updatedAt: NOW, waitsFor: null, waitsWhy: "meeting", meet: WHY, meetEnd: null, ...o });
const met = (o = {}) => ({ id: 7, question: '"Move the table": It\'s migration work. How should this work be done?', material: "", bots: [{ id: "dev", name: "Developer" }, { id: "arch", name: "Architect" }], state: "running", reason: null, tokens: 9000, costUsd: null, createdAt: NOW - 3e4, endedAt: null, auto: "before", why: WHY, taskId: 102,
  turns: [{ bot: "dev", name: "Developer", round: 1, text: "**Copy first.**", cut: false, error: null, tokens: 9000, costUsd: null }], minutes: null, maxTokens: 120000, speaking: "arch", ...o });
const S = (key, value, min, max, type = "int") => ({ key, value, source: "default", default: value, min, max, type });
const state = {};
const srv = http.createServer(async (q, r) => {
  const u = q.url.split("?")[0], w = state[/case=([\w-]+)/.exec(q.headers.cookie ?? "")?.[1]];
  if (u.startsWith("/api/") && w) w.reads.push(`${q.method} ${u}`);
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); w.sse = r; return; }
  if (u === "/api/session") return json(r, { password: true, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: w.bots, paused: {}, meeting: w.at });
  if (u === "/api/settings") {
    if (q.method === "PUT") { let d = ""; for await (const c of q) d += c; const b = JSON.parse(d); w.puts.push(b); for (const s of w.settings) if (s.key in b) Object.assign(s, { value: Number(b[s.key] ?? s.default), source: b[s.key] === null ? "default" : "db" }); w.rules.on = !!w.settings[0].value; }
    json(r, { settings: w.settings, telegram: { on: false } });
    if (q.method === "PUT") w.send({ type: "settings" });
    return;
  }
  if (u === "/api/meetings") { if (w.slow) await new Promise((f) => setTimeout(f, w.slow)); return w.fail ? json(r, { error: "Meetings can't be read or saved now" }, 500) : json(r, { meetings: w.met ? [w.met, met({ id: 3, auto: null, why: null, taskId: null, state: "done", question: "Yours" })] : [], rules: w.rules }); }
  if (u === "/api/meetings/7") return w.fail ? json(r, { error: "Meetings can't be read or saved now" }, 500) : json(r, w.met);
  if (u === "/api/tasks/102") { const { phase, updatedAt, waitsFor, waitsWhy, ...t } = w.task; return json(r, { ...t, result: null, usage: null, meetingId: w.meetingId ?? null }); }
  if (u === "/api/tasks") return json(r, [w.task]);
  if (u === "/api/day") return json(r, { runs: [], cards: [] });
  if (u === "/api/threads") return json(r, []);
  if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
  if (u === "/api/tools") return json(r, { skills: [], mcp: [] });
  if (u.endsWith("/away")) return json(r, null);
  if (u === "/api/bots/p/messages" && w.messages) return json(r, w.messages);
  if (u.startsWith("/api/")) return json(r, /messages|models|usage$|routines|prompts|projects|tasks|notes|pending|secrets|grants/.test(u) ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m, why = "") => { if (!c) { fails++; console.log("FAIL", m, why); } else if (process.env.V) console.log("ok  ", m); };
const soon = async (f) => { for (let i = 0; i < 100; i++) { if (await f()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
const br = await chromium.launch();
async function open(name, width, scheme, o = {}) {
  const tag = `${name}-${width}-${scheme}`, small = width < 600;
  const w = state[tag] = { reads: [], puts: [], bots: [bot("p", "Coordinator"), bot("dev", "Developer"), bot("arch", "Architect")], at: null, task: task(), met: null, rules: { on: false, today: 0, max: 2, waiting: null },
    settings: [S("meeting_auto", 0, 0, 1, "bool"), S("meeting_before", 1, 0, 1, "bool"), S("meeting_stuck", 1, 0, 1, "bool"), S("meeting_auto_day", 2, 1, 5), S("meeting_auto_gap", 4, 1, 24), S("meeting_wait", 15, 10, 60)], ...o };
  w.send = (e) => w.sse?.write(`data: ${JSON.stringify(e)}\n\n`);
  const ctx = await br.newContext({ viewport: { width, height: small ? 844 : 800 }, colorScheme: scheme, hasTouch: small, isMobile: small });
  await ctx.addCookies([{ name: "case", value: tag, url }]);
  const p = await ctx.newPage(); p.setDefaultTimeout(10000); p.on("pageerror", (e) => ok(false, `${tag}: ${e.stack?.slice(0, 600)}`));
  await p.goto(url); await p.getByText("Coordinator").first().waitFor(); await soon(() => w.sse);
  return { p, w, tag };
}
const axe = async (p, sel, what) => {
  if (!process.env.AXE) return;
  if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE });
  const v = await p.evaluate(async (sel) => (await axe.run(document.querySelector(sel))).violations.map((x) => `${x.id}: ${x.nodes[0].html.slice(0, 160)}`), sel);
  ok(!v.length, `${what}: axe`, v.join(" | "));
};
const shot = (p, n) => shots && p.screenshot({ path: path.join(shots, `auto-${n}.png`) });
const small = (p, sel) => p.locator(sel).evaluateAll((a) => a.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 90)));

async function settings(width, scheme) {
  const { p, w, tag } = await open("set", width, scheme);
  await p.getByRole("button", { name: "Settings" }).first().click();
  await p.locator("#set-go-meetings").click();
  const page = p.locator("#set-meetings"), sw = (k) => p.locator(`#set-meeting_${k}`);
  await page.getByText("Off: none starts by itself.").waitFor();
  ok(!(await sw("auto").isChecked()) && await sw("before").isDisabled() && await sw("stuck").isDisabled(), `${tag}: off, and what is under it can't be changed`);
  await shot(p, `${tag}-off`);
  await sw("auto").focus(); await p.keyboard.press("Space");
  ok(await soon(async () => await sw("before").isEnabled() && await sw("before").isChecked() && await sw("stuck").isChecked()), `${tag}: on from the keyboard, with both reasons`);
  ok(JSON.stringify(w.puts) === '[{"meeting_auto":true}]', `${tag}: one save`, JSON.stringify(w.puts));
  ok(await soon(() => page.getByText("0 of 2 today, with those you asked the main Bot for.").isVisible()), `${tag}: how it stands follows`);
  ok(/15 minutes at most/.test(await page.innerText()) && /About 55K tokens each, never over 120K\./.test(await page.innerText()) && !/With one a day/.test(await page.innerText()), `${tag}: what it does and takes`);
  w.rules.waiting = "The usage limits of Claude Code aren't known"; w.send({ type: "settings" });
  ok(await soon(() => page.getByText("The last one didn't start: The usage limits of Claude Code aren't known.").isVisible()), `${tag}: why none starts now`);
  await page.getByRole("button", { name: "Fewer: At most a day" }).click();
  ok(await soon(() => page.getByText("With one a day it never starts").isVisible()), `${tag}: with one a day, stuck work gets none`);
  await sw("stuck").click();
  ok(await soon(() => w.puts.at(-1).meeting_stuck === false) && await sw("before").isChecked(), `${tag}: each reason by itself`);
  ok(await p.locator(".set-body").evaluate((e) => e.scrollWidth <= e.clientWidth + 1), `${tag}: no sideways scroll`);
  if (width < 600) { const s = await small(p, "#set-meetings button:not(.link), #set-meetings .field-switch, #set-meetings .field-step"); ok(!s.length, `${tag}: 44 px`, s); }
  await axe(p, "#set-meetings", tag); await shot(p, `${tag}-on`);
  w.fail = true; w.send({ type: "meeting", id: 1, state: "done", turn: 5, turns: 4, auto: null });
  await page.getByText("Couldn't load how it stands").waitFor();
  ok(await sw("auto").isEnabled(), `${tag}: a failed read of the meetings leaves the switches`);
  w.fail = false; await page.getByRole("button", { name: "Try again" }).click();
  ok(await soon(async () => !(await page.getByText("Couldn't load how it stands").count())), `${tag}: read again`);
  await p.context().close();
}

const toTask = async (p) => { await p.getByRole("button", { name: /^Bridge/ }).first().click(); await p.locator("main .seg").getByRole("button", { name: "Tasks", exact: true }).click(); await p.locator("main").getByRole("button", { name: /Move the table/ }).last().click(); };

async function work(width, scheme) {
  const { p, w, tag } = await open("work", width, scheme);
  await toTask(p);
  await p.locator(".tk").getByText("Waiting for its meeting.").waitFor(); await shot(p, `${tag}-waits`);
  // It starts by itself: told once, whatever comes after.
  w.met = met(); w.at = { id: 7, turn: 1, turns: 4, auto: "before" };
  const turn = (n, state = "running") => w.send({ type: "meeting", id: 7, state, turn: n, turns: 4, auto: "before" });
  const notice = p.getByText("A meeting started by itself.");
  turn(1); await notice.waitFor(); turn(1); turn(2);
  await p.waitForTimeout(300); ok(await notice.count() === 1, `${tag}: one notice`);
  await shot(p, `${tag}-notice`);
  await p.locator(".toast, .toasts").getByRole("button", { name: "Open" }).first().click();
  const win = p.locator("dialog.mt[open]"); await win.getByText(`Started by itself: ${WHY}.`).waitFor();
  ok(await win.getByText("The work starts when this ends.").isVisible(), `${tag}: a stop lets the work start`);
  ok(await win.getByRole("button", { name: "Stop", exact: true }).evaluate((e) => document.getElementById(e.getAttribute("aria-describedby"))?.textContent) === "The work starts when this ends.", `${tag}: said on Stop too`);
  ok(await win.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), `${tag}: no sideways scroll`);
  if (width < 600) { const s = await small(p, "dialog.mt button:not(.link, .toast *)"); ok(!s.length, `${tag}: 44 px`, s); }
  await axe(p, "dialog.mt", tag); await shot(p, `${tag}-window`);
  w.fail = true; turn(3); await win.getByRole("alert").waitFor(); w.fail = false; turn(3);
  ok(await soon(async () => !(await win.getByRole("alert").count())), `${tag}: a failed read goes with the next one`);
  await win.getByRole("button", { name: "Open task #102" }).focus(); await p.keyboard.press("Enter");
  ok(await soon(async () => !(await win.count()) && await p.locator(".tk h2").isVisible()), `${tag}: from the window to its task, by keyboard`);
  // The connection drops and comes back in the middle of it.
  const before = w.reads.length; w.sse.end(); w.sse = null;
  ok(await soon(() => w.sse && w.reads.slice(before).some((x) => x.endsWith("/api/state"))), `${tag}: back online`);
  await p.waitForTimeout(300); turn(4); await p.waitForTimeout(300);
  ok(await notice.count() === 0, `${tag}: not told again after a reconnection`);
  // Over: the open task says so, with the way to the minutes.
  w.met = met({ state: "done", minutes: "## Recommendation\nCopy first.", speaking: null, endedAt: NOW }); w.at = null; w.meetingId = 7;
  Object.assign(w.task, { status: "running", startedAt: NOW, waitsWhy: null, meetEnd: "minutes" });
  turn(5, "done"); w.send({ type: "task", id: 102, bot: "dev", status: "running", thread: 1 });
  await p.locator(".tk").getByText(`A meeting came first: ${WHY}.`).waitFor(); await shot(p, `${tag}-came`);
  await axe(p, ".tk", `${tag} task`);
  await p.locator(".tk").getByRole("button", { name: "Open the meeting" }).click(); await win.getByText("Copy first.").first().waitFor();
  await p.keyboard.press("Escape"); await soon(async () => !(await win.count()));
  // At rest nothing is asked.
  await p.waitForTimeout(1500); const n = w.reads.length; await p.waitForTimeout(10_000);
  ok(w.reads.length === n, `${tag}: no request in 10 s at rest`, w.reads.slice(n).join());
  // The list, slow: it says which ones began by themselves.
  w.slow = 600; await p.locator(".toast").getByRole("button", { name: /Dismiss|Close/ }).first().click(); await p.getByRole("button", { name: "Close task" }).click(); await p.locator(".tk").waitFor({ state: "detached" }); /* one Back is enough, though the window opened it again */ await p.locator(".br-meet").click();
  await win.getByText(/^By itself · /).waitFor(); ok(await win.getByText(/By itself/).count() === 1, `${tag}: only that one`);
  await p.context().close();
}

/** The main Bot opened it, as the user asked (`botctl meeting`). */
async function asked(width, scheme) {
  const msg = (id, role, text, o = {}) => ({ id, botId: "p", role, text, question: null, error: false, status: "done", fromBot: null, replyTo: null, at: NOW - 1e5 + id * 1000, thread: 1, progress: false, ...o });
  const { p, w, tag } = await open("asked", width, scheme, { messages: [msg(1, "user", "Ask Developer and Architect in a meeting"), msg(2, "bot", "They are talking.", { replyTo: 1 }), msg(3, "reply", "Minutes of meeting #7 (Developer, Architect) about: Blue?\n\nBlue.", { replyTo: 1 }), msg(4, "bot", "They say blue.", { replyTo: 3 })] });
  if (width < 600) await p.getByText("Coordinator").first().click();
  await p.getByText("They say blue.").waitFor();
  const steps = p.locator(".th-steps").last(); if (await steps.count()) await steps.locator("summary").click();
  ok(await soon(() => p.getByText("Reply from a meeting").first().isVisible()), `${tag}: the chat says where it comes from`, await p.locator("main").innerText());
  await shot(p, `${tag}-chat`);
  w.met = met({ auto: "asked", why: "Coordinator opened it because you asked", taskId: null }); w.at = { id: 7, turn: 1, turns: 4, auto: "asked" };
  w.send({ type: "meeting", id: 7, state: "running", turn: 1, turns: 4, auto: "asked" });
  await p.getByText("Coordinator opened a meeting for you.").waitFor();
  await p.locator(".toast, .toasts").getByRole("button", { name: "Open" }).first().click();
  const win = p.locator("dialog.mt[open]"); await win.getByText("Coordinator opened it because you asked.").waitFor();
  ok(!(await win.getByText(/Started by itself|Open task|The work starts/).count()) && await win.getByRole("button", { name: "Stop", exact: true }).isEnabled(), `${tag}: who opened it, and the stop`);
  await axe(p, "dialog.mt", tag); await shot(p, `${tag}-window`);
  await p.context().close();
}

async function without() {
  const { p, tag } = await open("without", 1280, "light", { task: task({ status: "running", startedAt: NOW, waitsWhy: null, meetEnd: "No place came free in time" }) });
  await toTask(p);
  await p.locator(".tk").getByText("It started without a meeting: No place came free in time.").waitFor();
  ok(!(await p.locator(".tk").getByRole("button", { name: "Open the meeting" }).count()), `${tag}: no way to one that wasn't there`);
  await p.context().close();
  const one = await open("alone", 1280, "light", { bots: [bot("p", "Coordinator"), bot("dev", "Developer", { harness: "codex", talks: false })] });
  await one.p.getByRole("button", { name: "Settings" }).first().click(); await one.p.locator("#set-go-meetings").click();
  await one.p.getByText("None can start now: it takes two Bots").waitFor(); await one.p.context().close();
}

const runs = [[390, "light"], [390, "dark"], [1280, "light"], [1280, "dark"]].flatMap(([w, s]) => [[settings, w, s], [work, w, s], [asked, w, s]]);
for (const [f, ...a] of [...runs, [without]].filter(([f, ...a]) => !process.env.ONLY || `${f.name}-${a.join("-")}` === process.env.ONLY)) await f(...a).catch((e) => ok(false, `${f.name} ${a}: ${e.stack.slice(0, 500)}`));
await br.close(); srv.closeAllConnections(); srv.close();
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
