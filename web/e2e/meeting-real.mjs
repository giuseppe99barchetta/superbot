// Meetings (ADR 0035) against a real botd: its own HOME and DATA, and a fake Claude Code that waits for a file before each answer. Each screen has its own server, all at once.
// Run: BOTD=<botd> PW=<playwright/index.mjs> [AXE=<axe.min.js>] [SHOTS=dir] node e2e/meeting-real.mjs   (needs `vite build`; botctl next to botd)
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
const { chromium } = await import(process.env.PW ?? "playwright");
const PASS = "pw-real-test", S = process.env.SHOTS ?? "shots", dist = new URL("../dist", import.meta.url).pathname; fs.mkdirSync(S, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : x); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const br = await chromium.launch();

async function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "meeting-")); fs.mkdirSync(`${root}/bin`); fs.mkdirSync(`${root}/ws`);
  // Each run takes one "go" file; with "tool" there, it has a tool.
  fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash
case "$*" in *"-p /usage"*) echo '{"type":"result","is_error":false,"result":""}'; exit;; esac
P=$(cat); T='[]'; [ -e ${root}/tool ] && T='["Bash"]'
echo '{"type":"system","subtype":"init","tools":'$T',"mcp_servers":[]}'
until mv ${root}/go ${root}/went 2>/dev/null; do sleep 0.05; done
case "$P" in *"Write the minutes."*) A='## Recommendation\\nBlue, says **Ann**. <img src=x onerror=window.pwned=1>\\n\\n## For\\n- cheap\\n\\n## Against\\n- dull\\n\\n## Still disagree\\nBen, on the price.\\n\\n## Nobody checked\\nThe price: ask the shop.';; *) A="**Blue.** It costs less, and we have the paint. $BOT_ID";; esac
printf '%s\\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"'"$A"'"}]}}' '{"type":"result","is_error":false,"result":"x","total_cost_usd":0.02,"usage":{"input_tokens":3000,"output_tokens":400}}'
`, { mode: 0o755 });
  fs.writeFileSync(`${root}/bin/codex`, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  fs.writeFileSync(`${root}/meminfo`, "MemTotal: 99999999 kB\nMemAvailable: 60000000 kB\n");
  const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const log = fs.openSync(`${root}/log`, "w");
  const botd = spawn(process.env.BOTD, [], { cwd: root, stdio: ["ignore", log, log], env: { PATH: `${root}/bin:${path.dirname(process.env.BOTD)}:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, WEB_DIR: dist, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off" } });
  const url = `http://127.0.0.1:${port}`, head = { "content-type": "application/json", origin: url, "x-requested-with": "SuperBot", "sec-fetch-site": "same-origin" };
  for (let i = 0; i < 100; i++) { try { await fetch(url + "/healthz"); break; } catch { await wait(50); } }
  head.cookie = (await fetch(url + "/api/login", { method: "POST", headers: head, body: JSON.stringify({ password: PASS, remember: false }) })).headers.get("set-cookie").split(";")[0];
  const call = async (method, p, body) => { const r = await fetch(url + p, { method, headers: head, body: body && JSON.stringify(body) }); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`); return r.json(); };
  for (const [name, harness, model] of [["Ann", "claude", "opus"], ["Ben", "claude", "sonnet"], ["Cat", "claude", null], ["Cod", "codex", null]]) { const b = await call("POST", "/api/bots", { name, harness }); if (model) await call("PATCH", `/api/bots/${b.id}`, { model }); }
  const go = async () => { for (let i = 0; i < 200 && fs.existsSync(`${root}/go`); i++) await wait(20); fs.writeFileSync(`${root}/go`, ""); };
  return { url, root, go, call, get: (p) => call("GET", p), end: () => { botd.kill(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } };
}

async function scene([w, h], scheme) {
  const n = `${w}-${scheme}`, W = await world(), touch = w < 720, check = (c, m, x) => ok(c, `${n} ${m}`, x), errors = [];
  const c = await br.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, hasTouch: touch, isMobile: touch, reducedMotion: "reduce", serviceWorkers: "block" }), p = await c.newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e) => errors.push(String(e)));
  let reads = 0; p.on("request", (r) => { if (/\/api\/meetings\/\d+$/.test(r.url())) reads++; });
  const dlg = p.locator("dialog.mt[open]"), start = dlg.getByRole("button", { name: "Start" }), bridge = p.locator(".br-meet"), said = dlg.locator('[role="status"]');
  const box = (name) => dlg.getByRole("checkbox", { name: new RegExp(`^${name}`) });
  const axe = async (what) => { if (!process.env.AXE) return; if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE }); const v = await p.evaluate(async () => (await axe.run(document.querySelector("dialog.mt"))).violations.map((x) => `${x.id}: ${x.nodes.slice(0, 3).map((y) => y.target).join(" ")}`)); check(!v.length, `${what}: axe`, v.join("; ")); };
  const fits = async (what) => check(await p.evaluate(() => { const d = document.querySelector("dialog.mt"); return document.documentElement.scrollWidth <= innerWidth && d.scrollWidth <= d.clientWidth && (innerWidth > 720 || d.offsetWidth === innerWidth); }), `${what}: no sideways scroll`);
  const shot = (k) => p.screenshot({ path: `${S}/${k}-${n}.png` });
  const look = async (k) => { await fits(k); await axe(k); await shot(k); };
  try {
    await p.goto(W.url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item, .tabbar").first().waitFor();
    if (touch) await p.getByRole("button", { name: /^Bridge/ }).first().click(); else { await p.keyboard.press("Control+k"); await p.keyboard.type("meeting"); await p.getByRole("option", { name: /Ask in a meeting/ }).waitFor(); await p.keyboard.press("Enter"); await dlg.waitFor(); check(true, "opens from the palette"); await p.keyboard.press("Escape"); await dlg.waitFor({ state: "detached" }); await p.getByRole("button", { name: /^Bridge/ }).first().click(); }
    await bridge.waitFor(); check((await bridge.innerText()).trim() === "Meeting", "the Bridge has its button"); await shot("0-bridge");

    // Prepare: Start only with the plan on show, for exactly these Bots.
    await bridge.focus(); await p.keyboard.press("Enter"); await dlg.waitFor();
    check(await p.evaluate(() => document.activeElement?.getAttribute("name")) === "question", "the question has the focus");
    check(await start.isDisabled(), "Start is off at first");
    await p.keyboard.type("Blue or green?");
    check(await box("Cod").isDisabled() && /can't turn its tools off/.test(await dlg.locator(".mt-bots").innerText()), "who can't talk only is off, and says why");
    let hold; const held = new Promise((r) => (hold = r)); await p.route("**/api/meetings/plan*", async (r) => { await held; await r.continue(); });
    await box("Ann").focus(); await p.keyboard.press("Space"); check(await start.isDisabled(), "one Bot isn't enough");
    await box("Ben").focus(); await p.keyboard.press("Space"); await dlg.getByText("Working out what it takes…").waitFor(); check(await start.isDisabled(), "Start is off until the plan is on show");
    hold(); await dlg.getByText("4 turns, then minutes. At most 120K tokens, $1.12 at API prices.").waitFor(); check(await start.isEnabled(), "Start is on with it");
    await p.unroute("**/api/meetings/plan*");
    await box("Cat").check(); await dlg.getByText(/6 turns.*168K tokens, at a cost that isn't known/).waitFor(); check(!/\$/.test(await dlg.locator(".mt-plan").innerText()), "no model: no price, not $0"); await box("Cat").uncheck();
    await dlg.getByText(/^4 turns/).waitFor(); await look("1-prepare");
    // Closing keeps what is written, and stays on the Bridge.
    if (touch) await p.goBack(); else await p.keyboard.press("Escape");
    await dlg.waitFor({ state: "detached" }); await wait(300); check(await bridge.isVisible(), "Back closes the window, not the Bridge");
    await bridge.click(); await dlg.waitFor(); check(await dlg.getByLabel("Question").inputValue() === "Blue or green?" && await box("Ben").isChecked(), "what was written is still there");

    // At work.
    await start.click(); await dlg.getByText("Ann is thinking…").last().waitFor(); await W.go();
    await dlg.getByRole("heading", { name: /^Ann/ }).waitFor(); await said.filter({ hasText: "Ann has spoken. Ben is thinking…" }).waitFor({ state: "attached" }); check(!/\d/.test(await said.innerText()), "the numbers aren't announced");
    check(/3\.4K of at most 120K tokens, \$0\.02/.test(await dlg.innerText()), "what it used, over the most", await dlg.innerText()); await look("2-running");
    await wait(500); const before = reads; await wait(1000); check(reads === before, "nothing new: it isn't read again", `${reads - before} reads in a second`);
    await dlg.getByRole("button", { name: "Close" }).click(); await dlg.waitFor({ state: "detached" }); check(/Meeting, turn 2 of 4/.test(await bridge.innerText()), "closed, the button says where it is", await bridge.innerText()); await shot("3-bridge-running");
    check(await p.evaluate(() => { const m = document.querySelector(".br-meet").getBoundingClientRect(); return [...document.querySelectorAll(".bridge .view-head :is(h1, .nums, .view-sub)")].every((e) => { const g = document.createRange(); g.selectNodeContents(e); const r = g.getBoundingClientRect(); return r.right <= m.left || r.bottom <= m.top || r.top >= m.bottom; }); }), "and covers neither the title nor the numbers");
    await p.locator(".node:visible", { hasText: "Ben" }).filter({ hasText: "In a meeting" }).waitFor(); check(true, "the map says who speaks");
    await p.reload(); await p.locator(".nav-item, .tabbar").first().waitFor({ state: "attached" }); await wait(500); if (!(await bridge.isVisible())) await p.getByRole("button", { name: /^Bridge/ }).first().click();
    await bridge.filter({ hasText: "turn 2 of 4" }).waitFor(); await bridge.click(); await dlg.getByText("Ben is thinking…").last().waitFor(); check(true, "after a reload it goes on being followed");
    await dlg.getByRole("button", { name: "Close" }).click(); await dlg.waitFor({ state: "detached" }); await wait(300);
    for (let i = 0; i < 4; i++) await W.go();
    await p.getByText("The meeting's minutes are ready.").waitFor(); check((await bridge.innerText()).trim() === "Meeting", "over: the button is itself again"); await p.getByRole("button", { name: "Open", exact: true }).click();

    // The minutes.
    await dlg.getByRole("heading", { name: "Recommendation" }).waitFor(); check(!(await p.evaluate(() => window.pwned)) && !(await dlg.locator(".prose img").count()), "what they write is only text");
    check(await dlg.getByText("Nothing here was verified by a tool.").isVisible() && !(await dlg.getByText("round 1").first().isVisible()), "the minutes first, what was said folded"); await look("4-minutes");
    await dlg.getByText("What was said").click(); check(await dlg.locator(".mt-turns > li").count() === 4, "4 turns");
    const main = (await W.get("/api/bots")).find((b) => b.primary), sent = (await W.get(`/api/bots/${main.id}/messages`)).length;
    await dlg.getByRole("button", { name: "Give it to a Bot" }).click(); await dlg.waitFor({ state: "detached" }); const field = p.locator("textarea:visible").first(); await field.waitFor(); await wait(500);
    check(/Blue or green\?[\s\S]*Recommendation/.test(await field.inputValue()), "the minutes are a draft for the main Bot", await field.inputValue()); check((await W.get(`/api/bots/${main.id}/messages`)).length === sent, "and nothing was sent"); await shot("5-draft");

    // One that fails, from the list.
    await field.fill(""); if (touch) { for (let i = 0; i < 3 && !(await p.getByRole("button", { name: /^Bridge/ }).first().isVisible()); i++) { await p.goBack(); await wait(300); } } await p.getByRole("button", { name: /^Bridge/ }).first().click();
    fs.writeFileSync(`${W.root}/tool`, ""); await bridge.click(); await dlg.getByRole("heading", { name: "Past meetings" }).waitFor(); await dlg.getByRole("button", { name: /Blue or green/ }).click(); await dlg.getByRole("button", { name: "Ask again" }).click();
    check(await dlg.getByLabel("Question").inputValue() === "Blue or green?", "Ask again fills the form"); await dlg.getByText(/^4 turns/).waitFor(); await start.click();
    await dlg.getByText(/Failed: It must only talk/).waitFor(); check(true, "a tool: it says why it ended"); await look("6-failed");
    // Refused by the server: the reason shows, and the question stays.
    await dlg.getByRole("button", { name: "Ask again" }).click(); await dlg.getByText(/^4 turns/).waitFor(); await p.route("**/api/meetings", (r) => (r.request().method() === "POST" ? r.fulfill({ status: 409, json: { error: "Every place for tasks is taken: try again when one ends" } }) : r.continue()));
    await start.click(); await dlg.getByRole("alert").getByText("Every place").waitFor(); check(await dlg.getByLabel("Question").inputValue() === "Blue or green?", "refused: the question stays"); await p.unroute("**/api/meetings");
    // Stop, without minutes.
    fs.rmSync(`${W.root}/tool`); await start.click(); await dlg.getByText("Ann is thinking…").last().waitFor(); await dlg.getByRole("button", { name: "Stop", exact: true }).click(); await dlg.getByText("Stopped, without minutes").waitFor(); check(true, "Stop ends it");
    check(!errors.length, "no errors in the page", errors.join("; "));
  } catch (e) { ok(false, `${n} scene`, e.stack); await p.screenshot({ path: `${S}/FAIL-${n}.png` }).catch(() => {}); }
  finally { await c.close(); W.end(); }
}
/** The same meeting in the Office (ADR 0030): what the real server tells is enough to see who is at the table and who speaks. */
async function office() {
  const W = await world(), c = await br.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "dark", reducedMotion: "reduce" }), p = await c.newPage(), errors = []; await c.addInitScript(() => localStorage.setItem("officeMorning", "off")); p.setDefaultTimeout(15000); p.on("pageerror", (e) => errors.push(String(e)));
  const st = (name, want) => p.locator(`.office .bot[data-st="${want}"]`).filter({ has: p.locator(".nm", { hasText: name }) }).waitFor(), table = p.locator('li[data-thing="#meeting"] .tag'), says = (text) => table.filter({ hasText: text }).waitFor({ state: "attached" });
  try {
    await W.call("PUT", "/api/settings", { office: true }); const bots = await W.get("/api/bots"), ids = ["Ann", "Ben"].map((n) => bots.find((b) => b.name === n).id);
    await p.goto(W.url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item", { hasText: "Office" }).click(); await says("No meeting yet"); ok(true, "Office: no meeting yet");
    const { id } = await W.call("POST", "/api/meetings", { question: "Blue or zebra?", material: "", bots: ids }); await st("Ann", "speaking"); await st("Ben", "meeting"); await says("Ann speaks, turn 1 of 4"); const at = await p.$$eval("li[data-spot]", (l) => l.filter((e) => +e.style.getPropertyValue("--x") < 170).map((e) => e.querySelector(".nm").innerText.replace(/\W/g, "")).sort().join()); /* the room is 170 wide, the lounge comes after it */ ok(at === "Ann,Ben", "Office: both are at the table, and Ann speaks", at);
    await W.go(); await st("Ben", "speaking"); await st("Ann", "meeting"); await says("Ben speaks, turn 2 of 4"); ok(true, "Office: the turn passes"); await p.screenshot({ path: `${S}/7-office.png` });
    for (let i = 0; i < 3; i++) await W.go(); await says("Writing the minutes"); await st("Ann", "meeting"); ok(!(await p.locator('.bot[data-st="speaking"]').count()), "Office: nobody speaks while the minutes are written"); ok(!(await p.locator("#main").innerHTML()).includes("zebra"), "Office: the question isn't in it");
    await W.go(); await says("Last meeting"); await p.locator('li[data-thing="#meeting"] .thing').click(); await p.getByRole("button", { name: "Read the minutes" }).click(); await p.locator("dialog.mt[open]").getByRole("heading", { name: "Recommendation" }).waitFor(); ok((await W.get(`/api/meetings/${id}`)).state === "done" && !errors.length, "Office: the minutes open from the table", errors.join("; "));
  } catch (e) { ok(false, "Office scene", e.stack); await p.screenshot({ path: `${S}/FAIL-office.png` }).catch(() => {}); }
  finally { await c.close(); W.end(); }
}
await Promise.all([office(), scene([390, 844], "light"), scene([390, 844], "dark"), scene([1280, 800], "light"), scene([1280, 800], "dark")]);
await br.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
