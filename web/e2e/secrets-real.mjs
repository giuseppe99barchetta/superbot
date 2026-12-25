// The card that asks for a secret, its field, and the list in Settings (ADR 0027), against a real botd: its own HOME and DATA, a fake harness. Each screen size has its own server, all at once.
// Run: BOTD=<botd> PW=<playwright/index.mjs> [AXE=<axe.min.js>] [SHOTS=dir] node e2e/secrets-real.mjs   (needs `vite build`; botctl next to botd; jq)
import { spawn, execFileSync } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
const { chromium } = await import(process.env.PW ?? "playwright");
const PASS = "pw-real-test", MARK = "zq7marker-value-0123456789", S = process.env.SHOTS ?? "shots", dist = new URL("../dist", import.meta.url).pathname; fs.mkdirSync(S, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : x); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Past the fade of a dialog, however long it takes here: halfway its colours have less contrast, and it moves under a tap. */
const still = (p) => p.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))));
const br = await chromium.launch();

async function world(password = PASS) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "secr-")); fs.mkdirSync(`${root}/bin`);
  fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash
IFS= read -r L; P=$(printf %s "$L" | jq -r .message.content); printf '%s\\n' "$P" >> ${root}/prompts
R=ok; case "$P" in *"Look up"*) botctl secret ask TMDB_KEY "To look up films on TMDB" > ${root}/asked 2>&1; R=$(botctl secret run TMDB_KEY -- sh -c 'echo "key $TMDB_KEY"' 2>&1);; esac
jq -cn --arg t "$R" '{type:"assistant",message:{content:[{type:"text",text:$t}]}}'; echo '{"type":"result","is_error":false}'
`, { mode: 0o755 });
  const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const log = fs.openSync(`${root}/log`, "w");
  const botd = spawn(process.env.BOTD, [], { cwd: root, stdio: ["ignore", log, log], env: { PATH: `${root}/bin:${path.dirname(process.env.BOTD)}:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, WEB_DIR: dist, PORT: `${port}`, AUTH_PASSWORD: password, SCREENS: "off" } });
  const url = `http://127.0.0.1:${port}`, head = { authorization: "Basic " + Buffer.from(`user:${PASS}`).toString("base64"), "content-type": "application/json" };
  for (let i = 0; i < 100; i++) { try { await fetch(url + "/healthz"); break; } catch { await wait(50); } }
  const get = async (p) => (await fetch(url + p, { headers: head })).json();
  if (password) for (const name of ["Developer", "Reviewer", "Research", "Designer", "Architect", "SysAdmin", "Business", "Personal", "Domotica"]) await fetch(url + "/api/bots", { method: "POST", headers: head, body: JSON.stringify({ name }) });
  return { url, root, get, bots: await get("/api/bots"), end: () => { botd.kill(); fs.rmSync(root, { recursive: true, force: true }); } };
}

async function scene([w, h], scheme) {
  const n = `${w}-${scheme}`, W = await world(), touch = w < 720, check = (c, m, x) => ok(c, `${n} ${m}`, x), errors = [];
  // no service worker: now and then Playwright doesn't see a request of a page it controls, and `route` can't hold it
  const c = await br.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, hasTouch: touch, isMobile: touch, reducedMotion: "reduce", serviceWorkers: "block" }), p = await c.newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e) => errors.push(String(e)));
  const d = p.locator("dialog.dlg[open]", { hasText: "Save a secret" }), nameF = d.getByLabel("Name"), valueF = d.getByLabel("Value"), go = d.locator("footer .dlg-go");
  const paste = (text) => valueF.evaluate((el, text) => { const t = new DataTransfer(); t.setData("text/plain", text); el.focus(); if (el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: t, bubbles: true, cancelable: true }))) document.execCommand("insertText", false, text); }, text);
  const axe = async (what, on) => { if (!process.env.AXE) return; await still(p); if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE }); const v = await p.evaluate(async (on) => (await axe.run((on && document.querySelector(on)) ?? document.querySelector("dialog.dlg[open]") ?? document.querySelector("dialog[open]"))).violations.map((x) => `${x.id}: ${x.nodes[0].target}`), on); check(!v.length, `${what}: axe`, v.join("; ")); };
  const seen = (l) => l.evaluate((e) => { const r = e.getBoundingClientRect(), t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return r.top >= 0 && r.bottom <= innerHeight && (e === t || e.contains(t)); });
  const wide = () => p.evaluate(() => { const x = document.querySelector("dialog.dlg[open]") ?? document.documentElement; return x.scrollWidth <= x.clientWidth && document.documentElement.scrollWidth <= innerWidth; });
  try {
    await p.goto(W.url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item, .tabbar").first().waitFor();
    if (!(await p.locator(".composer").isVisible())) await p.locator(".bot-row").first().click();
    await p.locator(".composer textarea").waitFor(); const bar = await p.evaluate(() => [...document.querySelectorAll(".composer-bar > button.btn-icon")].filter((b) => b.offsetParent).map((b) => b.getBoundingClientRect().width));
    check(bar.every((x) => x >= (touch ? 44 : 36)) && await wide() && !(await p.locator(".composer").getByRole("button", { name: /secret/i }).count()), "no key button in the chat, and its icons keep their size", bar.join());

    // The Bot asks: a card, whose button opens the field.
    await p.locator(".composer textarea").fill("Look up a film"); await p.locator(".composer .send").click();
    const ask = p.locator(".messages .ask", { hasText: "To look up films on TMDB" }), enter = ask.getByRole("button", { name: "Enter TMDB_KEY" }); await enter.waitFor(); await wait(400);
    check(/Secret/.test(await ask.innerText()) && !(await ask.getByRole("button", { name: "Open screen" }).count()) && await enter.evaluate((e, h) => e.getBoundingClientRect().height >= h, touch ? 44 : 36) && await wide(), "the card asks for it"); await axe("card", ".ask"); await p.screenshot({ path: `${S}/C-card-${n}.png` });
    await enter.click(); await d.waitFor(); await wait(150);
    check(await nameF.inputValue() === "TMDB_KEY" && await nameF.evaluate((e) => e.readOnly) && await valueF.evaluate((e) => e === document.activeElement) === !touch, "the name is the Bot's; the keyboard doesn't come up on a phone");
    check(await d.locator("input[type=checkbox]:checked").count() === 1 && await d.locator("label", { hasText: "Assistant" }).locator("input").isChecked(), "the Bot that asks is ticked");
    await p.keyboard.press("Escape"); await d.waitFor({ state: "detached" }); check(await enter.isVisible() && await enter.evaluate((e) => e === document.activeElement), "Esc: the card still waits, and has the focus");
    await enter.click(); await d.waitFor(); await paste(MARK); await p.screenshot({ path: `${S}/C-ask-${n}.png` });

    // The server fails: everything stays, then the same goes through.
    await d.locator("label", { hasText: "Developer" }).click();
    await p.route("**/api/secrets/TMDB_KEY", (r) => r.fulfill({ status: 500, json: { error: "Couldn't change the secret on the server's disk. Nothing was changed." } })); await go.click(); await d.locator(".send-error").waitFor();
    check(await valueF.inputValue() === MARK && await seen(go), "a failure keeps what was pasted"); await p.screenshot({ path: `${S}/C-error-${n}.png` }); await p.unroute("**/api/secrets/TMDB_KEY");
    await go.click(); await d.waitFor({ state: "detached" }); await p.locator(".toast", { hasText: "Saved TMDB_KEY" }).waitFor();
    const kept = async (what) => { const at = await p.evaluate((m) => Object.entries({ local: JSON.stringify({ ...localStorage }), session: JSON.stringify({ ...sessionStorage }), html: document.documentElement.outerHTML, url: location.href, fields: [...document.querySelectorAll("input,textarea")].map((e) => e.value).join() }).filter(([, v]) => v.includes(m)).map(([k]) => k).join(), MARK); check(!at, `${what}: the page keeps nothing of it`, at); };
    await kept("saved");
    const read = (f) => JSON.parse(fs.readFileSync(f, "utf8").split("\n")[1]), file = (k) => `${W.root}/data/secrets/${k}.superbot-secret`, on = () => read(file("TMDB_KEY")); check(on().value === MARK && on().bots.length === 2, "in its file, trimmed, for two Bots");
    await ask.getByText("Saved TMDB_KEY").waitFor(); await p.screenshot({ path: `${S}/C-saved-${n}.png` }); await p.getByText("key [TMDB_KEY]").first().waitFor(); check(true, "the Bot went on, used it and didn't see it"); check(/The user answered: Saved TMDB_KEY/.test(fs.readFileSync(`${W.root}/asked`, "utf8")), "its command got the answer");

    // Settings.
    await p.reload().catch((e) => { if (!/ERR_ABORTED/.test(e.message)) throw e; }); /* now and then on a phone size, cause not known; the page is there all the same, and what follows waits for it */ await p.locator(".nav-item:visible, .composer:visible").first().waitFor(); await wait(300);
    const back = p.getByRole("button", { name: "Back to Bots" }), sets = p.getByRole("button", { name: "Settings", exact: true });
    for (let i = 0; i < 40 && !(await sets.isVisible()); i++) { if (await back.isVisible()) await back.click(); await wait(100); } await sets.click(); if (await p.locator("#set-back").isVisible()) await p.locator("#set-back").click(); await p.locator("#set-go-secrets").click(); const sec = p.locator("#set-secrets"); await sec.getByText("TMDB_KEY").waitFor(); const key = sec.getByRole("button", { name: "Add secret" });

    await key.click(); await d.waitFor(); await wait(150);
    check(await nameF.evaluate((e) => e === document.activeElement) === !touch, "the keyboard doesn't come up on a phone"); check(await valueF.evaluate((e) => e.type === "password" || getComputedStyle(e).webkitTextSecurity === "disc"), "the value is masked");
    check(await d.locator("input[type=checkbox]:checked").count() === 0, "no Bot is ticked");
    check(await d.locator("input[type=checkbox]").count() === 10 && await seen(go) && await seen(d.getByRole("button", { name: "Cancel" })), "ten Bots, and the buttons in sight"); check(await go.isDisabled(), "nothing to save yet");
    await nameF.pressSequentially("tmdb-key"); check(await nameF.inputValue() === "TMDB_KEY", "the name in shape"); await nameF.evaluate((e) => e.setSelectionRange(4, 4)); await p.keyboard.type("x"); check(await nameF.evaluate((e) => e.value === "TMDBX_KEY" && e.selectionStart === 5), "the caret stays"); await nameF.fill("bot_x"); await valueF.focus(); check(await d.getByText("This name is reserved.").isVisible(), "a reserved name is told"); await nameF.fill("NEW_KEY");
    await paste("-----BEGIN\nabc\n"); check(await valueF.inputValue() === "" && await d.getByText("Only one-line values").isVisible(), "several lines are refused"); await valueF.fill("7"); check(await d.getByText("1 character", { exact: true }).isVisible(), "one character will do"); await valueF.fill(""); await paste("-----BEGIN\nabc\n"); await axe("error"); await p.screenshot({ path: `${S}/C-lines-${n}.png` });
    await paste(`  ${MARK}\n`); check(await d.getByText(`${MARK.length} characters`).isVisible(), "the count", await d.innerText());
    check(await go.isDisabled() && await d.getByText("Pick at least one Bot.").isVisible(), "no Bot, no save"); await d.locator("label", { hasText: "Assistant" }).click(); check(await go.isEnabled(), "and one is enough"); await d.locator("label", { hasText: "Developer" }).click();
    check(await wide(), "no sideways scroll"); await axe("filled"); await p.screenshot({ path: `${S}/C-dialog-${n}.png` });
    if (!touch) { await p.mouse.click(5, 5); await wait(100); check(await d.isVisible(), "a click outside doesn't close it"); }
    for (const [how, f] of [["Cancel", () => d.getByRole("button", { name: "Cancel" }).click()], ["Esc", () => p.keyboard.press("Escape")]]) { await valueF.fill(MARK); await f(); await d.waitFor({ state: "detached" }); check(await key.evaluate((e) => e === document.activeElement), `${how}: the focus goes back`); await key.click(); check(await valueF.inputValue() === "", `${how}: the value is gone`); } await d.getByRole("button", { name: "Cancel" }).click(); await d.waitFor({ state: "detached" });

    // The same name again: told, with its Bots; and one saved meanwhile elsewhere.
    await key.click(); await nameF.fill("TMDB_KEY"); await d.getByText("Replaces the value saved on").waitFor(); check(await go.innerText() === "Replace" && await d.locator("input[type=checkbox]:checked").count() === 2, "Replace, with the Bots it has"); await axe("replace"); await p.screenshot({ path: `${S}/C-replace-${n}.png` });
    await nameF.fill("TMDB_KEY2"); check(await d.locator("input[type=checkbox]:checked").count() === 0 && await go.innerText() === "Save secret", "another name: as before");
    await p.evaluate((b) => fetch("/api/secrets/TMDB_KEY2", { method: "PUT", headers: { "x-requested-with": "SuperBot" }, body: JSON.stringify({ value: "elsewhere", bots: b }) }), W.bots.map((b) => b.id));
    await d.locator("label", { hasText: "Assistant" }).click(); await paste(MARK + "2"); await go.click(); await d.getByText("Replaces the value saved on").waitFor(); check(await valueF.inputValue() === MARK + "2" && await d.locator("input[type=checkbox]:checked").count() === 1, "taken meanwhile: nothing to paste again, the Bots as ticked"); await go.click(); await d.waitFor({ state: "detached" }); check(read(file("TMDB_KEY2")).value === MARK + "2", "replaced"); await sec.getByText("TMDB_KEY2").waitFor();

    check(await sec.locator("li").count() === 2 && /Assistant/.test(await sec.innerText()) && !(await sec.innerText()).includes(MARK), "the list: names, Bots, dates"); check(await p.evaluate(() => { const b = document.querySelector(".set-body"); return b.scrollWidth <= b.clientWidth; }), "settings: no sideways scroll"); await axe("settings"); await p.screenshot({ path: `${S}/C-settings-${n}.png` });
    await sec.getByRole("button", { name: "Replace TMDB_KEY", exact: true }).click(); await d.getByText("Replaces the value").waitFor(); check(await nameF.inputValue() === "TMDB_KEY" && await valueF.inputValue() === "", "Replace from the list: the value is asked again"); await p.keyboard.press("Escape"); await d.waitFor({ state: "detached" }); check(await sec.isVisible(), "Esc closes only it");
    for (const k of ["TMDB_KEY2", "TMDB_KEY"]) { await sec.getByRole("button", { name: `Delete ${k}`, exact: true }).click(); const q = p.locator(".dlg-confirm[open]"); await q.getByText(`Delete ${k}?`).waitFor(); await q.getByRole("button", { name: "Delete", exact: true }).click(); await sec.getByText(k, { exact: true }).waitFor({ state: "detached" }); }
    check(await sec.getByText("No secrets saved.").isVisible() && !fs.existsSync(file("TMDB_KEY")) && await sec.getByRole("button", { name: "Add secret" }).evaluate((e) => e === document.activeElement), "deleted, and the focus has a place");
    await kept("at the end"); let left = ""; try { left = execFileSync("grep", ["-rlF", "--", MARK, W.root]).toString(); } catch { /* none */ } check(!left, "nowhere in the server's folder", left);
    check(!errors.length, "no page errors", errors.join("; "));
  } catch (e) { check(false, "stopped", e.message.split("\n").slice(0, 4).join(" | ")); await p.screenshot({ path: `${S}/fail-C-${n}.png` }); } finally { await c.close(); W.end(); }
}
async function late() { // the list of what is saved comes after the user has chosen who can use it: the choice stays
  const W = await world(), c = await br.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: "block" }), p = await c.newPage(); p.setDefaultTimeout(15000);
  const [ann, dev] = ["Assistant", "Developer"].map((n) => W.bots.find((b) => b.name === n).id), d = p.locator("dialog.dlg[open]", { hasText: "Save a secret" }), box = (n) => d.locator("label", { hasText: n }), ticked = () => d.locator("input[type=checkbox]:checked").evaluateAll((l) => l.map((e) => e.value).sort().join());
  try {
    await p.goto(W.url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".bot-row").first().click(); await p.locator(".composer textarea").waitFor();
    await p.evaluate((b) => fetch("/api/secrets/TMDB_KEY", { method: "PUT", headers: { "x-requested-with": "SuperBot" }, body: JSON.stringify({ value: "before", bots: [b] }) }), dev);
    let release; const hold = () => { const gate = new Promise((r) => (release = r)); return p.route("**/api/secrets", async (r) => { await gate; await r.continue(); }, { times: 1 }); }, told = d.getByText("Replaces the value saved on");
    await p.locator(".composer textarea").fill("Look up a film"); await p.locator(".composer .send").click(); const enter = p.locator(".messages .ask").getByRole("button", { name: "Enter TMDB_KEY" });
    await hold(); await enter.click(); await d.waitFor(); release(); await told.waitFor(); ok(await ticked() === [ann, dev].sort().join(), "late list, nothing chosen: the Bots it has and the one that asks", await ticked());
    await p.keyboard.press("Escape"); await d.waitFor({ state: "detached" }); await hold(); await enter.click(); await d.waitFor();
    await still(p); await box("Assistant").uncheck(); await box("Developer").check(); const early = await told.count(); release(); await told.waitFor(); await wait(100); ok(!early && await ticked() === dev, "late list: the Bot the user left out stays out", `${early ? "the list came early; " : ""}${await ticked()}`);
    await d.getByLabel("Value").fill(MARK); await d.locator("footer .dlg-go").click(); await d.waitFor({ state: "detached" }); const saved = (await p.evaluate(() => fetch("/api/secrets").then((r) => r.json())))[0];
    ok(saved.bots.join() === dev, "saved only for the Bot chosen", saved.bots.join()); ok(await enter.isVisible(), "the card of the Bot left out still waits");
  } catch (e) { ok(false, "late list: stopped", e.message.split("\n")[0]); } finally { await c.close(); W.end(); }
}
async function bare() { // no password: no way in
  const W = await world(""), p = await br.newPage({ viewport: { width: 1280, height: 800 } }); p.setDefaultTimeout(15000);
  try { await p.goto(W.url); await p.locator(".bot-row").first().click(); await p.locator(".composer").waitFor(); ok((await fetch(W.url + "/api/secrets")).status === 403, "no password: 403"); }
  catch (e) { ok(false, "no password: stopped", e.message.split("\n")[0]); } finally { await p.close(); W.end(); }
}
const only = process.argv[2];
const all = [[[320, 640], "light"], [[375, 667], "light"], [[390, 844], "light"], [[390, 844], "dark"], [[1280, 800], "light"], [[1280, 800], "dark"]].filter(([s]) => !only || s[0] === +only);
await Promise.all([...all.map((s) => scene(...s)), bare(), late()]);
await br.close(); console.log(fails ? `${fails} failed` : "all ok"); process.exit(fails ? 1 : 0);
