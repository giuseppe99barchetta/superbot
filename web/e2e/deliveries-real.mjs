// The Bots' deliveries (ADR 0038) against a REAL botd in an isolated HOME/DATA (never production), with a fake harness: the shelf in Workspace and in the Office,
// and in the chat a file another Bot made. BOTD = path of the botd binary; needs web/dist; PW = path of playwright; AXE = axe.min.js (optional); SHOTS = screenshot folder (optional).
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import { DatabaseSync } from "node:sqlite";
const pw = await import(process.env.PW ?? "playwright"), { chromium } = pw.default ?? pw;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "shelf-")), PASS = "pw-real-test", { SHOTS: shots } = process.env; if (shots) fs.mkdirSync(shots, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : JSON.stringify(x)?.slice(0, 600)); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, f) => { for (let i = 0; i < 200; i++) { const v = await f().catch(() => null); if (v) return v; await wait(50); } throw new Error("timed out: " + what); };
fs.mkdirSync(`${root}/bin`); fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash\ncase "$*" in *"-p /usage"*) echo '{}'; exit;; esac\necho '{"type":"result","is_error":false}'\n`, { mode: 0o755 });
const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const botd = spawn(process.env.BOTD, [], { cwd: root, env: { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", WEB_DIR: new URL("../dist", import.meta.url).pathname }, stdio: "ignore" });
process.on("exit", () => { botd.kill(); fs.rmSync(root, { recursive: true, force: true }); });
const url = `http://127.0.0.1:${port}`, auth = { authorization: "Basic " + Buffer.from(`user:${PASS}`).toString("base64") };
const get = async (p) => (await fetch(url + p, { headers: auth })).json(), post = (p, body) => fetch(url + p, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
await until("botd", async () => (await fetch(`${url}/healthz`)).ok);
for (const [name, color] of [["Lead", "#4aa3ff"], ["Maker", "#7b4fc4"]]) await post("/api/bots", { name, color, shape: "round", harness: "claude" });
await fetch(`${url}/api/settings`, { method: "PUT", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ office: true }) });
const bots = await get("/api/bots"), lead = bots.find((b) => b.name === "Lead").id, maker = bots.find((b) => b.name === "Maker").id;
const br = await chromium.launch(), errors = [];
let png; { const p = await br.newPage({ viewport: { width: 640, height: 480 } }); await p.setContent("<body style='background:linear-gradient(45deg,teal,orange)'>"); png = await p.screenshot(); await p.close(); }

// Made up, straight in the database: a task of Maker for Lead, its answer passed on, and older ones.
const db = new DatabaseSync(`${root}/data/app.sqlite`); db.exec("PRAGMA busy_timeout = 5000");
let n = 0; const file = (bot, name, data) => { const d = `${root}/data/bots/${bot}/attachments/${(++n).toString(16).padStart(32, "0")}`; fs.mkdirSync(d, { recursive: true }); if (data != null) fs.writeFileSync(`${d}/${name}`, data); return `File path: ${d}/${name}`; };
let seq = 1000; const say = (bot, role, text, at, more = {}) => { const id = ++seq; db.prepare("INSERT INTO messages (id, bot_id, role, text, status, created_at, reply_to, from_bot, thread_id) VALUES (?, ?, ?, ?, 'done', ?, ?, ?, ?)").run(id, bot, role, text, at, more.to ?? null, more.from ?? null, more.thread ?? id); return id; };
const now = Date.now(), day = 86_400_000, long = `release-notes-for-the-people-who-import-the-first-file-${"x".repeat(60)}.md`;
const old = []; for (let i = 0; i < 55; i++) { const line = file(maker, `old-${i}.csv`, "a,b"); old.push(line.slice(11)); say(maker, "bot", line, now - 9 * day + i * 1000); }
say(maker, "bot", `${file(maker, long, "# Notes\n\nLong ones")}\n${file(maker, "gone.zip")}`, now - day);
const big = file(maker, "big.zip", ""); fs.truncateSync(big.slice(11), 11 << 20); say(maker, "bot", big, now - day);
const ask = say(lead, "user", "Build the import page", now - 60_000), job = say(maker, "peer", "Do it", now - 50_000, { from: lead, thread: ask });
db.prepare("INSERT INTO tasks (id, bot_id, asker_id, origin_id, status, title, result, dir, created_at, started_at, finished_at) VALUES (?, ?, ?, ?, 'done', 'Design the import page', 'Done', ?, ?, ?, ?)").run(job, maker, lead, ask, `${root}/ws`, now - 50_000, now - 50_000, now - 20_000);
const made = `Done\n${file(maker, "import page.png", png)}\n${file(maker, "review.md", "# Review\n\nAll **good**")}\n${file(maker, "keys.pem", "secret")}`;
say(maker, "bot", made, now - 20_000, { to: job, thread: ask }); say(lead, "reply", made, now - 19_000, { from: maker, to: job, thread: ask }); say(lead, "bot", `Here it is\n${made}`, now - 10_000, { thread: ask });
db.close();

ok((await fetch(`${url}/api/deliveries`, { headers: { authorization: "Bearer nope" } })).status === 401, "not logged in: refused");
const page = async (o) => {
  const c = await br.newContext({ ...o, serviceWorkers: "block" }), p = await c.newPage(); await c.addInitScript(() => localStorage.setItem("officeMorning", "off")); p.setDefaultTimeout(10000); p.on("pageerror", (e) => errors.push(String(e))); p.asked = []; p.on("request", (r) => { if (r.url().includes("/api/deliveries")) p.asked.push(r.url()); });
  p.lost = []; p.on("response", (r) => { if (r.status() === 404 && r.url().includes("/files?")) p.lost.push(r.url()); });
  await p.goto(url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item").first().waitFor(); return p;
};
const axe = async (p, what) => {
  if (!process.env.AXE) return;
  if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE });
  const v = await p.evaluate(async () => (await window.axe.run(document.querySelector("#main"), { rules: { "aria-allowed-role": { enabled: false }, "heading-order": { enabled: false } } /* as in notes-real */ })).violations.map((x) => `${x.id}: ${x.nodes[0].target}`));
  ok(!v.length, `axe: ${what}`, v);
};
const shot = (p, name) => shots && p.screenshot({ path: `${shots}/${name}.png` });
const names = (p) => p.locator(".dv .t b").allTextContents(), drawn = (p) => until("the thumbnail", () => p.locator(".dv img").first().evaluate((i) => i.complete && i.naturalWidth > 0));

async function run(W, H, scheme) {
  const phone = W < 700, w = `${W} ${scheme}`, p = await page({ viewport: { width: W, height: H }, colorScheme: scheme, ...(phone && { isMobile: true, hasTouch: true }) }), dlg = p.locator("dialog.att-big");
  ok(!p.asked.length, `${w}: nothing is read before it opens`);
  // Workspace
  await p.getByTitle("Workspace").click(); await p.locator(".workspace nav button", { hasText: "Deliveries" }).click(); await p.locator(".dv li").first().waitFor(); await drawn(p);
  const first = await names(p); ok(first.slice(0, 5).join() === ["import page.png", "review.md", "big.zip", long, "gone.zip"].join(), `${w}: each once, the newest first, no key`, first.slice(0, 7));
  ok((await p.locator(".dv h2").allTextContents()).slice(0, 2).join() === "Today,Yesterday", `${w}: by day`);
  const row = (name) => p.locator(".dv li", { hasText: name });
  ok((await row("import page.png").locator(".t span").textContent()).startsWith("Maker, ") && (await row("import page.png").locator(".j").textContent()).startsWith("Design the import page"), `${w}: the Bot that made it, and its job`);
  ok(await row("gone.zip").getByText("The file is gone").isVisible() && !(await row("gone.zip").locator("button.f, a.f").count()) && (await row("big.zip").getByText("Too big to open here").isVisible()) && !(await row("big.zip").locator("button.f, a.f").count()), `${w}: gone and too big: told, and they don't open`);
  ok(await row("old-54.csv").locator("a.f[download]").count() === 1, `${w}: the rest downloads`);
  const boxes = await p.locator(".dv li").evaluateAll((l) => l.slice(0, 6).map((e) => [...e.querySelectorAll(".f, .j")].map((x) => x.getBoundingClientRect().toJSON())));
  ok(boxes.every(([f, j]) => f.height >= 44 && j.height >= 44 && (f.bottom < j.top || f.right < j.left)), `${w}: file and job: two targets of 44 px that don't touch`, boxes[0]);
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".view-body")].every((e) => e.scrollWidth <= e.clientWidth)), `${w}: nothing scrolls sideways`);
  await axe(p, `Deliveries, ${w}`); await shot(p, `deliveries-${W}-${scheme}`);
  const f = row("review.md").locator("button.f"); await f.click(); await dlg.getByText("All good").waitFor(); await wait(300); await shot(p, `viewer-${W}-${scheme}`); await p.keyboard.press("Escape"); await dlg.waitFor({ state: "detached" });
  ok(await f.evaluate((e) => e === document.activeElement), `${w}: Esc gives the focus back`);
  const had = first.length, older = p.getByRole("button", { name: "Show older" }); await p.route("**/api/deliveries?*", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"no"}' })); await older.focus(); await p.keyboard.press("Enter"); await p.getByRole("alert").waitFor();
  ok(await older.evaluate((e) => e === document.activeElement), `${w}: a failed Show older keeps the focus, to try again`); await p.unroute("**/api/deliveries?*"); p.asked.length = 1; await older.click(); await until("older", async () => (await names(p)).length > had); const all = await names(p);
  ok(all.length === 60 && new Set(all).size === 60 && !(await p.getByRole("button", { name: "Show older" }).count()) && p.asked.length === 2, `${w}: Show older, to the end, each once`, [had, all.length, p.asked]);
  await row("import page.png").locator(".j").click(); await until("its task", async () => (await p.locator("#main").innerText()).includes("Design the import page") && !(await p.locator(".dv").count())); ok(true, `${w}: the job opens its task`);
  // Office
  await p.reload(); await p.locator(".nav-item").first().waitFor({ state: "attached" }); if (phone) while (!(await p.getByTitle("Office", { exact: true }).isVisible())) { await p.goBack(); await wait(400); }
  p.asked.length = 0; await p.getByTitle("Office", { exact: true }).click(); const shelf = p.locator('li[data-thing="#done"] button'); await shelf.waitFor({ state: "attached" }); await wait(800); ok(!p.asked.length, `${w}: the Office alone reads nothing`);
  await shelf.focus(); await p.keyboard.press("Enter"); const card = p.locator(".of-card"); await card.getByText("Last deliveries").waitFor(); await drawn(p);
  ok((await card.locator("h2").first().textContent()) === "Work done" && (await names(p)).join() === ["import page.png", "review.md", "big.zip"].join() && await card.getByText("Finished jobs").isVisible(), `${w}: the bookcase has the last three, then the jobs`, await names(p));
  ok((await card.locator(".dv .t span").allTextContents()).map((t) => /Today|Yesterday/.exec(t)?.[0]).join() === "Today,Today,Yesterday", `${w}: with their day`);
  await axe(p, `the bookcase, ${w}`); await wait(300); await shot(p, `office-${W}-${scheme}`);
  await card.locator("button.f").first().click(); await until("the picture", () => dlg.locator("img").evaluate((i) => i.naturalWidth > 0)); const b = await dlg.boundingBox(); ok(Math.abs(b.x + b.width / 2 - W / 2) < 9, `${w}: large at the second tap, in the middle`, b); await shot(p, `office-viewer-${W}-${scheme}`);
  await p.keyboard.press("Escape"); await dlg.waitFor({ state: "detached" }); ok(await card.isVisible(), `${w}: Esc closes the file, not the card`);
  await wait(500); await card.locator("button.f").nth(1).click(); await dlg.waitFor(); await wait(400); await dlg.getByRole("button", { name: "Close" }).dblclick(); await wait(600); ok(!(await dlg.count()) && await card.isVisible(), `${w}: a double tap on Close leaves the card`);
  // Of one Bot, in its card: what it made, not what it passed on
  const desk = (id) => p.locator(`li[data-id="${id}"] .bot`), shut = async () => { await card.getByRole("button", { name: "Close", exact: true }).click(); await card.waitFor({ state: "detached" }); await wait(300); }; await shut();
  await desk(lead).dispatchEvent("click"); await card.getByText("Nothing delivered yet.").waitFor(); ok(!(await names(p)).length, `${w}: who only passed files on made none`); await shut();
  await desk(maker).dispatchEvent("click"); await card.locator(".dv li").first().waitFor(); ok((await names(p)).join() === ["import page.png", "review.md", "big.zip"].join(), `${w}: its last three, and no key`, await names(p)); ok(/Finished\s+1 job\s+Failed\s+0 jobs/.test(await card.locator(".week").innerText()), `${w}: its last 7 days`, await card.locator(".week").innerText());
  await wait(450); await card.locator("button.f").nth(1).focus(); await p.keyboard.press("Enter"); await dlg.waitFor(); await p.keyboard.press("Escape"); await dlg.waitFor({ state: "detached" }); ok(await p.evaluate(() => document.activeElement.innerText?.includes("review.md")), `${w}: a file opens from the keyboard, and gives the focus back`); await wait(500);
  await card.getByRole("button", { name: "Show more" }).click(); await until("all it has read", async () => (await names(p)).length > 5); ok((await names(p)).includes("gone.zip"), `${w}: Show more`); await axe(p, `its card, ${w}`); await shut(); await shelf.focus(); await p.keyboard.press("Enter"); await card.getByText("Last deliveries").waitFor();
  await card.getByRole("button", { name: "All deliveries" }).click(); await p.locator(".workspace .dv li").first().waitFor(); ok((await p.locator('.workspace nav [aria-current="page"]').textContent()) === "Deliveries", `${w}: All deliveries`);
  // In Lead's chat: Maker's file, where it is
  if (phone) while (!(await p.locator(".bot-row:visible").count())) { await p.goBack(); await wait(400); }
  await p.locator(".bot-row:visible").getByText("Lead", { exact: true }).click(); const pic = p.locator(".msg.bot .thumb img").last(); await pic.waitFor(); await until("the chat's picture", () => pic.evaluate((i) => i.naturalWidth > 0)); ok(!p.lost.length, `${w}: a file of another Bot shows in the chat`, p.lost);
  await p.context().close();
}
await Promise.all([run(1280, 800, "dark"), run(390, 844, "light")]);
// The macOS app is not told the status of a download: a file gone since the list was read must end in words, not in a saved error page.
{ const p = await page({ viewport: { width: 1280, height: 800 } }), saved = []; p.on("download", (d) => saved.push(d));
  await p.addInitScript(() => { Object.defineProperty(navigator, "userAgentData", { get: () => undefined }); Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }); window.__TAURI__ = { core: { invoke: async () => {} }, window: { getCurrentWindow: () => ({ setTheme: async () => {} }) } }; });
  await p.reload(); await p.getByTitle("Workspace").click(); await p.locator(".workspace nav button", { hasText: "Deliveries" }).click(); const link = (name) => p.locator(".dv li", { hasText: name }).locator("a.f"); await link("old-53.csv").waitFor();
  fs.rmSync(old[53]); await link("old-53.csv").click(); await p.getByText("Couldn't download old-53.csv").waitFor().catch(() => {}); ok(await p.getByText("Couldn't download old-53.csv").count() === 1 && !saved.length, "macOS app: a file that is gone: told, nothing saved", saved.length);
  saved.length = 0; await p.route(/files\?.*old-54/, async (r) => { const response = await r.fetch(); fs.rmSync(old[54], { force: true }); await r.fulfill({ response }); }); // gone right after the first answer: what was checked is what is saved
  await link("old-54.csv").focus(); await p.keyboard.press("Enter"); await until("the download", async () => saved.length); await wait(300);
  ok(saved.length === 1 && saved[0].suggestedFilename() === "old-54.csv" && (await saved[0].path().then((f) => fs.readFileSync(f, "utf8"), String)) === "a,b", "macOS app: a good file is saved once, with its name, also if it goes away after the answer"); await p.context().close(); }
await fetch(`${url}/api/bots/${maker}`, { method: "DELETE", headers: auth });
{ const p = await page({ viewport: { width: 1280, height: 800 } }); await p.getByTitle("Workspace").click(); await p.locator(".workspace nav button", { hasText: "Deliveries" }).click(); await p.getByText("Nothing delivered yet. Files your Bots make for you land here.").waitFor(); ok(true, "nothing yet: it says what lands here"); await shot(p, "empty-1280"); }
ok(!errors.length, "no page errors", errors); await br.close(); console.log(fails ? `${fails} failed` : "all ok"); process.exit(fails ? 1 : 0);
