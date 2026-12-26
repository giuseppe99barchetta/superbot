// Settings → Model router against a fake of GET/PUT /api/router: switch, editor, error with its line, warnings, default, decisions, Stats card, task badge. Phone and desktop, light and dark.
// PW = path of playwright; DIST = a dist folder (default ../dist, `npm run build` first); SHOTS = screenshot folder (optional).
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import os from "node:os";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname;
const shots = process.env.SHOTS;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = { id: "b1", name: "Ada", color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] };
const T = Date.now();
const DEF = "# Model router: default, off\nenabled = false\nbots = [\"Ada\"]\nstart = \"mid\"\n\n[levels.claude]\nlow = { model = \"haiku\" }\nmid = { model = \"sonnet\" }\nhigh = { model = \"opus\" }\n";
let refuse = false, saved = null, puts = [], warnings = [];
const route = (o) => ({ level: "mid", model: "sonnet", effort: null, source: "kind", cap: null, step: 0, ...o });
const tasks = [
  { id: 12, bot: "b1", botName: "Ada", asker: "user", origin: null, status: "done", text: "Fix the login bug", title: "Fix the login bug", kind: "bugfix", model: "sonnet", route: route({}), attempts: 1, nested: false, createdAt: T - 36e5, startedAt: T - 36e5, finishedAt: T - 30e5, phase: null, updatedAt: T, priority: 0 },
  { id: 13, bot: "b1", botName: "Ada", asker: "user", origin: null, status: "done", text: "Audit the auth code", title: "Audit the auth code", kind: "security", model: "opus", route: route({ model: "opus", level: "high", step: 1, source: "escalate", cap: "week 0.86" }), attempts: 1, nested: false, createdAt: T - 20e5, startedAt: T - 20e5, finishedAt: T - 10e5, phase: null, updatedAt: T, priority: 0 },
  { id: 14, bot: "b1", botName: "Ada", asker: "user", origin: null, status: "done", text: "Rename a file", title: "Rename a file", kind: null, model: "haiku", route: route({ source: "manual", model: "haiku" }), attempts: 1, nested: false, createdAt: T - 9e5, startedAt: T - 9e5, finishedAt: T - 8e5, phase: null, updatedAt: T, priority: 0 },
];
const view = () => {
  const text = saved ?? DEF, enabled = /^enabled\s*=\s*true/m.test(text);
  return { text, saved: saved !== null, enabled, valid: true, error: null, line: null, warnings, defaults: DEF, week: { utilization: 0.86, resetsAt: T + 3 * 864e5 },
    bots: [{ id: "b1", name: "Ada", harness: "claude", routed: enabled, levels: { low: { model: "haiku", effort: null }, mid: { model: "sonnet", effort: null }, high: { model: "opus", effort: "high" } } }] };
};
const grp = (key, tasks, upPct = 0) => ({ key, tasks, costUsd: tasks * 0.4, tokens: tasks * 1000, upPct });
const sums = { runs: 3, input: 3000, output: 900, cacheRead: 0, cacheCreate: 0, costUsd: 1.2, costUnverifiedUsd: 0, apiCalls: 9, compactions: 0 };
const stats = { from: T - 7 * 864e5, to: T, total: sums, before: sums, groups: { bot: [], model: [], harness: [], effort: [], project: [] }, perTask: { tasks: 3, apiCalls: {}, toolCalls: {}, costUsd: {}, tokens: {}, peakContext: {}, top: [] },
  contextBuckets: [], callsPast: { total: 0, over100k: 0, over150k: 0, over200k: 0, over250k: 0 }, topSessions: [], tools: [], toolResultBytes: 0, ends: [{ end: "done", runs: 3 }], odd: { zeroTokenRuns: 0, partialRuns: 0, retriedRuns: 0, unknownCostRuns: 0, noUsageRuns: 0 }, rateLimits: [], suggestions: [],
  router: { tasks: 3, byLevel: [grp("mid", 1), grp("high", 1, 100)], bySource: [], tokensByModel: [], chains: 2, chainsUp: 1, chainsUpPct: 50, estSavedUsd: 2.5, estWastedUsd: 0.4, estNetUsd: 2.1, unpricedTasks: 1 } };
// Router v2: what the server sends with a v2 policy.
let v2 = false, version = 2, decided = false, allowed = false, stuck = false;
const win = (used, min, stale = false) => ({ used, seenAt: Date.now() - min * 60_000, stale, rejected: false });
const price = (model, o = {}) => ({ model, input: 4, output: 20, cacheRead: 0.2, cacheWrite: 8, verified: true, source: "https://platform.claude.com/docs/en/about-claude/pricing (2026-12-20)", override: false, ...o });
const view2 = () => {
  const text = saved ?? (version === 2 ? "version = 2\nenabled = true\nshadow_mode = true\n" : DEF), enabled = !/^enabled\s*=\s*false/m.test(text);
  return { ...view(), text, enabled, version, shadow: version === 2 && !/^shadow_mode = false/m.test(text),
    quota: { claude: { five_hour: win(0.51, 3), seven_day: win(0.83, 500, true) }, codex: { five_hour: null, seven_day: null } },
    prices: [price("claude-opus-5-5"), price("gpt-6.3-astra", { cacheWrite: 0, source: "https://platform.openai.com/docs/pricing (2026-12-20)" }), price("claude-sonnet-5-5", { verified: false, source: "manual", override: true })],
    proposals: decided ? [] : [
      { id: 5, createdAt: T, state: "ready", target: "kind.docs", from: "mid", to: "low", reason: "kind docs: 12 of 12 succeeded one level down", stats: { trial: { tasks: 9, changed: 2 } } },
      { id: 6, createdAt: T, state: "trial", target: "caps.groups.dev.day_usd", from: "120", to: "140", reason: "group dev: daily cost p90 $139.00 over 20 days", stats: {} }],
    history: [{ id: 3, source: "tuning", note: "proposal #4", createdAt: T - 36e5 }, { id: 2, source: "user", note: null, createdAt: T - 864e5 }] };
};
const tasks2 = [
  { ...tasks[2], model: "haiku", route: route({ source: "manual", level: null, model: "haiku", harness: "claude", cap: null, reason: "kind docs → mid", caps: [], signals: { codes: [], triggers: [] },
    shadow: { level: "mid", model: "sonnet", effort: "medium", source: "kind", reason: "kind docs → mid" } }) },
  { ...tasks[1], id: 15, title: "Third attempt", text: "Third attempt", createdAt: T - 5e5, route: route({ model: "opus", effort: "medium", level: "high", step: 2, source: "escalate:repeated_test_failure", harness: "claude", cap: "max steps", reason: "chain at high; repeated_test_failure: no escalation (max steps)",
    caps: [{ cap: "unknown claude week", ageMin: 500 }], signals: { codes: ["tests_failed", "tests_failed"], triggers: ["repeated_test_failure"] } }) },
  { ...tasks[0], kind: "docs", model: null, route: route({ source: "shadow", level: null, model: "", harness: "claude", reason: null, caps: null, signals: null,
    shadow: { level: "mid", model: "sonnet", effort: "medium", source: "kind", reason: "kind docs → mid" } }) },
  { ...tasks[1], route: route({ model: "gpt-6.3-astra", effort: "high", level: "high", step: 1, source: "fallback_switch", harness: "codex", switchedFrom: "claude", ctxMode: "handoff",
    cap: "claude 5h 0.83", reason: "kind security → high; claude waits → codex", caps: [{ cap: "claude 5h 0.83", ageMin: 4 }], signals: { codes: ["review_rejected"], triggers: [] }, budget: { chainUsd: 3.2, soft: 5, hard: 15, state: "ok" } }) },
];
const stats2 = { ...stats, router: { ...stats.router, pricesVerified: false, byKind: [{ key: "security", chains: 4, successPct: 75, escalated: 1, rejected: 1, avgCostUsd: 2.4 }],
  shadow: { tasks: 8, changed: 3, agreePct: 62.5, estNowUsd: 9.4, estShadowUsd: 6.1, unpricedTasks: 0, byKind: [{ key: "docs", tasks: 5, changed: 3, dearer: 0, cheaper: 3 }] } } };
const json = (r, v, c = 200) => r.writeHead(c, { "content-type": "application/json" }).end(JSON.stringify(v));
const body = (q) => new Promise((ok) => { const c = []; q.on("data", (x) => c.push(x)); q.on("end", () => { try { ok(JSON.parse(Buffer.concat(c).toString() || "{}")); } catch { ok({}); } }); });
const S = (key, value, min, max, type = "int") => ({ key, value, source: "default", default: value, min, max, type });
const srv = http.createServer(async (q, r) => {
  const u = q.url.split("?")[0], m = q.method;
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: true, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/api/settings") return json(r, { settings: [S("max_workers", 3, 1, 10)], telegram: { on: false } });
  if (v2 && u === "/api/router/convert") { puts.push("convert"); return json(r, { text: "version = 2\nshadow_mode = true\n", warnings: ["escalate_after_rounds is gone"] }); }
  if (v2 && u.startsWith("/api/router/history/")) { puts.push(u); return stuck ? json(r, { error: "Version #2 can't be used now" }, 409) : json(r, view2()); }
  if (v2 && u.startsWith("/api/router/proposals/")) { const b = await body(q); puts.push(`${u} ${b.action}`); if (stuck) return json(r, { error: "Can't apply it to the policy as it is now (kind.docs is locked): it was set aside." }, 409); decided = true; return json(r, { message: `Proposal #5 ${b.action === "approve" ? "applied" : "rejected"}.` }); }
  if (v2 && u === "/api/tasks/13/budget") { const b = await body(q); puts.push(`budget ${b.extra_usd}`); allowed = true; return json(r, {}); }
  if (v2 && u === "/api/tasks/13") return json(r, { ...tasks2.find((t) => t.id === 13), result: "done", usage: null, chainOver: allowed ? null : { root: 13, chainUsd: 16.4, hardUsd: 15 } });
  const plain = v2 && tasks2.find((t) => t.id !== 13 && u === `/api/tasks/${t.id}`);
  if (plain) return json(r, { ...plain, result: "done", usage: null, chainOver: null });
  if (v2 && u === "/api/tasks") return json(r, tasks2);
  if (v2 && u === "/api/stats") return json(r, stats2);
  if (u === "/api/router" && m === "GET") return json(r, v2 ? view2() : view());
  if (u === "/api/router" && m === "PUT") {
    const b = await body(q); puts.push(b);
    if (refuse) return json(r, { error: "can't check codex's models now", line: null }, 400);
    if (b.text === null) saved = null;
    else if (/BAD/.test(b.text)) return json(r, { error: "unknown key `bad`", line: b.text.split("\n").findIndex((l) => /BAD/.test(l)) + 1 }, 400);
    else saved = b.text;
    return json(r, v2 ? view2() : view());
  }
  if (u === "/api/stats") return json(r, stats);
  if (u === "/api/tasks") return json(r, tasks);
  if (u === "/api/limits") return json(r, {});
  if (/\/messages$|\/away/.test(u)) return json(r, u.endsWith("messages") ? [] : null);
  if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
  if (u === "/api/version") return json(r, { commit: "dev", update: null, state: null });
  if (u === "/api/harnesses/claude/models") return json(r, []);
  if (u === "/api/usage") return json(r, []);
  if (u === "/api/day") return json(r, { runs: [], cards: [] });
  if (u.startsWith("/api/")) return json(r, /\/(notes|usage|threads)$/.test(u) ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const [name, vp] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]]) {
  const phone = name === "phone";
  for (const scheme of ["light", "dark"]) {
    const tag = `${name}/${scheme}`;
    const ctx = await br.newContext({ viewport: vp, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1, colorScheme: scheme });
    const p = await ctx.newPage();
    const errs = []; p.on("pageerror", (e) => errs.push(String(e.stack ?? e).slice(0, 400)));
    const shot = (n) => shots && p.screenshot({ path: path.join(shots, `${name}-${scheme}-${n}.png`) });
    saved = null; puts = []; warnings = [];
    await p.goto(url); await p.getByText("Ada").first().waitFor();
    await p.getByRole("button", { name: "Settings" }).first().click();
    await p.locator("dialog[open]").waitFor();
    if (phone && !(await p.locator(".set-nav").isVisible())) await p.locator("#set-back").click();
    await p.locator("#set-go-router").click();
    const sw = p.locator("#set-router input[role=switch]"), ta = p.locator("#set-router textarea");
    await ta.waitFor();
    ok(!(await sw.isChecked()) && /Off/.test(await p.locator(".rt-status").innerText()) && /built-in/.test(await p.locator(".rt-status").innerText()), `${tag}: off, built-in policy, status line`);
    ok(/Claude week 86%/.test(await p.locator(".rt-status").innerText()), `${tag}: Claude week shown`);
    ok(/not routed/.test(await p.locator(".rt-bots").innerText()) && /high opus\/high/.test(await p.locator(".rt-bots").innerText()), `${tag}: Bot state and levels`);
    ok((await ta.getAttribute("aria-label")) === null && (await p.locator("#set-router label[for]", { hasText: /^Policy$/ }).count()) === 1, `${tag}: editor has a label`);
    await shot("1-politica");
    // Switch: saves the whole text with enabled = true
    await sw.click(); await p.locator(".rt-bots", { hasText: /(?<!not )\brouted\b/ }).waitFor();
    ok(puts.length === 1 && /^enabled = true$/m.test(puts[0].text) && puts[0].text.includes("[levels.claude]") && await sw.isChecked(), `${tag}: switch saves enabled = true, rest untouched`);
    // A refused switch goes back to its saved state, with the message
    refuse = true; await sw.click(); await p.locator("#set-router [role=alert]").waitFor();
    ok(await sw.isChecked() === true && /can't check codex/.test(await p.locator("#set-router [role=alert]").innerText()), `${tag}: refused toggle snaps back, message shown`);
    refuse = false;
    await sw.click(); await p.locator(".rt-bots", { hasText: "not routed" }).waitFor(); await sw.click(); await p.locator(".rt-bots", { hasText: /(?<!not )\brouted\b/ }).waitFor(); puts = puts.slice(0, 1);
    // A refused policy: error with its line, focus on the editor, nothing saved
    const bad = (await ta.inputValue()).replace("start =", "BAD = 1\nstart =");
    await ta.fill(bad);
    ok(await sw.isDisabled(), `${tag}: switch disabled while there are unsaved edits`);
    await p.getByRole("button", { name: "Save policy" }).click();
    await p.locator("#set-router [role=alert]").waitFor();
    const err = await p.locator("#set-router [role=alert]").innerText();
    ok(/^Line 4: unknown key/.test(err) && (await ta.getAttribute("aria-invalid")) === "true" && /-err/.test(await ta.getAttribute("aria-describedby")), `${tag}: error with the line, aria-invalid + describedby (${err.slice(0, 30)})`);
    ok(await p.evaluate(() => document.activeElement?.tagName) === "TEXTAREA" && await ta.evaluate((t) => t.value.slice(0, t.selectionStart).split("\n").length) === 4, `${tag}: focus and caret on the line`);
    await shot("2-errore");
    ok(/BAD/.test((await p.evaluate(() => 1) && saved) ?? "") === false, `${tag}: refused text not saved`);
    // Fix it, with a warning from the server
    warnings = ["Bot \"Zed\" is not in this server"];
    await ta.fill(bad.replace("BAD = 1\n", "").replace('start = "mid"', 'start = "high"'));
    await p.getByRole("button", { name: "Save policy" }).click();
    await p.locator(".rt-warn").waitFor();
    ok(/Zed/.test(await p.locator(".rt-warn").innerText()) && !(await p.locator("#set-router [role=alert]").count()), `${tag}: warning shown, error gone after the fix`);
    // Revert
    await ta.fill("x"); await p.getByRole("button", { name: "Revert" }).click();
    ok((await ta.inputValue()).startsWith("# Model router"), `${tag}: Revert restores the saved text`);
    // Decisions and the estimate
    await p.locator(".rt-recent li").first().waitFor();
    const rec = await p.locator(".rt-recent").innerText();
    ok(/sonnet · bugfix/.test(rec) && /opus · escalated/.test(rec) && /manual/.test(rec) && /Limited by: Claude week at 86%/.test(rec), `${tag}: latest decisions with badges`);
    ok(/\$2\.10/.test(await p.locator("#set-router .fine", { hasText: "Estimated saving" }).innerText()) && /estimate/.test(await p.locator("#set-router .fine", { hasText: "Estimated saving" }).innerHTML()), `${tag}: saving labelled as estimate`);
    await p.locator("#set-router .rt-recent").scrollIntoViewIfNeeded(); await shot("3-decisioni");
    // Restore default asks first
    await p.getByRole("button", { name: "Restore default" }).click();
    await p.getByRole("button", { name: "Restore default" }).last().click();
    await p.locator(".bk-note", { hasText: "Back to the built-in" }).waitFor();
    ok(puts.at(-1).text === null && saved === null, `${tag}: Restore default sends null`);
    if (phone) {
      const small = await p.locator("#set-router button").evaluateAll((a) => a.filter((e) => e.offsetParent && !e.classList.contains("rt-link") && e.getBoundingClientRect().height < 43.5).length);
      ok(small === 0, `${tag}: buttons >= 44px`);
    }
    ok(!(await p.evaluate(() => [...document.querySelectorAll("dialog[open] .set-body")].some((e) => e.scrollWidth > e.clientWidth + 1))), `${tag}: no horizontal scroll`);
    // Stats card
    if (phone) await p.locator("#set-back").click();
    await p.locator("#set-go-stats").click();
    await p.locator("#set-stats h5", { hasText: "Model router" }).waitFor();
    const card = await p.locator("#set-stats").innerText();
    ok(/Chains that went up a level\s*1 of 2 \(50%\)/.test(card) && /\$2\.10\s*est\./.test(card) && /Estimate:/.test(card), `${tag}: Stats card with the estimate labelled`);
    await p.locator("#set-stats h5", { hasText: "Model router" }).scrollIntoViewIfNeeded(); await shot("4-stats");
    ok(errs.length === 0, `${tag}: no page errors ${errs.join("|")}`);
    await ctx.close();
  }
}
// Router v2: status, quotas, shadow report, proposals, history, prices, conversion, decision detail, budget.
v2 = true;
for (const [name, vp] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]]) {
  const phone = name === "phone";
  for (const scheme of ["light", "dark"]) {
    const tag = `v2 ${name}/${scheme}`;
    const ctx = await br.newContext({ viewport: vp, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1, colorScheme: scheme });
    const p = await ctx.newPage();
    const errs = []; p.on("pageerror", (e) => errs.push(String(e.stack ?? e).slice(0, 400)));
    const shot = (n) => shots && p.screenshot({ path: path.join(shots, `v2-${name}-${scheme}-${n}.png`) });
    const see = async (sel, n) => { await p.locator(sel).first().evaluate((e) => e.scrollIntoView({ block: "start" })); await shot(n); };
    saved = null; puts = []; warnings = []; decided = false; allowed = false; version = 2;
    const openRouter = async () => {
      await p.goto("about:blank"); await p.goto(url); await p.getByText("Ada").first().waitFor();
      await p.getByRole("button", { name: "Settings" }).first().click(); await p.locator("dialog[open]").waitFor();
      if (phone && !(await p.locator(".set-nav").isVisible())) await p.locator("#set-back").click();
      await p.locator("#set-go-router").click(); await p.locator("#set-router textarea").waitFor();
    };
    await openRouter();
    ok(/Shadow, nothing changes yet · policy v2/.test(await p.locator(".rt-status").first().innerText()), `${tag}: version and mode`);
    const q = await p.locator(".rt-quota").innerText();
    ok(/Claude 5h 51% · 3 minutes ago/.test(q) && /Claude week 83%.*too old/.test(q) && /Codex week: no data/.test(q), `${tag}: quotas with their age; no data isn't zero`);
    await see("#set-router .rt-status", "1-stato");
    await p.locator("#set-router table").first().waitFor();
    const all = await p.locator("#set-router").innerText();
    ok(/63% agreement: 3 of 8/.test(all) && /\$9\.40 as run, \$6\.10 as routed/.test(all) && /not verified/.test(all), `${tag}: shadow report with estimate and unverified warning`);
    await see("#set-router h5:has-text('Shadow report')", "2-shadow");
    const regions = p.locator("#set-router [role=region]");
    ok(await regions.count() === 3 && (await regions.evaluateAll((a) => a.every((e) => e.tabIndex === 0 && e.getAttribute("aria-label") && e.querySelector("caption")))), `${tag}: tables in labelled focusable regions`);
    ok(/not reported/.test(await regions.last().innerText()) && /sonnet-5-5\s*not verified/i.test(await regions.last().innerText()) && /checked 2026-12-20/.test(await regions.last().innerText()), `${tag}: prices, Codex cache writes, unverified badge`);
    await see("#set-router h5:has-text('Prices')", "4-prezzi");
    await see("#set-router h5:has-text('Weekly proposals')", "3-proposte");
    ok(/Every task still runs on its Bot's model/.test(await p.locator("#set-router .field-switch").innerText()), `${tag}: shadow says that nothing changes`);
    const order = await p.locator("#set-router h5").evaluateAll((a) => a.map((e) => e.textContent.trim().split(" ").slice(0, 2).join(" ")));
    ok(order.indexOf("Weekly proposals") === 0 && order.indexOf("Policy") > order.indexOf("Latest decisions"), `${tag}: open proposals first, the editor after the results (${order.join(", ")})`);
    const prop = await p.locator("#set-router .rt-list").first().innerText();
    ok(/Docs tasks: mid → low/.test(prop) && /Group dev, daily limit: \$120 → \$140/.test(prop) && /on trial since \d/.test(prop), `${tag}: proposals in words, with the trial's start`);
    ok(await p.locator("#set-router .rt-unv", { hasText: "estimate, unverified prices" }).count() === 3, `${tag}: every estimate says its prices aren't verified`);
    const tiny = await p.locator("#set-router *").evaluateAll((a) => a.filter((e) => e.offsetParent && !e.closest(".sr-only") && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 12).map((e) => e.textContent.trim().slice(0, 20)));
    ok(tiny.length === 0, `${tag}: no text under 12px (${tiny.slice(0, 3).join("|")})`);
    if (!phone) ok(await p.locator("#set-router [aria-label='Model prices']").evaluate((e) => e.scrollWidth <= e.clientWidth + 1), `${tag}: the price table fits`);
    // The answer to an action is on screen, has the focus, and never marks the editor as wrong.
    const answered = async (re) => { const m = p.locator("#set-router .rt-done, #set-router .field-err").filter({ hasText: re }); await m.waitFor();
      return await m.evaluate((e) => { const r = e.getBoundingClientRect(), s = e.closest(".set-body").getBoundingClientRect(); return document.activeElement === e && r.top >= Math.max(0, s.top) - 1 && r.bottom <= Math.min(innerHeight, s.bottom) + 1; }) && (await p.locator("#set-router textarea").getAttribute("aria-invalid")) === null; };
    stuck = true;
    await p.getByRole("button", { name: "Approve: Docs tasks: mid → low" }).click();
    ok(await answered(/kind\.docs is locked/), `${tag}: a refused approval is answered in place`);
    await shot("3b-rifiutata");
    await p.getByRole("button", { name: "Restore version 2" }).click(); await p.locator("dialog.dlg-confirm button[value=ok]").click();
    ok(await answered(/can't be used now/), `${tag}: a refused restore is answered in place`);
    stuck = false; puts = [];
    ok(await p.getByRole("button", { name: /^Approve: Group dev/ }).count() === 0, `${tag}: a proposal on trial can't be approved`);
    await p.getByRole("button", { name: "Restore version 2" }).click();
    ok(/Restore version #2\?/.test(await p.locator("dialog.dlg-confirm").innerText()) && !puts.length, `${tag}: restore asks first`);
    await p.locator("dialog.dlg-confirm button[value=ok]").click();
    ok(await answered(/Version #2 restored/) && puts.includes("/api/router/history/2/restore"), `${tag}: restore posted`);
    await p.getByRole("button", { name: "Start routing" }).click(); await p.locator("dialog.dlg-confirm button[value=ok]").click();
    await p.locator(".rt-status", { hasText: "Active · policy v2" }).waitFor();
    ok(/^shadow_mode = false$/m.test(puts.at(-1).text), `${tag}: shadow off saved in the text`);
    await p.getByRole("button", { name: "Approve: Docs tasks: mid → low" }).click();
    ok(await answered(/Applied: Docs tasks: mid → low\. Undo it from Policy history/) && puts.includes("/api/router/proposals/5 approve"), `${tag}: approve posted, message shown`);
    ok(!(await p.evaluate(() => [...document.querySelectorAll("dialog[open] .set-body")].some((e) => e.scrollWidth > e.clientWidth + 1))), `${tag}: no horizontal page scroll`);
    if (phone) {
      const small = await p.locator("#set-router button").evaluateAll((a) => a.filter((e) => e.offsetParent && !e.classList.contains("rt-link") && e.getBoundingClientRect().height < 43.5).length);
      ok(small === 0, `${tag}: buttons >= 44px`);
    }
    // v1: convert puts the v2 text in the editor, unsaved.
    version = 1; saved = null; puts = [];
    await openRouter();
    await p.getByRole("button", { name: "Convert to v2" }).click();
    await p.locator(".bk-note", { hasText: "Converted to v2" }).waitFor();
    ok((await p.locator("#set-router textarea").inputValue()).startsWith("version = 2") && saved === null && puts.join() === "convert" && !(await p.getByRole("button", { name: "Save policy" }).isDisabled()), `${tag}: convert fills the editor, saves nothing`);
    version = 2;
    // Decision detail and budget, on the task (opened from the latest decisions).
    const openTask = async (title) => {
      await openRouter();
      await p.locator(".rt-recent button", { hasText: title }).click();
      await p.locator(".tk-more > summary").click(); await p.locator(".rd summary").click();
    };
    await openTask("Fix the login bug");
    ok(/Ran on: default model \(the Bot's model\) · Router would pick: sonnet, medium effort \(level mid\)/.test(await p.locator(".rd-line").innerText()) && /Its reason\s*kind docs → mid/.test(await p.locator(".rd dl").innerText()), `${tag}: shadow decision on the task`);
    await openTask("Rename a file");
    const man = await p.locator(".rd dl").innerText();
    ok(/Ran on\s*haiku/.test(man) && /named this model/.test(man) && /Router would pick\s*sonnet, medium effort \(level mid\)/.test(man), `${tag}: a model named by hand has its own reason`);
    await openTask("Third attempt");
    const third = await p.locator(".tk-more").innerText();
    ok(/Limited by: no more steps up/.test(third) && !/Lowered/.test(third) && /Claude week: no recent reading/.test(third) && /Signals\s*tests failed, tests failed/.test(third), `${tag}: a step refused isn't "lowered"; signals as the server sends them`);
    ok(await p.locator(".rd summary").evaluate((e) => getComputedStyle(e).display === "list-item" && e.getBoundingClientRect().height >= (innerWidth < 720 ? 40 : 20)), `${tag}: "Why this model" keeps its marker`);
    await openTask("Audit the auth code");
    const why = await p.locator(".rd dl").innerText();
    ok(/gpt-6\.3-astra, high effort · level high/.test(why) && /Claude 5h at 83% \(read 4 min before\)\s*applied/.test(why) && /review rejected/.test(why) && /own skills/.test(why) && /Moved from Claude Code to Codex/.test(await p.locator(".rd-line").innerText()) && /handoff/.test(why) && /soft \$5\.00, hard \$15\.00/.test(why), `${tag}: model, effort, reason, limits, signals, switch, context, budget`);
    await see(".rd", "5-dettaglio");
    ok(!/(^|\n)opus/.test(await p.locator(".tk-more").innerText()), `${tag}: the model shown is the one it switched to`);
    ok(/over its budget: \$16\.40 of \$15\.00/.test(await p.locator(".tk").innerText()), `${tag}: chain over budget on the task`);
    await p.getByRole("button", { name: "Allow $5 more" }).click();
    await p.getByRole("button", { name: "Allow $5 more" }).waitFor({ state: "detached" });
    ok(puts.includes("budget 5"), `${tag}: allow posts extra_usd`);
    ok(errs.length === 0, `${tag}: no page errors ${errs.join("|")}`);
    await ctx.close();
  }
}
v2 = false; saved = null;
// Task badge, on the task (outside Settings)
{
  const ctx = await br.newContext({ viewport: { width: 1280, height: 800 } }); const p = await ctx.newPage();
  // The list shows what ended since midnight: noon for the page and the tasks, whatever time it is here.
  const noon = new Date().setHours(12, 0, 0, 0); await ctx.clock.install({ time: noon });
  for (const t of tasks) for (const k of ["createdAt", "startedAt", "finishedAt", "updatedAt"]) t[k] += noon - T;
  await p.goto(url + "#"); await p.getByText("Ada").first().waitFor();
  await p.evaluate(() => 1);
  await p.keyboard.press("Alt+4"); await p.locator(".tl-row1").first().waitFor();
  const seen = [];
  for (const row of await p.locator(".tl-row1").all()) { await row.click(); await p.locator(".tk-more > summary").click(); seen.push(await p.locator(".tk-more .facts").first().innerText()); }
  ok(seen.some((c) => /sonnet · bugfix/.test(c)) && seen.some((c) => /opus · escalated/.test(c)) && seen.some((c) => /manual/.test(c)), `each task says how its model was chosen ${JSON.stringify(seen)}`);
  await p.locator(".tl-row1", { hasText: "Audit" }).click(); await p.locator(".tk-more > summary").click();
  await p.locator("dd [data-route]").waitFor();
  ok(/opus · escalated/.test(await p.locator("dd [data-route]").innerText()) && /Limited by: Claude week at 86%/.test(await p.locator(".tk-more").innerText()), "task detail: badge and cap");
  if (shots) await p.screenshot({ path: path.join(shots, "desktop-task.png") });
  await ctx.close();
}
await br.close(); srv.close();
console.log(fails ? `${fails} FAILED` : "all ok");
process.exit(fails ? 1 : 0);
