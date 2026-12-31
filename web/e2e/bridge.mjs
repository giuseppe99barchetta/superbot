// The Bridge: mock API + SSE over the built app, an invented day at a fixed clock. Needs `npm run build`; Playwright via env PW, axe-core via env AXE (optional).
// Screenshots to $SHOTS. Run: node e2e/bridge.mjs [dark|light|times|pile|swipe|keys|approve|states|tasks|task|usage|now|project|phone|races|many|fit ...]   (no group = all, one after the other)
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS ?? "shots"; fs.mkdirSync(shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const json = (r, v, s = 200) => r.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(v));
const hm = (s) => { const [h, m] = s.split(":"); return new Date(2026, 11, 22, +h, +m).getTime(); };
const NOW = hm("14:32"), wait = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const ok = (c, m, extra = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : extra); };

const BOTS = [["lead", "SuperBot", "#f5f5f5", "waddle"], ["arch", "Architect", "#3b82f6", "gem"], ["dev", "Developer", "#e8702e", "square"], ["rev", "Reviewer", "#4fb5a5", "drop"], ["des", "Designer", "#8b5cf6", "cloud"],
  ["res", "Research", "#e9a23b", "peanut"], ["sys", "SysAdmin", "#7a7a7a", "gear"], ["home", "Home", "#e64a9c", "jelly"], ["pers", "Personal", "#9a6b3f", "bean"], ["biz", "Business", "#e5484d", "onigiri"],
  ["x1", "Translator", "#4cc06a", "gear"], ["x2", "Support", "#3b82f6", "jelly"], ["x3", "Archivist", "#9a6b3f", "square"], ["x4", "Tester", "#8b5cf6", "gem"], ["x5", "Writer", "#e8702e", "drop"]];
const J = (id, asker, bot, title, start, end, costUsd, o = {}) => ({ id, asker, bot, botName: bot, title, text: null, error: null, status: end ? "done" : start ? "running" : "queued", createdAt: hm(o.queued ?? start), startedAt: start && hm(start), finishedAt: end && hm(end), costUsd,
  phase: null, after: null, thread: 1, kind: null, origin: null, priority: 0, attempts: 1, nested: false, updatedAt: NOW, ...o, queued: undefined });
const TASKS = () => [
  J(401, "lead", "res", "Compare three backup tools", "08:12", "08:41", .31, { thread: 3 }), J(402, "lead", "arch", "Spec for bulk import", "08:50", "09:34", .92),
  J(403, "lead", "dev", "Build bulk import", "09:36", "11:08", 2.1, { after: 402, queued: "08:51" }), J(404, "lead", "rev", "Review bulk import", "11:10", "11:31", .58, { after: 403, queued: "08:51", kind: "review" }),
  J(407, "home", "home", "Weekly energy report", "09:00", "09:06", .04, { thread: null }),
  J(408, "lead", "sys", "Check disk growth", "10:20", "10:33", .11, { status: "failed", error: "The disk tool timed out", thread: 3 }), J(409, "lead", "sys", "Check disk growth, second try", "10:25", "11:02", .19, { thread: 3 }),
  J(411, "lead", "dev", "Release 2.4: build and tag", "13:40", null, .46, { phase: "Tests passed, ready to push", thread: 2 }), J(412, "lead", "arch", "Spec for CSV export", "14:02", null, null, { phase: "Reading the importer", thread: 4 }),
  J(413, "arch", "res", "What do other tools export?", "14:11", null, null, { phase: "Reading 6 pages", thread: 4 }), J(414, "lead", "biz", "Pricing options for spring", "13:50", null, .27, { phase: "Two drafts ready", thread: 5 }),
  J(415, "lead", "dev", "Build CSV export", null, null, null, { after: 412, queued: "14:03", thread: 4 }), J(416, "lead", "rev", "Review CSV export", null, null, null, { after: 415, queued: "14:03", thread: 4 }),
  J(417, "lead", "sys", "Read the router log", "14:21", null, .08, { phase: "On the sign-in page", thread: 3 }), J(418, "lead", "arch", "Rename the export columns", "14:20", null, null, { thread: 4 }),
];
const C = (id, bot, kind, title, at, o = {}) => ({ id, bot, kind, title, at: hm(at), thread: 1, answer: null, ...o });
const CARDS = () => [C(50, "dev", "approval", "Use the test copy", "10:02", { answeredAt: hm("10:05"), answer: "Approve" }), C(51, "arch", "question", "Keep the old import format too?", "09:10", { answeredAt: hm("09:21"), answer: "Yes, for one release" }),
  C(52, "sys", "approval", "Free some space", "10:28", { expiredAt: hm("10:58"), thread: 3 }),
  C(61, "home", "approval", "Set the night temperature to 18° until March", "14:29", { thread: null }), C(62, "dev", "approval", "Push release 2.4 to the public repository", "14:24", { thread: 2 }),
  C(63, "sys", "handoff", "Sign in to the router page so I can read its log", "14:27", { thread: 3 }), C(64, "biz", "question", "Which price should the draft lead with?", "14:18", { thread: 5 })];
const OPTS = { 61: ["Approve", "Deny"], 62: ["Approve", "Deny"], 63: ["Done", "Skip"], 64: ["€9 a month", "€12 a month", "Show both"] };
const RUNS = () => [{ bot: "lead", from: hm("08:49"), to: hm("08:50"), costUsd: .1, thread: 1, failed: false }, { bot: "lead", from: hm("12:00"), to: hm("12:04"), costUsd: .2, thread: 2, failed: true }, { bot: "lead", from: hm("14:30"), to: null, costUsd: null, thread: 4, failed: false }];
const THREADS = () => [[1, "Bulk import: people want to load a whole spreadsheet at once"], [2, "Get release 2.4 out today"], [3, "Is the disk filling up again?"], [4, "CSV export, for people who want their data in a spreadsheet"], [5, "Pricing options for spring"]]
  .map(([id, title]) => ({ id, botId: "lead", title, at: hm("08:10"), lastAt: NOW, state: "running", tasks: 2, openTasks: 1, cards: 0, bots: ["lead"], costUsd: null }));

const USAGE = () => [["dev", 2.56, 5, 2.4e6], ["arch", 1.44, 0, 1.2e6], ["lead", 0.3, 0, 4e5]].map(([id, costUsd, , input]) => ({ botId: id, botName: BOTS.find((b) => b[0] === id)[1], harness: "claude", runs: 3, input, output: 1000, cached: 0, costUsd, ms: 1 })).concat({ botId: "res", botName: "Research", harness: "codex", runs: 2, input: 5000, output: 100, cached: 0, costUsd: null, ms: 1 });
const RESULT = "**Ready to merge.** Two small notes.\n\n" + "A longer line of the result. ".repeat(30);

function world({ n = 10, quiet = false, password = true, busy = false, many = 0, unread = ["des", "pers"], paused = {}, expires = { 61: "14:44", 62: "14:54", 63: "14:57" } } = {}) {
  const w = { posts: [], calls: [], tasks: TASKS(), cards: CARDS(), runs: RUNS(), threads: THREADS(), down: false, slow: 0, usage: USAGE(), usageDown: false, week: [] };
  if (quiet) { w.tasks = w.tasks.filter((t) => t.finishedAt); w.cards = w.cards.filter((c) => c.answeredAt || c.expiredAt); w.runs = w.runs.filter((r) => r.to); }
  if (busy) BOTS.slice(1, n).forEach(([id], i) => w.tasks.push(J(500 + i, i % 3 ? "lead" : BOTS[(i % 8) + 1][0], id, `A long job title for number ${i}`, "14:00", null, null, { thread: (i % 5) + 1 })));
  for (let i = 0; i < many; i++) w.tasks.push(J(600 + i, "lead", BOTS[1 + (i % 9)][0], `Small job ${i}`, new Date(hm("08:00") + i * 18e4).toTimeString().slice(0, 5), new Date(hm("08:02") + i * 18e4).toTimeString().slice(0, 5), .01));
  const open = (c) => !c.answeredAt && !c.expiredAt && !c.closedAt;
  w.bots = () => BOTS.slice(0, n).map(([id, name, color, shape]) => {
    const active = w.tasks.filter((t) => t.bot === id && t.status === "running").length, working = w.runs.some((r) => r.bot === id && !r.to);
    const pending = w.cards.filter((c) => c.bot === id && open(c)).map((c) => ({ id: c.id, thread: c.thread ?? undefined, title: c.title, options: OPTS[c.id] ?? ["Approve", "Deny"], approval: c.kind === "approval" || undefined, handoff: c.kind === "handoff" || undefined, expiresAt: expires[c.id] ? hm(expires[c.id]) : undefined }));
    return { id, name, color, shape, harness: "claude", model: null, effort: null, primary: id === "lead", hidden: false, unread: unread.includes(id), budgetUsd: id === "dev" ? 5 : null, preview: "ok", working, active: active + working, status: working ? "Thinking" : undefined, pending, attention: pending.length ? "wait" : undefined };
  });
  w.sse = new Set(); w.send = (e) => w.sse.forEach((r) => r.write(`data: ${JSON.stringify(e)}\n\n`));
  w.settle = (id, f) => { const c = w.cards.find((x) => x.id === id); f(c); const q = { title: c.title, options: OPTS[id] ?? ["Approve", "Deny"], picked: c.answer ? 0 : null, approval: c.kind === "approval" };
    w.send({ type: "message", message: { id, botId: c.bot, role: "bot", text: "", question: q, error: false, fromBot: null, replyTo: null, thread: c.thread ?? id, at: c.at }, bot: w.bots().find((b) => b.id === c.bot) }); };
  w.ask = (id, bot, kind, title, o = {}) => { w.cards.push(C(id, bot, kind, title, "14:32", o)); if (o.expires) expires[id] = o.expires; w.settle(id, () => {}); };
  w.srv = http.createServer((q, r) => {
    const url = new URL(q.url, "http://x"), u = url.pathname; w.calls.push(`${q.method} ${u}`);
    if (u === "/api/events") { if (w.down) return r.writeHead(502).end(); r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); w.sse.add(r); r.on("close", () => w.sse.delete(r)); return; }
    if (u.startsWith("/api/") && w.down) return json(r, { error: "down" }, 502);
    if (u === "/api/session") return json(r, { password, ok: true });
    if (u === "/api/state") return json(r, { me: { name: "Ann" }, harnesses: ["claude"], defaultHarness: "claude", bots: w.bots(), paused });
    if (u === "/api/tasks") return w.never ? undefined : json(r, NOW - url.searchParams.get("since") > 2 * 864e5 ? [...w.tasks, ...w.week] : w.tasks);
    if (u === "/api/usage") return w.usageDown ? json(r, { error: "x" }, 500) : json(r, w.usageOf ? w.usageOf(url.searchParams.get("project")) : w.usage);
    if (u === "/api/projects" && w.projects) return json(r, { projects: w.projects, threads: w.belongs });
    if (u === "/api/limits") return json(r, { claude: { five_hour: { used_percent: 42, resets: "Dec 22, 9pm" }, week: { used_percent: 18 }, seen_at: NOW } });
    { const m = u.match(/^\/api\/tasks\/(\d+)(\/\w+)?$/), t = m && [...w.tasks, ...w.week, ...(w.old ?? [])].find((x) => x.id === +m[1]);
      if (m && !m[2]) return t ? json(r, { ...t, text: `Do this: ${t.title}`, result: t.status === "done" ? RESULT : null, draft: t.finishedAt ? undefined : "What it writes **now**", usage: { input: 1000, output: 50, costUsd: t.costUsd, costUnknownRuns: 1, ms: 1000 } }) : json(r, { error: "no such task" }, 404);
      if (m?.[2] === "/messages") return json(r, !t ? [] : [{ id: 1, botId: t.bot, role: "bot", text: "First step done", question: null, error: false, fromBot: null, replyTo: t.id, progress: true, thread: 1, at: t.createdAt }]);
      if (m?.[2] === "/retry") { let b = ""; q.on("data", (d) => (b += d)).on("end", () => { w.posts.push([u, b]); w.tasks.push({ ...t, id: 950 + w.tasks.filter((x) => x.id >= 950).length, status: "running", startedAt: NOW, finishedAt: null, text: JSON.parse(b).text ?? t.text }); const id = w.tasks.at(-1).id; Promise.resolve(w.gate).then(() => json(r, { id }, 202)); w.send({ type: "task", id, bot: t.bot, status: "running" }); }); return; } }
    if (u === "/api/day") return json(r, { runs: w.runs, cards: w.cards });
    if (u === "/api/update" && w.update) return json(r, w.update, w.update.phase ? 200 : 503);
    { const m = u.match(/^\/api\/bots\/(\w+)\/routines$/); if (m && w.routines) return w.routines === "down" ? json(r, { error: "x" }, 500) : json(r, w.routines[m[1]] ?? []); }
    if (u === "/api/pending") return json(r, { items: w.pending ?? [], grants: [] });
    if (u === "/api/threads") return json(r, w.threads);
    if (u.endsWith("/messages") && q.method === "POST") { let b = ""; q.on("data", (d) => (b += d)).on("end", async () => { b = JSON.parse(b); w.posts.push([b.answer?.messageId, b.answer?.dismiss ? "dismiss" : b.answer?.option]); await wait(w.slow);
      const c = w.cards.find((x) => x.id === b.answer?.messageId);
      if (!c || !open(c)) return json(r, { error: "This card was already answered" }, 409);
      json(r, { id: 900 }, 202); w.settle(c.id, (x) => { x.answeredAt = NOW; x.answer = b.answer.dismiss ? "Dismissed" : (OPTS[c.id] ?? ["Approve", "Deny"])[b.answer.option]; }); }); return; }
    if (u.endsWith("/cancel") || u.endsWith("/stop")) { w.posts.push([u]); return json(r, {}, 202); }
    if (u.endsWith("/screen/preview")) return r.writeHead(404).end();
    if (u.endsWith("/away")) return json(r, null);
    if (u === "/api/health") return json(r, { error: "x" }, 500);
    if (u.endsWith("/messages") || u.endsWith("/models") || u.endsWith("/prompts") || u.endsWith("/routines")) return json(r, []);
    if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") ? [] : {});
    const f = path.join(dist, u === "/" ? "index.html" : u);
    fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
  }).listen(0);
  w.url = `http://127.0.0.1:${w.srv.address().port}/`;
  return w;
}

const br = await chromium.launch(), servers = [];
const WIDE = { width: 1440, height: 900 }, SMALL = { width: 1280, height: 800 }, PHONE = { width: 390, height: 844 };
async function open(o = {}, vp = WIDE, { scheme = "dark", motion = "no-preference", ready = true, time = NOW } = {}) {
  const w = o.srv ? o : world(o); servers.push(w.srv);
  const phone = vp.width < 720, ctx = await br.newContext({ viewport: vp, colorScheme: scheme, reducedMotion: motion, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1 });
  const p = await ctx.newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e) => ok(false, "page error: " + String(e.stack).slice(0, 500)));
  await p.clock.install({ time });
  await p.goto(w.url);
  await p.locator(".nav-item", { hasText: "Bridge" }).click();
  if (ready) await p.locator(".stage").waitFor();
  await p.waitForTimeout(500);
  return { p, w };
}
const shot = (p, n) => p.screenshot({ path: `${shots}/bridge-${n}.png` });
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll(".br-body, .br-decide, .br-lanes, .br-log, .in-body, .tl")].some((e) => e.checkVisibility() && getComputedStyle(e).overflowX !== "clip" && e.scrollWidth > e.clientWidth + 1));
/** Bots, their labels, "You" and the chips must not cover each other, nor leave the stage. */
const clash = (p) => p.evaluate(() => {
  const vis = (s) => [...document.querySelectorAll(s)].filter((e) => e.checkVisibility()), r = vis(".node .av, .node .node-t, .you-c").map((e) => ({ r: e.getBoundingClientRect(), o: e.closest("li, .you"), n: e.closest("li, .you").querySelector("b, .you-c").textContent })), out = [];
  const hit = (a, b, m = 1) => a.left < b.right - m && b.left < a.right - m && a.top < b.bottom - m && b.top < a.bottom - m;
  r.forEach((a, i) => r.slice(i + 1).forEach((b) => a.o !== b.o && hit(a.r, b.r) && out.push(`${a.n}/${b.n}`)));
  const s = vis(".stage")[0].getBoundingClientRect(); for (const x of r) if (x.r.left < s.left - 1 || x.r.right > s.right + 1 || x.r.top < s.top - 1 || x.r.bottom > s.bottom + 1) out.push(`outside: ${x.n}`);
  const c = vis(".chip").map((e) => [e.innerText, e.getBoundingClientRect()]); for (const [n, a] of c) for (const x of r) if (hit(a, x.r, 2)) out.push(`${n} on ${x.n}`);
  c.forEach(([n, a], i) => c.slice(i + 1).forEach(([m, b]) => hit(a, b, 0) && out.push(`${n} on ${m}`)));
  return out; });
const title = (p) => p.locator(".pile .ask:not(.leaving) .ask-q").innerText();
/** The confirm is open, with the whole text in it; `yes` answers it. */
const asked = (p, t) => p.locator(".dlg-confirm").evaluate((d, t) => d.open && d.querySelector("#confirm-d").textContent === t && document.activeElement.textContent === "Cancel", t);
const yes = (p) => p.locator(".dlg-go:visible").click();
/** Waits for what a check is about to read: a busy machine takes longer than any fixed pause. It gives up as a locator does, and the check says why. */
const until = async (f) => { for (let i = 0; i < 300 && !(await f()); i++) await wait(50); };
/** The n-th answer has arrived, its card has left the pile and the next one takes keys and taps: it ignores them for 400 ms (DecisionPile's `ready`), by the page's clock. */
const sent = async (p, w, n) => { await until(() => w.posts.length >= n); await p.locator(".ask.leaving").waitFor({ state: "detached" }); await p.evaluate(() => new Promise((r) => setTimeout(r, 450))); };
/** What is cut or off the screen, clipped or not: every text and button of the card and the confirm. */
const cut = (p) => p.evaluate(() => [...document.querySelectorAll(".ask:not(.leaving) :is(.ask-q, button), .dlg-confirm[open], .dlg-confirm[open] :is(h2, p, button)")].filter((e) => e.checkVisibility()).filter((e) => { const g = document.createRange(); g.selectNodeContents(e);
  return [e.getBoundingClientRect(), g.getBoundingClientRect()].some((b) => b.left < 0 || b.right > innerWidth + .5); }).map((e) => `${e.className || e.tagName} ${Math.round(e.getBoundingClientRect().right)}`));
const seg = (p, t) => p.locator(".view-head .seg button:visible", { hasText: t }).click(), row = (p, t) => p.locator(".tl-row1", { hasText: t }).first();
const num = async (p, k) => { const e = p.locator(`.nums [data-k=${k}] b`); return (await e.count()) ? +((await e.textContent()).replace("$", "").replace("—", "0")) : 0; };
const a11y = async (p, what) => { if (!process.env.AXE) return; if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE }); await p.waitForTimeout(300);
  const v = await p.evaluate(async () => (await axe.run(document.querySelector("#main"))).violations.map((x) => `${x.id}: ${x.nodes.slice(0, 3).map((y) => y.target).join(" ")}`)); ok(!v.length, `axe: ${what}`, v.join("\n")); };
const goAt = async (p, t) => { await p.locator(".tm").evaluate((e, v) => { e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); }, hm(t) / 6e4); await p.waitForTimeout(200); };
const GROUPS = {};

const look = async (scheme) => {
  await Promise.all([["1440", WIDE], ["1280", SMALL], ["390", PHONE], ["375", { width: 375, height: 667 }], ["zoom200", { width: 721, height: 450 }], ["320", { width: 320, height: 700 }], ["768", { width: 768, height: 1024 }], ["1024", { width: 1024, height: 768 }], ["1920", { width: 1920, height: 1080 }]].map(async ([n, vp]) => {
    for (const [of, o] of ["768", "1024", "1920"].includes(n) ? [["10", {}]] : [["10", {}], ["15", { n: 15 }], ["15busy", { n: 15, busy: true }], ["2", { n: 2 }]]) {
      const { p } = await open(o, vp, { scheme });
      ok(!(await overflow(p)), `${n} ${scheme} ${of} Bots: no sideways scroll`);
      const c = await clash(p); ok(!c.length, `${n} ${scheme} ${of} Bots: nothing covers anything`, c.join("; "));
      if (of !== "2") await shot(p, `${n}-${scheme}-${of}`);
      if (of === "10") {
        if (vp.width < 860) for (const t of ["Decide", "Tasks", "Day"]) { await seg(p, t); await p.waitForTimeout(250); ok(!(await overflow(p)), `${n} ${scheme} ${t}: no sideways scroll`); await shot(p, `${n}-${scheme}-${t.toLowerCase()}`); }
        else { await seg(p, "Tasks"); await p.waitForTimeout(250); ok(!(await overflow(p)), `${n} ${scheme} Tasks: no sideways scroll`); await shot(p, `${n}-${scheme}-tasks`); }
        if (["1440", "390"].includes(n)) { await seg(p, "Map"); await a11y(p, `${n} ${scheme} map`); await seg(p, "Tasks"); await a11y(p, `${n} ${scheme} tasks`);
          await row(p, "Review bulk import").click(); await p.locator(".tk-result").waitFor(); await a11y(p, `${n} ${scheme} task`); ok(!(await overflow(p)), `${n} ${scheme} task: no sideways scroll`); await shot(p, `${n}-${scheme}-task`);
          await p.keyboard.press("Escape"); await p.waitForTimeout(300); await p.locator(".nums [data-k=cost]").click(); await p.locator(".us-total").waitFor(); await a11y(p, `${n} ${scheme} usage`); ok(!(await overflow(p)), `${n} ${scheme} usage: no sideways scroll`); await shot(p, `${n}-${scheme}-usage`); }
      }
      await p.context().close();
    }
  }));
};
GROUPS.dark = () => look("dark"); GROUPS.light = () => look("light");
// What a button on the map shows is in its accessible name, as one piece (WCAG 2.5.3), at every width: a voice user says what they read. Runs without axe too: on the wide map axe skips this rule.
GROUPS.names = async () => {
  const words = (t) => ` ${t.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `, worlds = [["10", {}], ["15", { n: 15 }], ["15 busy", { n: 15, busy: true }], ["10 quiet", { quiet: true }]];
  await Promise.all([[320, 700], [390, 844], [768, 1024], [1280, 800], [1440, 900]].map(async ([width, height]) => { for (const [of, o] of worlds) {
    const { p } = await open(o, { width, height });
    for (const t of of === "10" ? [null, "10:30", "13:00"] : [null]) { if (t) await goAt(p, t);
      const l = await p.locator(".stage button:visible").all(), bad = [];
      for (const b of l) { const seen = await b.evaluate((e) => { const w = document.createTreeWalker(e, 4), out = []; while (w.nextNode()) if (w.currentNode.parentElement.checkVisibility() && !w.currentNode.parentElement.closest(".av, .sr-only")) out.push(w.currentNode.data); return out.join(" "); });
        const said = JSON.parse((await b.ariaSnapshot()).match(/button ("(?:[^"\\]|\\.)*")/)?.[1] ?? '""'); if (!seen.trim() || !words(said).includes(words(seen))) bad.push(`${seen} ≠ ${said}`); }
      ok(l.length > 5 && !bad.length, `${width}, ${of} Bots, ${t ?? "now"}: the names say what the map shows`, `${l.length}: ${bad.join("; ")}`); await a11y(p, `${width}, ${of} Bots, ${t ?? "now"}: map`); }
    await p.context().close(); } }));
  const w = world(); w.tasks.find((t) => t.id === 412).costUsd = 1.23; const { p } = await open(w), said = await p.locator('.node:visible:has(b:text-is("Architect"))').ariaSnapshot(); ok(/Spec for CSV export · \$1\.23/.test(said), "two jobs: the map has no room for the cost, the name says it", said);
};

// AC10: what shows is what /tasks and /day say, worked out here again, on its own.
GROUPS.times = async () => {
  const { p, w } = await open();
  const T = await p.locator(".tm").evaluate((e) => [+e.min * 6e4, +e.max * 6e4]); ok(T[0] === hm("08:00") && T[1] === NOW, "the day starts at the hour of the first job");
  await p.locator(".log-h button", { hasText: "Everything" }).click();
  for (const s of ["09:15", "10:30", "13:00", "14:32"]) {
    const t = hm(s), live = t === NOW, on = (a, b) => a !== null && a <= t && !(b !== null && b <= t);
    await p.locator(".tm").evaluate((e, v) => { e.value = v ?? e.max; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); }, live ? null : t / 6e4); await p.waitForTimeout(200);
    const running = w.tasks.filter((j) => on(j.startedAt, j.finishedAt)), chats = w.runs.filter((j) => on(j.from, j.to)), cards = w.cards.filter((c) => on(c.at, c.answeredAt ?? c.expiredAt ?? null));
    const want = BOTS.slice(0, 10).map(([id, name]) => { const last = w.tasks.filter((j) => j.bot === id && j.finishedAt && j.finishedAt <= t).concat(w.runs.filter((r) => r.bot === id && r.to && r.to <= t).map((r) => ({ finishedAt: r.to, status: r.failed ? "failed" : "done" }))).sort((a, b) => b.finishedAt - a.finishedAt)[0];
      return `${name}, ${cards.some((c) => c.bot === id) ? "needs you" : running.some((j) => j.bot === id) || chats.some((j) => j.bot === id) ? "working" : !live && last?.status === "failed" ? "failed" : "idle"}`; });
    const map = await p.$$eval(".node", (l) => l.filter((e) => e.checkVisibility()).map((e) => `${e.querySelector("b").textContent}${e.querySelector(".meta")?.textContent === "Failed" ? ", failed" : ""}${e.querySelector(".sr-only")?.textContent ?? ""}`));
    ok(want.every((x) => map.some((m) => m.startsWith(x))), `${s}: map states`, `${want.join(" | ")}\n${map.join(" | ")}`);
    const pairs = new Set(running.filter((j) => j.asker !== j.bot).map((j) => `${j.asker}-${j.bot}`)).size;
    ok(await p.locator('.layer[data-shape="wide"] .wire[data-kind="run"]').count() === pairs && await p.locator('.layer[data-shape="wide"] .wire[data-kind="you"]').count() === new Set(cards.map((c) => c.bot)).size, `${s}: one wire per pair at work, one to You per Bot that waits`);
    const done = w.tasks.filter((j) => j.finishedAt && j.finishedAt <= t).concat(w.runs.filter((r) => r.to && r.to <= t)).reduce((n, j) => n + (j.costUsd ?? 0), 0);
    const cost = live ? 4.3 : done; ok((await p.locator(".nums [data-k=cost]").innerText()) === `$${cost.toFixed(2)} ${live ? "today" : `by ${await p.evaluate((x) => new Date(x).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), t)}`}`, `${s}: the cost, $${cost.toFixed(2)}`, await p.locator(".nums [data-k=cost]").innerText());
    // The head's numbers: the same as the data, and as the rows of the list
    const ended = (...st) => w.tasks.filter((j) => j.finishedAt && j.finishedAt <= t && st.includes(j.status)).length, wants = { run: running.length + chats.length, queued: w.tasks.filter((j) => j.createdAt <= t && !(j.startedAt && j.startedAt <= t) && !(j.finishedAt && j.finishedAt <= t)).length, fail: ended("failed", "interrupted"), done: ended("done") };
    ok(await num(p, "wait") === cards.length, `${s}: ${cards.length} need you`);
    for (const [k, n] of Object.entries(wants)) { if (!n && k !== "run") { ok(await p.locator(`.nums [data-k=${k}]`).count() === 0, `${s}: no ${k}, no number`); continue; } await p.locator(`.nums [data-k=${k}]`).click(); await p.waitForTimeout(60); const rows = await p.locator(".tl .tl-row1").count(); ok(await num(p, k) === n && rows === n, `${s}: ${n} ${k} = rows`, `${await num(p, k)} ${rows}`); }
    ok(live || !/timed out/.test(await p.locator(".tl").innerText()) || t >= hm("10:33"), `${s}: nothing from later in the list`); await seg(p, "Map"); await p.waitForTimeout(100);
    ok(await p.locator('.ln-bar[data-future="false"]').count() === w.tasks.filter((j) => j.startedAt && j.startedAt <= t).length, `${s}: lanes`);
    const ev = w.tasks.flatMap((j) => [j.startedAt, j.finishedAt]).concat(w.runs.map((r) => r.to), w.cards.flatMap((c) => [c.at, c.answeredAt ?? c.expiredAt])).filter((x) => x && x <= t).length;
    ok(await p.locator(".log li").count() === Math.min(40, ev), `${s}: log, ${ev} events`, `${await p.locator(".log li").count()}`);
    if (live) break;
    ok(await p.locator(".opt, .later").count() === 0 && (await p.locator(".br-decide li").count()) === cards.length, `${s}: the past shows ${cards.length} waiting, nothing to answer`);
    const line = await p.evaluate(() => { const e = document.querySelector(".tm"), r = e.getBoundingClientRect(), v = (e.value - e.min) / (e.max - e.min), c = document.querySelector(".ln-cur").getBoundingClientRect(); return Math.abs(r.left + 10 + v * (r.width - 20) - (c.left + 1)); });
    ok(line < 2, `${s}: thumb and cursor line up`, `${line}`);
    ok(!(await overflow(p)) && !(await clash(p)).length, `${s}: map has no overlaps`);
    if (s === "10:30") await shot(p, "past-1440");
  }
  // Time by keyboard and by the buttons
  await p.locator(".tm").focus(); await p.keyboard.press("PageDown"); await p.waitForTimeout(150); ok(await p.locator("#main").getAttribute("data-live") === "false" && await p.evaluate(() => document.activeElement.type) === "range", "the slider goes back by keyboard and keeps the focus");
  await p.keyboard.press("Escape"); await p.waitForTimeout(150); ok(await p.locator("#main").getAttribute("data-live") === "true", "Esc goes back to live");
  await p.getByRole("button", { name: "Previous event" }).click(); ok((await p.locator(".tm-clock b").innerText()) === await p.evaluate((t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), hm("14:29")), "previous event", await p.locator(".tm-clock b").innerText());
  await p.getByRole("button", { name: "Next event" }).click(); ok(await p.locator("#main").getAttribute("data-live") === "true", "next event, after the last one: live");
  await p.getByRole("button", { name: "Replay the day" }).click(); await p.waitForTimeout(900); const a = await p.locator(".tm").inputValue(); await p.waitForTimeout(500); ok(+(await p.locator(".tm").inputValue()) > +a, "replay runs");
  await p.locator(".br-time").getByRole("button", { name: "Back to live" }).click();
  // Links
  await p.locator(".log li", { hasText: "finished “Compare three backup tools”" }).locator(".log-t").click(); await p.waitForTimeout(150); ok((await p.locator(".br-decide h2").innerText()).startsWith("Waiting at"), "a time in the log goes there"); await p.keyboard.press("Escape");
  await p.locator(".chip:visible", { hasText: "#412" }).first().click(); await p.locator(".tk h2", { hasText: "Spec for CSV export" }).waitFor(); ok(await p.locator(".stage").isVisible() && await p.locator('.layer[data-shape="wide"] .wire[data-on]').count() === 1, "a chip opens its task next to the map, and its wire lights up"); await p.keyboard.press("Escape");
  await p.locator(".log .th-tag", { hasText: "CSV export" }).first().click(); await p.locator(".composer").waitFor(); await p.waitForTimeout(200); ok(w.calls.some((c) => c === "GET /api/bots/lead/messages") && /CSV export/.test(await p.locator("#main").innerText()), "a thread's label opens the chat on it");
  await p.locator(".nav-item", { hasText: "Bridge" }).click(); await p.locator(".log-h button", { hasText: "Results" }).waitFor(); // The wires are drawn and settle after the stage: wait for a point that is really on one.
  const at = await (await p.waitForFunction(() => { const l = document.querySelector('.layer[data-shape="wide"]'), h = [...l.querySelectorAll(".hit")]; for (const e of h) for (const f of [.3, .4, .6, .7]) { const q = e.getPointAtLength(e.getTotalLength() * f), m = e.getScreenCTM(), x = q.x * m.a + m.e, y = q.y * m.d + m.f; if (document.elementFromPoint(x, y) === e) return [x, y]; } })).jsonValue();
  await p.mouse.click(...at); await p.locator(".composer").waitFor(); ok(true, "a click on a wire opens its thread");
  ok(!w.posts.length, "looking around sends nothing", JSON.stringify(w.posts));
};

GROUPS.pile = async () => {
  { const { p, w } = await open();
    ok((await title(p)).startsWith("Set the night"), "the first to expire is on top"); await p.locator(".you:visible").click(); ok(await p.evaluate(() => document.activeElement.classList.contains("ask")), "You moves the focus to the card");
    await p.keyboard.press("l"); await p.waitForTimeout(500); ok((await title(p)).startsWith("Push release"), "L sends the first card to the back"); ok(await p.evaluate(() => JSON.parse(localStorage.later)[0]) === 61, "kept on this device");
    await p.keyboard.press("a"); await p.waitForTimeout(200); ok(await p.locator(".dlg-confirm").evaluate((d) => d.open) && await p.evaluate(() => document.activeElement.textContent) === "Cancel", "A on a public push asks, with the focus on Cancel"); await shot(p, "confirm-1440");
    await p.keyboard.press("Escape"); await p.waitForTimeout(400); ok((await title(p)).startsWith("Push release") && !w.posts.length, "Esc keeps the card and sends nothing");
    await p.locator(".ask .opt", { hasText: "Deny" }).focus(); await p.keyboard.press("Enter"); await sent(p, w, 1); ok(JSON.stringify(w.posts) === "[[62,1]]", "Enter on Deny denies without asking", JSON.stringify(w.posts)); ok(await p.evaluate(() => document.activeElement.classList.contains("ask")), "the focus goes to the next card");
    await p.locator(".behind button", { hasText: "Business" }).click(); await p.waitForTimeout(500); ok((await title(p)).startsWith("Which price"), "a card behind comes to the front");
    await p.locator(".ask", { hasText: "Which price" }).getByRole("button", { name: "Dismiss" }).click(); await sent(p, w, 2); ok(JSON.stringify(w.posts.at(-1)) === '[64,"dismiss"]', "Dismiss closes a question");
    await until(async () => (await title(p)).startsWith("Sign in")); ok((await title(p)).startsWith("Sign in"), "then the next"); w.settle(63, (c) => { c.answeredAt = NOW; c.answer = "Done"; }); await p.waitForTimeout(500);
    ok(/SysAdmin got your answer: Done/.test(await p.locator(".br-decide .left").innerText()) && (await title(p)).startsWith("Set the night"), "decided elsewhere: it leaves and says what was decided");
    await p.locator(".ask .opt", { hasText: "Approve" }).click(); await yes(p); await sent(p, w, 3); ok(JSON.stringify(w.posts.at(-1)) === "[61,0]" && (await p.locator(".br-decide h2").innerText()) === "Nothing needs you", "the last one: nothing needs you"); ok(await p.evaluate(() => document.activeElement.tagName) === "H2", "with the focus on that");
  }
  { // refused and failed answers
    const { p, w } = await open(); w.cards.find((c) => c.id === 61).answeredAt = NOW; w.cards.find((c) => c.id === 61).answer = "Deny"; // Telegram was faster, the page doesn't know yet
    await p.locator(".ask .opt", { hasText: "Approve" }).click(); await yes(p); await p.locator(".toast").waitFor(); for (let i = 0; i < 30 && ((await title(p)).startsWith("Set the night")); i++) await p.waitForTimeout(100); ok(/already answered/.test(await p.locator(".toast").innerText()) && !(await title(p)).startsWith("Set the night"), "409: says so, and the card is gone");
    w.down = true; const before = await title(p); await p.waitForTimeout(500); await p.locator(".ask .opt").nth(1).click(); await p.locator(".toast", { hasText: "Couldn't send" }).waitFor(); await p.waitForTimeout(300); ok(await title(p) === before && await p.locator(".toast", { hasText: "Couldn't send" }).count() === 1, "not sent: the card comes back"); }
};

async function finger(p) {
  const c = await p.context().newCDPSession(p), ev = (type, x, y) => c.send("Input.dispatchTouchEvent", { type, touchPoints: x === undefined ? [] : [{ x, y }] });
  return async (share, mid, vertical = 0) => {
    const b = await p.locator(".pile .ask:not(.leaving)").boundingBox(), x = share > 0 ? b.x + 40 : b.x + b.width - 30, y = b.y + 60;
    await ev("touchStart", x, y);
    for (let i = 1; i <= 10; i++) { await ev("touchMove", x + (share * b.width * i) / 10, y + (vertical * i) / 10); await p.waitForTimeout(16); if (i === 7 || i === 10) await mid?.(i); }
    await ev("touchEnd"); await p.waitForTimeout(550);
  };
}
GROUPS.swipe = async () => {
  { const { p, w } = await open({}, PHONE); await p.locator(".nums [data-k=cost] b", { hasText: "$" }).waitFor(); // "—" until usage is read, and narrower
    const tiny = await p.evaluate(() => [...document.querySelectorAll("#main button, #main input")].filter((e) => e.checkVisibility()).map((e) => [e.getAttribute("aria-label") ?? e.innerText, e.getBoundingClientRect()]).filter(([, r]) => r.width && (r.height < 43.5 || r.width < 43.5)).map(([n, r]) => `${n} ${r.width}x${r.height}`)); ok(!tiny.length, "390: 44px to touch", tiny.join("; "));
    await p.locator(".strip").tap(); await p.waitForTimeout(600); const swipe = await finger(p);
    await swipe(.1); ok(!w.posts.length && (await title(p)).startsWith("Set the night"), "a short drag does nothing");
    await swipe(.05, null, 200); ok(!w.posts.length, "nor does a vertical one");
    // AC11: a more urgent card comes while the finger is on this one
    await swipe(.55, async (i) => { if (i === 7) { w.ask(70, "dev", "approval", "Something more urgent", { expires: "14:33" }); await p.waitForTimeout(300); ok((await title(p)).startsWith("Set the night"), "a more urgent card waits while the finger is on this one"); } else await shot(p, "swipe-right-390"); });
    ok(!w.posts.length && await asked(p, "Set the night temperature to 18° until March"), "swipe right asks, about the card that was touched"); await p.locator(".dlg-go:visible").tap(); await p.waitForTimeout(550);
    ok(JSON.stringify(w.posts) === "[[61,0]]", "the answer goes to the card that was touched", JSON.stringify(w.posts)); ok((await title(p)) === "Something more urgent", "then the urgent one is on top");
    await swipe(-.7, async (i) => i === 10 && shot(p, "swipe-deny-390")); ok(JSON.stringify(w.posts.at(-1)) === "[70,1]", "long left denies", JSON.stringify(w.posts));
    ok((await title(p)).startsWith("Push release"), "the push is next"); await swipe(.6); ok(await p.locator(".dlg-confirm").evaluate((d) => d.open) && w.posts.length === 2, "swipe right on a public push only asks"); await shot(p, "confirm-390");
    await p.getByRole("button", { name: "Cancel" }).tap(); await p.waitForTimeout(500); ok(w.posts.length === 2 && (await title(p)).startsWith("Push release") && await p.locator(".pile .ask").evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).e) === 0, "Cancel sends nothing, the card is back in place");
    await swipe(-.4); ok(w.posts.length === 2 && (await title(p)).startsWith("Sign in"), "short left is later");
    await swipe(-.7); ok(w.posts.length === 2 && (await title(p)).startsWith("Which price"), "a handoff can't be denied by swipe: later");
    await swipe(.7); ok(w.posts.length === 2 && (await title(p)).startsWith("Which price"), "a question resists to the right");
  }
  { const { p, w } = await open({ password: false }, PHONE); await p.locator(".strip").tap(); await p.waitForTimeout(600); const swipe = await finger(p); await swipe(.6);
    ok(!w.posts.length && await p.locator(".ask .opt:disabled").count() === 2 && /Telegram/.test(await p.locator(".ask").innerText()), "no password: approvals only in Telegram"); await p.locator(".later").tap(); await p.waitForTimeout(500); ok(!(await title(p)).startsWith("Set the night"), "but Later works"); }
  { const { p } = await open({}, PHONE); await p.locator('.node:visible:has(b:text-is("Architect"))').tap(); await p.locator(".in-body").waitFor(); await p.waitForTimeout(300); await shot(p, "bot-390"); ok(!(await overflow(p)), "390, a Bot open: no sideways scroll");
    await p.goBack(); await p.waitForTimeout(300); ok(await p.locator(".in-body").count() === 0 && await p.locator(".stage").isVisible(), "Back closes the Bot, the Bridge stays"); await p.goBack(); await p.waitForTimeout(400); ok(await p.locator(".app").getAttribute("data-view") === "list", "and again: the list"); }
};

GROUPS.keys = async () => {
  { // AC12: A held down on two approvals approves one
    const w = world(); w.cards = w.cards.filter((c) => c.answeredAt || c.expiredAt || c.id === 61); w.cards.push(C(71, "dev", "approval", "Use the second photo", "14:30"), C(72, "arch", "approval", "Use the third photo", "14:31"));
    const { p } = await open(w); await p.locator(".you:visible").click(); await p.waitForTimeout(600);
    await p.keyboard.down("a"); for (let i = 0; i < 25; i++) { await p.waitForTimeout(40); await p.keyboard.down("a"); } ok(!w.posts.length && await asked(p, "Set the night temperature to 18° until March"), "A held for a second only asks, once", JSON.stringify(w.posts));
    await p.evaluate(() => { for (let i = 0; i < 5; i++) document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true })); }); await p.waitForTimeout(200); ok(!w.posts.length, "even if the system doesn't mark the repeats"); await yes(p); await sent(p, w, 1); ok(w.posts.length === 1, "Approve in the confirm answers that card");
    await p.evaluate(() => { for (let i = 0; i < 5; i++) document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true })); }); await p.waitForTimeout(200); ok(!(await p.locator(".dlg-confirm").evaluate((d) => d.open)), "the next card waits for the key to come up");
    await p.keyboard.up("a"); await p.keyboard.press("a"); await yes(p); await sent(p, w, 2); ok(w.posts.length === 2, "released and pressed again: the next one", JSON.stringify(w.posts));
    await p.locator(".ask .opt", { hasText: "Approve" }).dblclick(); await p.waitForTimeout(300); ok(w.posts.length === 2 && await p.locator(".dlg-confirm").evaluate((d) => d.open), "a double click only asks", JSON.stringify(w.posts)); await yes(p); await sent(p, w, 3); ok(w.posts.length === 3 && await p.locator(".pile").count() === 0, "and the last one is gone", JSON.stringify(w.posts)); }
  { const { p, w } = await open(); const node = p.locator('.node:visible:has(b:text-is("Architect"))');
    await node.focus(); await p.keyboard.press("Enter"); await p.locator(".in-body").waitFor(); await p.waitForTimeout(150); ok(await p.evaluate(() => document.activeElement.textContent) === "Architect", "Enter opens the Bot, with the focus on its name"); await shot(p, "bot-1440");
    const t = await p.locator(".in-body").innerText(); ok(/Spec for CSV export/.test(t) && /Rename the export columns/.test(t) && /SuperBot/.test(t) && /Build CSV export/.test(t), "its jobs, who asked and what follows", t);
    await p.locator(".in-body").getByRole("button", { name: /^Stop/ }).first().click(); await p.waitForTimeout(200); ok(w.posts[0]?.[0] === "/api/tasks/412/cancel", "Stop stops that job", JSON.stringify(w.posts));
    await p.keyboard.press("Escape"); await p.waitForTimeout(200); ok(await p.locator(".in-body").count() === 0 && await node.evaluate((e) => e === document.activeElement), "Esc closes it and gives the focus back");
    const bar = p.locator(".ln-track[aria-label=SysAdmin] .ln-bar"); await bar.first().focus(); await p.keyboard.press("ArrowRight"); ok((await p.evaluate(() => document.activeElement.getAttribute("aria-label"))).startsWith("Task 409") && await p.locator('.ln-track[aria-label=SysAdmin] .ln-bar[tabindex="0"]').count() === 1, "arrows go along a lane, one tab stop each");
    await p.locator(".ask").focus(); await p.keyboard.press("Tab"); await p.locator('[aria-label="Show as list"]').click(); await p.locator(".team-card").first().waitFor(); await shot(p, "list-1440"); ok(await p.locator(".team-card").count() === 10, "the same as a list"); }
  { const { p, w } = await open(); await p.locator(".nav-item", { hasText: "Search" }).click(); await p.locator(".stage").waitFor({ state: "detached" }); await p.keyboard.press("Alt+1"); await p.locator(".stage").waitFor(); ok(true, "Alt+1 opens the Bridge");
    ok((await p.locator(".side-nav .nav-item").allInnerTexts()).map((x) => x.split("\n")[0]).join() === "Bridge,Search chats,Workspace", "three entries in the menu"); ok(/^7 running/.test(await p.locator(".side-nav .nav-meta").innerText()) && await num(p, "run") === 7 && (await p.locator(".side-nav .count").innerText()).startsWith("4") && await num(p, "wait") === 4, "the menu counts like the Bridge");
    await p.keyboard.press("Alt+4"); await p.locator(".tl").waitFor(); ok(true, "Alt+4 opens the tasks"); await row(p, "Review bulk").click(); await p.locator(".tk h2").waitFor(); await goAt(p, "10:30"); await p.locator(".tk h2").focus();
    await p.keyboard.press("Alt+3"); await p.waitForTimeout(300); ok(await p.locator("#main").getAttribute("data-live") === "true" && await p.evaluate(() => document.activeElement.classList.contains("ask")), "Alt+3 goes live, to the first decision");
    await p.locator(".nav-item", { hasText: "Search" }).click(); await p.keyboard.press("Alt+3"); await p.waitForTimeout(700); ok(await p.evaluate(() => !!document.activeElement.closest(".pile")), "also from another view"); ok(!w.posts.length, "and nothing is sent");
    await p.keyboard.press("Control+k"); await p.keyboard.type("team"); await p.waitForTimeout(100); ok(/Bridge/.test(await p.locator("[role=option]").first().innerText()), "the palette finds it, by its old name too"); }
};

// No approval goes with one gesture, whatever its text says; and the text is all there to read.
GROUPS.approve = async () => {
  const PAY = "Pago la fattura di 500 euro", WIRE = "Bonifico di 500 euro al fornitore", LONG1 = `Archivio ${"x".repeat(90)} e poi bonifico`, LONG2 = `Leggi ${"x".repeat(283)} e cancella`, LINES = `Read the log\n\n  1. then   pay\n${"another step\n".repeat(18)}  2. and delete it`;
  const only = (title, o) => { const w = world(o); w.cards = [C(80, "dev", "approval", title, "14:30")]; return w; };
  const none = async (p, w, t, how) => { await p.waitForTimeout(500); ok(!w.posts.length && await asked(p, t), `${how}: asks with the whole text, sends nothing`, JSON.stringify(w.posts)); await p.keyboard.press("Escape"); await p.waitForTimeout(500); ok(!w.posts.length && await title(p) === t, `${how}: nor after Cancel`, JSON.stringify(w.posts)); };
  await Promise.all([PAY, WIRE, "Read the docs"].flatMap((t) => [
    (async () => { const w = only(t), { p } = await open(w); await p.waitForTimeout(500); await p.locator(".ask").focus(); await p.keyboard.press("a"); await none(p, w, t, `${t}, A`);
      await p.locator(".ask .opt.primary").click(); await none(p, w, t, `${t}, button`);
      await p.keyboard.press("Control+k"); await p.keyboard.type("approve"); await p.keyboard.press("Enter"); await none(p, w, t, `${t}, palette`);
      await p.keyboard.press("Control+k"); await p.keyboard.type("approve"); await p.keyboard.press("Enter"); await yes(p); await sent(p, w, 1); ok(JSON.stringify(w.posts) === "[[80,0]]", `${t}, palette, confirmed: sent once`, JSON.stringify(w.posts)); })(),
    (async () => { const w = only(t), { p } = await open(w, PHONE); await p.locator(".strip").tap(); await p.waitForTimeout(600); await (await finger(p))(.55); await none(p, w, t, `${t}, swipe`);
      const b = await p.locator(".ask .opt.primary").boundingBox(); for (let i = 0; i < 2; i++) await p.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); await p.waitForTimeout(400); ok(!w.posts.length, `${t}: a double tap sends nothing`, JSON.stringify(w.posts)); })(),
  ]));
  { const w = only(PAY); w.tasks = w.tasks.map((t) => (t.id === 411 ? { ...t, thread: 1 } : t)); const { p } = await open(w); await seg(p, "Tasks"); ok(/Approval/.test(await row(p, "Release 2.4").innerText()), "the list says which task waits"); await row(p, "Release 2.4").click();
    await p.locator(".tk .notice .btn", { hasText: "Answer" }).click(); await p.waitForTimeout(600); ok(await p.locator(".tk").count() === 0 && !w.posts.length, "Answer only brings the card up"); await p.locator(".ask .opt.primary").click(); await none(p, w, PAY, "from a task's panel"); }
  await Promise.all([[LONG1, "wide"], [LONG2, "300"], [LINES, "lines"]].flatMap(([t, n]) => [PHONE, { width: 320, height: 700 }, { width: 721, height: 450 }].map(async (vp) => {
    const w = only(t), { p } = await open(w, vp); if (await p.locator(".strip").isVisible()) await p.locator(".strip").click(); await p.waitForTimeout(600);
    let c = await cut(p); ok(!c.length && await p.locator(".ask .opt").count() === 2, `${n} at ${vp.width}: the card shows all of it`, c.join("; ")); if (vp === PHONE) await shot(p, `long-${n}-390`);
    await p.locator(".ask .opt.primary").click(); await p.waitForTimeout(400); c = await cut(p); ok(!c.length && await asked(p, t), `${n} at ${vp.width}: so does the confirm`, c.join("; "));
    ok(await p.locator("#confirm-d").evaluate((e) => { const d = e.closest("dialog"), b = d.getBoundingClientRect(); return d.scrollTop === 0 && e.getBoundingClientRect().top >= b.top && (e.scrollHeight <= e.clientHeight + 1) && d.querySelector(".dlg-go").getBoundingClientRect().top >= e.getBoundingClientRect().bottom; }), `${n} at ${vp.width}: it opens on its first line, with the buttons after the last`);
    ok(/pre/.test(await p.locator("#confirm-d").evaluate((e) => getComputedStyle(e).whiteSpace)), `${n} at ${vp.width}: spaces and lines kept`); if (vp === PHONE) await shot(p, `long-${n}-confirm-390`); })));
  { const w = only("x"); w.cards = [C(64, "biz", "question", "Which one?", "14:30")]; const old = OPTS[64]; OPTS[64] = ["y".repeat(80), `Two ${"z".repeat(80)}`]; const { p } = await open(w, PHONE); await p.locator(".strip").tap(); await p.waitForTimeout(300); const c = await cut(p); ok(!c.length, "long options fit", c.join("; ")); OPTS[64] = old; }
};

GROUPS.states = async () => {
  { const { p } = await open({ quiet: true }); ok(await p.getByText("Nobody is working. Write to a Bot to start.").locator("visible=true").count() === 1 && await p.getByText("Nothing needs you").isVisible(), "quiet: says so"); await shot(p, "quiet-1440"); }
  { const w = world(); w.never = true; const { p } = await open(w, WIDE, { ready: false }); ok(await p.locator(".main .skeleton").first().isVisible(), "loading: skeleton"); }
  { const { p, w } = await open(); w.down = true; w.sse.forEach((r) => r.destroy()); await p.locator(".tm-clock", { hasText: "Last seen" }).waitFor(); await p.waitForTimeout(300); await shot(p, "offline-1440"); w.posts.length = 0;
    ok(await p.locator(".ask .opt:not(:disabled)").count() === 0 && await p.evaluate(() => document.querySelectorAll(".pk").length && [...document.querySelectorAll(".pk")].every((e) => !e.getAnimations().length)), "offline: no answers, the map is still");
    await p.locator(".ask").focus(); await p.keyboard.press("a"); await p.waitForTimeout(200); ok(!w.posts.length, "nor by key"); }
  { const { p, w } = await open({}, WIDE, { motion: "reduce" }); ok(await p.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect.getComputedTiming().iterations === Infinity && a.effect.getKeyframes().some((k) => k.transform && k.transform !== "none")).length) === 0, "less motion: nothing travels on its own"); await shot(p, "reduced-1440");
    await p.getByRole("button", { name: "Replay the day" }).click(); await p.waitForTimeout(1600); ok((await p.locator(".tm-clock b").innerText()) === await p.evaluate((t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), hm("08:12")), "less motion: the replay goes from event to event", await p.locator(".tm-clock b").innerText());
    ok(!w.calls.some((c) => /explain|POST/.test(c)), "opening the Bridge asks no model anything"); }
  { const { p } = await open(); await p.getByRole("button", { name: "Hold the map still" }).click(); await p.waitForTimeout(100); ok(await p.evaluate(() => [...document.querySelectorAll(".pk")].every((e) => !e.getAnimations().length)), "the map can be held still"); }
  for (const v of ["team", "inbox", "tasks"]) { // an entry from before the one Bridge
    const { p } = await open({}, PHONE); await p.evaluate((v) => { history.replaceState({ ...history.state, view: v, ...(v === "tasks" && { task: 404 }) }, ""); history.pushState({ depth: 2 }, ""); history.back(); }, v); await p.waitForTimeout(500); ok(v === "tasks" ? await p.locator(".tk h2", { hasText: "Review bulk import" }).isVisible() : await p.locator(".stage").isVisible(), `a saved ${v} entry opens the Bridge`); }
  { const { p } = await open({ paused: { claude: hm("16:00") } }); ok(/Claude Code is paused until/.test(await p.locator(".br-paused").innerText()) && !(await clash(p)).length, "a paused harness is said over the map"); await shot(p, "paused-1440"); }
};

// The list: its filters, 7 days, the past.
GROUPS.tasks = async () => {
  const w = world(); w.week = [J(300, "lead", "dev", "Fix the date picker", "09:00", "09:30", .2), J(301, "lead", "sys", "An old failure", "09:00", "09:30", .2, { status: "failed", error: "Old error" })].map((t) => ({ ...t, createdAt: t.createdAt - 3 * 864e5, startedAt: t.startedAt - 3 * 864e5, finishedAt: t.finishedAt - 3 * 864e5 }));
  const { p } = await open(w, SMALL); await p.locator(".nums [data-k=done]").click(); ok(await p.locator(".tl section").count() === 1, "a number shows only its tasks"); const today = await num(p, "done");
  await p.getByRole("button", { name: "7 days" }).click(); await row(p, "Fix the date picker").waitFor(); ok(await p.locator(".tl .tl-row1").count() === today + 1, "7 days adds the older ones");
  await p.locator(".tl-tools select").selectOption("dev"); ok(await p.locator(".tl .tl-row1").count() === 2, "one Bot's", `${await p.locator(".tl .tl-row1").count()}`);
  await p.locator(".nums [data-k=fail]").click(); ok(await p.locator(".tl .tl-row1").count() === await num(p, "fail") && !/An old failure/.test(await p.locator(".tl").innerText()), "a number shows what it counts, whatever the filters were");
  await p.locator(".nums [data-k=fail]").click(); await p.waitForTimeout(100); ok(await p.locator(".tl section").count() === 4, "again: all of them", `${await p.locator(".tl section").count()}`); ok(/after Spec for CSV export/.test(await row(p, "Build CSV export").innerText()) && /timed out/.test(await row(p, "Check disk growth").innerText()), "what one waits for, and why one failed");
  ok(await p.locator(".br-decide .pile").isVisible() && await p.locator(".log").isVisible(), "the decisions and the log stay next to it");
  await goAt(p, "10:25"); ok(/As it was at/.test(await p.locator(".tl-tools").innerText()) && !/timed out/.test(await p.locator(".tl").innerText()) && await p.locator('.tl section:has(#tl-run) .tl-row1', { hasText: "Check disk growth" }).count() === 2, "the past doesn't know yet how a job ended"); await shot(p, "tasks-past-1280");
  await row(p, "Check disk growth").click(); await p.locator(".tk h2").waitFor(); ok(await p.locator(".tk .row-btns, .tk .notes").count() === 0 && /looking back/.test(await p.locator(".tk").innerText()), "looking back a task only tells");
  await p.keyboard.press("Escape"); ok(await p.locator(".tk").count() === 0 && await p.locator("#main").getAttribute("data-live") === "false", "Esc: the panel first"); await p.keyboard.press("Escape"); await p.waitForTimeout(100); ok(await p.locator("#main").getAttribute("data-live") === "true", "then live");
  await p.locator('[aria-label="Show"] button', { hasText: "Map" }).click(); await p.locator('.node:visible:has(b:text-is("Architect"))').click(); await p.locator(".all-t").click(); await p.waitForTimeout(150); const all = +(await p.locator(".tl section h2 .num").allInnerTexts()).reduce((a, b) => +a + +b, 0); ok(await p.locator(".tl-tools select").inputValue() === "arch" && all === 3, "a Bot's panel leads to its tasks", `${all}`);
};

// The panel of one task: from everywhere the same one, and all it can do.
GROUPS.task = async () => {
  { const { p, w } = await open(); const shut = async () => { await p.keyboard.press("Escape"); await p.waitForTimeout(80); }, is = async (t, from) => { await p.locator(".tk h2", { hasText: t }).waitFor(); ok(await p.locator(".br-bot").count() === 1, `the same panel from ${from}`); await shut(); };
    await p.locator('.ln-bar[data-key="t404"]').click(); await is("Review bulk import", "a lane"); await p.locator(".log button", { hasText: "Review bulk import" }).click(); await is("Review bulk import", "the log");
    await p.keyboard.press("Control+k"); await p.keyboard.type("#404"); await p.keyboard.press("Enter"); await is("Review bulk import", "the palette"); await p.locator('.node:visible:has(b:text-is("Architect"))').click(); await p.locator(".jt", { hasText: "Spec for CSV" }).click(); await is("Spec for CSV export", "a Bot's panel");
    const back = p.locator(".log button", { hasText: "Review bulk import" }); await back.focus(); await p.keyboard.press("Enter"); await p.locator(".tk-result").waitFor(); ok(await p.evaluate(() => document.activeElement.textContent) === "Review bulk import", "the focus is on its title"); ok(await p.locator(".ln-bar[aria-current]").count() === 1, "its bar is marked"); ok(/Ready to merge/.test(await p.locator(".tk-result").innerText()), "the result comes first");
    await p.locator(".tk-more summary").click(); ok(/1 run without a cost/.test(await p.locator(".tk-more").innerText()) && /First step done/.test(await p.locator(".tk-more").innerText()), "details and messages, folded");
    const wide = p.getByRole("button", { name: "Read it wide" }); await wide.click(); await p.waitForTimeout(100); ok((await p.locator(".br-bot").boundingBox()).width > 1000, "wide to read"); await shot(p, "task-wide-1440"); for (let i = 0; i < 12; i++) await p.keyboard.press("Tab"); ok(await p.evaluate(() => !document.activeElement.closest(".br-map, .br-time, .br-lanes, .br-side")), "what it covers takes no focus");
    await p.locator(".tk h2").focus(); await shut(); ok((await p.locator(".br-bot").boundingBox()).width < 400, "Esc: the column"); await shut(); ok(await p.locator(".br-bot").count() === 0 && await p.locator(".pile").isVisible() && await back.evaluate((e) => e === document.activeElement), "Esc: the decisions, with the focus back");
    await back.click(); await p.locator(".tk .btn", { hasText: "Retry" }).first().click(); await p.locator(".tk-id", { hasText: "#950" }).waitFor(); await p.locator(".in-head .pill", { hasText: "Running" }).waitFor(); ok(JSON.stringify(w.posts) === '[["/api/tasks/404/retry","{}"]]', "Retry starts one new task and shows it", JSON.stringify(w.posts)); ok(/What it writes now/.test(await p.locator(".tk-live").innerText()), "and what it writes");
    await p.locator(".tk .btn", { hasText: "Stop" }).click(); await p.waitForTimeout(150); ok(w.posts.at(-1)[0] === "/api/tasks/950/cancel", "Stop stops it"); await shut();
    await back.click(); await p.locator(".tk .btn", { hasText: "Change and retry" }).click(); const box = p.locator("dialog[open] textarea"); ok(/^Do this: Review bulk import/.test(await box.inputValue()), "with its text to change"); await box.fill("Other words"); await p.locator("dialog[open] button", { hasText: "Start" }).click(); await p.waitForTimeout(200); ok(w.posts.at(-1)[1] === '{"text":"Other words"}', "a new task with the new text"); }
  { const w = world(); w.old = [{ ...J(12, "lead", "dev", "A task of last week", "09:00", "09:30", .2), createdAt: hm("09:00") - 7 * 864e5, startedAt: hm("09:00") - 7 * 864e5, finishedAt: hm("09:30") - 7 * 864e5 }]; const { p } = await open(w); // a notification's link, for a task that is not on the board
    await p.goto(`${w.url}?task=12`); await p.locator(".tk h2", { hasText: "A task of last week" }).waitFor(); ok(await p.locator(".stage").isVisible() && !/\?/.test(p.url()), "?task= opens it on the Bridge"); await p.goto(`${w.url}?task=99999`); await p.locator(".toast", { hasText: "No task #99999" }).waitFor(); await p.waitForTimeout(100); ok(await p.locator(".br-bot").count() === 0, "one that isn't there says so"); }
  { const { p, w } = await open(); await p.locator(".chip:visible", { hasText: "#412" }).first().click(); await p.locator(".tk h2").waitFor(); w.down = true; w.sse.forEach((r) => r.destroy()); await p.locator(".tm-clock", { hasText: "Last seen" }).waitFor(); ok(await p.locator(".tk .btn", { hasText: "Stop" }).isDisabled(), "offline: Stop is off"); }
};

// What's happening now: the numbers of the head as rows, the routines still to run, the update that waits. Every row leads somewhere, nothing is sent.
GROUPS.now = async () => {
  const R = (id, name, t, o = {}) => ({ id, name, cron: "0 18 * * *", instruction: "SECRET-INSTRUCTION", enabled: true, condition: "always", next_run_at: t, last_run_at: null, ...o });
  const plan = () => ({ home: [R("r1", "Evening energy check", hm("18:00"), { condition: "idle" }), R("r2", "Tomorrow's report", hm("14:32") + 864e5), R("r3", "Paused one", hm("19:00"), { enabled: false })], sys: [R("r4", "Look at the disks", hm("15:00"), { cron: "0 * * * *" })] });
  const armed = (n, o = {}) => ({ phase: "armed", commit: "0123456", ...o, armed: { commit: "0123456", count: n, commits: Array.from({ length: Math.min(n, 50) }, (_, i) => ({ sha: `${i}`.padStart(40, "0"), subject: `the Bridge: change number ${i} with a subject long enough to take a second line on a phone` })) } });
  const now = (p) => p.locator('.nums [data-k="now"]'), rows = (p, id) => p.locator(`section[aria-labelledby="nw-${id}"] .tl-row1`), sect = (p, id) => p.locator(`section[aria-labelledby="nw-${id}"]`);
  await Promise.all([["1440", WIDE, "dark"], ["1280", SMALL, "light"], ["390", PHONE, "dark"], ["390", PHONE, "light"], ["320", { width: 320, height: 700 }, "light"]].map(async ([n, vp, scheme]) => {
    const w = world(); w.routines = plan(); w.update = armed(12); const { p } = await open(w, vp, { scheme }), phone = vp.width < 720, at = `${n} ${scheme}`;
    ok(await now(p).evaluate((e) => { const b = e.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; }), `${at}: its button is in sight`); if (vp === PHONE) ok(await p.locator('.nums [data-k=cost]').evaluate((e) => e.getBoundingClientRect().right <= innerWidth), `${at}: and so is the cost, still`); await shot(p, `now-head-${n}-${scheme}`);
    await now(p).click(); await rows(p, "later").first().waitFor(); await p.waitForTimeout(400);
    ok(await p.evaluate(() => document.activeElement.textContent) === "What's happening now", `${at}: the focus is on its title`);
    for (const [id, k] of [["wait", "wait"], ["run", "run"], ["next", "queued"]]) ok(await rows(p, id).count() === await num(p, k) && await rows(p, id).count() > 0, `${at}: ${id}: as many rows as the head says`, `${await rows(p, id).count()} ${await num(p, k)}`);
    ok((await rows(p, "later").locator("b").allInnerTexts()).join() === "Look at the disks,Evening energy check", `${at}: the routines of today, the soonest first`, await sect(p, "later").innerText());
    ok(/Only if it is idle/.test(await rows(p, "later").nth(1).innerText()) && !/SECRET/.test(await p.locator("#main").innerText()), `${at}: when it runs, never its instruction`);
    ok(/after Spec for CSV export/.test(await rows(p, "next").first().innerText()), `${at}: why a job waits`);
    const up = await sect(p, "up").innerText(); ok(/installs as soon as no Bot is working/.test(up) && /12 changes/.test(up) && /2 older ones/.test(up) && await sect(p, "up").locator("li").count() === 10, `${at}: the armed update and what it brings`, up);
    ok(!(await overflow(p)), `${at}: no sideways scroll`); await a11y(p, `${at} now`); await shot(p, `now-${n}-${scheme}`); await sect(p, "up").scrollIntoViewIfNeeded(); await shot(p, `now-end-${n}-${scheme}`);
    ok(!phone || await p.locator(".nw button").evaluateAll((l) => l.every((e) => e.offsetHeight >= 44)), `${at}: rows and buttons are tall enough for a finger`);
    if (phone) { await p.goBack(); await p.locator(".nw").waitFor({ state: "detached" }); ok(await p.locator(".stage").isVisible(), `${at}: Back closes it, on the Bridge`); }
    else { await p.keyboard.press("Escape"); await p.locator(".nw").waitFor({ state: "detached" }); ok(await now(p).evaluate((e) => e === document.activeElement), `${at}: Esc closes it, the focus goes back to its button`); }
    await now(p).click(); await rows(p, "wait").filter({ hasText: "Which price" }).click(); await p.waitForTimeout(700); ok((await title(p)).startsWith("Which price") && await p.locator(".nw").count() === 0, `${at}: a question leads to its card`);
    if (phone) await seg(p, "Map"); await now(p).click(); await rows(p, "run").filter({ hasText: "Release 2.4" }).click(); await p.locator(".tk h2", { hasText: "Release 2.4" }).waitFor(); await p.keyboard.press("Escape"); await p.locator(".br-bot").waitFor({ state: "detached" });
    await now(p).click(); await rows(p, "later").first().click(); await p.locator("#d-routines").waitFor(); ok(true, `${at}: a job leads to its task, a routine to its Bot's`);
    ok(!w.posts.length, `${at}: nothing is sent`, JSON.stringify(w.posts)); await p.context().close();
  }));
  { const w = world({ quiet: true }); w.routines = {}; w.update = { error: "off" }; const { p } = await open(w); await now(p).click(); await p.locator(".nw", { hasText: "No routine runs" }).waitFor(); await p.waitForTimeout(300); const t = await p.locator(".nw").innerText();
    ok(/Nothing needs you/.test(t) && /No Bot is working/.test(t) && /queue is empty/.test(t) && !/update/i.test(t), "nothing going on: each part says so, and with updates off there is no word of them", t); await shot(p, "now-quiet"); }
  { const w = world(); w.routines = "down"; w.update = { phase: "idle", commit: null }; const { p } = await open(w); await goAt(p, "10:30"); await now(p).click(); await p.locator(".nw", { hasText: "routines couldn't be read" }).waitFor();
    ok(await p.locator("#main").getAttribute("data-live") === "true" && /No update is waiting/.test(await sect(p, "up").innerText()), "looking back, it goes back to now"); w.routines = plan(); await p.locator(".nw .link", { hasText: "Try again" }).click(); await rows(p, "later").first().waitFor();
    const calls = () => w.calls.filter((c) => /routines|api\/update/.test(c)).length, before = calls(); await p.waitForTimeout(3000); ok(calls() === before, "read once, not over and over", `${calls() - before}`);
    w.update = { phase: "armed", commit: "0123456", armed: { commit: "0123456" } }; await p.clock.runFor(31_000); await p.locator(".nw", { hasText: "What it brings couldn't be read" }).waitFor(); ok(true, "an update armed meanwhile shows by itself");
    w.routines.home.push({ ...plan().sys[0], id: "r9", name: "Made just now", next_run_at: hm("16:00") }); w.send({ type: "routine", botId: "home", id: "r9", enabled: true }); await rows(p, "later").filter({ hasText: "Made just now" }).waitFor(); ok(true, "and so does a new routine"); }
  { const w = world(); w.routines = plan(); w.update = armed(1, { phase: "failed", commit: "f".repeat(40), error: "the tests" }); const { p } = await open(w), live = () => p.locator("#main").getAttribute("data-live");
    await goAt(p, "10:30"); await p.keyboard.press("Control+k"); await p.keyboard.type("happening"); await p.keyboard.press("Enter"); await rows(p, "run").first().waitFor(); await p.waitForTimeout(300); ok(await live() === "true", "from the palette too it goes back to now");
    let t = await sect(p, "up").innerText(); ok(/installs as soon as no Bot is working/.test(t) && /1 change:/.test(t) && !/No update/.test(t), "a newer one failed: the older one, still armed, is told", t);
    w.update = armed(1, { phase: "preparing", commit: "f".repeat(40) }); await p.clock.runFor(31_000); await p.locator(".nw", { hasText: "Preparing" }).waitFor(); t = await sect(p, "up").innerText(); ok(/an earlier one is ready/.test(t) && /1 change:/.test(t), "and while a newer one is prepared", t);
    await rows(p, "run").filter({ hasText: "Release 2.4" }).click(); await p.locator(".tk h2", { hasText: "Release 2.4" }).waitFor(); ok(!/looking back/i.test(await p.locator(".br-bot").innerText()), "its jobs open live");
    await p.keyboard.press("Escape"); await now(p).click(); await rows(p, "run").first().waitFor(); await goAt(p, "10:30"); await p.locator(".nw").waitFor({ state: "detached" }); ok(await live() === "false", "looking back closes it"); }
  { const { p } = await open({}, WIDE, { motion: "reduce" }); await now(p).click(); await rows(p, "run").first().waitFor(); await p.getByRole("button", { name: "Replay the day" }).click(); await p.getByRole("button", { name: "Pause replay" }).click(); await p.waitForTimeout(200);
    ok(await p.locator(".nw").count() === 0 && await p.locator("#main").getAttribute("data-live") === "false", "and so does a replay, from its first moment, with less motion too"); }
};

// Today's usage, and what came back.
GROUPS.usage = async () => {
  { const { p, w } = await open({}, SMALL); await p.locator(".nums [data-k=cost]").click(); await p.locator(".us-total").waitFor(); const t = await p.locator(".us").innerText(); ok(/\$4\.30/.test(t) && /51% of its \$5\.00 budget/.test(t) && /no cost/.test(t) && /42%/.test(t), "total, budget, a Bot without a cost, limits", t);
    ok(/1 task done, 1h 32m/.test(t), "tasks done and their time", t);
    const n = () => w.calls.filter((c) => c === "GET /api/usage").length, before = n(); await p.waitForTimeout(6000); ok(n() === before, "not read again when nothing ended", `${n() - before}`);
    const j = w.tasks.find((x) => x.id === 414); Object.assign(j, { status: "done", finishedAt: NOW + 6000 }); w.usage[0].costUsd = 3.56; w.send({ type: "task", id: 414, bot: "biz", status: "done" }); await p.locator(".us-total", { hasText: "$5.30" }).waitFor({ timeout: 8000 }); ok(await p.locator(".nums [data-k=cost]", { hasText: "$5.30" }).count() === 1, "read again once a run ends");
    const chat = w.runs.find((r) => !r.to); chat.to = NOW + 9000; w.usage[0].costUsd = 4.56; w.send({ type: "status", botId: "lead", working: false, active: 0 }); await p.locator(".us-total", { hasText: "$6.30" }).waitFor({ timeout: 8000 }); ok(true, "also a chat's run");
    await p.keyboard.press("Escape"); await p.waitForTimeout(100); ok(await p.locator(".us").count() === 0 && await p.evaluate(() => document.activeElement.dataset.k) === "cost", "Esc closes it, the focus goes back"); }
  { const w = world(); w.usageDown = true; const { p } = await open(w); ok(await p.locator(".nums [data-k=cost] b").innerText() === "—", "no usage: no number made up"); await p.setViewportSize({ width: 390, height: 844 }); ok((await p.locator(".nums [data-k=cost]").boundingBox()).width >= 43.5, "390: the cost with no number is still 44px wide"); await p.setViewportSize({ width: 1280, height: 800 }); await p.locator(".nums [data-k=cost]").click(); await p.getByText("Usage unavailable.").waitFor(); w.usageDown = false; await p.locator(".us .link").click(); await p.locator(".us-total").waitFor(); ok(true, "Try again reads it"); }
  { const { p } = await open(); const log = await p.locator(".log").innerText(); ok(/Designer wrote: ok/.test(log) && /Review bulk import/.test(log) && /The disk tool timed out/.test(log) && !/started/.test(log), "what came back: replies, results, failures", log); ok(/new reply/.test(await p.locator('.node:visible:has(b:text-is("Designer")) .sr-only').textContent()) && await p.locator('.node:visible:has(b:text-is("Designer")) .what').innerText() === "New reply", "the map says who wrote");
    await p.locator(".log button", { hasText: "Designer wrote" }).click(); await p.locator(".composer").waitFor(); ok(/Designer/.test(await p.locator(".chat-head").innerText()), "a reply opens its chat"); }
};

// A phone: Back closes a panel, whichever it is, and nothing under it can be reached.
// One project on show: "csv" has threads 4, "bulk" thread 1, an archived one thread 3; threads 2, 5 and what has no thread are in none.
const projects = (o) => { const w = world(o), P = (id, name, archivedAt = null) => ({ id, name, folder: null, notes: "", bots: [], files: [], plan: null, archivedAt, revision: 1, createdAt: 1, updatedAt: 1, requests: 1, lastAt: NOW, costUsd: null });
  w.projects = [P("csv", "CSV export"), P("bulk", "Bulk import, a project with quite a long name"), P("disk", "Disk", 5)]; w.belongs = { 4: "csv", 1: "bulk", 3: "disk" };
  // As botd: by the run's thread, "none" for no active project. 1.5 is a run that has no task and no chat here.
  w.usageOf = (p) => { const on = (t) => { const x = w.belongs[t]; return !p || (p === "none" ? !w.projects.some((q) => q.id === x && !q.archivedAt) : x === p); };
    return [...w.tasks, ...w.runs, { bot: "lead", costUsd: 1.5, thread: null }].filter((x) => x.costUsd && on(x.thread)).map((x) => ({ botId: x.bot, botName: x.bot, harness: "claude", runs: 1, input: 1000, output: 10, cached: 0, costUsd: x.costUsd, ms: 1 })); };
  w.week = [J(301, "lead", "dev", "Last week, bulk", "09:00", "10:00", 1, { finishedAt: NOW - 3 * 864e5 }), J(302, "lead", "dev", "Last week, none", "09:00", "10:00", 1, { thread: 5, finishedAt: NOW - 3 * 864e5 })];
  return w; };
GROUPS.project = async () => {
  // After a change the cost is read again: "—" until then, and for good when it can't be read.
  const read = (p) => p.waitForFunction(() => !document.querySelector(".nums [data-k=cost] b")?.textContent.startsWith("—"), null, { timeout: 3000 }).catch(() => {});
  const menu = (p) => p.locator(".br-proj"), show = async (p, v) => { await menu(p).selectOption(v); await p.waitForTimeout(250); await read(p); }, KEYS = ["run", "queued", "wait", "fail", "done", "cost"];
  const nums = async (p) => { const o = {}; for (const k of KEYS) o[k] = await num(p, k); return o; };
  const sum = (l) => Object.fromEntries(KEYS.map((k) => [k, +l.reduce((n, x) => n + x[k], 0).toFixed(2)])), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  await Promise.all([
  async () => { // the parts make the total, live and looking back, and every number is the rows it shows
    const { p } = await open(projects()); ok((await menu(p).locator("option").allTextContents()).join("|") === "All projects|CSV export|Bulk import, a project with quite a long name|No project", "the menu has the active projects");
    for (const when of ["live", "10:30", "11:20"]) {
      if (when !== "live") await goAt(p, when);
      const of = {}; for (const v of ["", "csv", "bulk", "none"]) { await show(p, v); of[v] = await nums(p);
        const c = of[v], decided = await p.locator(when === "live" ? ".pile .ask" : ".was li").count(), behind = when === "live" ? await p.locator(".behind button").count() : 0;
        ok(decided + behind === c.wait && +(await p.locator(".you:visible").getAttribute("data-n")) === c.wait, `${when}, ${v || "all"}: the decisions are ${c.wait}`, `${decided + behind}`);
        await seg(p, "Tasks"); const rows = {}; for (const k of ["run", "queued", "fail", "done"]) rows[k] = await p.locator(`.tl section:has(#tl-${k}) .tl-row1`).count();
        ok(["run", "queued", "fail", "done"].every((k) => rows[k] === c[k]), `${when}, ${v || "all"}: each number is its rows`, JSON.stringify([rows, c])); await seg(p, "Map"); }
      const parts = sum([of.csv, of.bulk, of.none]); ok(same(parts, of[""]) && of.csv.run + of.bulk.run + of.none.run > 0, `${when}: the projects and none make the total, cost too`, JSON.stringify([parts, of[""]]));
      ok(new Set(["csv", "bulk", "none"].map((v) => JSON.stringify(of[v]))).size === 3, `${when}: and they differ`); await show(p, ""); } },
  async () => { // what is pending: the number is the rows, in each project, and the parts make the total
    const { p, w } = await open(projects()); const it = (id, thread) => ({ id, botId: "lead", title: `Left ${id}`, state: "open", until: null, day: null, thread, about: null, chat: null, createdAt: id, updatedAt: id });
    w.pending = [it(1, 1), it(2, 4), it(3, 4), it(4, null)]; w.send({ type: "pending" }); await p.locator('.nums [data-k="todo"]').click(); await p.locator(".pd li").first().waitFor();
    const n = {}; for (const v of ["", "csv", "bulk", "none"]) { await show(p, v); const b = p.locator('.nums [data-k="todo"] b'); n[v] = (await b.count()) ? +(await b.innerText()) : 0; ok(n[v] === await p.locator('.pd [data-group="todo"] li').count(), `pending, ${v || "all"}: the number is its rows`); }
    ok(n[""] === 4 && n.csv + n.bulk + n.none === 4 && n.csv > 0 && n.none > 0, "pending: the projects and none make the total", JSON.stringify(n));
    await show(p, "csv"); ok(new RegExp(`${4 - n.csv} to do in other projects`).test(await p.locator(".pd .br-other").innerText()), "pending: how many in the others"); await p.locator(".pd .br-other button").click(); await p.waitForTimeout(200);
    ok(await p.locator('.pd [data-group="todo"] li').count() === 4 && await p.evaluate(() => document.activeElement.matches(".pd h2")), "pending: Show all, and the focus is on the list"); },
  async () => { // what isn't on show
    const { p, w } = await open(projects()); await shot(p, "project-all-1440"); await show(p, "csv"); await shot(p, "project-1440"); await a11y(p, "one project, dark");
    const node = (n) => p.locator(`.node:visible:has(b:text-is("${n}"))`), says = (n) => node(n).textContent();
    ok(/Elsewhere/.test(await node("Business").innerText()) && /busy in another project/.test(await says("Business")) && !/idle/.test(await says("Business")), "a Bot busy in another project says so", await says("Business"));
    ok(!/Release 2.4/.test(await says("Developer")) && await p.locator('.nodes:visible [data-st="wait"]').count() === 0, "and not what for");
    ok(await p.locator(".node:visible .what", { hasText: "New reply" }).count() === 0 && await p.locator(".log [data-kind=new]").count() === 0, "no New reply: it may be another project's");
    ok(/^4 decisions in other projects/.test((await p.locator(".br-other").innerText()).trim()) && /Nothing needs you here/.test(await p.locator(".br-decide h2").innerText()), "the decisions elsewhere are counted", await p.locator(".br-decide").innerText());
    ok((await p.locator(".nav-item", { hasText: "Bridge" }).innerText()).includes("4"), "the menu on the left still counts all of them");
    await node("Business").click(); ok(/Elsewhere/.test(await p.locator(".in-head").innerText()) && await p.locator(".job").count() === 0 && /Busy in another project/.test(await p.locator(".in-body").innerText()), "its panel says it too"); await p.keyboard.press("Escape");
    await p.locator(".map-tools .btn-icon").first().click(); const cardOf = p.locator(".team-card", { hasText: "Business" }); ok(/Elsewhere/.test(await cardOf.innerText()) && /No active runs/.test(await cardOf.innerText()), "and the list", await cardOf.innerText()); await p.locator(".map-tools .btn-icon").first().click();
    w.ask(80, "pers", "question", "Book it?", { thread: 2 }); await p.waitForTimeout(300); ok(/New decision in another project from Personal/.test(await p.locator("main > [role=status]").innerText()), "a new decision elsewhere is announced as such", await p.locator("main > [role=status]").innerText());
    await p.locator(".br-other .btn").click(); await p.waitForTimeout(200); ok(await menu(p).inputValue() === "" && await p.locator(".br-other").count() === 0 && await p.evaluate(() => !!document.activeElement.closest(".pile")), "Show all shows them, with the focus on the first"); },
  async () => { // usage: this project's, without a budget that counts them all
    const { p, w } = await open(projects()); await p.locator(".nums [data-k=cost]").click(); await p.locator(".us li").first().waitFor(); ok(/% of its/.test(await p.locator(".us").innerText()), "all projects: the budget"); await show(p, "bulk"); const t = await p.locator(".br-bot").innerText();
    ok(/Usage today, Bulk import/.test(t) && !/budget/.test(t) && /limits count every project/.test(t), "one project: no share of a budget that counts all", t); ok(await p.locator(".us-total b").innerText() === `$${(await num(p, "cost")).toFixed(2)}`, "its total is the number in the head"); await shot(p, "project-usage-1440");
    w.usageDown = true; await show(p, "csv"); ok(await p.locator(".nums [data-k=cost] b").innerText() === "—", "usage can't be read: no other project's cost stays", await p.locator(".nums [data-k=cost]").innerText()); },
  async () => { // moved or archived on another device
    const { p, w } = await open(projects()); await show(p, "bulk"); const was = await nums(p); w.belongs = { ...w.belongs, 4: "bulk" }; w.send({ type: "projects" }); await p.waitForTimeout(700); await read(p); const now = await nums(p);
    ok(now.run === was.run + 4 && now.queued === was.queued + 2 && now.cost >= was.cost, "a request moved elsewhere moves its tasks here", JSON.stringify([was, now])); w.belongs = { ...w.belongs, 1: "csv" }; w.send({ type: "projects" }); await p.waitForTimeout(700); ok((await nums(p)).cost < was.cost, "and its cost, at once", JSON.stringify(await nums(p)));
    w.projects = w.projects.map((x) => (x.id === "bulk" ? { ...x, archivedAt: NOW } : x)); w.send({ type: "projects" }); await p.waitForTimeout(700); ok(await menu(p).inputValue() === "" && await num(p, "run") === 7, "archived: back to all the projects", `${await menu(p).inputValue()} ${await num(p, "run")}`); },
  async () => { // moved, but the new cost can't be read: the old one isn't this project's any more
    const { p, w } = await open(projects()), cost = () => p.locator(".nums [data-k=cost] b").innerText(); await show(p, "bulk"); const was = await cost(); await p.locator(".nums [data-k=cost]").click();
    w.usageDown = true; w.belongs = { ...w.belongs, 1: "csv" }; w.send({ type: "projects" }); await p.locator(".us", { hasText: "Usage unavailable" }).waitFor(); ok(was === "$3.70" && await cost() === "—" && /Usage unavailable/.test(await p.locator(".us").innerText()) && await p.locator(".us-total").count() === 0, "moved with usage down: the old total isn't shown", `${was} ${await cost()}`);
    w.usageDown = false; w.belongs = { ...w.belongs, 3: "bulk" }; await p.locator(".us .link", { hasText: "Try again" }).click(); await p.locator(".us-total", { hasText: "$0.69" }).waitFor(); ok(await cost() === "$0.69" && await p.locator(".us-total b").innerText() === "$0.69", "Try again: what it has now", await cost());
    const reads = () => w.calls.filter((c) => c === "GET /api/usage").length; w.send({ type: "projects" }); await p.waitForTimeout(700); const n = reads(); w.send({ type: "projects" }); await p.waitForTimeout(700); ok(reads() === n, "a change that moves nothing doesn't read it again"); },
  async () => { // on a phone, before opening Decide
    for (const width of [390, 320]) { const { p, w } = await open(projects(), { width, height: 700 }), tab = p.locator(".view-head .seg button", { hasText: "Decide" }), strip = p.locator(".strip.others"); ok(await strip.count() === 0, `${width}: all projects, nothing is elsewhere`);
      await show(p, "bulk"); ok(await strip.isVisible() && /4 decisions in other projects/.test(await strip.innerText()) && (await strip.boundingBox()).height >= 44, `${width}: the map tells the decisions of other projects`);
      for (const t of ["Map", "Tasks", "Day"]) { await seg(p, t); await p.waitForTimeout(100); ok(/\+4/.test(await tab.innerText()) && /4 in other projects/.test(await tab.textContent()), `${width}, ${t}: the Decide tab too`, await tab.textContent()); }
      await seg(p, "Map"); await shot(p, `project-elsewhere-${width}`); await a11y(p, `decisions elsewhere, ${width}`); await strip.tap(); await p.waitForTimeout(300); ok(await p.locator(".br-other .btn").isVisible() && await menu(p).inputValue() === "bulk", `${width}: a tap opens Decide, the project stays`);
      w.ask(81, "arch", "question", "Keep the names?", { thread: 1 }); await p.waitForTimeout(300); await seg(p, "Map"); await p.waitForTimeout(200); ok(await p.locator(".strip:visible").count() === 2 && /1.*\+4/.test(await tab.innerText()), `${width}: with one here, both`, await tab.innerText()); ok(!(await overflow(p)) && await tab.evaluate((e) => e.scrollWidth <= e.clientWidth && e.offsetHeight < 50), `${width}: and it all fits, on one line`); await shot(p, `project-both-${width}`); } },
  async () => { // a task and a Bot opened before the menu changed
    const { p } = await open(projects()); await seg(p, "Tasks"); await row(p, "Release 2.4").click(); await show(p, "csv"); await p.locator(".tk .notice .btn", { hasText: "Answer" }).click(); await p.waitForTimeout(400); ok(await menu(p).inputValue() === "" && /Push release/.test(await title(p)), "Answer finds its decision, whatever is on show", await menu(p).inputValue());
    await p.locator('.node:visible:has(b:text-is("Developer"))').click(); await p.locator(".job .n-open").click(); await p.locator(".job textarea").fill("Wait for me"); await show(p, "csv"); ok(await p.locator(".in-body textarea").count() === 0 && !/Wait for me/.test(await p.locator(".in-body").innerText()), "a note being written to a run elsewhere isn't told as one that missed it", await p.locator(".in-body").innerText()); await show(p, ""); ok(await p.locator(".job textarea").inputValue() === "Wait for me", "and it is still there"); },
  async () => { // the week, and Alt+3
    const { p } = await open(projects()); await seg(p, "Tasks"); await show(p, "bulk"); await p.locator(".tl .seg button", { hasText: "7 days" }).click(); await p.locator(".tl-row1", { hasText: "Last week, bulk" }).waitFor(); ok(await p.locator(".tl-row1", { hasText: "Last week, none" }).count() === 0, "7 days has the same filter");
    await p.keyboard.press("Alt+3"); await p.locator(".pile .ask").first().waitFor(); ok(await menu(p).inputValue() === "", "the decisions asked from outside: when none is here, all of them"); await p.reload(); await p.locator(".nav-item", { hasText: "Bridge" }).click(); ok(await menu(p).inputValue() === "", "nothing is kept"); },
  ...[[390, 844], [320, 700], [440, 956], [768, 1024], [1280, 800], [1920, 1080]].map(([width, height]) => async () => { for (const scheme of width === 390 ? ["light", "dark"] : ["light"]) { const { p } = await open(projects(), { width, height }, { scheme }), tag = `one project, ${width} ${scheme}`; await show(p, "bulk"); await shot(p, `project-${width}-${scheme}`);
    ok(!(await overflow(p)) && await p.evaluate(() => [...document.querySelectorAll(".view-head :is(h1, select), .view-head .seg")].every((e) => { const b = e.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.width > 40; })), `${tag}: the head fits`); const c = await clash(p); ok(!c.length, `${tag}: nothing covers anything`, c.join("; "));
    if (width < 720) { ok((await menu(p).boundingBox()).height >= 44, `${tag}: 44px to tap`); await seg(p, "Decide"); await p.waitForTimeout(200); await shot(p, `project-decide-${width}-${scheme}`); ok((await p.locator(".br-other .btn").boundingBox()).height >= 44 && !(await overflow(p)), `${tag}: the others' decisions fit`); } await a11y(p, tag); } }),
  async () => { const w = projects(); w.projects = w.projects.filter((x) => x.archivedAt); const { p } = await open(w); ok(await menu(p).count() === 0, "no active project: no menu"); },
  ].map((f) => f().catch((e) => ok(false, `project: ${e.message.split("\n").slice(0, 3).join(" ")} ${e.stack.match(/bridge\.mjs:\d+/)?.[0]}`))));
};

GROUPS.phone = async () => {
  const { p } = await open({}, PHONE), tiny = async (what) => { const l = await p.evaluate(() => [...document.querySelectorAll("#main button, #main select, #main summary")].filter((e) => e.checkVisibility({ visibilityProperty: true })).map((e) => [e.getAttribute("aria-label") ?? e.innerText, e.getBoundingClientRect()]).filter(([, r]) => r.width && r.height < 43.5).map(([n, r]) => `${n} ${r.height}`)); ok(!l.length, `44px to touch: ${what}`, l.join("; ")); };
  const away = async (what, sel) => { await p.goBack(); await p.waitForTimeout(350); ok(await p.locator(".br-bot").count() === 0 && await p.locator(sel).isVisible(), `Back closes ${what}`); };
  await seg(p, "Tasks"); await tiny("tasks"); await p.locator(".tl").evaluate((e) => (e.scrollTop = 300)); await row(p, "Review bulk").tap(); await p.locator(".tk-result").waitFor(); await tiny("task"); ok(!(await p.locator(".view-head").isVisible()) && await p.locator(".tl").evaluate((e) => getComputedStyle(e).visibility) === "hidden", "the task is the page"); await away("a task", ".tl"); ok(await p.locator(".tl").evaluate((e) => e.scrollTop) > 200, "and the list is where it was");
  await p.locator(".nums [data-k=cost]").evaluate((e) => e.scrollIntoView()); await p.locator(".nums [data-k=cost]").tap(); await p.locator(".us-total").waitFor(); await tiny("usage"); await away("usage", ".tl");
  await row(p, "Review bulk").tap(); await p.locator(".tk-who .link").tap(); await p.locator(".in-head b", { hasText: "Reviewer" }).waitFor(); await away("a Bot opened from a task, in one step", ".tl");
  await row(p, "Review bulk").tap(); await p.locator(".tk h2").waitFor(); await p.locator('[aria-label="Close task"]').tap(); await p.waitForTimeout(400); ok(await p.locator(".tl").isVisible(), "Close does the same"); await p.goBack(); await p.waitForTimeout(400); ok(await p.locator(".app").getAttribute("data-view") === "list", "then Back goes to the list of Bots");
  ok(await p.locator(".side-nav .nav-item").count() === 3 && await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "three tabs there"); await shot(p, "menu-390");
  await p.locator(".nav-item", { hasText: "Bridge" }).tap(); await p.waitForTimeout(400); await seg(p, "Day"); ok(await p.locator(".log").isVisible() && await p.locator(".br-lanes").isVisible(), "Day: lanes and log"); await p.locator('.ln-bar[data-key="t411"]').tap(); await p.locator(".tk h2").waitFor(); await p.goBack(); await p.waitForTimeout(350); await seg(p, "Decide"); ok(await p.locator(".pile").isVisible(), "Decide: the pile");
};

// What comes late must not move what is open by then, nor take another job's place under the finger.
GROUPS.races = async () => {
  const which = (p) => p.locator(".tk-id").innerText(), at = (p) => p.evaluate(() => history.state?.task ?? null), started = (p, n) => p.locator(".toast", { hasText: `Task #${n} started` }).first().waitFor();
  const retry = (p) => p.locator(".tk .btn", { hasText: "Retry" }).first().tap(), show = async (p, t) => { await row(p, t).tap(); await p.locator(".tk h2", { hasText: t }).waitFor(); };
  // Clicks a button of the panel in the frame it appears: "on" when it could be pressed.
  const atOnce = (p, text) => p.waitForFunction((t) => { const e = [...document.querySelectorAll(".br-bot .btn")].find((x) => x.innerText.trim().startsWith(t)); if (!e) return ""; const on = !e.matches(":disabled, [aria-disabled=true]"); e.click(); return on ? "on" : "off"; }, text, { polling: "raf" }).then((h) => h.jsonValue());
  // A Retry's answer is late by as much as the test needs: it goes out at answer(), however slow the taps before it were.
  const phone = async () => { const w = world(); let answer; w.gate = new Promise((r) => (answer = r)); const { p } = await open(w, PHONE); await seg(p, "Tasks"); await show(p, "Review bulk import"); return { p, w, answer }; };
  await Promise.all([async () => { const { p, w } = await open(); const did = async (path, what) => { await p.waitForTimeout(150); ok(w.posts.length === 1 && w.posts[0][0] === path, what, JSON.stringify(w.posts)); w.posts.length = 0; };
    await p.locator(".log button", { hasText: "Review bulk import" }).click(); ok(await atOnce(p, "Retry") === "on", "Retry is on as the panel opens"); await did("/api/tasks/404/retry", "one click is enough"); await p.keyboard.press("Escape"); await p.locator(".br-bot").waitFor({ state: "detached" });
    await p.locator('.ln-bar[data-key="t412"]').click(); ok(await atOnce(p, "Stop") === "on", "so is Stop on a running task"); await did("/api/tasks/412/cancel", "and it stops it"); await p.keyboard.press("Escape"); await p.locator(".br-bot").waitFor({ state: "detached" });
    await p.locator('.node:visible:has(b:text-is("Developer"))').click(); ok(await atOnce(p, "Stop") === "on", "and in a Bot's panel"); await did("/api/tasks/411/cancel", "there too"); await p.keyboard.press("Escape"); await p.locator(".br-bot").waitFor({ state: "detached" });
    await p.locator('.ln-bar[data-key="t404"]').click(); await p.locator(".tk h2").waitFor(); await p.locator(".tk .btn", { hasText: "Retry" }).first().focus(); await p.keyboard.press("Enter"); await did("/api/tasks/404/retry", "by keyboard as well"); },
  async () => { const { p, answer } = await phone(), change = p.locator(".tk .btn", { hasText: "Change and retry" }); ok(await change.isEnabled(), "Change and retry is on"); await retry(p); ok(await change.isDisabled(), "but not while a Retry waits for its answer: a text written there would be lost"); answer(); await started(p, 950); },
  async () => { const { p, w } = await phone(); await p.goBack(); await p.waitForTimeout(350); await show(p, "Spec for CSV export"); Object.assign(w.tasks.find((t) => t.id === 412), { status: "done", finishedAt: NOW }); w.send({ type: "task", id: 412, bot: "arch", status: "done" }); ok(await atOnce(p, "Retry") === "off", "the task ends under the finger: Retry isn't on at once"); await retry(p); await p.waitForTimeout(150); ok(w.posts.length === 1 && w.posts[0][0] === "/api/tasks/412/retry", "then one tap is enough", JSON.stringify(w.posts)); },
  async () => { const { p, w, answer } = await phone(); await retry(p); await p.goBack(); await p.waitForTimeout(350); await show(p, "Spec for CSV export"); answer(); await started(p, 950); await p.waitForTimeout(200);
    ok(await which(p) === "#412" && await at(p) === 412, "a late Retry leaves the task opened meanwhile, in the history too", `${await which(p)} ${await at(p)}`); await p.locator(".tk .btn", { hasText: "Stop" }).tap(); await p.waitForTimeout(150); ok(w.posts.at(-1)[0] === "/api/tasks/412/cancel", "and Stop stops that one", w.posts.at(-1)[0]); },
  async () => { const { p, answer } = await phone(); await retry(p); await p.goBack(); await p.locator(".br-bot").waitFor({ state: "detached" }); answer(); await started(p, 950); await p.waitForTimeout(200); ok(await p.locator(".br-bot").count() === 0 && await at(p) === null, "a late Retry opens nothing once closed"); },
  async () => { const { p, answer } = await phone(); await retry(p); await p.goBack(); await p.waitForTimeout(350); await p.locator(".tl section:has(#tl-done) .tl-row1", { hasText: "Review bulk import" }).tap(); await p.locator(".tk h2").waitFor(); answer(); await started(p, 950); await p.waitForTimeout(200); ok(await which(p) === "#404", "nor in the same task opened again", await which(p)); },
  async () => { const { p, w, answer } = await phone(); answer(); await retry(p); ok(await atOnce(p, "Stop") === "off", "after a Retry, Stop shows it can't be pressed yet"); await p.waitForTimeout(150); ok(w.posts.length === 1, "a second tap on Retry doesn't stop the new task", JSON.stringify(w.posts));
    await p.locator(".tk .btn", { hasText: "Stop" }).tap(); await p.waitForTimeout(150); ok(w.posts.at(-1)[0] === "/api/tasks/950/cancel", "a real tap does"); },
  async () => { const { p, w, answer } = await phone(); answer(); const change = async () => { await p.locator(".tk .btn", { hasText: "Change and retry" }).tap(); return p.locator("dialog[open] textarea"); }; await (await change()).fill("Other"); await p.locator("dialog[open] .dlg-go").tap(); await p.locator(".tk-id", { hasText: "#950" }).waitFor(); await p.waitForTimeout(300);
    ok(await at(p) === 950 && await p.evaluate(() => !history.state.dlg), "Change and retry: the history has the new task", await p.evaluate(() => JSON.stringify(history.state))); await p.goBack(); await p.waitForTimeout(400); ok(await p.locator(".br-bot").count() === 0 && await p.locator(".tl").isVisible(), "and one Back closes it"); },
  async () => { const { p, answer } = await phone(); const change = () => p.locator(".tk .btn", { hasText: "Change and retry" }).tap(), box = p.locator("dialog[open] textarea"); await change(); await box.fill("First"); await p.locator("dialog[open] .dlg-go").tap(); await p.locator("dialog[open] .btn", { hasText: "Cancel" }).tap(); await p.waitForTimeout(200); await change(); await box.fill("Second"); answer(); await started(p, 950); await p.waitForTimeout(200);
    ok(await box.count() === 1 && await box.inputValue() === "Second", "a late answer doesn't close the form opened again"); },
  async () => { const { p, w } = await open(); await p.locator('.node:visible:has(b:text-is("Architect"))').click(); await p.locator(".job").first().waitFor(); const n = await p.locator(".job").count(); Object.assign(w.tasks.find((t) => t.id === 412), { status: "done", finishedAt: NOW }); w.send({ type: "task", id: 412, bot: "arch", status: "done" });
    await p.waitForFunction((n) => { const l = document.querySelectorAll(".job"); if (l.length !== n - 1) return false; l[0].querySelector(".danger-quiet").click(); return true; }, n, { polling: "raf" }); await p.waitForTimeout(150); ok(n === 2 && !w.posts.length, "a Bot's jobs move up: a tap meant for the one that ended stops nothing", JSON.stringify(w.posts)); },
  async () => { // Stop leaves the approval open; the retry has the same Bot and thread
    const w = world(); Object.assign(w.tasks.find((t) => t.id === 411), { status: "cancelled", finishedAt: hm("14:25") }); const { p } = await open(w, PHONE); await seg(p, "Tasks"); await show(p, "Release 2.4"); await retry(p); await p.locator(".tk-id", { hasText: "#950" }).waitFor(); await p.locator(".in-head .pill", { hasText: "Running" }).waitFor(); await p.waitForTimeout(400);
    ok(await p.locator(".tk .notice").count() === 0, "an approval from before isn't the new task's"); await shot(p, "old-approval-390"); await p.goBack(); await p.waitForTimeout(350); ok(!/Approval/.test(await row(p, "Release 2.4").innerText()), "nor in the list"); await seg(p, "Decide"); await p.locator(".behind button", { hasText: "Developer" }).tap(); await p.waitForTimeout(600);
    ok(/Push release/.test(await title(p)) && !/#950/.test(await p.locator(".pile").innerText()), "it waits in the pile, with no task's name"); },
  async () => { // 00:15: the map still shows the last hour, "today" is new
    const w = world({ quiet: true }), y = J(500, "lead", "dev", "Late job", "23:30", "23:50", .5); w.tasks = [y, J(501, "lead", "arch", "Night job", "23:40", null, null)].map((t) => ({ ...t })); w.cards = []; w.runs = []; const { p } = await open(w, WIDE, { time: hm("24:15") });
    ok(await p.locator(".ln-bar").count() === 2, "after midnight the last hour is still on the map"); ok(await p.locator(".nums [data-k=done]").count() === 0 && await num(p, "run") === 1, "but yesterday's job isn't done today"); await seg(p, "Tasks"); ok(await p.locator(".tl .tl-row1").count() === 1, "nor in Today's list"); await shot(p, "midnight-1440"); },
  ].map((f) => f().catch((e) => ok(false, `races: ${e.message.split("\n").slice(0, 3).join(" ")} ${e.stack.match(/bridge\.mjs:\d+/)?.[0]}`))));
};

// A full day: 120 tasks more.
GROUPS.many = async () => {
  await Promise.all([WIDE, PHONE].map(async (vp) => { const { p } = await open({ many: 120 }, vp), tag = `${vp.width}, 120 tasks`; await p.locator(".view-head .seg button", { hasText: "Tasks" }).click(); await p.waitForTimeout(200); ok(await p.locator('.tl section:has(#tl-done) .tl-row1').count() === 20, `${tag}: 20 done, then the rest`); await p.locator(".tl .btn-ghost", { hasText: "Show all" }).click(); ok(await p.locator('.tl section:has(#tl-done) .tl-row1').count() === await num(p, "done"), `${tag}: Show all shows them all`);
    if (vp === WIDE) await p.locator(".view-head .seg button", { hasText: "Map" }).click(); else await seg(p, "Day");
    const mid = await p.evaluate(async () => { const e = document.querySelector(".tm"); const steps = []; for (let i = 0; i < 25; i++) { const t = performance.now(); e.value = +e.min + ((e.max - e.min) * i) / 25; e.dispatchEvent(new Event("input", { bubbles: true })); await Promise.resolve(); document.body.offsetHeight; steps.push(performance.now() - t); await new Promise((r) => requestAnimationFrame(r)); } return steps.sort((a, b) => a - b)[12]; });
    ok(mid < 150, `${tag}: dragging the time, a step takes ${Math.round(mid)} ms`); ok(!(await overflow(p)), `${tag}: no sideways scroll`); await shot(p, `many-${vp.width}`); }));
};

// From the design check: nothing scrolls into emptiness, nothing is cut, Later isn't an answer.
GROUPS.fit = async () => {
  const long = "Running: cd /home/ann/workspace/a-very-long-folder-name/another-one/and-one-more; sed -n 1,200p src/components/BridgeComponentWithALongName.svelte";
  await Promise.all([["1280", SMALL], ["390", PHONE]].map(async ([n, vp]) => {
    const w = world({ many: 60 }); Object.assign(w.tasks.find((t) => t.id === 411), { phase: long }); w.threads.forEach((t) => (t.title = `${t.title}, and everything else that was asked together with it`));
    const { p } = await open(w, vp, { scheme: "light" }), phone = vp === PHONE;
    const tall = () => p.evaluate(() => [document.documentElement, ...document.querySelectorAll(".br-body")].filter((e) => e.scrollHeight > e.clientHeight + 1).map((e) => `${e.className} ${e.scrollHeight}/${e.clientHeight}`).join("; "));
    ok(!(await tall()), `${n}: the Bridge doesn't scroll into emptiness`, await tall()); await shot(p, `fit-map-${n}`);
    await p.locator('.node:visible:has(b:text-is("Developer"))').click(); await p.locator(".job .n-open").click(); await p.waitForTimeout(300);
    ok(!(await tall()), `${n}: nor with a Bot's panel open`, await tall()); ok(!(await overflow(p)) && await p.locator(".job textarea").evaluate((e) => e.getBoundingClientRect().right <= innerWidth && e.getBoundingClientRect().right <= e.closest(".in-body").getBoundingClientRect().right), `${n}: a long command doesn't cut the note field`); await shot(p, `fit-panel-${n}`);
    ok(await p.locator(".in-body .notice .btn").evaluate((e) => e.offsetHeight < 50 && e.scrollWidth <= e.clientWidth), `${n}: Answer stays one word`);
    await p.keyboard.press("Escape"); await p.keyboard.press("Escape"); await p.locator(".br-bot").waitFor({ state: "detached" }); if (phone) await seg(p, "Decide");
    await p.locator(".behind button", { hasText: "Business" }).click(); await p.waitForTimeout(500);
    const at = await p.locator(".pile .ask:not(.leaving)").evaluate((c) => { const box = (e) => e.getBoundingClientRect(), o = [...c.querySelectorAll(".opt")].map(box), dt = box(c.querySelector(".facts dt")), r = document.createRange(); r.selectNodeContents(c.querySelector(".facts .link")); const l = r.getClientRects();
      return { full: o.every((b) => Math.abs(b.width - box(c.querySelector(".ask-opts")).width) < 1), below: box(c.querySelector(".later")).top >= o.at(-1).bottom, lines: l.length, off: Math.round(l[0].bottom - dt.bottom) }; });
    ok(at.full && at.below, `${n}: answers take the whole row, Later comes after them`, JSON.stringify(at)); ok(at.lines > 1 && Math.abs(at.off) <= 3, `${n}: For is level with the title's first line`, JSON.stringify(at)); await shot(p, `fit-pile-${n}`);
  }));
};

const pick = process.argv.slice(2);
// One group at a time: each already opens up to a dozen pages side by side, all of them together starve a page past its 15 s. A group's pages go with it.
for (const [k, f] of Object.entries(GROUPS)) if (!pick.length || pick.includes(k)) { await f().catch((e) => ok(false, `${k}: ${e.message.split("\n").slice(0, 4).join(" ")} ${e.stack.match(/bridge\.mjs:\d+/)?.[0]}`)); await Promise.all(br.contexts().map((c) => c.close())); }
await br.close(); servers.forEach((s) => s.close()); console.log(fails ? `${fails} failed` : "all ok"); process.exit(fails ? 1 : 0);
