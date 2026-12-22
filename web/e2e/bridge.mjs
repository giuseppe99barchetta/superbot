// The Bridge: mock API + SSE over the built app, an invented day at a fixed clock. Needs `npm run build`; Playwright via env PW, axe-core via env AXE (optional).
// Screenshots to $SHOTS. Run: node e2e/bridge.mjs [look|times|pile|swipe|keys|approve|states ...]   (no group = all, side by side)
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

function world({ n = 10, quiet = false, password = true, busy = false, expires = { 61: "14:44", 62: "14:54", 63: "14:57" } } = {}) {
  const w = { posts: [], calls: [], tasks: TASKS(), cards: CARDS(), runs: RUNS(), threads: THREADS(), down: false, slow: 0 };
  if (quiet) { w.tasks = w.tasks.filter((t) => t.finishedAt); w.cards = w.cards.filter((c) => c.answeredAt || c.expiredAt); w.runs = w.runs.filter((r) => r.to); }
  if (busy) BOTS.slice(1, n).forEach(([id], i) => w.tasks.push(J(500 + i, i % 3 ? "lead" : BOTS[(i % 8) + 1][0], id, `A long job title for number ${i}`, "14:00", null, null, { thread: (i % 5) + 1 })));
  const open = (c) => !c.answeredAt && !c.expiredAt && !c.closedAt;
  w.bots = () => BOTS.slice(0, n).map(([id, name, color, shape]) => {
    const active = w.tasks.filter((t) => t.bot === id && t.status === "running").length, working = w.runs.some((r) => r.bot === id && !r.to);
    const pending = w.cards.filter((c) => c.bot === id && open(c)).map((c) => ({ id: c.id, thread: c.thread ?? undefined, title: c.title, options: OPTS[c.id] ?? ["Approve", "Deny"], approval: c.kind === "approval" || undefined, handoff: c.kind === "handoff" || undefined, expiresAt: expires[c.id] ? hm(expires[c.id]) : undefined }));
    return { id, name, color, shape, harness: "claude", model: null, effort: null, primary: id === "lead", hidden: false, unread: false, preview: "ok", working, active: active + working, status: working ? "Thinking" : undefined, pending, attention: pending.length ? "wait" : undefined };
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
    if (u === "/api/state") return json(r, { me: { name: "Ann" }, harnesses: ["claude"], defaultHarness: "claude", bots: w.bots(), paused: {} });
    if (u === "/api/tasks") return w.never ? undefined : json(r, w.tasks);
    if (u === "/api/day") return json(r, { runs: w.runs, cards: w.cards });
    if (u === "/api/threads") return json(r, w.threads);
    if (u.endsWith("/messages") && q.method === "POST") { let b = ""; q.on("data", (d) => (b += d)).on("end", async () => { b = JSON.parse(b); w.posts.push([b.answer?.messageId, b.answer?.dismiss ? "dismiss" : b.answer?.option]); await wait(w.slow);
      const c = w.cards.find((x) => x.id === b.answer?.messageId);
      if (!c || !open(c)) return json(r, { error: "This card was already answered" }, 409);
      json(r, { id: 900 }, 202); w.settle(c.id, (x) => { x.answeredAt = NOW; x.answer = b.answer.dismiss ? "Dismissed" : (OPTS[c.id] ?? ["Approve", "Deny"])[b.answer.option]; }); }); return; }
    if (u.endsWith("/cancel") || u.endsWith("/stop")) { w.posts.push([u]); return json(r, {}, 202); }
    if (u.endsWith("/screen/preview")) return r.writeHead(404).end();
    if (u.endsWith("/away")) return json(r, null);
    if (u === "/api/health") return json(r, { error: "x" }, 500);
    if (u === "/api/usage" || u.endsWith("/messages") || u.endsWith("/models") || u.endsWith("/prompts") || u.endsWith("/routines")) return json(r, []);
    if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") ? [] : {});
    const f = path.join(dist, u === "/" ? "index.html" : u);
    fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
  }).listen(0);
  w.url = `http://127.0.0.1:${w.srv.address().port}/`;
  return w;
}

const br = await chromium.launch(), servers = [];
const WIDE = { width: 1440, height: 900 }, SMALL = { width: 1280, height: 800 }, PHONE = { width: 390, height: 844 };
async function open(o = {}, vp = WIDE, { scheme = "dark", motion = "no-preference", ready = true } = {}) {
  const w = o.srv ? o : world(o); servers.push(w.srv);
  const phone = vp.width < 720, ctx = await br.newContext({ viewport: vp, colorScheme: scheme, reducedMotion: motion, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1 });
  const p = await ctx.newPage(); p.setDefaultTimeout(5000); p.on("pageerror", (e) => ok(false, "page error: " + String(e.stack).slice(0, 500)));
  await p.clock.install({ time: NOW });
  await p.goto(w.url);
  await p.locator(".nav-item", { hasText: "Bridge" }).click();
  if (ready) await p.locator(".stage").waitFor();
  await p.waitForTimeout(500);
  return { p, w };
}
const shot = (p, n) => p.screenshot({ path: `${shots}/bridge-${n}.png` });
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll(".br-body, .br-decide, .br-lanes, .in-body")].some((e) => e.checkVisibility() && getComputedStyle(e).overflowX !== "clip" && e.scrollWidth > e.clientWidth + 1));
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
/** What is cut or off the screen, clipped or not: every text and button of the card and the confirm. */
const cut = (p) => p.evaluate(() => [...document.querySelectorAll(".ask:not(.leaving) :is(.ask-q, button), .dlg-confirm[open], .dlg-confirm[open] :is(h2, p, button)")].filter((e) => e.checkVisibility()).filter((e) => { const g = document.createRange(); g.selectNodeContents(e);
  return [e.getBoundingClientRect(), g.getBoundingClientRect()].some((b) => b.left < 0 || b.right > innerWidth + .5); }).map((e) => `${e.className || e.tagName} ${Math.round(e.getBoundingClientRect().right)}`));
const GROUPS = {};

GROUPS.look = async () => {
  await Promise.all([["1440", WIDE], ["1280", SMALL], ["390", PHONE], ["375", { width: 375, height: 667 }], ["zoom200", { width: 721, height: 450 }], ["320", { width: 320, height: 700 }]].flatMap(([n, vp]) => ["dark", "light"].map(async (scheme) => {
    for (const [of, o] of [["10", {}], ["15", { n: 15 }], ["15busy", { n: 15, busy: true }], ["2", { n: 2 }]]) {
      const { p } = await open(o, vp, { scheme });
      ok(!(await overflow(p)), `${n} ${scheme} ${of} Bots: no sideways scroll`);
      const c = await clash(p); ok(!c.length, `${n} ${scheme} ${of} Bots: nothing covers anything`, c.join("; "));
      if (of !== "2") await shot(p, `${n}-${scheme}-${of}`);
      if (of === "10") {
        if (vp.width < 860) for (const t of ["Decide", "Day"]) { await p.locator(".main .seg button", { hasText: t }).click(); await p.waitForTimeout(250); ok(!(await overflow(p)), `${n} ${scheme} ${t}: no sideways scroll`); await shot(p, `${n}-${scheme}-${t.toLowerCase()}`); }
        if (process.env.AXE && ["1440", "390"].includes(n)) { await p.addScriptTag({ path: process.env.AXE }); const v = await p.evaluate(async () => (await axe.run(document.querySelector("#main"))).violations.map((x) => `${x.id}: ${x.nodes.slice(0, 3).map((y) => y.target).join(" ")}`)); ok(!v.length, `${n} ${scheme}: axe`, v.join("\n")); }
      }
      await p.context().close();
    }
  })));
};

// AC10: what shows is what /tasks and /day say, worked out here again, on its own.
GROUPS.times = async () => {
  const { p, w } = await open();
  const T = await p.locator(".tm").evaluate((e) => [+e.min * 6e4, +e.max * 6e4]); ok(T[0] === hm("08:00") && T[1] === NOW, "the day starts at the hour of the first job");
  for (const s of ["09:15", "10:30", "13:00", "14:32"]) {
    const t = hm(s), live = t === NOW, on = (a, b) => a !== null && a <= t && !(b !== null && b <= t);
    await p.locator(".tm").evaluate((e, v) => { e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); }, t / 6e4); await p.waitForTimeout(200);
    const running = w.tasks.filter((j) => on(j.startedAt, j.finishedAt)), chats = w.runs.filter((j) => on(j.from, j.to)), cards = w.cards.filter((c) => on(c.at, c.answeredAt ?? c.expiredAt ?? null));
    const want = BOTS.slice(0, 10).map(([id, name]) => { const last = w.tasks.filter((j) => j.bot === id && j.finishedAt && j.finishedAt <= t).concat(w.runs.filter((r) => r.bot === id && r.to && r.to <= t).map((r) => ({ finishedAt: r.to, status: r.failed ? "failed" : "done" }))).sort((a, b) => b.finishedAt - a.finishedAt)[0];
      return `${name}, ${cards.some((c) => c.bot === id) ? "needs you" : running.some((j) => j.bot === id) || chats.some((j) => j.bot === id) ? "working" : !live && last?.status === "failed" ? "failed" : "idle"}`; });
    const map = await p.$$eval(".node[aria-label]", (l) => l.filter((e) => e.checkVisibility()).map((e) => e.getAttribute("aria-label")));
    ok(want.every((x) => map.some((m) => m.startsWith(x))), `${s}: map states`, `${want.join(" | ")}\n${map.join(" | ")}`);
    const pairs = new Set(running.filter((j) => j.asker !== j.bot).map((j) => `${j.asker}-${j.bot}`)).size;
    ok(await p.locator('.layer[data-shape="wide"] .wire[data-kind="run"]').count() === pairs && await p.locator('.layer[data-shape="wide"] .wire[data-kind="you"]').count() === new Set(cards.map((c) => c.bot)).size, `${s}: one wire per pair at work, one to You per Bot that waits`);
    const done = w.tasks.filter((j) => j.finishedAt && j.finishedAt <= t).concat(w.runs.filter((r) => r.to && r.to <= t)).reduce((n, j) => n + (j.costUsd ?? 0), 0);
    ok((await p.locator(".view-sub").innerText()).includes(`$${done.toFixed(2)}`), `${s}: cost of what is over, $${done.toFixed(2)}`, await p.locator(".view-sub").innerText());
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
  await p.locator(".log button", { hasText: "finished “Compare three backup tools”" }).click(); await p.waitForTimeout(150); ok((await p.locator(".br-decide h2").innerText()).startsWith("Waiting at"), "a log row goes to its time"); await p.keyboard.press("Escape");
  await p.locator(".chip:visible", { hasText: "#412" }).first().click(); await p.locator(".main.tasks").waitFor(); ok(true, "a chip opens its task"); await p.locator(".nav-item", { hasText: "Bridge" }).click();
  await p.locator(".log .th-tag", { hasText: "CSV export" }).first().click(); await p.locator(".composer").waitFor(); await p.waitForTimeout(200); ok(w.calls.some((c) => c === "GET /api/bots/lead/messages") && /CSV export/.test(await p.locator("#main").innerText()), "a thread's label opens the chat on it");
  await p.locator(".nav-item", { hasText: "Bridge" }).click(); await p.locator(".wires .hit").first().waitFor({ state: "attached" }); await p.waitForTimeout(500);
  const at = await p.evaluate(() => { const l = document.querySelector('.layer[data-shape="wide"]'), h = [...l.querySelectorAll(".hit")]; for (const e of h) for (const f of [.3, .4, .6, .7]) { const q = e.getPointAtLength(e.getTotalLength() * f), m = e.getScreenCTM(), x = q.x * m.a + m.e, y = q.y * m.d + m.f; if (document.elementFromPoint(x, y) === e) return [x, y]; } });
  await p.mouse.click(...at); await p.locator(".composer").waitFor(); ok(true, "a click on a wire opens its thread");
  ok(!w.posts.length, "looking around sends nothing", JSON.stringify(w.posts));
};

GROUPS.pile = async () => {
  { const { p, w } = await open();
    ok((await title(p)).startsWith("Set the night"), "the first to expire is on top"); await p.locator(".you:visible").click(); ok(await p.evaluate(() => document.activeElement.classList.contains("ask")), "You moves the focus to the card");
    await p.keyboard.press("l"); await p.waitForTimeout(500); ok((await title(p)).startsWith("Push release"), "L sends the first card to the back"); ok(await p.evaluate(() => JSON.parse(localStorage.later)[0]) === 61, "kept on this device");
    await p.keyboard.press("a"); await p.waitForTimeout(200); ok(await p.locator(".dlg-confirm").evaluate((d) => d.open) && await p.evaluate(() => document.activeElement.textContent) === "Cancel", "A on a public push asks, with the focus on Cancel"); await shot(p, "confirm-1440");
    await p.keyboard.press("Escape"); await p.waitForTimeout(400); ok((await title(p)).startsWith("Push release") && !w.posts.length, "Esc keeps the card and sends nothing");
    await p.locator(".ask .opt", { hasText: "Deny" }).focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(600); ok(JSON.stringify(w.posts) === "[[62,1]]", "Enter on Deny denies without asking", JSON.stringify(w.posts)); ok(await p.evaluate(() => document.activeElement.classList.contains("ask")), "the focus goes to the next card");
    await p.locator(".behind button", { hasText: "Business" }).click(); await p.waitForTimeout(500); ok((await title(p)).startsWith("Which price"), "a card behind comes to the front");
    await p.locator(".ask", { hasText: "Which price" }).getByRole("button", { name: "Dismiss" }).click(); await p.waitForTimeout(500); ok(JSON.stringify(w.posts.at(-1)) === '[64,"dismiss"]', "Dismiss closes a question");
    ok((await title(p)).startsWith("Sign in"), "then the next"); w.settle(63, (c) => { c.answeredAt = NOW; c.answer = "Done"; }); await p.waitForTimeout(500);
    ok(/SysAdmin got your answer: Done/.test(await p.locator(".br-decide .left").innerText()) && (await title(p)).startsWith("Set the night"), "decided elsewhere: it leaves and says what was decided");
    await p.locator(".ask .opt", { hasText: "Approve" }).click(); await yes(p); await p.waitForTimeout(500); ok(JSON.stringify(w.posts.at(-1)) === "[61,0]" && (await p.locator(".br-decide h2").innerText()) === "Nothing needs you", "the last one: nothing needs you"); ok(await p.evaluate(() => document.activeElement.tagName) === "H2", "with the focus on that");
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
  { const { p, w } = await open({}, PHONE);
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
  { const { p } = await open({}, PHONE); await p.locator('.node:visible[aria-label^="Architect"]').tap(); await p.locator(".in-body").waitFor(); await p.waitForTimeout(300); await shot(p, "bot-390"); ok(!(await overflow(p)), "390, a Bot open: no sideways scroll");
    await p.goBack(); await p.waitForTimeout(300); ok(await p.locator(".in-body").count() === 0 && await p.locator(".stage").isVisible(), "Back closes the Bot, the Bridge stays"); await p.goBack(); await p.waitForTimeout(400); ok(await p.locator(".app").getAttribute("data-view") === "list", "and again: the list"); }
};

GROUPS.keys = async () => {
  { // AC12: A held down on two approvals approves one
    const w = world(); w.cards = w.cards.filter((c) => c.answeredAt || c.expiredAt || c.id === 61); w.cards.push(C(71, "dev", "approval", "Use the second photo", "14:30"), C(72, "arch", "approval", "Use the third photo", "14:31"));
    const { p } = await open(w); await p.locator(".you:visible").click(); await p.waitForTimeout(600);
    await p.keyboard.down("a"); for (let i = 0; i < 25; i++) { await p.waitForTimeout(40); await p.keyboard.down("a"); } ok(!w.posts.length && await asked(p, "Set the night temperature to 18° until March"), "A held for a second only asks, once", JSON.stringify(w.posts));
    await p.evaluate(() => { for (let i = 0; i < 5; i++) document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true })); }); await p.waitForTimeout(200); ok(!w.posts.length, "even if the system doesn't mark the repeats"); await yes(p); await p.waitForTimeout(600); ok(w.posts.length === 1, "Approve in the confirm answers that card");
    await p.evaluate(() => { for (let i = 0; i < 5; i++) document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true })); }); await p.waitForTimeout(200); ok(!(await p.locator(".dlg-confirm").evaluate((d) => d.open)), "the next card waits for the key to come up");
    await p.keyboard.up("a"); await p.keyboard.press("a"); await yes(p); await p.waitForTimeout(600); ok(w.posts.length === 2, "released and pressed again: the next one", JSON.stringify(w.posts));
    await p.locator(".ask .opt", { hasText: "Approve" }).dblclick(); await p.waitForTimeout(300); ok(w.posts.length === 2 && await p.locator(".dlg-confirm").evaluate((d) => d.open), "a double click only asks", JSON.stringify(w.posts)); await yes(p); await p.waitForTimeout(500); ok(w.posts.length === 3 && await p.locator(".pile").count() === 0, "and the last one is gone", JSON.stringify(w.posts)); }
  { const { p, w } = await open(); const node = p.locator('.node:visible[aria-label^="Architect"]');
    await node.focus(); await p.keyboard.press("Enter"); await p.locator(".in-body").waitFor(); await p.waitForTimeout(150); ok(await p.evaluate(() => document.activeElement.textContent) === "Architect", "Enter opens the Bot, with the focus on its name"); await shot(p, "bot-1440");
    const t = await p.locator(".in-body").innerText(); ok(/Spec for CSV export/.test(t) && /Rename the export columns/.test(t) && /SuperBot/.test(t) && /Build CSV export/.test(t), "its jobs, who asked and what follows", t);
    await p.locator(".in-body").getByRole("button", { name: /^Stop/ }).first().click(); await p.waitForTimeout(200); ok(w.posts[0]?.[0] === "/api/tasks/412/cancel", "Stop stops that job", JSON.stringify(w.posts));
    await p.keyboard.press("Escape"); await p.waitForTimeout(200); ok(await p.locator(".in-body").count() === 0 && (await p.evaluate(() => document.activeElement.getAttribute("aria-label")))?.startsWith("Architect"), "Esc closes it and gives the focus back");
    const bar = p.locator(".ln-track[aria-label=SysAdmin] .ln-bar"); await bar.first().focus(); await p.keyboard.press("ArrowRight"); ok((await p.evaluate(() => document.activeElement.getAttribute("aria-label"))).startsWith("Task 409") && await p.locator('.ln-track[aria-label=SysAdmin] .ln-bar[tabindex="0"]').count() === 1, "arrows go along a lane, one tab stop each");
    await p.locator(".ask").focus(); await p.keyboard.press("Tab"); await p.locator('[aria-label="Show as list"]').click(); await p.locator(".team-card").first().waitFor(); await shot(p, "list-1440"); ok(await p.locator(".team-card").count() === 10, "the same as a list"); }
  { const { p } = await open(); await p.locator(".nav-item", { hasText: "Tasks" }).click(); await p.keyboard.press("Alt+1"); await p.locator(".stage").waitFor(); ok(true, "Alt+1 opens the Bridge");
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
      await p.keyboard.press("Control+k"); await p.keyboard.type("approve"); await p.keyboard.press("Enter"); await yes(p); await p.waitForTimeout(500); ok(JSON.stringify(w.posts) === "[[80,0]]", `${t}, palette, confirmed: sent once`, JSON.stringify(w.posts)); })(),
    (async () => { const w = only(t), { p } = await open(w, PHONE); await p.locator(".strip").tap(); await p.waitForTimeout(600); await (await finger(p))(.55); await none(p, w, t, `${t}, swipe`);
      const b = await p.locator(".ask .opt.primary").boundingBox(); for (let i = 0; i < 2; i++) await p.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); await p.waitForTimeout(400); ok(!w.posts.length, `${t}: a double tap sends nothing`, JSON.stringify(w.posts)); })(),
  ]));
  { const w = only(PAY), { p } = await open(w); await p.locator(".nav-item", { hasText: "Today" }).click(); await p.locator(".ask .opt.primary").click(); await p.waitForTimeout(300); ok(!w.posts.length && await asked(p, PAY), "Today asks too"); }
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
  { // an entry from before the Bridge
    const { p } = await open({}, PHONE); await p.evaluate(() => { history.replaceState({ ...history.state, view: "team" }, ""); history.pushState({ depth: 2 }, ""); history.back(); }); await p.waitForTimeout(400); ok(await p.locator(".stage").isVisible(), "a saved Team entry opens the Bridge"); }
};

const pick = process.argv.slice(2);
await Promise.all(Object.entries(GROUPS).filter(([k]) => !pick.length || pick.includes(k)).map(([k, f]) => f().catch((e) => ok(false, `${k}: ${e.message.split("\n").slice(0, 4).join(" ")} ${e.stack.match(/bridge\.mjs:\d+/)?.[0]}`))));
await br.close(); servers.forEach((s) => s.close()); console.log(fails ? `${fails} failed` : "all ok"); process.exit(fails ? 1 : 0);
