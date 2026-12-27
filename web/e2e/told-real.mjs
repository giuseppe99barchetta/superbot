// What the app tells you, against a REAL botd in an isolated HOME/DATA (never production) behind a proxy that can go mute ("hang": accepted, then silence):
// where a reply goes, a Stop only when asked for, failures in sight, who waits first, an error with its way out, Back one step at a time.
// BOTD = path of the botd binary; PW = path of playwright; SHOTS = screenshot folder, DIST = another build of the page, ONLY = one section (all optional). About a minute.
import fs from "node:fs"; import http from "node:http"; import net from "node:net"; import os from "node:os"; import path from "node:path"; import { spawn } from "node:child_process"; import { DatabaseSync } from "node:sqlite";
const { chromium } = await import(process.env.PW ?? "playwright");
const PASS = "pw-real-test", root = fs.mkdtempSync(path.join(os.tmpdir(), "toldreal-")), shots = process.env.SHOTS, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
fs.mkdirSync(`${root}/bin`); fs.writeFileSync(`${root}/bin/claude`, `#!/bin/sh
case "$*" in *"-p /usage"*) echo '{}'; exit;; esac
read -r l
case "$l" in
*"stay busy"*) printf '{"type":"assistant","message":{"content":[{"type":"text","text":"On it."}]}}\\n'; exec sleep 100;;
*"break now"*) printf '{"type":"result","is_error":true,"result":"API Error: 529 overloaded_error"}\\n'; exit 1;;
*"ask me"*) cat ${root}/q.json;;
*) printf '{"type":"assistant","message":{"content":[{"type":"text","text":"It is ready. Shall I merge it?"}]}}\\n';;
esac
echo '{"type":"result","is_error":false}'
`, { mode: 0o755 });
fs.writeFileSync(`${root}/q.json`, JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: 'One thing first.\n```question\n{"title": "Which name?", "options": ["2.4", "3.0"]}\n```' }] } }) + "\n");
const port = await free(), fronts = []; while (fronts.length < 17) { const f = await free(); if (f !== port && !fronts.includes(f)) fronts.push(f); }
const direct = `http://127.0.0.1:${port}`, proxies = [];
const env = { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, WEB_DIR: process.env.DIST ?? new URL("../dist", import.meta.url).pathname, LOAD_PROC_DIR: root,
  PORT: `${port}`, ALLOWED_HOSTS: ["127.0.0.1", ...fronts.map((f) => `127.0.0.1:${f}`)].join(), AUTH_PASSWORD: PASS, SCREENS: "off", RECALL: "off", BACKUP_HOURS: "0" };
const botd = spawn(process.env.BOTD, [], { cwd: root, stdio: "ignore", env }); process.on("exit", () => botd.kill());
async function line() {
  const at = fronts.pop(), n = { mode: "ok", base: `http://127.0.0.1:${at}` };
  const proxy = http.createServer((q, r) => {
    if (n.mode === "hang") return;
    const up = http.request({ host: "127.0.0.1", port, path: q.url, method: q.method, headers: q.headers }, (a) => { r.writeHead(a.statusCode, a.headers); r.flushHeaders(); a.on("data", (d) => { if (n.mode !== "hang") r.write(d); }); a.on("end", () => { if (n.mode !== "hang") r.end(); }); });
    up.on("error", () => r.destroy()); q.pipe(up); r.on("close", () => up.destroy());
  });
  proxies.push(proxy); await new Promise((r) => proxy.listen(at, "127.0.0.1", r)); return n;
}
const auth = { authorization: "Basic " + Buffer.from(`:${PASS}`).toString("base64"), "content-type": "application/json" };
const get = async (p) => (await fetch(direct + p, { headers: auth })).json(), send = (method, p, b) => fetch(direct + p, { method, headers: auth, body: JSON.stringify(b) }), post = (id, text) => send("POST", `/api/bots/${id}/messages`, { text });
let fails = 0; const ok = (c, m, more = "") => { console.log(c ? "ok  " : "FAIL", m, c ? "" : more); if (!c) fails++; };
const within = async (ms, f) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f().catch(() => false)) return true; await sleep(100); } return false; };
await within(15_000, async () => (await get("/api/bots")).length); await send("PUT", "/api/settings", { office: true });
const NAMES = { reply: "Mara", busy: "Research", spec: "Specs", broken: "Gus", home: "Home", errs: "Sysadmin", waits: "Walter", more: "Zed" }, now = Date.now(), lead = (await get("/api/bots"))[0].id;
const db = new DatabaseSync(`${root}/data/app.sqlite`); db.exec("PRAGMA busy_timeout=5000");
Object.entries(NAMES).forEach(([id, n], i) => { db.prepare("INSERT INTO bots (id,name,color,shape,harness,created_at) VALUES (?,?,'#4aa3ff','bean','claude',?)").run(id, n, now + i); fs.mkdirSync(`${root}/data/bots/${id}`, { recursive: true }); fs.writeFileSync(`${root}/data/bots/${id}/MEMORY.md`, `# ${n}\n`); });
db.prepare("INSERT INTO messages (id,bot_id,role,text,status,created_at,from_bot,thread_id,error) VALUES (900,'spec','peer','Collect the prices','done',?,?,900,0)").run(now - 9e5, lead);
db.prepare("INSERT INTO tasks (id,bot_id,asker_id,origin_id,status,title,error,created_at,started_at,finished_at) VALUES (900,'spec',?,900,'failed','Collect the prices','HTTP 429',?,?,?)").run(lead, now - 9e5, now - 8e5, now - 7e5); db.close();
await post("reply", "Import the orders"); await post("busy", "stay busy please"); await post("errs", "break now"); await post("broken", "break now"); await post("waits", "ask me the name");
const bot = async (id) => (await get("/api/bots")).find((b) => b.id === id);
ok(await within(20_000, async () => (await bot("busy")).working && (await bot("waits")).attention === "wait" && (await bot("errs")).attention === "err" && (await bot("broken")).attention === "err" && (await get("/api/bots/reply/messages")).at(-1).role === "bot"), "the world is ready");

const br = await chromium.launch(), PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, wide = (width) => ({ viewport: { width, height: 800 } });
async function open(n, o = PHONE, init) {
  const c = await br.newContext({ ...o, serviceWorkers: "block" }); await c.addInitScript(() => localStorage.setItem("officeMorning", "off")); if (init) await c.addInitScript(init);
  const p = await c.newPage(); p.setDefaultTimeout(12_000); await p.goto(n.base, { timeout: 30_000 }); await p.locator("input[type=password]").fill(PASS); await p.locator(".go").click(); await p.locator(".bot-row").first().waitFor(); await sleep(400); return p;
}
const shot = (p, name) => shots && p.screenshot({ path: path.join(shots, `${name}.png`) }), nav = (p, t) => p.locator(".nav-item", { hasText: t }).click(), row = (p, id) => p.locator(`.bot-row[data-id="${id}"]`).click();
const settings = async (p, id) => { await p.locator(".side").getByRole("button", { name: "Settings", exact: true }).click(); await p.locator(`#set-go-${id}`).click(); await sleep(300); };
const back = (p) => p.evaluate(() => dispatchEvent(new Event("online"))); // the network is back: what the browser says

const sections = {
  async reply() {
    const p = await open(await line()); await row(p, "reply"); const field = p.locator(".composer textarea"), go = p.locator(".to.answer"), said = () => get("/api/bots/reply/messages");
    const one = (await said())[0].thread, seen = await go.waitFor({ timeout: 3000 }).then(() => true, () => false); ok(seen && /^Reply: Import the orders/.test((await go.innerText()).trim()), "a Bot asked in words: one press answers there"); if (!seen) return;
    ok(/New thread/.test(await p.locator(".to-row").innerText()), "the default is still a new thread"); await shot(p, "reply-390"); ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth) && (await go.boundingBox()).height >= 44, "390: it fits, and it is 44 px");
    await go.tap(); ok(!(await go.count()) && await field.evaluate((e) => e === document.activeElement), "pressed: it is chosen, and you write"); await field.fill("Yes, merge it"); await p.locator(".send").tap();
    ok(await within(8000, async () => (await said()).filter((m) => m.role === "bot").length === 2) && (await said()).every((m) => m.thread === one), "the answer is in the same thread", JSON.stringify((await said()).map((m) => [m.role, m.thread])));
    await go.waitFor(); await field.fill("Another thing"); await p.locator(".send").tap(); ok(await within(8000, async () => (await said()).some((m) => m.text === "Another thing" && m.thread === m.id)), "not pressed: a new thread, as before");
  },
  async stop() {
    const p = await open(await line(), wide(1440)), dlg = p.locator("dialog[open]"), rows = async (q) => { await p.keyboard.press("Control+k"); await p.keyboard.type(q); await sleep(900); const l = await dlg.locator("[role=option]").allInnerTexts(); return l.map((x) => x.replace(/\s+/g, " ").trim()); }, shut = () => p.keyboard.press("Escape");
    for (const q of ["", "spec", "rsch"]) { const l = await rows(q); ok(!l.some((x) => /^Stop/.test(x)), `"${q}": no Stop`, l.join(" | ")); if (q === "spec") await shot(p, "palette-spec-1440"); await shut(); await sleep(150); }
    const l = await rows("research"); ok(l.length > 1 && /Stop Research/.test(l.at(-1)) && l.filter((x) => /^Stop/.test(x)).length === 1, "the Bot's name: Stop is the last one", l.join(" | ")); await shot(p, "palette-research-1440");
    const stop = () => dlg.locator("[role=option]", { hasText: "Stop Research" }).click(); await stop(); const sure = p.locator(".dlg-confirm[open]"), asked = await sure.waitFor({ timeout: 3000 }).then(() => true, () => false); ok(asked, "it asks first"); if (!asked) return;
    await sleep(400); await shot(p, "palette-confirm-1440"); await p.keyboard.press("Escape"); await sleep(500); ok((await bot("busy")).working, "Esc: the Bot still works");
    await rows("stop res"); await stop(); await sure.getByRole("button", { name: "Stop Research" }).click(); ok(await within(8000, async () => !(await bot("busy")).working), "said yes: it stops");
  },
  async failed() {
    const n = await line();
    for (const [o, w] of [[PHONE, 390], [wide(1100), 1100]]) { const p = await open(n, o); await nav(p, "Bridge"); await p.locator(".nums [data-k=run]").waitFor(); const f = p.locator(".nums [data-k=fail]"); await shot(p, `bridge-${w}`); const there = await f.isVisible(); ok(there && /1 failed/.test((await f.innerText()).replace(/\s+/g, " ")), `${w}: the Bridge's head tells what failed`); ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${w}: no sideways scroll`); if (there) { await f.click(); ok(await p.locator(".tl").getByText("Collect the prices").first().isVisible().catch(() => false) || await within(3000, () => p.locator(".tl").getByText("Collect the prices").first().isVisible()), `${w}: and opens it`); } await p.context().close(); }
    const p = await open(n, wide(1280)); await nav(p, "Office"); const head = p.locator(".of-head .of-need", { hasText: "failed" }); await head.waitFor(); await sleep(500); await head.click(); const all = p.getByRole("button", { name: /^Dismiss all/ }), num = async (l) => +/\d+/.exec(await l.innerText())[0]; await all.waitFor(); await shot(p, "office-1280");
    ok(await within(5000, async () => { const a = await num(head); return a >= 3 && a === await num(all); }), "the Office counts once: a task and two answers in a chat (one more if another section retried)", `${await head.innerText()} / ${await all.innerText()}`);
  },
  async order() {
    const p = await open(await line()), ids = () => p.locator(".bot-row").evaluateAll((l) => l.map((e) => e.dataset.id)); let l = await ids(); await shot(p, "list-390");
    ok(l[0] === "waits" && l.slice(1, 3).sort().join() === "broken,errs" && l[3] === lead, "phone: who waits first, then who failed, then the usual order", l.join());
    await post("more", "ask me the name"); ok(await within(8000, async () => (await p.locator('.bot-row[data-id="more"]').getAttribute("data-st")) === "wait"), "another one waits"); await sleep(400); ok((await ids()).join() === l.join(), "nothing moves while you read", (await ids()).join());
    await row(p, "home"); await sleep(700); await p.evaluate(() => history.back()); await sleep(900); l = await ids(); ok(l.slice(0, 2).sort().join() === "more,waits", "opened again: in order", l.join());
    const w = await open(await line(), wide(1440)); ok((await w.locator(".bot-row").first().getAttribute("data-id")) === lead, "a wide window keeps its order");
  },
  async retry() {
    const p = await open(await line()); await row(p, "broken"); const again = p.locator(".msg.is-error").last().getByRole("button", { name: "Retry", exact: true }), users = async () => (await get("/api/bots/broken/messages")).filter((m) => m.role === "user").length; await p.locator(".msg.is-error").waitFor(); await sleep(300); await shot(p, "retry-390");
    const seen = await again.isVisible() && (await again.innerText()).trim() === "Retry" && await again.evaluate((e) => { for (let x = e; x; x = x.parentElement) if (getComputedStyle(x).opacity === "0") return false; return true; }); ok(seen, "a failed answer has Retry, in words, without a tap on the message"); if (!seen) return;
    ok((await again.boundingBox()).height >= 44 && await p.locator(".msg.is-error [data-act=retry]").count() === 1, "44 px, and once"); const was = await users(); await again.tap(); ok(await within(8000, async () => await users() === was + 1), "it goes again");
    // More comes after a failure: its Retry stays, and sends its own request, not the last one.
    const fails = p.locator(".msg.is-error [data-act=retry]"), said = async () => (await get("/api/bots/broken/messages")).filter((m) => m.role === "user").map((m) => m.text), idle = () => within(8000, async () => { const b = await bot("broken"); return !b.working && b.active === 0; });
    await idle(); await post("broken", "break now, the second"); ok(await within(8000, async () => await fails.count() === 2), "another failure came after: each has its Retry, and what went again already has none", await fails.count()); await shot(p, "retry-later-390");
    await idle(); await fails.first().tap(); ok(await within(8000, async () => (await said()).at(-1) === "break now"), "the first sends its own request", (await said()).join(" | "));
  },
  /** Each view has its own mute line: the errors come after 15 s, together. */
  async mute() {
    const TEXT = /The server didn't answer/, view = async (name, go, box, { gone = true, o } = {}) => {
      const n = await line(), p = await open(n, o); n.mode = "hang"; await go(p); const b = p.locator(box); ok(await within(22_000, async () => TEXT.test(await b.innerText())), `mute, ${name}: it says so`, await b.innerText().catch(() => "")); const t = await b.innerText(); ok(!/timed out|Failed to fetch|\.\./.test(t) && /Try again/.test(t), `mute, ${name}: plain words and a way out`, t.slice(0, 300)); await shot(p, `mute-${name}`);
      n.mode = "ok"; if (gone) { await back(p); /* a read asked while it was mute still has its 15 s, and the others wait in line */ ok(await within(25_000, async () => { const t = await b.innerText(); return !TEXT.test(t) && !/Loading|Not updated/.test(t); }), `${name}: the network is back, read again by itself`, (await b.innerText()).slice(0, 200)); } return p;
    };
    const tab = (t) => async (p) => { await nav(p, "Workspace"); await p.locator(".workspace nav button", { hasText: t }).click(); };
    await Promise.all([
      view("statistics", (p) => settings(p, "stats"), "#set-stats"), view("system", (p) => settings(p, "system"), "#set-system"), view("secrets", (p) => settings(p, "secrets"), "#set-secrets"), view("deliveries", tab("Deliveries"), ".workspace"), view("pages", tab("Pages"), ".workspace"), view("files", tab("Files"), ".workspace"), view("workflows", tab("Workflows"), ".workspace"),
      view("memory", async (p) => { await tab("Memory")(p); await p.locator(".bots button").first().click(); }, ".workspace"),
      // The jobs are read after the first read gave up: with the network back before that, the Office opens by itself and "Try again" goes.
      view("office", async (p) => { const jobs = p.waitForRequest(/\/api\/tasks\b/, { timeout: 30_000 }); await nav(p, "Office"); await jobs; }, ".of-stage", { gone: false, o: wide(1280) }).then(async (p) => { await p.locator(".of-stage").getByRole("button", { name: "Try again" }).click(); ok(await within(25_000, async () => await p.locator(".office .bot").count() > 3), "office: Try again opens it"); }),
      (async () => { const n = await line(), c = await br.newContext({ ...PHONE, serviceWorkers: "block" }), p = await c.newPage(); await p.goto(n.base); await p.locator("input[type=password]").fill(PASS); n.mode = "hang"; await p.locator(".go").click(); ok(await within(18_000, async () => /Couldn't reach SuperBot/.test(await p.locator("#login-error").innerText())) && await p.locator(".go").isEnabled(), "mute, sign-in: it stops waiting and can be pressed again"); await shot(p, "mute-login"); })(),
    ]);
  },
  async back() {
    const n = await line(), at = (p) => p.evaluate(() => { const d = document.querySelector("dialog.dialog"); return !d.open ? "shut" : d.querySelector(".set-nav").offsetParent ? "list" : "section"; });
    const swipe = (p) => p.evaluate(async () => { const on = document.elementFromPoint(4, 400), send = (type, x) => on.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches: x === null ? [] : [{ clientX: x, clientY: 400 }] })); send("touchstart", 4); send("touchmove", 60); send("touchmove", 120); send("touchend", null); });
    for (const [name, init, go] of [["phone", undefined, (p) => p.evaluate(() => history.back())], ["iPhone app", () => Object.defineProperty(navigator, "standalone", { value: true }), swipe]]) {
      const p = await open(n, PHONE, init), step = async () => { await go(p); await sleep(500); return at(p); }; await settings(p, "limits");
      const a = [await at(p), await step()]; ok(a.join() === "section,list", `${name}: Back from a section goes to the list`, a.join()); if (a[1] === "list") ok(await p.evaluate(() => document.activeElement.id) === "set-go-limits", `${name}: on the row it came from`, await p.evaluate(() => document.activeElement.id));
      ok(await step() === "shut", `${name}: then Settings close`); await settings(p, "limits"); await p.locator("#set-back").click(); await sleep(200); ok(await at(p) === "list" && await step() === "shut", `${name}: after the arrow, one Back is enough`);
      await settings(p, "limits"); await step(); await p.locator("#set-go-general").click(); await sleep(200); await p.locator(".set-body .set-x").click(); await sleep(500); await row(p, "home"); await sleep(600); await go(p); await sleep(700); ok(await p.evaluate(() => document.querySelector(".app").dataset.view) === "list", `${name}: closed with X, no Back is left over`); await p.context().close();
    }
  },
};
const run = (names) => Promise.all(names.filter((k) => !process.env.ONLY || process.env.ONLY === k).map((k) => sections[k]().catch((e) => ok(false, `${k}: ${String(e).slice(0, 400)}`))));
await run(Object.keys(sections).filter((k) => k !== "mute")); await run(["mute"]); // nine pages: on their own, or everything slows down
await br.close(); botd.kill(); proxies.forEach((x) => { x.closeAllConnections(); x.close(); }); await sleep(200); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
console.log(fails ? `${fails} failed` : "all ok"); process.exit(fails ? 1 : 0);
