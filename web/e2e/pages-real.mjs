// The Bots' pages (ADR 0042) against a REAL botd in an isolated HOME/DATA (never production), with a fake harness that writes them with the real botctl: the list in Workspace, a page
// open while its Bot writes it again, its versions, deleting; and beside the chat, from its link. One group alone: list, beside, sizes, phone. BOTD = path of the botd binary, botctl next to it; needs web/dist; PW = path of playwright; AXE = axe.min.js (optional); SHOTS = screenshot folder (optional).
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import { DatabaseSync } from "node:sqlite"; import { gzipSync } from "node:zlib";
const pw = await import(process.env.PW ?? "playwright"), { chromium } = pw.default ?? pw;
const PASS = "pw-real-test", { SHOTS: shots } = process.env; if (shots) fs.mkdirSync(shots, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : JSON.stringify(x)?.slice(0, 600)); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), left = []; process.on("exit", () => left.forEach((f) => f()));
const until = async (what, f) => { for (let i = 0; i < 200; i++) { const v = await f().catch(() => null); if (v) return v; await wait(50); } throw new Error("timed out: " + what); };
/** In the page's frame. A new version has a new one: if the old goes away while Playwright waits in it, it says "closed", and the wait starts again. */
const seen = async (l) => { for (let i = 0; ; i++) try { return await l.waitFor(); } catch (e) { if (i === 5 || !/has been closed/.test(e)) throw e; } };
const LONG = "Consumption-of-every-room-and-device-this-winter-against-the-last", html = (v) => `<!doctype html><style>body{font:16px system-ui;padding:16px}</style><h1>Prices ${v}</h1><p id=s>scripts off</p><script>document.getElementById("s").textContent="scripts on"</script>`;

/** A server of its own, with three Bots and their pages. `put` has the Bot write one, as it does: a run and botctl. */
async function server() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pages-")); fs.mkdirSync(`${root}/bin`);
  fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash\ncase "$*" in *"-p /usage"*) echo '{}'; exit;; esac\n[ -e ${root}/name ] && "${path.join(path.dirname(process.env.BOTD), "botctl")}" page put "$(cat ${root}/name)" ${root}/page.html > ${root}/said 2>&1\nprintf '{"type":"assistant","message":{"content":[{"type":"text","text":"Here it is\\\\n%s"}]}}\\n{"type":"result","is_error":false}\\n' "$(grep '^File path: ' ${root}/said)"\n`, { mode: 0o755 });
  const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const botd = spawn(process.env.BOTD, [], { cwd: root, env: { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", WEB_DIR: new URL("../dist", import.meta.url).pathname }, stdio: "ignore" });
  left.push(() => { botd.kill(); fs.rmSync(root, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${port}`, headers = { authorization: "Basic " + Buffer.from(`user:${PASS}`).toString("base64"), "content-type": "application/json" };
  const call = (method, p, body) => fetch(url + p, { method, headers, body: body && JSON.stringify(body) }), get = async (p) => (await call("GET", p)).json();
  await until("botd", async () => (await fetch(`${url}/healthz`)).ok);
  for (const [name, color] of [["Ada", "#4aa3ff"], ["Business", "#7b4fc4"]]) await call("POST", "/api/bots", { name, color, shape: "round", harness: "claude" });
  const bots = await get("/api/bots"), id = (n) => bots.find((b) => b.name === n).id, now = Date.now(), H = 3_600_000;
  const sql = (q, ...a) => { const db = new DatabaseSync(`${root}/data/app.sqlite`); db.exec("PRAGMA busy_timeout = 5000"); const r = db.prepare(q).run(...a); db.close(); return Number(r.lastInsertRowid); };
  const seed = (bot, name, versions, at) => { const p = sql("INSERT INTO pages (bot_id, name, at) VALUES (?, ?, ?)", id(bot), name, at); versions.forEach(([n, t, text]) => sql("INSERT INTO page_versions VALUES (?, ?, ?, ?, ?, NULL)", p, n, gzipSync(text), Buffer.byteLength(text), t)); return p; };
  const prices = seed("Business", "Prices", Array.from({ length: 10 }, (_, i) => [i + 1, now - (12 - i) * 24 * H, html(`v${i + 1}`)]), now - 3 * 24 * H);
  const plain = seed("Ada", "energy / today", [[1, now - H, "<h1>Energy</h1><p>12 kWh</p>"]], now - 60_000); seed("Ada", LONG, [[1, now - H, "<h1>Rooms</h1>"]], now - H); seed("Ada", "Prices", [[1, now - H, "<h1>Ada's</h1>"]], now - H);
  await call("PATCH", `/api/bots/${id("Ada")}`, { hidden: true });
  /** What the Bot writes at its next message. */
  const next = (name, text) => { fs.writeFileSync(`${root}/name`, name); fs.writeFileSync(`${root}/page.html`, text); fs.rmSync(`${root}/said`, { force: true }); };
  const put = async (name, text) => { next(name, text); await call("POST", `/api/bots/${id("Business")}/messages`, { text: "write it" }); return until("the Bot's put", async () => fs.readFileSync(`${root}/said`, "utf8")); };
  return { url, call, get, put, next, sql, prices, plain, business: id("Business") };
}

const br = await chromium.launch({ channel: "chromium" }), errors = []; // the whole browser, as in html-real
const enter = async (s, o, init) => {
  const c = await br.newContext({ ...o, serviceWorkers: "block" }), p = await c.newPage(); p.setDefaultTimeout(10000); p.on("pageerror", (e) => errors.push(String(e))); if (init) await p.addInitScript(init);
  await p.goto(s.url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item").first().waitFor(); return p;
};
const toPages = async (p) => { await p.getByTitle("Workspace").click(); await p.locator(".workspace nav button", { hasText: "Pages" }).click(); };
const axe = async (p, what, box) => {
  if (!process.env.AXE) return; if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE });
  const v = await p.evaluate(async (box) => (await window.axe.run(document.querySelector(box), { iframes: false, rules: { "aria-allowed-role": { enabled: false }, "heading-order": { enabled: false } } /* as in notes-real */ })).violations.map((x) => `${x.id}: ${x.nodes[0].target}`), box); ok(!v.length, `axe: ${what}`, v);
};
/** What scrolls sideways, what lies over something else in the open page's header and foot, and what is too small for a finger. */
const fit = (p, touch) => p.evaluate((touch) => {
  const bad = [], d = document.querySelector("dialog.page-dlg[open]"), wide = (e) => e.scrollWidth > e.clientWidth + 1; if (wide(document.documentElement)) bad.push("the page scrolls sideways"); for (const e of document.querySelectorAll(".view-body, .workspace nav, dialog.page-dlg[open]")) if (wide(e)) bad.push(`${e.className || e.tagName} scrolls sideways`);
  if (d) { const l = [...d.querySelectorAll("header > *, footer > *")].map((e) => [e.className || e.tagName, e.getBoundingClientRect()]); l.forEach(([a, x], i) => l.slice(i + 1).forEach(([b, y]) => { if (x.left < y.right - 1 && y.left < x.right - 1 && x.top < y.bottom - 1 && y.top < x.bottom - 1) bad.push(`${a} over ${b}`); })); const r = d.getBoundingClientRect(); if (r.left < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) bad.push("the window is cut"); }
  if (touch) for (const e of (d ?? document.querySelector(".workspace")).querySelectorAll(d ? "button, select" : "nav button, .row")) if (e.getBoundingClientRect().height < 43.9) bad.push(`${e.textContent.slice(0, 20)}: ${e.getBoundingClientRect().height} px`); return bad;
}, touch);
const rested = async (p, touch) => { for (let i = 0; i < 20; i++) { if (!(await fit(p, touch)).length) return []; await wait(50); } return fit(p, touch); };
const shot = (p, name) => shots && wait(400).then(() => p.screenshot({ path: `${shots}/${name}.png` }));

async function run(W, H, scheme) {
  const s = await server(), phone = W < 700, w = `${W} ${scheme}`, p = await enter(s, { viewport: { width: W, height: H }, colorScheme: scheme, ...(phone && { isMobile: true, hasTouch: true }) }), dlg = p.locator("dialog.page-dlg[open]");
  const inside = dlg.frameLocator("iframe").frameLocator("iframe"), menu = dlg.getByLabel("Version"), row = (t) => p.locator(".pg .row", { hasText: t }), prices = row("Business"), btn = (n) => dlg.getByRole("button", { name: n, exact: true });
  const says = (v) => seen(inside.getByText(`Prices ${v}`, { exact: true })), names = () => p.locator(".pg .row b").allTextContents(), here = dlg.getByText("A newer version is here."), focused = (l) => until("the focus", () => l.evaluate((e) => e === document.activeElement)).catch(() => false);
  // The list
  await toPages(p); await prices.waitFor(); const tabs = await p.locator(".workspace nav button").evaluateAll((l) => l.map((e) => [e.textContent, e.offsetTop])); ok(tabs.map((t) => t[0]).slice(0, 4).join() === "Projects,Deliveries,Pages,Files" && new Set(tabs.map((t) => t[1])).size === (phone ? 2 : 1), `${w}: a tab after Deliveries, on ${phone ? "two rows" : "one row"}`, tabs);
  const order = await names(); ok(order.join() === [LONG, "energy / today", "Prices", "Prices"].join(), `${w}: by name, a hidden Bot's too`, order);
  ok(/^Business · Changed /.test(await prices.locator(".t span").textContent()) && !(await prices.locator(".c").count()) && /^Checked Today/.test(await row("energy").locator(".c").textContent()), `${w}: its Bot, when it changed, and Checked only if that came later`);
  let b = await rested(p, phone); ok(!b.length, `${w}: the list fits`, b); await axe(p, `the list, ${w}`, "#main"); await shot(p, `list-${W}-${scheme}`);
  // One open
  await prices.click(); await says("v10"); ok(await focused(btn("Close")) && await menu.inputValue() === "10" && (await menu.locator("option").count()) === 10 && await inside.getByText("scripts off").isVisible(), `${w}: the newest, still, with its ten versions, and the focus on Close`);
  b = await rested(p, phone); ok(!b.length, `${w}: the page fits`, b); await axe(p, `a page, ${w}`, "dialog.page-dlg"); await shot(p, `page-${W}-${scheme}`);
  await menu.selectOption("4"); await says("v4"); const [file] = await Promise.all([p.waitForEvent("download"), btn("Download").click()]); ok(fs.readFileSync(await file.path(), "utf8") === html("v4") && /^Prices\.html$/.test(file.suggestedFilename()), `${w}: Download saves the version on show`, file.suggestedFilename());
  await menu.selectOption("10"); await says("v10"); await btn("Run scripts").click(); await inside.getByText("scripts on").waitFor(); const frame = await dlg.locator("iframe").elementHandle(), same = async () => await frame.evaluate((e) => e.isConnected) && await inside.getByText("scripts on").isVisible() && await inside.getByText("Prices v10").isVisible();
  ok(/same as its version 10/.test(await s.put("Prices", html("v10"))) && await until("Checked", () => dlg.getByText(/Checked Today/).isVisible()) && !(await here.count()) && await same(), `${w}: written again the same: only Checked changes`);
  await s.put("Prices", html("v11")); await here.waitFor(); await wait(300); ok(await same() && await menu.inputValue() === "10", `${w}: a newer one is told, what is on show and its scripts go on`); b = await rested(p, phone); ok(!b.length, `${w}: it still fits`, b); await axe(p, `a newer version, ${w}`, "dialog.page-dlg"); await shot(p, `newer-${W}-${scheme}`);
  await btn("Show").click(); await says("v11"); ok(await focused(menu) && !(await here.count()) && await inside.getByText("scripts off").isVisible(), `${w}: Show opens it, still, with the focus on the versions`);
  // The oldest is dropped while it is on show: it stays, and in the menu; once left it is gone.
  await menu.selectOption("2"); await says("v2"); await s.put("Prices", html("v12")); await here.waitFor(); ok(await menu.inputValue() === "2" && await inside.getByText("Prices v2", { exact: true }).isVisible(), `${w}: a version dropped while on show stays on show`); await menu.selectOption("12"); await says("v12"); ok(!(await here.count()) && !(await menu.locator('option[value="2"]').count()), `${w}: picked in the menu, the newer one is no longer told`);
  s.sql("DELETE FROM page_versions WHERE page_id = ? AND n = 5", s.prices); await menu.selectOption("5"); await dlg.getByText("This version is gone: only the last 10 are kept.").waitFor(); await shot(p, `gone-${W}-${scheme}`); await btn("Show the newest").click(); await says("v12"); ok(true, `${w}: a version that isn't there: told, and the way to the newest`);
  await p.route("**/api/pages/*?v=*", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"Broken"}' })); await menu.selectOption("6"); await dlg.getByText("Broken.").waitFor(); ok(!(await btn("Download").count()), `${w}: a page that can't be read: nothing to download`); await p.unroute("**/api/pages/*?v=*"); await btn("Try again").click(); await says("v6"); ok(true, `${w}: Try again reads it`);
  // Closing
  if (phone) {
    // `close` comes a little after the closing: a page opened again by then keeps its step for Back.
    await prices.evaluate((r) => { document.querySelector("dialog.page-dlg .close").click(); r.click(); }); await wait(500); ok(await dlg.isVisible(), `${w}: opened again right after Close, the page is there`); await p.goBack(); await dlg.waitFor({ state: "detached" }).catch(() => {}); ok(!(await dlg.count()) && await prices.isVisible(), `${w}: and Back closes only the page`); await prices.click(); await says("v12"); await wait(300);
    await btn("Delete").click(); const sure = p.locator("dialog.dlg-confirm[open]"); await sure.waitFor(); await p.goBack(); await sure.waitFor({ state: "detached" }); ok(await dlg.isVisible(), `${w}: Back closes the question first`); await wait(300); await p.goBack(); await dlg.waitFor({ state: "detached" }); ok(await prices.isVisible(), `${w}: then the page`); await wait(300); await p.goBack(); await until("the app's list", async () => !(await p.locator(".workspace").count()) || !(await p.locator(".workspace").isVisible())); ok(true, `${w}: then Workspace`); await toPages(p); await prices.waitFor(); }
  else { await btn("Close").focus(); await p.keyboard.press("Escape"); await dlg.waitFor({ state: "detached" }); ok(await focused(prices), `${w}: Esc gives the focus back`);
    // `close` comes a little after the closing: by then a page may be open again.
    await prices.click(); await says("v12"); await prices.evaluate((r) => { document.querySelector("dialog.page-dlg .close").click(); r.click(); }); await wait(500); ok(await dlg.isVisible() && await btn("Close").count() === 1 && await inside.getByText("Prices v12").isVisible(), `${w}: opened again right after Close, the page is there`); await p.keyboard.press("Escape"); await dlg.waitFor({ state: "detached" }); }
  ok((await names()).join() === order.join(), `${w}: the rows stayed where they were`);
  // Text at 200%
  await p.addStyleTag({ content: ":root{font-size:200%}" }).then(async (t) => { b = await rested(p); await prices.click(); await says("v12"); b.push(...await rested(p)); ok(!b.length, `${w}: with text at 200% too`, b); await shot(p, `text200-${W}-${scheme}`); await btn("Close").click(); await dlg.waitFor({ state: "detached" }); await t.evaluate((e) => e.remove()); });
  // A screen lower than the page's window
  await p.setViewportSize({ width: 700, height: 360 }); await prices.click(); await says("v12"); const top = await dlg.evaluate((d) => [d.scrollHeight > d.clientHeight, d.scrollTop]); ok(top[0] && !top[1] && await focused(btn("Close")), `${w}: on a low screen it opens at its title, the focus still on Close`, top); await btn("Close").click(); await dlg.waitFor({ state: "detached" }); await p.setViewportSize({ width: W, height: H });
  // Deleting: one's own, then from elsewhere while it is open, then the last
  const erase = async (text) => { await btn("Delete").click(); const sure = p.locator("dialog.dlg-confirm[open]"); await sure.getByText(text).waitFor(); await shot(p, `delete-${text.slice(0, 3)}-${W}-${scheme}`); await sure.getByRole("button", { name: "Delete page" }).click(); await dlg.waitFor({ state: "detached" }); };
  await row("energy").click(); await dlg.locator("iframe").waitFor(); ok(!(await btn("Run scripts").count()), `${w}: no scripts in it, no button`); ok(!(await menu.count()) && await dlg.getByText(/^Version 1 · /).isVisible(), `${w}: one version: words, not a menu`); await erase("It is deleted for good. If Ada writes this page again, it comes back as a new one."); ok(await focused(prices) && (await names()).length === 3 && await p.getByText("Page deleted").isVisible() && (await s.call("GET", `/api/pages/${s.plain}`)).status === 404, `${w}: deleted, and the focus is on the row in its place`, await names());
  await prices.click(); await says("v12"); await s.call("DELETE", `/api/pages/${s.prices}`); await dlg.getByText("This page was deleted. Download it to keep what you see.").waitFor(); ok(!(await menu.count()) && !(await btn("Delete").count()) && await btn("Download").isVisible() && await inside.getByText("Prices v12").isVisible(), `${w}: deleted elsewhere while open: told, still there to save`); await shot(p, `deleted-${W}-${scheme}`);
  await s.put("Prices", html("again")); await until("the new one", async () => (await names()).length === 3); ok(await dlg.getByText("This page was deleted.").isVisible(), `${w}: written again it is another page`); await btn("Close").click(); await dlg.waitFor({ state: "detached" });
  for (const x of await s.get("/api/pages")) if (x.name !== LONG) await s.call("DELETE", `/api/pages/${x.id}`); await until("one row", async () => (await names()).length === 1); await row(LONG).click(); await dlg.locator("iframe").waitFor(); await erase("It is deleted for good."); await p.getByText("No pages yet. Ask a Bot").waitFor(); ok(await focused(p.locator(".workspace nav button", { hasText: "Pages" })), `${w}: the last one deleted: it says how to get one, the focus is on the tab`); await shot(p, `empty-${W}-${scheme}`);
  await p.context().close();
}
/** The narrowest phone, a browser where scripts stay off, a list that can't be read, a Bot that goes away. */
async function others() {
  const s = await server(), p = await enter(s, { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true }, () => Object.defineProperty(navigator, "userAgentData", { value: undefined })), dlg = p.locator("dialog.page-dlg[open]"), line = dlg.getByText("Its scripts stay off here. To run them, open SuperBot in Chrome on a computer.");
  await p.route("**/api/pages", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"Broken"}' })); await toPages(p); await p.getByRole("alert").getByText("Broken").waitFor(); await p.unroute("**/api/pages"); await p.getByRole("button", { name: "Try again" }).click(); await p.locator(".pg .row").first().waitFor(); ok(!(await p.locator(".pg [role=alert]").count()), "320: a list that can't be read: Try again reads it");
  ok(new Set(await p.locator(".workspace nav button").evaluateAll((l) => l.map((e) => e.offsetTop))).size === 2, "320: the tabs on two rows"); let b = await rested(p, true); ok(!b.length, "320: the list fits", b); await shot(p, "list-320");
  await p.locator(".pg .row", { hasText: "Business" }).click(); await line.waitFor(); ok(!(await dlg.getByRole("button", { name: "Run scripts" }).count()), "no scripts in this browser: it says so"); b = await rested(p, true); ok(!b.length, "320: the page fits", b); await axe(p, "a page, 320", "dialog.page-dlg"); await shot(p, "page-320"); await dlg.getByRole("button", { name: "Close" }).click(); await dlg.waitFor({ state: "detached" });
  await p.locator(".pg .row", { hasText: "energy" }).click(); await dlg.locator("iframe").waitFor(); ok(!(await line.count()), "a page without scripts: nothing to say");
  const ada = (await s.get("/api/bots")).find((x) => x.name === "Ada").id; await s.call("DELETE", `/api/bots/${ada}`); await dlg.getByText("This page was deleted.").waitFor(); ok(await p.locator(".pg .row").count() === 1, "a Bot that is deleted takes its pages along"); await p.context().close();
}
// ---- Beside the chat, from the link in the answer ----
const LONGTEXT = "Compare the prices of the five rivals on the same basket, shop by shop, and tell me what moved. ".repeat(30);
/** The Business chat with one answer that has the page, and what the checks need. */
async function chat(o, init) {
  const s = await server(), phone = o.viewport.width < 700, p = await enter(s, { ...o, ...(phone && { isMobile: true, hasTouch: true }) }, init);
  await s.call("POST", `/api/bots/${s.business}/messages`, { text: LONGTEXT }); await until("its answer", async () => (await s.get(`/api/bots/${s.business}/messages`)).some((m) => m.role === "bot") && !(await s.get("/api/bots")).find((b) => b.id === s.business).working); await s.put("Prices", html("v11"));
  await p.locator(".bot-row", { hasText: "Business" }).first().click();
  const chip = p.locator(".msg.bot .chip.pg", { hasText: "Prices" }), panel = p.locator(".page-panel"), inside = panel.frameLocator("iframe").frameLocator("iframe"), text = p.locator(".composer textarea"); await chip.first().waitFor();
  const h = { s, p, chip, panel, inside, text, menu: panel.getByLabel("Version"), btn: (n) => panel.getByRole("button", { name: n, exact: true }), says: (v) => seen(inside.getByText(`Prices ${v}`, { exact: true })), said: (t) => panel.locator(".said").getByText(t).waitFor(),
    open: async () => { await chip.last().click(); await panel.locator("iframe").waitFor(); }, shut: () => panel.waitFor({ state: "detached" }),
    /** You write it: the Bot then writes the page. */
    say: async (words, v) => { s.next("Prices", html(v)); await text.fill(words); await p.locator('.composer [aria-label^="Send"]').first().click(); await until("the Bot's put", async () => p.locator(".msg.you", { hasText: words }).count()); },
    gap: () => p.evaluate(() => { const e = document.querySelector(".messages"); return Math.round(e.scrollHeight - e.scrollTop - e.clientHeight); }), mark: () => p.evaluate(() => { window.kept = document.querySelector(".page-panel iframe"); }), same: () => p.evaluate(() => window.kept === document.querySelector(".page-panel iframe")),
    focus: () => p.evaluate(() => document.activeElement.ariaLabel || document.activeElement.className || document.activeElement.tagName), hidden: () => p.evaluate(() => !document.querySelector(".composer textarea").checkVisibility({ visibilityProperty: true })) };
  return h;
}
/** What is cut or scrolls sideways, and on a phone what is too small for a finger. */
const fits = (p, touch) => p.evaluate((touch) => {
  const a = document.querySelector(".page-panel"), bad = [document.documentElement, a, a.querySelector("header"), a.querySelector(".tools"), a.querySelector(".said"), document.querySelector(".main")].filter((e) => e && e.scrollWidth > e.clientWidth + 1).map((e) => `${e.className || e.tagName} scrolls sideways`);
  if (a.getBoundingClientRect().right > innerWidth + 1 || a.scrollHeight > a.clientHeight + 1) bad.push("the panel is cut"); if (touch) for (const e of a.querySelectorAll("button, select")) { const r = e.getBoundingClientRect(); if (r.width && (r.height < 43.9 || r.width < 43.9)) bad.push(`${e.ariaLabel ?? e.textContent}: ${r.width}x${r.height}`); } return bad;
}, touch);
const W_CAG = { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] };
const axeApp = async (p, what) => { if (!process.env.AXE) return; if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE }); const v = await p.evaluate(async (o) => (await window.axe.run(document.querySelector(".app"), { iframes: false, ...o })).violations.map((x) => `${x.id}: ${x.nodes[0].html.slice(0, 120)}`), W_CAG); ok(!v.length, `axe: ${what}`, v); };

async function beside() {
  const h = await chat({ viewport: { width: 1440, height: 900 } }), { s, p, chip, panel, inside, text, menu, btn, says, said, open, shut, say, gap, mark, same, focus } = h;
  const settled = async (what) => ok(await until("the bottom", async () => (await gap()) <= 1).catch(() => false), `the chat stays at its end: ${what}`, await gap());
  ok(await chip.count() === 1 && /^\s*Prices\s*Page\s*$/.test(await chip.innerText()) && !(await p.locator("body").innerText()).includes("/page"), "the page is in the answer by its name, its address nowhere", await chip.innerText()); await settled("before");
  await chip.focus(); await p.keyboard.press("Enter"); await says("v11"); ok(await focus() === "Close page" && /Open/.test(await chip.innerText()) && !(await p.locator("dialog[open]").count()), "it opens beside the chat, the focus on Close", await focus()); await settled("the panel opens"); await shot(p, "beside-1440");
  // Escape
  await text.focus(); await p.keyboard.press("Escape"); await wait(200); ok(await panel.count() === 1, "Esc while writing leaves it open"); await btn("Close page").focus(); await p.keyboard.press("Escape"); await shut(); ok(await until("the focus", () => chip.evaluate((e) => e === document.activeElement)).catch(() => false), "Esc in the panel closes it, the focus is on the link", await focus()); await settled("it closes"); await open(); await says("v11");
  // Its edge, wider, a smaller window: never loaded again
  await mark(); const width = async () => Math.round((await panel.boundingBox()).width), grip = p.locator(".page-grip"), w0 = await width(), g = await grip.boundingBox();
  await p.mouse.move(g.x + 4, 500); await p.mouse.down(); await p.mouse.move(g.x + 154, 500, { steps: 5 }); const narrow = await width(); await settled("dragged one way"); await p.mouse.move(g.x - 56, 500, { steps: 5 }); await p.mouse.up(); const w1 = await width(); await settled("and the other"); await grip.focus(); await p.keyboard.press("ArrowRight"); const w2 = await width(); await p.keyboard.press("Home"); const w3 = await width();
  ok(w0 === 634 && Math.abs(narrow - w0 + 150) < 6 && Math.abs(w1 - w0 - 60) < 6 && w2 === w1 - 12 && w3 === w0, "the edge: dragged, arrows, Home", [w0, narrow, w1, w2, w3]); await grip.dblclick(); ok(await width() === w0, "and a double click");
  await btn("Wider, over the chat").click(); ok(await h.hidden() && await width() === 1152 && !(await grip.count()), "wider: over the chat, which nobody reaches", await width()); await axeApp(p, "wider"); await btn("Wider, over the chat").click(); await p.setViewportSize({ width: 1000, height: 900 }); ok(await until("covered", h.hidden).catch(() => false) && !(await btn("Wider, over the chat").count()), "at 1000 px it covers the chat"); await p.setViewportSize({ width: 1440, height: 900 }); await until("both", async () => !(await h.hidden())); ok(await same() && await width() === w0, "all this in the same frame"); await settled("covered and back");
  // Not asked: told
  await s.put("Prices", html("v12")); await said("A newer version is here."); await wait(200); ok(await same() && await menu.inputValue() === "11", "not asked: only told"); await shot(p, "told-1440"); await axeApp(p, "told"); await btn("Show").click(); await says("v12"); ok(await menu.evaluate((e) => e === document.activeElement), "Show: the focus is on the versions");
  // Asked: it comes in
  await say("Put the cheapest first", "v13"); await says("v13"); await said("Updated to version 13."); ok(await text.evaluate((e) => e === document.activeElement) && await menu.inputValue() === "13", "asked: it comes in by itself, the focus stays in the text field", await focus()); await until("the answer", async () => (await chip.count()) === 3); await settled("the answer comes"); await shot(p, "updated-1440"); await axeApp(p, "updated");
  await btn("See version 12").click(); await says("v12"); await said("This is version 12. The newest is 13."); await shot(p, "before-1440"); await btn("Show the newest").click(); await says("v13"); ok(true, "the one before, and the newest again");
  await until("the Bot is done", async () => !(await s.get("/api/bots")).find((b) => b.id === s.business).working); await wait(300); await s.put("Prices", html("v14")); await said("A newer version is here."); ok(await menu.inputValue() === "13", "what comes after the Bot is done was not asked: only told"); await chip.last().click(); await says("v14"); ok(await menu.inputValue() === "14" && await panel.count() === 1, "the link of the page that is open shows the newest");
  // In use: told
  await say("Add a chart", "v14"); await until("the answer", async () => (await chip.count()) === 5); s.next("Prices", html("v15")); await text.fill("Now sort it"); await p.route("**/api/pages", async (r) => { await wait(600); await r.continue(); }); await p.locator('.composer [aria-label^="Send"]').first().click(); await panel.locator("iframe").click({ position: { x: 200, y: 60 } }); await said("A newer version is here."); ok(await menu.inputValue() === "14" && await focus() !== "TEXTAREA", "asked, but the focus is in the page: only told"); await p.unroute("**/api/pages"); await btn("Show").click(); await says("v15");
  await btn("Run scripts").click(); await inside.getByText("scripts on").waitFor(); await say("And the totals", "v16"); await said("A newer version is here."); ok(await inside.getByText("scripts on").isVisible() && await menu.inputValue() === "15", "asked, but its scripts run: only told, and they go on"); await btn("Show").click(); await says("v16"); ok(await inside.getByText("scripts off").isVisible(), "a new version starts still");
  const [file] = await Promise.all([p.waitForEvent("download"), btn("Download").click()]); ok(file.suggestedFilename() === "Prices.html" && fs.readFileSync(await file.path(), "utf8") === html("v16"), "Download saves it", file.suggestedFilename());
  // Another Bot, Details, no scripts
  await p.setViewportSize({ width: 900, height: 800 }); await until("covered", h.hidden); await p.locator(".bot-row", { hasNotText: "Business" }).first().click(); await shut(); ok(!(await h.hidden()), "another chat opened from under it: the page closes"); await p.setViewportSize({ width: 1440, height: 900 }); await p.locator(".bot-row", { hasText: "Business" }).first().click(); await chip.first().waitFor(); await open(); await p.locator('.chat-tools [aria-label="Details"], .chat-head [aria-label="Details"]').first().click(); await shut(); ok(await p.locator(".panel").count() === 1, "one panel at a time"); await p.setViewportSize({ width: 1100, height: 800 }); await settled("Details beside it at 1100 px");
  await p.setViewportSize({ width: 1440, height: 900 }); await s.put("Plain", "<h1>Energy</h1>"); await p.locator(".chip.pg", { hasText: "Plain" }).click(); await inside.getByText("Energy").waitFor(); ok(!(await btn("Run scripts").count()) && !(await panel.getByText(/scripts/i).count()) && !(await menu.count()), "no scripts: neither the button nor the line; one version: no menu");
  // Errors, deleted
  await p.route("**/api/pages/*?v=*", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"Broken"}' })); await open().catch(() => {}); await chip.last().click(); await panel.getByText("Broken.").waitFor(); await axeApp(p, "an error"); await p.unroute("**/api/pages/*?v=*"); await btn("Try again").click(); await says("v16"); ok(true, "Try again reads it");
  s.sql("DELETE FROM page_versions WHERE page_id = ? AND n = 9", s.prices); await menu.selectOption("9"); await panel.getByText("This version is gone: only the last 10 are kept.").waitFor(); await btn("Show the newest").click(); await says("v16");
  await s.call("DELETE", `/api/pages/${s.prices}`); await said("This page was deleted. Download it to keep what you see."); ok(!(await menu.count()) && await btn("Download").isVisible() && await inside.getByText("Prices v16").isVisible(), "deleted while open: told, still there to save"); await shot(p, "deleted-1440"); await btn("Close page").click(); await shut();
  await chip.last().click(); await panel.getByText("This page is no longer here: it was deleted, or its Bot was.").waitFor(); ok(await panel.getByRole("heading", { name: "Prices" }).isVisible(), "the link of a page that is gone: said, under its name"); await axeApp(p, "gone"); await shot(p, "gone-1440"); await p.context().close();
}
/** Every width, both themes, text at 200%. */
async function sizes() {
  for (const scheme of ["light", "dark"]) {
    const h = await chat({ viewport: { width: 1920, height: 1000 }, colorScheme: scheme }), { p, panel } = h; await h.open(); await h.says("v11"); await h.mark();
    for (const [W, page, chatW] of [[1920, 898, 734], [1440, 634, 518], [1280, 546, 446], [1100, 432, 380], [900, 630, 0]]) {
      await p.setViewportSize({ width: W, height: 800 }); await until(`${W}`, async () => (await h.hidden()) === !chatW); await wait(100);
      const got = await p.evaluate(() => [".page-panel", ".main"].map((x) => Math.round(document.querySelector(x).getBoundingClientRect().width))), b = await fits(p); ok(Math.abs(got[0] - page) < 2 && (!chatW || Math.abs(got[1] - chatW) < 2) && !b.length, `${W} ${scheme}: ${chatW ? "beside" : "over"} the chat, nothing cut`, [got, b]); ok(await until("the bottom", async () => (await h.gap()) <= 1).catch(() => false), `${W} ${scheme}: the chat still at its end`, await h.gap()); await axeApp(p, `${W} ${scheme}`); await shot(p, `size-${W}-${scheme}`);
      const t = await p.addStyleTag({ content: ":root{font-size:200%}" }); await wait(100); const z = await fits(p); ok(!z.length, `${W} ${scheme}: with text at 200% too`, z); if (W === 1100) await shot(p, `text200-${W}-${scheme}`); await t.evaluate((e) => e.remove());
    }
    ok(await h.same(), `${scheme}: one frame through all of them`); await p.context().close();
  }
}
async function phone(W, H, scheme) {
  const h = await chat({ viewport: { width: W, height: H }, colorScheme: scheme }), { s, p, chip, panel, menu, btn, says, open, shut } = h, w = `${W} ${scheme}`;
  await shot(p, `chat-${W}`); await open(); await says("v11"); await wait(400); let b = await fits(p, true); ok(!b.length, `${w}: the whole screen, nothing cut, room for a finger`, b); await axeApp(p, `phone ${w}`); await shot(p, `phone-${W}-${scheme}`); ok(await h.focus() === "Back", `${w}: the focus is on Back`, await h.focus());
  await menu.selectOption("8"); await says("v8"); await btn("Show the newest").click(); await says("v11"); await menu.selectOption("5"); await says("v5"); await shot(p, `phone-before-${W}-${scheme}`); b = await fits(p, true); ok(!b.length, `${w}: with a line on top too`, b);
  await p.goBack(); await shut(); ok(await chip.first().isVisible() && await p.locator(".composer").isVisible(), `${w}: after three versions one Back is the chat`); ok(await until("the focus", () => chip.last().evaluate((e) => e === document.activeElement)).catch(() => false), `${w}: the focus is on the link`, await h.focus());
  await open(); await wait(400); await btn("Run scripts").click(); await panel.frameLocator("iframe").frameLocator("iframe").getByText("scripts on").waitFor(); await p.goBack(); await shut(); ok(await p.locator(".composer").isVisible(), `${w}: with its scripts on too`);
  await open(); await wait(400); await btn("Back").click(); await shut(); await wait(400); ok(await p.locator(".composer").isVisible(), `${w}: and the arrow`); await h.say("Sort it", "v12"); await until("the answer", async () => (await chip.count()) === 2); await open(); await says("v12"); ok(true, `${w}: asked, then opened: the new one`);
  await p.goBack(); await shut(); await wait(400); await p.goBack(); await until("the list", async () => (await p.locator(".app").getAttribute("data-view")) === "list"); ok(true, `${w}: the next Back is the list`); await p.context().close();
}
/** The iPhone app: the swipe is ours, and starts in the first 24 px, over the page too. Also in Workspace's window. */
async function swipe() {
  const h = await chat({ viewport: { width: 390, height: 844 } }, () => Object.defineProperty(Navigator.prototype, "standalone", { get: () => true })), { p } = h, c = await p.context().newCDPSession(p);
  const pull = async (x) => { const go = (type, px) => c.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: px, y: 500 }] }); await go("touchStart", x); for (let i = 1; i < 9; i++) await go("touchMove", x + i * 14); await go("touchEnd"); };
  for (const x of [3, 13, 23]) { await h.open(); await h.says("v11"); await h.menu.selectOption("7"); await h.says("v7"); await wait(400); await pull(x); ok(await h.shut().then(() => true, () => false), `the swipe from ${x} px closes the page, once`); await wait(400); }
  await p.locator('.main [aria-label^="Back"]').first().click(); await wait(500); await toPages(p); const dlg = p.locator("dialog.page-dlg[open]"); for (const x of [13, 23]) { await p.locator(".pg .row", { hasText: "Business" }).click(); await dlg.locator("iframe").waitFor(); await wait(400); await pull(x); ok(await dlg.waitFor({ state: "detached" }).then(() => true, () => false), `and Workspace's window from ${x} px`); await wait(400); } await p.context().close();
}
const all = (runs) => Promise.all(runs.map((x) => x.catch((e) => ok(false, String(e.stack ?? e).slice(0, 500)))));
const GROUPS = { list: () => [run(1440, 900, "dark"), run(390, 844, "light"), others()], beside: () => [beside()], sizes: () => [sizes()], phone: () => [phone(390, 844, "light"), phone(320, 640, "dark"), swipe()] }, only = process.argv[2];
for (const [name, runs] of Object.entries(GROUPS)) if (!only || only === name) await all(runs()); // one after the other: five at once are too slow for what they wait for
ok(!errors.length, "no page errors", errors); await br.close(); console.log(fails ? `${fails} failed` : "all ok"); process.exit(fails ? 1 : 0);
