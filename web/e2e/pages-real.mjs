// The Bots' pages (ADR 0042) against a REAL botd in an isolated HOME/DATA (never production), with a fake harness that writes them with the real botctl: the list in Workspace, a page
// open while its Bot writes it again, its versions, deleting. BOTD = path of the botd binary, botctl next to it; needs web/dist; PW = path of playwright; AXE = axe.min.js (optional); SHOTS = screenshot folder (optional).
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import { DatabaseSync } from "node:sqlite"; import { gzipSync } from "node:zlib";
const pw = await import(process.env.PW ?? "playwright"), { chromium } = pw.default ?? pw;
const PASS = "pw-real-test", { SHOTS: shots } = process.env; if (shots) fs.mkdirSync(shots, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : JSON.stringify(x)?.slice(0, 600)); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), left = []; process.on("exit", () => left.forEach((f) => f()));
const until = async (what, f) => { for (let i = 0; i < 200; i++) { const v = await f().catch(() => null); if (v) return v; await wait(50); } throw new Error("timed out: " + what); };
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
  const put = async (name, text) => { fs.writeFileSync(`${root}/name`, name); fs.writeFileSync(`${root}/page.html`, text); fs.rmSync(`${root}/said`, { force: true }); await call("POST", `/api/bots/${id("Business")}/messages`, { text: "write it" }); return until("the Bot's put", async () => fs.readFileSync(`${root}/said`, "utf8")); };
  return { url, call, get, put, sql, prices, plain };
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
  const says = (v) => inside.getByText(`Prices ${v}`, { exact: true }).waitFor(), names = () => p.locator(".pg .row b").allTextContents(), here = dlg.getByText("A newer version is here."), focused = (l) => until("the focus", () => l.evaluate((e) => e === document.activeElement)).catch(() => false);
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
  await row("energy").click(); await dlg.locator("iframe").waitFor(); ok(!(await menu.count()) && await dlg.getByText(/^Version 1 · /).isVisible(), `${w}: one version: words, not a menu`); await erase("It is deleted for good. If Ada writes this page again, it comes back as a new one."); ok(await focused(prices) && (await names()).length === 3 && await p.getByText("Page deleted").isVisible() && (await s.call("GET", `/api/pages/${s.plain}`)).status === 404, `${w}: deleted, and the focus is on the row in its place`, await names());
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
/** The answer of a Bot that wrote a page has it, as a file: it opens over the chat, and leads to Pages. */
async function fromChat(W, H) {
  const s = await server(), phone = W < 700, p = await enter(s, { viewport: { width: W, height: H }, ...(phone && { isMobile: true, hasTouch: true }) }), view = p.locator("dialog.att-big[open]"), chip = p.locator(".msg.bot .chip", { hasText: "Prices.html" });
  await s.put("Prices", html("v11")); await p.locator(".row, .bot-row, button", { hasText: "Business" }).first().click(); await chip.waitFor();
  ok(await chip.count() === 1 && !(await p.locator("body").innerText()).includes("/page"), `${W}: the page is in the answer, its address nowhere, the list of Bots included`); await shot(p, `chat-${W}`);
  await chip.click(); await view.frameLocator("iframe").frameLocator("iframe").getByText("Prices v11", { exact: true }).waitFor(); ok(true, `${W}: it opens over the chat`); await shot(p, `chat-open-${W}`);
  const [file] = await Promise.all([p.waitForEvent("download"), view.getByRole("link", { name: "Download" }).click()]); ok(file.suggestedFilename() === "Prices.html" && fs.readFileSync(await file.path(), "utf8") === html("v11"), `${W}: Download saves it`, file.suggestedFilename());
  await s.put("Prices", html("v12")); await view.getByRole("button", { name: "Close" }).click(); await view.waitFor({ state: "detached" }); await chip.first().click(); await view.frameLocator("iframe").frameLocator("iframe").getByText("Prices v12", { exact: true }).waitFor(); ok(true, `${W}: an older answer opens the newest version`);
  await view.getByRole("button", { name: "Workspace" }).click(); await p.locator(".pg .row", { hasText: "Business" }).waitFor(); ok(true, `${W}: and Workspace leads to Pages`);
  await p.context().close();
}
const all = (runs) => Promise.all(runs.map((x) => x.catch((e) => ok(false, String(e.stack ?? e).slice(0, 500)))));
await all([run(1440, 900, "dark"), run(390, 844, "light"), others()]);
await all([fromChat(1440, 900), fromChat(390, 844)]); // not with the others: five at once are too slow for what they wait for
ok(!errors.length, "no page errors", errors); await br.close(); console.log(fails ? `${fails} failed` : "all ok"); process.exit(fails ? 1 : 0);
