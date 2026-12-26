// A message that starts beside a run at work (ADR 0032), against a REAL botd in an isolated HOME/DATA (never production), with a fake `claude`.
// BOTD = path of the botd binary; PW = path of playwright; AXE = axe.min.js (optional); SHOTS = screenshot folder (optional).
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import { DatabaseSync } from "node:sqlite";
const { chromium } = await import(process.env.PW ?? "playwright");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "aside-")), PASS = "pw-real-test", shots = process.env.SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : x); };
const until = async (what, f) => { for (let i = 0; i < 160; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error("timed out: " + what); };
fs.mkdirSync(`${root}/bin`);
// Writes a word of its answer, then works until told to end; one that hears of a run aside is the second.
fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash
case "$*" in *"-p /usage"*) echo '{}'; exit;; esac
IFS= read -r L; P=$(printf %s "$L" | jq -r .message.content | tail -n 1)
say() { jq -nc --arg t "$1" '{type:"assistant",message:{content:[{type:"text",text:$t}]}}'; }
jq -nc --arg t "Writing about $P" '{type:"stream_event",event:{type:"content_block_delta",delta:{type:"text_delta",text:$t}}}'
n=0; while [ ! -e "$FAKE_DIR/end-$BOT_RUN" ] && [ $n -lt 2000 ]; do [ -e "$FAKE_DIR/say-$BOT_RUN" ] && { rm "$FAKE_DIR/say-$BOT_RUN"; say "Halfway: $P"; }; sleep 0.05; n=$((n+1)); done
say "Finished: $P"; echo '{"type":"result","is_error":false}'
`, { mode: 0o755 });
const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const botd = spawn(process.env.BOTD, [], { env: { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, FAKE_DIR: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", PARALLEL_AFTER: "1", WEB_DIR: new URL("../dist", import.meta.url).pathname }, stdio: "ignore" });
process.on("exit", () => botd.kill()); // also when a step throws
const url = `http://127.0.0.1:${port}`, auth = { authorization: "Basic " + Buffer.from(`user:${PASS}`).toString("base64") };
const get = async (p) => (await fetch(url + p, { headers: auth })).json();
const post = async (p, body) => (await fetch(url + p, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const mark = (n) => fs.writeFileSync(`${root}/${n}`, "");
const br = await chromium.launch(), errors = [];
const bot = (name) => get("/api/bots").then((l) => l.find((b) => b.name === name));
const run = async (name, text) => { const b = await bot(name); const m = await post(`/api/bots/${b.id}/messages`, { text }); await until(`${name} at work`, async () => (await bot(name)).run === m.id); return m.id; };
const page = async (o) => {
  const c = await br.newContext(o), p = await c.newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item").first().waitFor(); return p;
};
const axe = async (p, what) => {
  if (!process.env.AXE) return;
  await p.addScriptTag({ path: process.env.AXE });
  const v = await p.evaluate(async () => (await window.axe.run(document.querySelector("#main"), { rules: { "aria-allowed-role": { enabled: false }, "heading-order": { enabled: false } } /* the composer's combobox, a job's title on the Bridge */ })).violations.map((x) => `${x.id}: ${x.nodes[0].target}`));
  ok(!v.length, `axe: ${what}`, v.join("; "));
};
const wide = async (p, what) => ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `nothing wider than the screen: ${what}`);
const shot = (p, n) => shots && p.screenshot({ path: `${shots}/${n}.png` });
async function flow(name, o, long) {
  const p = await page(o), w = o.viewport.width, m = await bot(name), id = m.id;
  const end = async () => { mark(`end-${second}`); await p.locator(".msg-body", { hasText: "Finished: Quick question" }).waitFor(); await p.locator(".msg.live").waitFor({ state: "detached" }); await p.context().close(); };
  if (w < 600) await p.locator(".bot-row, .row", { hasText: name }).first().tap(); else if (!m.primary) await p.locator(`.bot-row[aria-label*="${name}"], .row`, { hasText: name }).first().click();
  const first = await run(name, long), row = p.locator(".asides li");
  await p.locator(".msg.live", { hasText: `Writing about ${long}` }).waitFor(); ok(await row.count() === 0, `${w}: nothing aside yet`);
  await p.getByRole("button", { name: "Add a note" }).click(); await p.getByLabel(`Note to ${name}`).fill("By month"); // half written when its run steps aside
  const second = await run(name, "Quick question");
  await row.waitFor(); await p.locator(".msg.live", { hasText: "Writing about Quick question" }).waitFor();
  ok((await row.innerText()).includes(`Still working on: ${long}`), `${w}: the live answer, and a line for the run aside`, await row.innerText());
  ok(await p.getByText("running for").count() === 0, `${w}: it isn't counted as a task`);
  await wide(p, w); await axe(p, w); await shot(p, `aside-${w}-${o.colorScheme}`);
  ok(await p.getByText("It ended before your note").count() === 0, `${w}: the note being written isn't said to be late`);
  await p.getByRole("button", { name: "Send note" }).click();
  ok(await until("the note", async () => (await get(`/api/bots/${id}/notes`)).some((x) => x.run === first && x.text === "By month" && x.mode === "live")), `${w}: and still goes to the run aside`);
  mark(`say-${first}`); await p.getByText(`Halfway: ${long}`).waitFor();
  ok(await p.locator(".msg.live", { hasText: "Writing about Quick question" }).isVisible(), `${w}: the live draft stays while the other writes`);
  if (w >= 600) { // the Bridge's panel: two runs of the chat, each with its own words and its own Stop
    await p.locator(".nav-item", { hasText: "Bridge" }).click(); await p.locator(`.node:visible:has(b:text-is("${name}"))`).click();
    const jobs = p.locator(".in-body .job"), other = jobs.filter({ has: p.getByRole("button", { name: `Stop : ${long}` }) }); await jobs.nth(1).waitFor();
    ok(await jobs.count() === 2 && await p.locator(".in-body .tk-live").count() === 1 && await other.count() === 1 && await other.locator(".tk-live").count() === 0, "the panel: the live words are only the live run's", await p.locator(".in-body").innerText());
    await shot(p, "aside-panel"); await other.getByRole("button", { name: /^Stop/ }).click(); await jobs.nth(1).waitFor({ state: "detached" });
    const b = await bot(name); ok(b.run === second && b.working && b.aside.length === 0, "the panel's Stop ends only the run aside", JSON.stringify(b.aside));
    await p.locator(".bot-row", { hasText: name }).first().click(); await p.locator(".msg.live").waitFor(); return end();
  }
  const stop = row.getByRole("button", { name: `Stop ${long}` }); if (w < 600) ok((await stop.boundingBox()).height >= 44, "its Stop is a target of 44px", JSON.stringify(await stop.boundingBox()));
  await stop.focus(); await p.keyboard.press("Enter"); await row.waitFor({ state: "detached" });
  const now = await bot(name); ok(now.run === second && now.working && now.aside.length === 0, `${w}: its Stop ends only it`);
  await end();
}
try {
  await until("botd", () => get("/api/bots").then((b) => b.length, () => false));
  const db = new DatabaseSync(`${root}/data/app.sqlite`); db.exec("PRAGMA busy_timeout=5000");
  db.prepare("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES ('t0000002', 'Cat', '#f59e0b', 'bean', 'claude', ?)").run(Date.now());
  fs.mkdirSync(`${root}/data/bots/t0000002`, { recursive: true }); fs.writeFileSync(`${root}/data/bots/t0000002/MEMORY.md`, "# Cat\n");
  db.exec("UPDATE bots SET name = 'SuperBot' WHERE primary_bot = 1"); db.close();
  const done = await Promise.allSettled([
    flow("SuperBot", { viewport: { width: 1280, height: 800 }, colorScheme: "dark" }, "Build the quarterly report"),
    flow("Cat", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "light", reducedMotion: "reduce" }, "Sort every photo of the last ten years by place and by who is in it"),
  ]);
  for (const r of done) if (r.status === "rejected") { fails++; console.log("FAIL", String(r.reason?.stack ?? r.reason).split("\n").slice(0, 6).join("\n")); }
  ok(!errors.length, "no page errors", errors.join("; "));
} catch (e) { fails++; console.log("FAIL", e.stack); }
if (fails && shots) for (const [i, c] of br.contexts().entries()) for (const p of c.pages()) await p.screenshot({ path: `${shots}/fail-${i}.png` }).catch(() => {});
await br.close(); botd.kill(); await new Promise((r) => botd.once("exit", r)); fs.rmSync(root, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
