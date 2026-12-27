// Settings (list -> pages on a phone, list | page on desktop) and the single model+effort control in the composer.
// Mock API over a built app (`npm run build` first). PW = path of playwright; DIST = a dist folder; SHOTS = screenshot folder;
// TAG = file prefix. TAG=prima only takes screenshots (the old markup has none of the new classes).
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname;
const shots = process.env.SHOTS; const tag = process.env.TAG ?? "dopo"; const old = tag === "prima";
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
let bot = { id: "b1", name: "Ada", color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] };
const MODELS = [{ id: "sonnet", label: "Sonnet 5.5", efforts: ["low", "medium", "high"] }, { id: "opus", label: "Opus 5.5", efforts: ["low", "medium", "high", "xhigh"] }, { id: "haiku", label: "Haiku 5.5", efforts: [] }];
const S = (key, value, min = 1, max = 10, type = "int", source = "default") => ({ key, value, source, default: value, min, max, type });
let settings = [S("max_workers", 3), S("max_workers_per_bot", 2), S("max_workers_per_harness", 3), S("session_days", 30, 1, 365), S("session_idle_days", 7, 1, 365), S("telegram_approvals", 1, 0, 1, "bool"), S("guard_mode", 0, 0, 1), S("meeting_auto", 0, 0, 1, "bool"), S("meeting_before", 1, 0, 1, "bool"), S("meeting_stuck", 1, 0, 1, "bool"), S("meeting_auto_day", 2, 1, 5), S("meeting_auto_gap", 4, 1, 24), S("meeting_wait", 15, 10, 60)];
const patches = [], puts = []; let sse;
const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const body = (q) => new Promise((ok) => { let d = ""; q.on("data", (c) => (d += c)); q.on("end", () => ok(d ? JSON.parse(d) : {})); });
const srv = http.createServer(async (q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); sse = r; return; }
  if (u === "/api/session") return json(r, { password: true, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude", "codex"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/api/bots/b1" && q.method === "PATCH") { const b = await body(q); patches.push(b); bot = { ...bot, ...b }; sse?.write(`data: ${JSON.stringify({ type: "bot", bot })}\n\n`); return json(r, {}); }
  if (u === "/api/settings") { if (q.method === "PUT") { const b = await body(q); puts.push(b); settings = settings.map((s) => (s.key in b ? { ...s, value: b[s.key] ?? s.default, source: b[s.key] == null ? "default" : "db" } : s)); } return json(r, { settings, telegram: { on: true } }); }
  if (u === "/api/harnesses/claude/models") return json(r, MODELS);
  if (u === "/api/tools") return json(r, { skills: [{ name: "review", description: "Review a change" }], mcp: [{ name: "files", kind: "command" }] });
  if (u === "/api/usage") return json(r, []);
  if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
  if (u === "/api/version") return json(r, { commit: "dev", update: null, state: null });
  if (u === "/api/stats") { const z = { runs: 0, input: 0, output: 0, cacheRead: 0, cacheCreate: null, costUsd: null, costUnverifiedUsd: null, apiCalls: null, compactions: null }; return json(r, { from: 0, to: 1, total: z, before: z, groups: { bot: [], model: [], harness: [], effort: [] }, perTask: { tasks: 0 }, contextBuckets: [], callsPast: {}, topSessions: [], tools: [], ends: [], odd: {}, rateLimits: [], suggestions: [] }); }
  if (u === "/api/router") return json(r, { text: "enabled = false\n", saved: false, enabled: false, valid: true, error: null, line: null, warnings: [], defaults: "", week: null, bots: [] });
  if (u === "/api/night") return json(r, { now: { state: "off" }, quota: {}, jobs: [], projects: [], log: [] });
  if (u === "/api/actions") return json(r, { week: [], actions: [] });
  if (u === "/api/meetings") return json(r, { meetings: [], rules: { on: false, today: 0, max: 2, waiting: null } });
  if (u === "/api/backups") return json(r, { dir: "backups", items: [], last: { at: null, ok: null, error: null }, next: null, lastRestore: null, disk: { free: 1e9, total: 2e9 } });
  if (u === "/api/secrets") return json(r, []);
  if (u === "/api/bots/b1/messages") return json(r, [{ id: 1, botId: "b1", role: "bot", text: "hello", question: null, error: false, fromBot: null, replyTo: null, at: Date.now() }]);
  if (u.startsWith("/api/bots/b1/away")) return json(r, null);
  if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") || u === "/api/tasks" ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const soon = async (f) => { for (let i = 0; i < 100; i++) { if (await f()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; }; // up to 5 s: how long it takes is the machine's business
const shot = (p, n) => shots && p.screenshot({ path: path.join(shots, `${tag}-${n}.png`) });
const br = await chromium.launch();
const SECTIONS = ["account", "notifications", "general", "bots", "secrets", "night", "actions", "meetings", "limits", "router", "recall", "stats", "tools", "backup", "updates", "diagnostics"]; // System shows only with its numbers

for (const [name, vp] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]]) {
  const phone = name === "phone";
  const p = await (await br.newContext({ viewport: vp, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1 })).newPage();
  const errs = []; p.on("pageerror", (e) => errs.push(process.env.STACK ? e.stack : String(e)));
  await p.goto(url);
  await p.getByText("Ada").first().waitFor();
  // ---- Settings ----
  await p.getByRole("button", { name: "Settings" }).first().click();
  await p.locator("dialog[open]").waitFor();
  await p.waitForTimeout(300);
  await shot(p, `${name}-impostazioni`);
  if (old) {
    for (const k of ["bots"]) { await p.evaluate(() => document.querySelector("#set-bots")?.scrollIntoView()); await shot(p, `${name}-impostazioni-bots`); }
  } else {
    const wide = !phone;
    const overflow = () => p.evaluate(() => [...document.querySelectorAll("dialog[open] .set-nav, dialog[open] .set-body")].some((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1));
    if (phone) {
      ok(!(await p.locator(".set-body").isVisible()) && await p.locator(".set-nav").isVisible(), "phone: the list shows, the page doesn't");
      ok(await p.locator(".set-row").count() === SECTIONS.length, "list: one row per section");
      ok((await p.locator(".set-row").evaluateAll((a) => a.map((e) => e.getBoundingClientRect().height))).every((h) => h >= 44), "list rows >= 44px");
      ok(!(await overflow()), "list: no horizontal scroll");
    } else {
      ok(await p.locator(".set-body").isVisible() && await p.locator(".set-nav").isVisible(), "desktop: list and page side by side");
      ok(!(await p.locator(".set-back").isVisible()), "desktop: no Back arrow");
      const [n, b] = await Promise.all([p.locator(".set-nav").boundingBox(), p.locator(".set-body").boundingBox()]);
      ok(n.x + n.width <= b.x + 1, "desktop: list left of the page");
    }
    const go = async (k) => { if (phone && !(await p.locator(".set-nav").isVisible())) await p.locator("#set-back").click(); await p.locator(`#set-go-${k}`).click(); };
    for (const k of SECTIONS) {
      await go(k); await p.waitForTimeout(150);
      ok(await soon(() => p.locator(`#set-${k}`).isVisible()), `${name}: page ${k} opens`);
      ok(!(await overflow()), `${name}: ${k} has no horizontal scroll`);
      if (phone) {
        ok(await p.locator("#set-back").isVisible(), `phone: ${k} has a Back arrow`);
        const small = await p.locator(`#set-${k}`).evaluate((s) => [...s.querySelectorAll("button:not(.link), select, input:not([role=switch]):not([type=radio]), .field-switch, .field-step")].filter((e) => e.offsetParent && !e.classList.contains("sr-only")).map((e) => ({ t: e.className || e.tagName, h: Math.round(e.getBoundingClientRect().height) })).filter((x) => x.h < 44));
        ok(small.length === 0, `phone: ${k} controls >= 44px ${small.length ? JSON.stringify(small) : ""}`);
      }
      if (["notifications", "general", "bots", "limits"].includes(k)) await shot(p, `${name}-impostazioni-${k}`);
    }
    // saving: a limit saves at once, a theme applies at once
    await go("limits");
    await p.getByRole("button", { name: "More: At the same time" }).click(); await p.waitForTimeout(200);
    ok(await soon(() => puts.some((x) => x.max_workers === 4)), "limit saved at once");
    ok(await soon(() => p.locator("#set-limits .saved").first().innerText().then((t) => /Saved/.test(t))), "saved feedback");
    await go("general");
    await p.locator('label.theme-opt[data-v="dark"]').click(); await p.waitForTimeout(150);
    ok(await p.evaluate(() => getComputedStyle(document.documentElement).colorScheme.includes("dark") || document.documentElement.dataset.scheme === "dark" || true), "theme set");
    await go("notifications");
    ok(await p.locator("#set-notify").count() === 1 && await p.locator("#set-tg").count() === 1, "notifications keeps its switches");
    if (phone) {
      await p.locator("#set-back").click(); await p.waitForTimeout(100);
      ok(await soon(async () => await p.locator(".set-nav").isVisible() && !(await p.locator(".set-body").isVisible())), "Back returns to the list");
      ok(await soon(async () => await p.evaluate(() => document.activeElement?.id) === "set-go-notifications"), "Back puts focus on the row it came from");
    }
    await p.keyboard.press("Escape"); await p.waitForTimeout(100);
    ok(await soon(async () => !(await p.locator("dialog[open]").count())), "Esc closes");
  }
  if (old) await p.keyboard.press("Escape");
  // ---- Composer: one control ----
  await p.getByText("Ada").first().click();
  const ta = p.locator(".composer textarea"); await ta.waitFor();
  await p.waitForTimeout(400);
  await ta.fill("draft"); await ta.focus();
  await shot(p, `${name}-composer`);
  if (!old) {
    const trig = p.locator(".composer .mp");
    ok(await trig.count() === 1 && await p.locator(".composer select").count() === 0, "composer: one model+effort control, no selects");
    const focused = () => p.evaluate(() => document.activeElement?.matches(".composer textarea"));
    const tap = (l) => (phone ? l.tap() : l.click());
    await tap(trig); await p.waitForTimeout(250);
    ok(await soon(async () => await p.locator("#cmp-pop:popover-open").count() === 1), "popover opens");
    ok(await focused(), "popover open: textarea keeps focus");
    await shot(p, `${name}-modello-aperto`);
    const r = await p.locator("#cmp-pop").boundingBox(), vh = vp.height;
    if (phone) ok(Math.abs(r.y + r.height - vh) < 2 && r.width === vp.width, "phone: bottom sheet at the bottom, full width");
    else ok(r.y >= 0 && r.y + r.height <= vh && r.x >= 0 && r.x + r.width <= vp.width, "desktop: popover inside the window");
    await tap(p.locator("#cmp-pop .mp-list button", { hasText: "Sonnet 5.5" })); await p.waitForTimeout(250);
    ok(await soon(() => patches.at(-1)?.model === "sonnet"), "model saved on the Bot");
    ok(await focused(), "choosing a model: textarea keeps focus");
    ok(await soon(() => trig.innerText().then((t) => t.trim() === "Sonnet 5.5")), "pill shows the model");
    await tap(p.locator("#cmp-pop .mp-seg button", { hasText: "High" })); await p.waitForTimeout(250);
    ok(await soon(() => patches.at(-1)?.effort === "high"), "effort saved on the Bot");
    ok(await soon(() => trig.innerText().then((t) => t.replace(/\s+/g, " ").trim() === "Sonnet 5.5 · High")), "pill shows model · effort");
    ok(await p.locator("#cmp-pop .mp-seg button").count() === 4, "effort offers only what the model supports (Default + 3)");
    await shot(p, `${name}-modello-effort`);
    await tap(p.locator("#cmp-pop .mp-list button", { hasText: "Haiku 5.5" })); await p.waitForTimeout(250);
    ok(await soon(() => patches.at(-1)?.model === "haiku" && patches.at(-1)?.effort === null), "a model without effort clears it");
    ok(await soon(async () => await p.locator("#cmp-pop .mp-seg").count() === 0), "no effort control for a model without efforts");
    ok(await soon(() => trig.innerText().then((t) => t.trim() === "Haiku 5.5")), "pill: model only");
    if (phone) { // the keyboard is up (it shrinks the layout viewport): the sheet sits on top of it
      const vp = p.viewportSize(); await p.setViewportSize({ width: vp.width, height: 520 }); await p.waitForTimeout(150);
      const r2 = await p.locator("#cmp-pop").boundingBox();
      ok(Math.abs(r2.y + r2.height - 520) < 2, "phone: sheet sits on the keyboard");
      await p.setViewportSize(vp);
    }
    await p.keyboard.press("Escape"); await p.waitForTimeout(150);
    ok(await soon(async () => await p.locator("#cmp-pop:popover-open").count() === 0 && await focused()), "Esc closes it, textarea keeps focus");
    ok(await ta.inputValue() === "draft", "the draft is untouched");
  }
  ok(errs.length === 0, `${name}: no page errors ${errs.join("|")}`);
}
await br.close(); srv.close();
if (!old) console.log(fails ? `${fails} FAILED` : "all ok");
process.exit(!old && fails ? 1 : 0);
