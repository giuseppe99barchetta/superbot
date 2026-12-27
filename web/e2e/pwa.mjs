// The installed app against a REAL botd in an isolated HOME/DATA (never production), behind a proxy that can fail like a real network:
// "ok", "lost" (a message, a note or a workflow arrives, its answer doesn't), "502" (botd restarting), "down" (no connection), "hang" (accepted, then silence; open streams go silent too).
// BOTD = path of the botd binary; PW = path of playwright; SHOTS = screenshot folder (optional); ONLY = one section. The sections run together, each behind its own proxy: under a minute.
import fs from "node:fs"; import http from "node:http"; import net from "node:net"; import os from "node:os"; import path from "node:path"; import { spawn } from "node:child_process"; import { DatabaseSync } from "node:sqlite";
const { chromium } = await import(process.env.PW ?? "playwright");
const PASS = "pw-real-test", root = fs.mkdtempSync(path.join(os.tmpdir(), "pwareal-")), web = `${root}/web`, shots = process.env.SHOTS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
fs.cpSync(new URL("../dist", import.meta.url).pathname, web, { recursive: true });
fs.mkdirSync(`${root}/bin`); fs.writeFileSync(`${root}/bin/claude`, `#!/bin/sh\nread -r l\ncase "$l" in *"stay busy"*) sleep 50;; esac\nprintf '{"type":"assistant","message":{"content":[{"type":"text","text":"Done."}]}}\\n'\n`, { mode: 0o755 });
const port = await free(), fronts = []; while (fronts.length < 30) { const f = await free(); if (f !== port && !fronts.includes(f)) fronts.push(f); } // a port just closed may come again
const direct = `http://127.0.0.1:${port}`;
const botd = spawn(process.env.BOTD, [], { cwd: root, stdio: "ignore", env: { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, WEB_DIR: web, LOAD_PROC_DIR: root,
  PORT: `${port}`, ALLOWED_HOSTS: ["127.0.0.1", ...fronts.map((f) => `127.0.0.1:${f}`)].join(), AUTH_PASSWORD: PASS, SCREENS: "off", RECALL: "off", BACKUP_HOURS: "0" } });
const BUILD = /const BUILD = "(\w+)"/.exec(fs.readFileSync(`${web}/sw.js`, "utf8"))[1], proxies = [];
/** A network of its own: change `mode`, read `log`, set `build` for a deploy (another version of the page and its worker). */
async function line() {
  const at = fronts.pop(), n = { mode: "ok", log: [], build: "", base: `http://127.0.0.1:${at}` };
  const proxy = http.createServer((q, r) => {
    n.log.push(`${q.method} ${q.url}`);
    if (n.mode === "down") return q.socket.destroy();
    if (n.mode === "502") return r.writeHead(502).end();
    if (n.mode === "hang") return;
    if (n.installed && q.url === "/styles.css") return r.writeHead(200, { "content-type": "text/css" }).end(fs.readFileSync(`${web}/styles.css`, "utf8").replaceAll("(display-mode:standalone)", "all"));
    const file = n.build && { "/": "index.html", "/sw.js": "sw.js" }[q.url.split("?")[0]];
    if (file) return r.writeHead(200, { "content-type": file === "sw.js" ? "text/javascript" : "text/html", "cache-control": "no-cache" }).end(fs.readFileSync(`${web}/${file}`, "utf8").replace(BUILD, n.build));
    const lost = n.mode === "lost" && q.method === "POST" && /\/(messages|notes|run)$/.test(q.url); // now, not when the answer comes: the mode may be "ok" again by then
    const up = http.request({ host: "127.0.0.1", port, path: q.url, method: q.method, headers: q.headers }, (a) => {
      if (lost) return a.resume();
      r.writeHead(a.statusCode, a.headers); r.flushHeaders();
      a.on("data", (d) => { if (n.mode !== "hang") r.write(d); }); a.on("end", () => { if (n.mode !== "hang") r.end(); });
    });
    up.on("error", () => r.destroy()); q.pipe(up); r.on("close", () => up.destroy());
  });
  proxies.push(proxy); await new Promise((r) => proxy.listen(at, "127.0.0.1", r));
  return n;
}
const auth = { authorization: "Basic " + Buffer.from(`:${PASS}`).toString("base64"), "content-type": "application/json" };
const get = async (p) => (await fetch(direct + p, { headers: auth })).json(), post = (p, b) => fetch(direct + p, { method: "POST", headers: auth, body: JSON.stringify(b) });
for (let i = 0; i < 200 && !(await get("/api/bots").then((b) => b.length, () => 0)); i++) await sleep(50);
const main = (await get("/api/bots"))[0].id;
const db = new DatabaseSync(`${root}/data/app.sqlite`); db.exec("PRAGMA busy_timeout=5000");
["Mara", "Developer", "Reviewer", "Architect", "Sysadmin", "Designer", "Business", "Personal", "Home", "Archivist", "Gardener"].forEach((n, i) => {
  const id = `t${`${i}`.padStart(7, "0")}`; db.prepare("INSERT INTO bots (id,name,color,shape,harness,created_at) VALUES (?,?,'#4aa3ff','bean','claude',?)").run(id, n, Date.now());
  fs.mkdirSync(`${root}/data/bots/${id}`, { recursive: true }); fs.writeFileSync(`${root}/data/bots/${id}/MEMORY.md`, `# ${n}\n`);
});
db.close();
for (let i = 0; i < 6; i++) await post(`/api/bots/${main}/messages`, { text: `Request number ${i}, please check the import of the orders` });

process.on("exit", () => botd.kill());
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const within = async (ms, f) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f().catch(() => false)) return Date.now() - t; await sleep(100); } return null; };
/** Like ok, but a failure also says which notices were on the screen (CI shows only the FAIL lines). */
const okOn = async (p, c, m) => ok(c, c ? m : `${m} (on screen: ${JSON.stringify(await p.locator(".toast").allInnerTexts().catch(String))})`);
const look = (p) => p.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
/** A deploy the open page looks for. Chrome merges a look with its own check after a load, which may have read the old worker already: look again, but only until the new one is asked for. */
async function deploy(p, n, build) {
  const from = n.log.length; n.build = build;
  await within(20_000, async () => { await look(p); await sleep(400); return n.log.includes("GET /sw.js", from); });
}
const shot = (p, n) => shots && p.screenshot({ path: path.join(shots, `${n}.png`) });
const br = await chromium.launch({ channel: "chromium" }); // the full one: the headless shell has no push
async function open(n, w = 390, h = 844) {
  const c = await br.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await c.grantPermissions(["notifications"], { origin: n.base });
  const p = await c.newPage(); p.setDefaultTimeout(15000);
  await p.goto(n.base); await p.locator("input[type=password]").fill(PASS); await p.locator(".go").click(); await p.locator(".nav-item").first().waitFor();
  await p.evaluate(() => navigator.serviceWorker.ready); await p.reload(); await p.locator(".bot-row").first().waitFor(); // now the worker controls it
  return p;
}
const tab = async (p, name) => { await p.getByTitle("Workspace").tap(); await p.locator(".workspace nav button", { hasText: name }).tap(); };
const chat = (p, name) => p.locator(".bot-row", { hasText: name }).first().tap();

const sections = {
  /** What the browser really receives, and that updates still come at once. */
  async gzip() {
    const n = await line(), p = await open(n), got = {}, s = await p.context().newCDPSession(p), url = {};
    await s.send("Network.enable"); await s.send("Network.setCacheDisabled", { cacheDisabled: true }); await s.send("Network.setBypassServiceWorker", { bypass: true });
    s.on("Network.responseReceived", (e) => { url[e.requestId] = [new URL(e.response.url).pathname, e.response.headers["content-encoding"] ?? e.response.headers["Content-Encoding"] ?? ""]; });
    s.on("Network.loadingFinished", (e) => { if (url[e.requestId]) got[url[e.requestId][0]] = { enc: url[e.requestId][1], bytes: e.encodedDataLength }; });
    await p.reload(); await p.locator(".bot-row").first().waitFor(); await sleep(800);
    const size = (f) => fs.statSync(`${web}/${f}`).size;
    for (const f of ["app.js", "styles.css"]) ok(got[`/${f}`]?.enc === "gzip" && got[`/${f}`].bytes * 2 < size(f), `${f}: ${got[`/${f}`]?.bytes} bytes on the wire for ${size(f)}`);
    ok(Object.values(url).some(([u, enc]) => u === "/api/events" && !enc), "the live stream is not compressed");
    await chat(p, "Home"); await sleep(500); await post("/api/bots/t0000008/messages", { text: "live now" });
    const ms = await within(3000, () => p.getByText("live now").first().isVisible()); ok(ms !== null && ms < 1000, `an update shows at once (${ms} ms)`);
    await p.context().close();
  },
  /** Opening the app while the server can't be reached: a waiting page that ends by itself. */
  start: () => Promise.all(["502", "down", "hang"].map(async (m) => {
    const n = await line(), c = (await open(n)).context(), p = await c.newPage();
    n.mode = m; p.goto(n.base).catch(() => {});
    ok(await within(20_000, () => p.getByText("Can't reach SuperBot").isVisible()) !== null, `${m}: the waiting page shows`);
    ok(await p.getByRole("button", { name: "Retry" }).isVisible(), `${m}: with Retry`);
    await shot(p, `1-start-${m}`); await sleep(3000); n.mode = "ok";
    const ms = await within(20_000, () => p.locator(".bot-row").first().isVisible());
    ok(ms !== null && ms <= 6000, `${m}: the app opens by itself (${ms} ms after the server is back)`);
    await c.close();
  })),
  /** The connection is open but dead: the page says so by itself, frees the composer, and catches up when the network is back. */
  async silence() {
    const n = await line(), p = await open(n), box = p.locator(".composer textarea");
    await p.clock.install(); await p.reload(); await chat(p, "Reviewer"); await box.fill("half written"); await sleep(500);
    n.mode = "hang"; await post("/api/bots/t0000002/messages", { text: "sent from another device" });
    await p.locator(".send").tap();
    ok(await within(35_000, async () => /Not sure it was sent/.test(await p.locator(".send-error").innerText()) && (await box.inputValue()) === "half written") !== null, "no answer: after 20 s the text is free again, marked as not sure");
    await p.clock.fastForward(76_000);
    ok(await within(15_000, () => p.getByText("Connection lost").isVisible()) !== null, "after 75 s of silence: Connection lost");
    await shot(p, "2-silence"); n.mode = "ok";
    const tick = setInterval(() => p.clock.runFor(1000).catch(() => {}), 1000);
    const ms = await within(30_000, () => p.getByText("sent from another device").first().isVisible()); clearInterval(tick);
    ok(ms !== null && !(await p.getByText("Connection lost").isVisible()), `network back: the message arrives with no touch (${ms} ms)`);
    ok((await get("/api/bots/t0000002/messages")).filter((m) => m.text === "half written").length === 0, "the unsure text did not go by itself");
    n.log.length = 0; await look(p); await sleep(1500);
    ok(n.log.filter((x) => x === "GET /api/state").length === 1, "back in the foreground: one load");
    await p.context().close();
  },
  /** A deploy while a message is on its way, then without its answer: Update waits and says why, also from another chat, until Send again settles it. */
  async hold() {
    const n = await line(), p = await open(n), box = p.locator(".composer textarea"), there = async () => (await get("/api/bots/t0000006/messages")).filter((m) => m.role === "user" && m.text === "only once").length;
    const button = p.locator(".toast .btn-ghost", { hasText: "Update" }), says = async (t, off) => (await button.innerText()) === t && (await button.isDisabled()) === off;
    await chat(p, "Business"); await box.fill("only once"); await deploy(p, n, "v2");
    await okOn(p, await within(20_000, () => says("Update", false)) !== null, "a draft alone doesn't hold Update");
    n.mode = "lost"; await p.locator(".send").tap();
    await okOn(p, await within(15_000, () => says("Update waits: sending to Business", true)) !== null, "on its way: Update waits and says why");
    await shot(p, "7-update-waits-sending");
    await okOn(p, await within(35_000, () => says("Update waits: check Business's chat", true)) !== null && (await there()) === 1, "answer lost, the server has it: Update still waits");
    await shot(p, "7-update-waits-unsure"); await p.goBack(); await sleep(500); await okOn(p, await says("Update waits: check Business's chat", true), "also away from that chat");
    await button.tap({ force: true }).catch(() => {}); await sleep(500); await okOn(p, (await p.locator('meta[name="build"]').getAttribute("content")) !== "v2", "a tap on it reloads nothing");
    n.mode = "ok"; await chat(p, "Business"); await p.getByRole("button", { name: "Send again" }).tap();
    await okOn(p, await within(20_000, async () => (await box.inputValue()) === "" && await says("Update", false)) !== null && (await there()) === 1, `Send again: ${await there()} on the server, Update is free`);
    await button.tap(); await okOn(p, await within(20_000, async () => (await p.locator('meta[name="build"]').getAttribute("content")) === "v2" && (await box.inputValue()) === "" && (await p.locator(".send-error").count()) === 0) !== null, "Update: the new version, nothing comes back");
    await box.fill("from before"); await p.reload(); await within(20_000, async () => (await box.inputValue()) === "from before"); await p.locator(".send").tap();
    await okOn(p, await within(20_000, async () => (await box.inputValue()) === "") !== null, "a draft from before a reload leaves the field once sent");
    await p.context().close();
  },
  /** The app closed before the answer came, or after it was lost: it opens unsure, Send doesn't repeat it, Send again makes no second copy. */
  reopened: () => Promise.all([["lost", "Home", 8], ["closed", "Personal", 7]].map(async ([how, name, i]) => {
    const n = await line(), p = await open(n), box = p.locator(".composer textarea"), text = `only once, ${how}`, copies = async () => (await get(`/api/bots/t000000${i}/messages`)).filter((m) => m.role === "user" && m.text === text).length;
    await chat(p, name); await box.fill(text); n.mode = "lost"; await p.locator(".send").tap();
    ok(await within(15_000, async () => (await copies()) === 1) !== null, `${how}: the server has it, its answer is lost`);
    if (how === "lost") ok(await within(35_000, () => p.locator(".send-error").isVisible()) !== null, `${how}: not sure it was sent`);
    n.mode = "ok"; const q = await p.context().newPage(); await p.close(); // the app is closed, then opened
    await q.goto(n.base); await q.locator(".bot-row").first().waitFor(); await chat(q, name); const field = q.locator(".composer textarea");
    ok(await within(5000, () => q.getByText("Not sure it was sent").isVisible()) !== null && (await field.inputValue()) === text, `${how}: opened again, the text is there and the warning too`);
    ok(await q.locator(".send").isDisabled(), `${how}: Send is off`); await field.press("Enter"); await shot(q, `9-reopened-${how}`);
    await q.getByRole("button", { name: "Send again" }).tap({ timeout: 3000 }).catch(() => q.locator(".send").tap({ timeout: 3000 })).catch(() => {});
    ok(await within(10_000, async () => (await field.inputValue()) === "") !== null && (await copies()) === 1 && (await q.locator(".send-error").count()) === 0, `${how}: Send again: ${await copies()} on the server`);
    await q.reload(); await q.getByText(text).first().waitFor(); await sleep(500); ok((await field.inputValue()) === "" && (await q.locator(".send-error").count()) === 0, `${how}: settled, nothing comes back`);
    await q.context().close();
  })),
  /** Browser storage full: the id can't be kept, so the message doesn't go; with room again Retry sends it, once. */
  async full() {
    const n = await line(), p = await open(n), box = p.locator(".composer textarea"), text = "only once, full", copies = async () => (await get("/api/bots/t0000009/messages")).filter((m) => m.role === "user" && m.text === text).length;
    await chat(p, "Archivist"); await box.fill(text);
    await p.evaluate(() => { let s = "x".repeat(1 << 20), i = 0; while (s) try { localStorage.setItem(`fill${i++}`, s); } catch { s = s.slice(s.length >> 1 || 1); } });
    await p.locator(".send").tap();
    ok(await within(5000, () => p.getByText("storage is full").isVisible()) !== null && (await box.inputValue()) === text && (await copies()) === 0, `full: it says why, keeps the text and sends nothing (${await copies()} on the server)`); await shot(p, "10-full");
    await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("fill")).forEach((k) => localStorage.removeItem(k)));
    n.mode = "lost"; await p.getByRole("button", { name: "Retry" }).tap({ timeout: 3000 }).catch(() => {}); await within(10_000, async () => (await copies()) === 1);
    n.mode = "ok"; const q = await p.context().newPage(); await p.close(); await q.goto(n.base); await q.locator(".bot-row").first().waitFor(); await chat(q, "Archivist");
    await q.getByRole("button", { name: "Send again" }).tap({ timeout: 5000 }).catch(() => {});
    ok(await within(10_000, async () => (await q.locator(".composer textarea").inputValue()) === "") !== null && (await copies()) === 1, `full: with room again, closed and opened: ${await copies()} on the server`);
    await q.context().close();
  },
  /** Two tabs, one Bot: a long text still uploads in the first while the second sends another message, whose answer is lost. Neither goes twice. */
  async tabs() {
    const n = await line(), a = await open(n), mine = async () => (await get("/api/bots/t0000010/messages")).filter((m) => m.role === "user"), copies = async (s) => (await mine()).filter((m) => m.text.includes(s)).length;
    const b = await a.context().newPage(); await b.goto(n.base); await b.locator(".bot-row").first().waitFor(); await chat(a, "Gardener"); await chat(b, "Gardener");
    let free; const held = new Promise((r) => (free = r)); await a.route("**/attachments?**", async (r) => { await held; await r.continue(); });
    const box = b.locator(".composer textarea"); await a.locator(".composer textarea").fill("a long one ".repeat(10_000)); await sleep(300); await a.locator(".send").tap(); await sleep(300);
    await box.fill("a short one"); n.mode = "lost"; await b.locator(".send").tap();
    ok(await within(35_000, () => b.locator(".send-error").isVisible()) !== null && (await copies("a short one")) === 1, "tabs: the second's message is there, its answer is lost");
    n.mode = "ok"; free(); ok(await within(10_000, async () => (await copies("a long one")) === 1) !== null, "tabs: then the first's goes, once uploaded"); await sleep(500);
    const q = await a.context().newPage(); await a.close(); await b.close(); await q.goto(n.base); await q.locator(".bot-row").first().waitFor(); await chat(q, "Gardener");
    ok(await within(5000, () => q.getByText("Not sure it was sent").isVisible()) !== null && (await q.locator(".send").isDisabled()) && (await q.locator(".composer textarea").inputValue()) === "a short one", "tabs: closed and opened, the second's is still not sure");
    await q.getByRole("button", { name: "Send again" }).tap({ timeout: 3000 }).catch(() => q.locator(".send").tap({ timeout: 3000 })).catch(() => {}); await within(10_000, async () => (await q.locator(".composer textarea").inputValue()) === ""); await sleep(500);
    ok((await mine()).length === 2, `tabs: one copy of each (${(await mine()).length} messages on the server)`);
    await q.context().close();
  },
  /** The same from every view: what has no answer yet holds Update wherever you go, is still there when you come back, and goes again only once. */
  views: () => Promise.all([
    ["chat", "Update waits: check Developer's chat", async (p) => { await chat(p, "Developer"); await p.locator(".composer textarea").fill("one from the chat"); await p.locator(".send").tap(); },
      async (p) => { await tab(p, "Split view"); const box = p.locator(".columns section").filter({ has: p.getByLabel("Message Developer", { exact: true }) }); if (!(await box.count())) await p.getByLabel("Second Bot").selectOption("t0000001"); await box.getByRole("button", { name: "Send message" }).tap(); },
      async () => (await get("/api/bots/t0000001/messages")).filter((m) => m.role === "user" && m.text === "one from the chat").length],
    ["note", "Update waits: check your note to Home", async (p) => {
      await post("/api/bots/t0000008/messages", { text: "stay busy" }); await chat(p, "Home"); await p.getByRole("button", { name: "Add a note" }).tap();
      await p.getByLabel("Note to Home").fill("one note"); await p.getByRole("button", { name: "Send note" }).tap(); await p.locator(".notes").getByRole("button", { name: "Close" }).tap(); // closed while it goes
    }, async (p) => { await chat(p, "Home"); await p.getByRole("button", { name: "Finish your note" }).tap(); await p.getByRole("button", { name: "Send note" }).tap(); },
      async () => (await get("/api/bots/t0000008/notes")).filter((x) => x.text === "one note").length],
    ["workflow", "Update waits: check Shop's workflow", async (p) => {
      await p.evaluate(async () => { // as the page writes: its own headers
        const call = async (method, u, body) => (await fetch(u, { method, headers: { "x-requested-with": "SuperBot", "content-type": "application/json" }, body: JSON.stringify(body) })).json();
        const { id, revision } = await call("POST", "/api/projects", { name: "Shop" }); await call("PATCH", `/api/projects/${id}`, { revision, bots: ["t0000006"] });
      });
      await tab(p, "Workflows"); await p.getByLabel("Step 1 instructions").fill("one workflow"); await p.getByRole("button", { name: "Run 1 step" }).tap();
    }, async (p) => { await tab(p, "Workflows"); ok(await p.getByLabel("Step 1 instructions").inputValue() === "one workflow" && await p.getByText("Not sure it started").isVisible(), "workflow: back on its page, its steps and why are there"); await shot(p, "8-workflow-unsure"); await p.getByRole("button", { name: "Run 1 step" }).tap(); },
      async () => (await get("/api/tasks?all=1")).filter((t) => t.title === "one workflow").length],
  ].map(async ([what, waits, send, again, there]) => {
    const n = await line(), p = await open(n, 1280, 800), button = p.locator(".toast .btn-ghost", { hasText: "Update" }), held = async () => /^Update waits/.test(await button.innerText()) && await button.isDisabled();
    await deploy(p, n, "v2"); await button.waitFor();
    n.mode = "lost"; await send(p); await okOn(p, await within(15_000, held) !== null, `${what}: on its way, Update waits`);
    const places = { Bridge: () => p.getByTitle("Bridge").tap(), "a project": async () => { await tab(p, "Projects"); }, Files: () => tab(p, "Files"), Workflows: () => tab(p, "Workflows"), "another chat": () => chat(p, "Mara") };
    const round = async (when) => { const free = []; for (const [k, go] of Object.entries(places)) { await go(); await sleep(250); if (!(await held())) free.push(k); } await okOn(p, !free.length, `${what}: ${when}, Update waits in every view${free.length ? ` but ${free}` : ""}`); };
    await round("on its way"); await okOn(p, await within(35_000, async () => (await button.innerText()) === waits) !== null && (await there()) === 1, `${what}: the answer is lost, the server has it: ${await button.innerText()}`);
    await round("without an answer"); await shot(p, `8-${what}-elsewhere`); n.mode = "ok"; await again(p);
    await okOn(p, await within(20_000, async () => !(await held())) !== null && (await there()) === 1, `${what}: sent again, ${await there()} on the server, Update is free`);
    await button.tap(); await okOn(p, await within(20_000, async () => (await p.locator('meta[name="build"]').getAttribute("content")) === "v2") !== null && (await there()) === 1, `${what}: Update opens the new version, still one`);
    await p.context().close();
  })),
  /** Notifications (delivered through the DevTools protocol) go away when their chat is read, one tapped shows its chat, and the icon has the count. */
  async push() {
    const n = await line(), p = await open(n), s = await p.context().newCDPSession(p); let id;
    s.on("ServiceWorker.workerRegistrationUpdated", (e) => { id = e.registrations.find((r) => r.scopeURL.startsWith(n.base))?.registrationId ?? id; });
    await s.send("ServiceWorker.enable"); await sleep(400);
    const push = (d) => s.send("ServiceWorker.deliverPushMessage", { origin: n.base, registrationId: id, data: JSON.stringify(d) });
    const tags = () => p.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((x) => x.tag).sort().join());
    // The other sections write to the same Bots: the number to expect is the server's.
    const right = async () => { const b = await get("/api/bots"), k = b.filter((x) => x.unread).length; return (await p.evaluate(() => window.badges.at(-1))) === k && b; };
    await p.evaluate(() => { window.badges = []; navigator.setAppBadge = async (x) => void window.badges.push(x); });
    await p.context().serviceWorkers()[0].evaluate(() => { self.badges = []; self.navigator.setAppBadge = async (x) => void self.badges.push(x); self.told = 0; const show = registration.showNotification.bind(registration); registration.showNotification = async (...a) => { await show(...a); self.told++; }; });
    for (const b of ["t0000004", "t0000005"]) await post(`/api/bots/${b}/messages`, { text: "hello" });
    ok(await within(20_000, async () => { const b = await right(); return b && ["t0000004", "t0000005"].every((id) => b.find((x) => x.id === id).unread); }) !== null, "two Bots answered: the icon has the unread chats");
    await push({ k: "reply", chat: "t0000004" }); await push({ k: "approval", chat: "t0000004" }); await push({ k: "reply", chat: "t0000005" }); await push({ k: "failed", task: 7 });
    await within(20_000, () => p.context().serviceWorkers()[0].evaluate(() => self.told === 4)); await sleep(300); // counted by the worker: Chrome forgets a notification that is being shown while the list is read
    ok((await tags()) === "approval-t0000004,failed-7,reply-t0000004,reply-t0000005", `four notifications: ${await tags()}`);
    ok((await p.context().serviceWorkers()[0].evaluate(() => self.badges.length)) === 0 && (await within(5000, right)) !== null, "with the app in view the worker leaves the icon to it");
    await chat(p, "Sysadmin");
    ok(await within(15_000, async () => (await tags()) === "failed-7,reply-t0000005" && (await right())) !== null, "chat read: only its notifications go, and the icon follows");
    await p.goBack(); await sleep(500);
    await p.getByRole("button", { name: "Settings" }).first().tap(); await p.locator("dialog[open]").waitFor();
    const w = p.context().serviceWorkers()[0];
    await w.evaluate(async () => { const x = (await self.registration.getNotifications()).find((y) => y.data.chat); self.dispatchEvent(new NotificationEvent("notificationclick", { notification: x })); });
    ok(await within(15_000, async () => (await p.locator("dialog[open]").count()) === 0 && /Designer/.test(await p.locator(".chat-head").innerText()) && (await p.locator(".app").getAttribute("data-view")) === "main") !== null, "tapped with Settings open: Settings closes, the chat shows");
    ok(await within(15_000, async () => (await tags()) === "failed-7" && (await right())) !== null, "and it counts as read");
    await shot(p, "5-notification"); await p.goBack(); await sleep(600);
    ok(await p.locator(".app").getAttribute("data-view") === "list" && (await p.locator("dialog[open]").count()) === 0, "Back goes to the list");
    await p.context().close();
  },
  /** A phone on its side, over the 720 px of the one-pane layout: everything in the sidebar can be reached, and a chat can be read and written.
   *  `installed`: display-mode can't be emulated, so in that proxy's copy of the CSS its rules always apply. */
  landscape: () => Promise.all([[844, 390], [932, 430], [740, 360]].flatMap((size) => [false, true].map((installed) => [...size, installed])).map(async ([w, h, installed]) => {
    const n = await line(); n.installed = installed;
    const p = await open(n, w, h), name = `${w}x${h}${installed ? " installed" : ""}`, s = await p.context().newCDPSession(p);
    await s.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, left: 47, right: 47, bottom: 21 } }); await sleep(300);
    const box = (q) => p.locator(q).last().evaluate((e) => { const b = e.getBoundingClientRect(); return [b.top, b.bottom].map(Math.round); });
    const moved = () => p.evaluate(() => [document.scrollingElement.scrollTop, document.body.scrollTop, document.querySelector(".app").scrollTop].join());
    await shot(p, `6-${w}x${h}${installed ? "-installed" : ""}`);
    const last = p.locator(".bot-row").last(); await last.scrollIntoViewIfNeeded(); const [t, b] = await box(".bot-row");
    ok(t >= 0 && b <= h && b - t >= 40, `${name}: the last Bot scrolls into view (${t}-${b} of ${h})`);
    await last.tap(); await sleep(300); ok((await last.getAttribute("aria-current")) === "page", `${name}: and opens`);
    const gear = p.locator(".side-foot").getByRole("button", { name: "Settings" }); await gear.scrollIntoViewIfNeeded();
    ok(await gear.tap({ timeout: 15000 }).then(() => p.locator("dialog[open]").waitFor({ timeout: 15000 })).then(() => true, () => false), `${name}: Settings opens`);
    await shot(p, `6-${w}x${h}${installed ? "-installed" : ""}-settings`); await p.keyboard.press("Escape");
    ok(await moved() === "0,0,0", `${name}: the page itself never moves (${await moved()})`);
    await p.setViewportSize({ width: w, height: h - 170 }); await p.locator(".composer textarea").focus(); await sleep(500); // the keyboard
    const room = () => p.locator(".messages").evaluate((e) => e.clientHeight); await within(2000, async () => (await room()) >= 70);
    const [, dock] = await box(".composer"), seen = await room();
    ok(dock <= h - 170 && seen >= 70, `${name}: with the keyboard the composer shows, and ${seen} px of messages`);
    await shot(p, `6-${w}x${h}${installed ? "-installed" : ""}-keyboard`); await p.context().close();
  })),
  /** A deploy: silent when the app opens on the new version already, one notice when it is open. */
  async update() {
    const n = await line(), p = await open(n), c = p.context(), notices = (x) => x.locator(".toast").count();
    const version = (x) => x.locator('meta[name="build"]').getAttribute("content"), waiting = (x) => x.evaluate(async () => !!(await navigator.serviceWorker.getRegistration()).waiting);
    await chat(p, "Mara"); await p.locator(".composer textarea").fill("draft to keep");
    for (n.build of ["v2", "v3"]) { await look(p); await sleep(1500); }
    await within(20_000, async () => (await notices(p)) > 0); await sleep(300);
    ok(await notices(p) === 1 && /New version ready/.test(await p.locator(".toast").innerText()), "two deploys with the app open: one notice");
    await shot(p, "3-update"); await p.getByRole("button", { name: "Update", exact: true }).tap();
    ok(await within(20_000, async () => await version(p) === "v3" && await notices(p) === 0 && await p.locator(".composer textarea").inputValue() === "draft to keep") !== null, "Update: the new version, no notice, the draft is there");
    const shut = async (x) => { await x.close(); await sleep(600); }; // reopened within 0.1 s of closing, Chrome can hang on the worker change (old workers too)
    await shut(p); n.build = "v4";
    const q = await c.newPage(); let loads = 0; q.on("load", () => loads++); await q.goto(n.base); await sleep(3000);
    ok(await version(q) === "v4" && await notices(q) === 0 && loads === 1, "opened after a deploy: the new version, no notice, no second load");
    await deploy(q, n, "v5"); await within(20_000, async () => (await notices(q)) === 1); await shut(q); n.build = "v6"; // v5 is left waiting
    const r = await c.newPage(); await r.goto(n.base); await sleep(4000);
    ok(await version(r) === "v6" && await notices(r) === 0, "opened two deploys later, one still waiting: no notice");
    await shut(r); let slow = 0, last;
    for (let i = 7; i < 17; i++) { // deploys close to each other, a reload while the worker installs, a new window: every page opens
      n.build = `v${i}`; const x = await c.newPage(); let t = Date.now(); await x.goto(n.base); slow = Math.max(slow, Date.now() - t);
      await look(x); await sleep(60 * (i % 7)); t = Date.now(); await x.reload(); slow = Math.max(slow, Date.now() - t); await shut(x);
    }
    const y = await c.newPage(); await y.goto(n.base); await within(20_000, async () => (last = await y.evaluate(() => caches.keys())).includes("shell-v16") && !(await waiting(y)));
    ok(slow < 5000, `twenty page loads across ten deploys: the slowest took ${slow} ms`); ok(last.join() === "shell-v16", `with the app closed in between, the last worker is in charge (${last})`);
    await c.close();
  },
};
const run = (names) => Promise.all(names.filter((k) => !process.env.ONLY || process.env.ONLY === k).map((k) => sections[k]().catch((e) => ok(false, `${k}: ${e}`))));
await run(Object.keys(sections).filter((k) => k !== "landscape")); await run(["landscape"]); // six pages: on its own, or everything slows down
await br.close(); botd.kill(); proxies.forEach((x) => { x.closeAllConnections(); x.close(); }); fs.rmSync(root, { recursive: true, force: true });
process.exit(fails ? 1 : 0);
