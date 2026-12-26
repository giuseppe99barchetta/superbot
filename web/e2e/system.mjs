// Settings > System with a stand-in for the API: every state, 390, 640, 768 and 1280 px, dark and light, one and two people, keyboard.
// Needs `npm run build`; PW = playwright path, DIST = dist folder, SHOTS = screenshot folder.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const json = (r, v, c = 200) => r.writeHead(c, { "content-type": "application/json" }).end(JSON.stringify(v));
const G = 2 ** 30, M = 1e6, STEP = 300_000, bot = { id: "b1", name: "Ada", color: "#4aa3ff", shape: "bean", harness: "claude", model: null, effort: null, primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] };
const uses = (mem, cpu = 0.05) => ({ mem: { now: mem, avg: mem * 0.8, peak: mem * 1.7 }, cpu: { now: cpu, avg: cpu / 2, peak: Math.min(1, cpu * 3) } });
const past = (at, hours, f) => Array.from({ length: hours * 12 - 1 }, (_, i) => { const t = at - at % STEP - (hours * 12 - 1 - i) * STEP; return [t, f(i / (hours * 12))]; }).filter((_, i) => hours < 24 || i < 90 || i > 110);
const LONG = "Coordinator of long night jobs"; // 30 characters
// One context per scenario: the page says which with its cookie.
const state = {};
function view(s, hours) {
  const at = Date.now(), total = 12.5e9, two = s.two;
  const names = s.bots === 12 ? [LONG, ...Array.from({ length: 11 }, (_, i) => `Bot ${i + 2}`)] : ["Developer", "Research"];
  const shift = s.turns++ % 2; // the numbers trade places at every read
  const bots = names.map((name, i) => ({ id: `b${i}`, name, busy: i !== 1, ...uses((900 - 60 * i + (shift && i < 2 ? (i ? 200 : -200) : 0)) * M), browser: i === 0 ? uses(400 * M) : null }));
  const me = { id: "", name: "Boss", me: true, live: true, tasks: 3, chats: 1, waiting: false, ...uses(3.1e9, 0.3), bots, line: past(at, hours, (x) => (2.4 + Math.sin(x * 9)) * 1e9), high: [3.1e9, at - 3e6] };
  const anna = { id: "8081", name: "Anna", me: false, live: true, tasks: 1, chats: 0, waiting: false, ...uses(1.2e9), bots: [{ id: "z", name: "Zoe", busy: true, ...uses(700 * M), browser: null }], line: past(at, hours, () => 1.1e9), high: [1.9e9, at - 5e6] };
  if (two === "hidden") Object.assign(anna, { bots: null, name: null });
  if (two === "off") Object.assign(anna, { live: false, tasks: null, mem: { ...anna.mem, now: null }, cpu: { ...anna.cpu, now: null } });
  const available = s.why === "memory" ? 0.9 * G : 7.1 * G, kept = two ? 0 : 0;
  const v = { at, hours, since: at - at % STEP - (hours === 24 ? 24 * 36e5 - STEP : 36e5 * 24 - STEP), mem: { available, total }, cpu: 0.39, disk: { free: 56e9, total: 100e9 }, folders: s.empty ? null : 18.5e9, warnings: s.warnings ?? [], pressure: { memory: 2, cpu: s.why === "cpu" ? 61 : 12 },
    limits: { margin: 1.5 * G, weight: 0.75 * G, low: G, memory: 10, cpu: 50, cpuBusy: 40, waitMinutes: 30 }, room: { places: s.why ? 0 : 4, why: s.why ?? null, turn: s.why === "turn" ? "8081" : null },
    sum: { free: available, committed: 1.4e9, margin: 1.5 * G, kept, keptFor: s.kept ? ["8081"] : [], left: available - 1.4e9 - 1.5 * G - (s.kept ? 0.75 * G : 0) }, waits: s.why === "memory" ? { memory: 2 } : {}, caps: { all: s.why === "cap" ? 4 : 0, bot: 0, harness: 0 },
    people: two ? [me, anna] : [me], other: uses(500 * M), unmatched: uses(150 * M), used: uses(5.4e9, 0.39), step: STEP, free: past(at, hours, (x) => (6 - 4 * x) * 1e9), low: [0.9e9, at - 36e5], suggestions: s.tips ? [
      { rule: "ram", days: 3, from: 10, to: 12 }, { rule: "memory", times: 2, low: 0.9e9, lowAt: at - 36e5 }, { rule: "cpu", percent: 46, at: at - 2 * 36e5 }, { rule: "waits", minutes: s.minutes ?? 42 }, { rule: "leftover", bot: names[1], mem: 6e8, minutes: 25 }, { rule: "heavy", bot: names[0], percent: 58 }] : [], explains: s.explain ? `waited ${s.minutes ?? 42}` : null };
  if (s.empty) { v.since = null; v.free = []; v.low = null; for (const p of [v.other, v.unmatched, v.used, ...v.people, ...v.people.flatMap((p) => p.bots ?? []), ...bots.map((b) => b.browser).filter(Boolean)]) for (const m of ["mem", "cpu"]) p[m] = { ...p[m], avg: null, peak: null }; for (const p of v.people) p.line = p.high = null; }
  return v;
}
const srv = http.createServer(async (q, r) => {
  const u = q.url.split("?")[0], s = state[/case=([\w-]+)/.exec(q.headers.cookie ?? "")?.[1]] ?? {};
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); return r.write(":\n\n"); }
  if (u === "/api/session") return json(r, { password: true, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "warn", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: ["backup_failed"], system: !s.other });
  if (u === "/api/tools") return json(r, { skills: [], mcp: [] });
  if (u === "/api/settings") return json(r, { settings: [], telegram: { on: false } });
  if (u === "/api/load/explain") { s.asked = (s.asked ?? 0) + 1; const text = s.explain === "none" ? null : s.minutes ? `They waited ${s.minutes} minutes.` : "Builds need <b>room</b>; run `rm`."; await new Promise((f) => setTimeout(f, s.slow ?? 300)); return json(r, { text }); }
  if (u === "/api/load") { s.reads++; if (s.hang) return; if (s.fail) return json(r, { error: s.fail === 404 ? "Page not found" : "It broke" }, s.fail); return json(r, view(s, +new URLSearchParams(q.url.split("?")[1]).get("hours"))); }
  if (u.endsWith("/away")) return json(r, null);
  if (u.startsWith("/api/")) return json(r, /messages|models|usage|routines|prompts|projects|tasks/.test(u) ? [] : {});
  fs.readFile(path.join(dist, u === "/" ? "index.html" : u), (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(u) || ".html"] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("FAIL", m); } else if (process.env.V) console.log("ok  ", m); };
const br = await chromium.launch();
async function open(name, s, width = 1280, scheme = "light", clock = false) {
  const tag = `${name}-${width}-${scheme}`; state[tag] = { reads: 0, turns: 0, ...s };
  const small = width < 600, ctx = await br.newContext({ viewport: { width, height: small ? 844 : 800 }, colorScheme: scheme, hasTouch: small, isMobile: small });
  await ctx.addCookies([{ name: "case", value: tag, url }]);
  const p = await ctx.newPage(); p.tag = tag; p.s = state[tag]; p.setDefaultTimeout(15000); p.on("pageerror", (e) => ok(false, `${tag}: ${e.stack?.slice(0, 600)}`));
  if (clock) await p.clock.install();
  await p.goto(url); await p.getByText("Ada").first().waitFor();
  await p.getByRole("button", { name: "Settings" }).first().click();
  return p;
}
// The dialog grows from 98% as it opens: until it stops, 44 px measure 43.1.
const still = (p) => p.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))));
const go = async (p) => { await p.locator("#set-go-system").click(); await p.locator(".sys").waitFor(); await still(p); };
const shot = async (p, n = p.tag) => { if (shots) { await p.locator(".set-body").evaluate((e) => { const d = e.closest("dialog"); d.style.cssText = "max-height:none;height:auto;position:absolute;overflow:visible"; for (let x = e; x !== d; x = x.parentElement) x.style.cssText = "height:auto;max-height:none;overflow:visible"; }); await p.screenshot({ path: path.join(shots, `system-${n}.png`), fullPage: true }); } };
const fits = async (p) => { const bad = await p.locator(".set-body").evaluate((e) => [e.scrollWidth > e.clientWidth + 1 ? `page ${e.scrollWidth}>${e.clientWidth}` : "", ...[...e.querySelectorAll(".sys *")].filter((c) => !c.closest("svg, .sr-only") && !c.matches(".sr-only, .bar")).filter((c) => c.getBoundingClientRect().right > e.getBoundingClientRect().right + 1 || (getComputedStyle(c).whiteSpace === "nowrap" && c.clientWidth && c.scrollWidth > c.clientWidth + 1)).map((c) => `${c.tagName} ${c.textContent.trim().slice(0, 30)}`)].filter(Boolean)); bad.push(...await p.locator(".sys :is(.stat-list b, tbody th, .tag)").evaluateAll((a) => a.flatMap((e) => { const n = [...e.childNodes].find((c) => c.nodeType === 3 && c.data.trim()); if (!n) return []; const r = document.createRange(); return [...n.data.matchAll(/\S+/g)].filter((w) => { r.setStart(n, w.index); r.setEnd(n, w.index + w[0].length); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1; }).map((w) => `broken word ${w[0]}`); }))); ok(!bad.length, `${p.tag}: cut or scrolling sideways: ${bad.slice(0, 5)}`); };
const text = (p) => p.locator(".sys").innerText();
const all = (list, f) => Promise.all(list.map((x) => f(...[x].flat()).catch((e) => ok(false, `${x}: ${e.stack.slice(0, 400)}`))));

// 1. Widths, themes, people.
await all([[390, "light"], [390, "dark"], [640, "light"], [768, "dark"], [1280, "light"], [1280, "dark"]], async (w, scheme) => {
  let p = await open("one", { tips: true, explain: "yes", bots: 12, warnings: ["backup_failed", "share_down"] }, w, scheme); await go(p); await p.locator("table").waitFor();
  const seen = await p.locator(".sys-now, .sys-meters .meter:first-child").evaluateAll((a) => a.every((e) => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; }));
  ok(seen, `${p.tag}: the answer and the memory show without scrolling`);
  const t = await text(p);
  ok(/Room for 4 more tasks/.test(t) && /The last backup failed\./.test(t) && /Consider 10 to 12 GB/.test(t) && /Task folders\s+18\.5 GB/.test(t) && !/^You\b/m.test(t) && !/GiB/.test(t), `${p.tag}: one person`);
  const y = await p.locator(".sys h4").evaluateAll((a) => a.map((e) => e.firstChild.textContent.trim()));
  ok(y.join() === "Room for 4 more tasks,Suggestions,How work is managed,Disk space,What uses the most,Memory over time", `${p.tag}: order ${y}`);
  const small = w < 800 ? await p.locator(w === 390 ? ".sys button, .sys summary" : ".sys .link, .sys summary").evaluateAll((a) => a.filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.textContent)) : [];
  ok(!small.length, `${p.tag}: targets of 44 px, not ${small}`);
  await p.getByRole("button", { name: "Show all 12 Bots" }).click();
  ok(await p.locator("tbody tr").count() === 12 + 1 + 1 + 3, `${p.tag}: all Bots`);
  await fits(p); await shot(p); await p.context().close();

  p = await open("two", { two: true, kept: true }, w, scheme); await go(p); await p.locator("table").waitFor();
  ok(/Place kept for Anna/.test(await text(p)) && /You 3 tasks, 1 chat · Anna 1 task/.test(await text(p)), `${p.tag}: two people`);
  const n = (await p.locator(".stat-list").first().locator("li > span").allInnerTexts()).map((x) => parseFloat(x.replace(/−\s*/, "-")));
  ok(Math.abs(n[0] + n[1] + n[2] + n[3] - n[4]) <= 0.21, `${p.tag}: the sum ${n}`);
  ok(await p.locator(".sys-line svg").evaluateAll((a) => a.length === 3 && a.every((e) => Math.abs(e.getBoundingClientRect().height - 40) < 1 && e.getBoundingClientRect().width > 150)) && await p.locator(".sys-line").first().locator("polyline").count() === 2, `${p.tag}: lines, with the gap`);
  await fits(p); await shot(p); await p.context().close();
});

// Low memory and disk where the page is narrower than the window, and wide: the reason starts its own line, without a dot.
await all([640, 768, 1280], async (w) => {
  const p = await open("low", { why: "memory", warnings: ["disk_low"], bots: 12 }, w); await go(p); await p.locator("table").waitFor();
  const t = await text(p);
  ok(/− \d\.\d GB, a task needs about 0\.8 GB/.test(t) && !/each/.test(t), `${p.tag}: what is missing isn't shared out`);
  const dots = await p.locator(".sys-meters .meter-sub").evaluateAll((a) => a.flatMap((e) => { const [x, y] = e.querySelectorAll(":scope > span"); return y && y.getBoundingClientRect().top > x.getBoundingClientRect().top + 4 && getComputedStyle(y, "::before").content !== "none" ? [e.textContent] : []; }));
  ok(!dots.length, `${p.tag}: a line starts with a dot: ${dots}`);
  await fits(p); await shot(p); await p.context().close();
});

// 2. States, on both widths.
await all([390, 1280], async (w) => {
  const is = async (name, s, re, more, after) => { const p = await open(name, s, w, w === 390 ? "dark" : "light"); await go(p); await p.locator(".sys").getByText(re).first().waitFor().catch(() => ok(false, `${p.tag}: ${re}`)); await more?.(p); await fits(p); await shot(p); await after?.(p); await p.context().close(); };
  await all([
    [["loading", { hang: true }, /^Loading/]], [["gone", { fail: 404 }, /isn't available on this server/]],
    [["error", { fail: 500 }, /Couldn't load: It broke/, null, async (p) => { p.s.fail = 0; await p.getByRole("button", { name: "Try again" }).click(); await p.locator("table").waitFor(); }]],
    [["empty", { empty: true }, /No history yet\. The first point/, async (p) => ok(/uses the most: \d\.\d GB now/.test(await text(p)) && /Left for new tasks/.test(await text(p)), `${p.tag}: the rest is there`)]],
  ], (a) => is(...a));
  await all([
    [["memory", { why: "memory" }, /No room for more tasks right now/, async (p) => ok(/Very low/.test(await text(p)) && await p.locator('.meter[data-lvl="full"]').count() === 1 && /Waiting for free memory/.test(await text(p)) && /Nothing to change\.\n/.test(await text(p)) && !/\bfine\b/i.test(await text(p)), `${p.tag}: red with a word, and no word on how the day was`)]],
    [["cpu", { why: "cpu" }, /The CPU is busy\./]], [["turn", { why: "turn", two: true }, /The next place goes to Anna/]],
    [["hidden", { two: "hidden" }, /Details not available/, async (p) => ok(/SuperBot on port 8081/.test(await text(p)), `${p.tag}: a name for it`)]], [["off", { two: "off" }, /Not running/]],
    [["cap", { why: "cap" }, /Your cap of 4 tasks is reached/, async (p) => { await p.getByRole("button", { name: "Change it in Limits" }).click(); ok(await p.locator("#set-limits").isVisible(), `${p.tag}: goes to Limits`); await p.evaluate(() => 0); if (w === 390) await p.locator("#set-back").click(); await p.locator("#set-go-system").click(); }]],
  ], (a) => is(...a));
});

// 3. Behaviour: rounds, order, keyboard, filters, hidden page, explanation, who may see it.
await all(["rounds", "keys", "words", "words-none", "words-new", "other"], async (what) => {
  if (what === "rounds") {
    const p = await open(what, { two: true }, 1280, "light", true); await go(p); await p.locator("table").waitFor();
    const names = () => p.locator('tbody th[scope="row"]').evaluateAll((a) => a.map((e) => e.textContent)), first = await names(), cell = p.locator("tbody tr:nth-child(2) td").first(), n = await cell.innerText();
    const live = await p.locator(".sys > [aria-live]").innerText();
    await p.clock.runFor(10_500); for (let i = 0; i < 50 && await cell.innerText() === n; i++) await new Promise((f) => setTimeout(f, 50));
    ok((await names()).join() === first.join() && p.s.reads === 2, `${p.tag}: new numbers, same places`);
    ok(live === "" && (await p.locator(".sys > [aria-live]").innerText()) === "", `${p.tag}: nothing said`);
    p.s.why = "memory"; await p.clock.runFor(10_500); await p.getByText("No room for more").first().waitFor();
    ok(/No room/.test(await p.locator(".sys > [aria-live]").innerText()), `${p.tag}: the new reason is said`);
    p.s.fail = 500; await p.clock.runFor(10_500); await p.getByText(/Not updated since .* Trying again/).waitFor(); ok(await p.locator("table").isVisible(), `${p.tag}: the last numbers stay`);
    await shot(p, "stale-1280");
    const reads = p.s.reads; await p.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); }); await p.clock.runFor(30_500); ok(p.s.reads === reads, `${p.tag}: not read while hidden`);
    await p.evaluate(() => { delete document.visibilityState; }); await p.locator("#set-go-tools").click(); await p.clock.runFor(30_500); ok(p.s.reads === reads, `${p.tag}: nor on another page`);
    await p.context().close();
  } else if (what === "keys") {
    const p = await open(what, { tips: true, explain: "yes", bots: 12 }); await p.locator("#set-go-system").focus(); await p.keyboard.press("Enter"); await p.locator("table").waitFor();
    const reached = [];
    for (let i = 0; i < 40; i++) { await p.keyboard.press("Tab"); const f = await p.evaluate(() => { const e = document.activeElement, c = getComputedStyle(e); return e.closest(".sys") && [e.textContent.trim(), c.outlineStyle !== "none" && parseFloat(c.outlineWidth) >= 1]; }); if (f) { reached.push(f[0]); ok(f[1], `${p.tag}: focus shows on ${f[0]}`); if (f[0] === "Memory") { await p.keyboard.press("ArrowRight"); await p.getByText("100% is all cores").waitFor(); } if (f[0] === "24 hours") { await p.keyboard.press("ArrowLeft"); await p.getByText(/over the last 6 hours/).first().waitFor({ state: "attached" }); } } else if (reached.length) break; }
    ok(["Explain these", "Change in Limits", "Memory", "24 hours", "Show all 12 Bots"].every((x) => reached.includes(x)), `${p.tag}: reached ${reached}`);
    const green = await p.locator(".sys *").evaluateAll((a) => { const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true }), bad = new Set(); for (const e of a) for (const k of ["color", "backgroundColor", "stroke"]) { c.clearRect(0, 0, 1, 1); c.fillStyle = getComputedStyle(e)[k]; c.fillRect(0, 0, 1, 1); const [r, g, b, o] = c.getImageData(0, 0, 1, 1).data; if (o && g > r + 25 && g > b + 25) bad.add(k + e.className); } return [...bad]; });
    ok(!green.length, `${p.tag}: no green ${green}`);
    await p.evaluate(() => { document.documentElement.style.fontSize = "200%"; }); await fits(p); await shot(p, "text-200"); await p.context().close();
  } else if (what === "words-new") {
    // The same rule with another number: never the old words, not even from an answer that comes late.
    const p = await open(what, { tips: true, explain: "yes", minutes: 30 }, 1280, "light", true), why = p.locator(".sys-why"); await go(p); await p.getByText("Explain these").click(); await why.getByText("waited 30 minutes").waitFor();
    p.s.minutes = 45; await p.clock.runFor(10_500); await why.getByText("waited 45 minutes").waitFor(); ok(p.s.asked === 2, `${p.tag}: asked ${p.s.asked}`);
    await p.clock.runFor(10_500); await p.waitForTimeout(400); ok(p.s.asked === 2, `${p.tag}: not again for the same numbers`);
    p.s.minutes = 50; p.s.slow = 1500; await p.clock.runFor(10_500); await why.getByText("Writing an explanation…").waitFor(); for (let i = 0; i < 40 && p.s.asked < 3; i++) await p.waitForTimeout(25);
    p.s.minutes = 55; p.s.slow = 0; await p.clock.runFor(10_500); await why.getByText("waited 55 minutes").waitFor(); await new Promise((f) => setTimeout(f, 1700));
    ok(p.s.asked === 4 && /waited 55 minutes/.test(await why.innerText()), `${p.tag}: the late answer is dropped`); await p.context().close();
  } else if (what === "other") {
    const p = await open(what, { other: true }); await p.waitForTimeout(400);
    ok(await p.locator("#set-go-system").count() === 0 && await p.getByText("Open System").count() === 0, `${p.tag}: no way in`); await p.context().close();
  } else {
    const none = what === "words-none", p = await open(what, { tips: true, explain: none ? "none" : "yes" }); await go(p); await p.getByText("Explain these").waitFor();
    ok(!p.s.asked, `${p.tag}: not asked before`); await p.getByText("Explain these").click(); await p.getByText("Writing an explanation…").waitFor();
    if (none) { const no = p.getByText("Explanation not available."); await no.waitFor(); for (let i = 0; i < 2; i++) await p.getByText("Explain these").click(); await p.waitForTimeout(1500); await no.waitFor(); ok(p.s.asked === 2, `${p.tag}: once per opening, not ${p.s.asked}`); }
    else { await p.getByText("Builds need <b>room</b>; run `rm`.").waitFor(); ok(await p.getByText("may be inaccurate").isVisible() && await p.locator(".sys-why b, .sys-why a, .sys-why button").count() === 0, `${p.tag}: only text, with its label`); }
    await shot(p, what); await p.context().close();
    if (!none) { const d = await open("dot", {}); await d.keyboard.press("Escape"); await d.locator(".hp-btn").click(); await d.getByRole("button", { name: "Open System" }).click(); await d.locator(".sys table").waitFor(); await d.locator(".hp-pop").waitFor({ state: "hidden" }); ok(true, "the dot opens it"); await d.context().close(); }
  }
});
await br.close(); srv.close(); srv.closeAllConnections?.();
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
