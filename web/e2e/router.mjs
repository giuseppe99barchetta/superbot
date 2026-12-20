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
const json = (r, v, c = 200) => r.writeHead(c, { "content-type": "application/json" }).end(JSON.stringify(v));
const body = (q) => new Promise((ok) => { const c = []; q.on("data", (x) => c.push(x)); q.on("end", () => { try { ok(JSON.parse(Buffer.concat(c).toString() || "{}")); } catch { ok({}); } }); });
const S = (key, value, min, max, type = "int") => ({ key, value, source: "default", default: value, min, max, type });
const srv = http.createServer(async (q, r) => {
  const u = q.url.split("?")[0], m = q.method;
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: true, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/api/settings") return json(r, { settings: [S("max_workers", 3, 1, 10)], telegram: { on: false } });
  if (u === "/api/router" && m === "GET") return json(r, view());
  if (u === "/api/router" && m === "PUT") {
    const b = await body(q); puts.push(b);
    if (refuse) return json(r, { error: "can't check codex's models now", line: null }, 400);
    if (b.text === null) saved = null;
    else if (/BAD/.test(b.text)) return json(r, { error: "unknown key `bad`", line: b.text.split("\n").findIndex((l) => /BAD/.test(l)) + 1 }, 400);
    else saved = b.text;
    return json(r, view());
  }
  if (u === "/api/stats") return json(r, stats);
  if (u === "/api/tasks") return json(r, tasks);
  if (u === "/api/limits") return json(r, {});
  if (/\/messages$|\/away/.test(u)) return json(r, u.endsWith("messages") ? [] : null);
  if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
  if (u === "/api/version") return json(r, { commit: "dev", update: null, state: null });
  if (u === "/api/harnesses/claude/models") return json(r, []);
  if (u === "/api/usage") return json(r, []);
  if (u.startsWith("/api/")) return json(r, {});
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
    await sw.click(); await p.locator(".rt-bots", { hasText: /\brouted\b/ }).waitFor();
    ok(puts.length === 1 && /^enabled = true$/m.test(puts[0].text) && puts[0].text.includes("[levels.claude]") && await sw.isChecked(), `${tag}: switch saves enabled = true, rest untouched`);
    // A refused switch goes back to its saved state, with the message
    refuse = true; await sw.click(); await p.locator("#set-router [role=alert]").waitFor();
    ok(await sw.isChecked() === true && /can't check codex/.test(await p.locator("#set-router [role=alert]").innerText()), `${tag}: refused toggle snaps back, message shown`);
    refuse = false;
    await sw.click(); await p.locator(".rt-bots", { hasText: "not routed" }).waitFor(); await sw.click(); await p.locator(".rt-bots", { hasText: /\brouted\b/ }).waitFor(); puts = puts.slice(0, 1);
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
    ok(/sonnet · bugfix/.test(rec) && /opus · escalated/.test(rec) && /manual/.test(rec) && /capped: week 0.86/.test(rec), `${tag}: latest decisions with badges`);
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
// Task badge: board and detail (outside Settings)
{
  const ctx = await br.newContext({ viewport: { width: 1280, height: 800 } }); const p = await ctx.newPage();
  await p.goto(url + "#"); await p.getByText("Ada").first().waitFor();
  await p.evaluate(() => 1);
  await p.getByRole("button", { name: /^Tasks/ }).first().click();
  await p.getByRole("radio", { name: "Board" }).click();
  await p.locator(".kanban-card").first().waitFor();
  const cards = await p.locator(".kanban-card").evaluateAll((a) => a.map((e) => e.textContent));
  ok(cards.some((c) => /sonnet · bugfix/.test(c)) && cards.some((c) => /opus · escalated/.test(c)) && cards.some((c) => /manual/.test(c)), "tasks board: badge on each card");
  await p.locator(".kanban-card", { hasText: "Audit" }).click();
  await p.locator("dd [data-route]").waitFor();
  ok(/opus · escalated/.test(await p.locator("dd [data-route]").innerText()) && /Lowered by a limit: week 0.86/.test(await p.locator(".facts").innerText()), "task detail: badge and cap");
  if (shots) await p.screenshot({ path: path.join(shots, "desktop-task.png") });
  await ctx.close();
}
await br.close(); srv.close();
console.log(fails ? `${fails} FAILED` : "all ok");
process.exit(fails ? 1 : 0);
