// Notes to a Bot at work (ADR 0021) against a REAL botd in an isolated HOME/DATA (never production), with fake harnesses: `claude` reads JSON lines and says so, `codex` can't.
// BOTD = path of the botd binary (built with the current web/dist); PW = path of playwright; AXE = axe.min.js (optional); SHOTS = screenshot folder (optional).
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import { DatabaseSync } from "node:sqlite";
const { chromium } = await import(process.env.PW ?? "playwright");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "notes-")), PASS = "pw-real-test", shots = process.env.SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : x); };
const until = async (what, f) => { for (let i = 0; i < 160; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error("timed out: " + what); };
fs.mkdirSync(`${root}/bin`);
const lib = `await() { n=0; while [ ! -e "$FAKE_DIR/$1" ] && [ $n -lt 2000 ]; do sleep 0.02; n=$((n+1)); done; }
own() { sed '/^\\[New request\\. Only/d'; } # without the line about the recent threads`;
fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash
case "$*" in *"-p /usage"*) echo '{}'; exit;; esac
${lib}
IFS= read -r L; P=$(printf %s "$L" | jq -r .message.content | own)
say() { jq -nc --arg t "$1" '{type:"assistant",message:{content:[{type:"text",text:$t}]}}'; }
tool() { jq -nc --arg t "$1" '{type:"assistant",message:{content:[{type:"tool_use",name:"Bash",input:{command:$t}}]}}'; }
tool "run the long tests"
n=0; while [ ! -e "$FAKE_DIR/end-$BOT_RUN" ] && [ $n -lt 6000 ]; do n=$((n+1))
  if [ -e "$FAKE_DIR/step-$BOT_RUN" ] && read -t 0 && IFS= read -r N; then printf %s "$N" | jq -c '. + {isReplay: true}'; tool "following the note"; fi
  sleep 0.05
done
say "Finished: $P"; echo '{"type":"result","is_error":false}'
[ -e "$FAKE_DIR/linger-$BOT_RUN" ] && await "bye-$BOT_RUN"
exit 0
`, { mode: 0o755 });
fs.writeFileSync(`${root}/bin/codex`, `#!/bin/bash
${lib}
[ "$1" = exec ] || exit 0
P=$(cat | own); echo '{"type":"thread.started","thread_id":"th-1"}'; echo '{"type":"item.started","item":{"type":"command_execution","command":"make"}}'
await "end-$BOT_RUN"; jq -nc --arg t "Finished: $P" '{type:"item.completed",item:{type:"agent_message",text:$t}}'; echo '{"type":"turn.completed"}'
`, { mode: 0o755 });
const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const botd = spawn(process.env.BOTD, [], { env: { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, FAKE_DIR: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", WEB_DIR: new URL("../dist", import.meta.url).pathname }, stdio: "ignore" });
process.on("exit", () => botd.kill()); // also when a step throws
const url = `http://127.0.0.1:${port}`, auth = { authorization: "Basic " + Buffer.from(`user:${PASS}`).toString("base64") };
const get = async (p) => (await fetch(url + p, { headers: auth })).json();
const post = async (p, body) => (await fetch(url + p, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const mark = (n) => fs.writeFileSync(`${root}/${n}`, "");
const br = await chromium.launch(), errors = [];
const bot = (name) => get("/api/bots").then((l) => l.find((b) => b.name === name));
const run = async (name, text) => { const b = await bot(name); const m = await post(`/api/bots/${b.id}/messages`, { text }); await until(`${name} at work`, async () => (await bot(name)).run === m.id); return m.id; };
const page = async (o) => {
  // no service worker: now and then Playwright doesn't see a request of a page it controls, and `route` can't hold it
  const c = await br.newContext({ ...o, serviceWorkers: "block" }), p = await c.newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item").first().waitFor(); return p;
};
const axe = async (p, what) => {
  if (!process.env.AXE) return;
  await p.addScriptTag({ path: process.env.AXE });
  const v = await p.evaluate(async () => (await window.axe.run(document.querySelector("#main"), { rules: { "aria-allowed-role": { enabled: false }, "heading-order": { enabled: false } } /* the composer's combobox, a job's title on the Bridge */ })).violations.map((x) => `${x.id}: ${x.nodes[0].target}`));
  ok(!v.length, `axe: ${what}`, v.join("; "));
};
const wide = async (p, what) => ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".notes")].every((e) => e.scrollWidth <= e.clientWidth + 1)), `nothing wider than the screen: ${what}`);
const shot = (p, n) => shots && p.screenshot({ path: `${shots}/${n}.png` });
const openChat = async (p, name) => { await p.locator(".nav-item", { hasText: "Bridge" }).first().click(); await p.locator(`.node:visible:has(b:text-is("${name}"))`).click(); };

async function desktop() {
  const p = await page({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });
  // Claude, in the chat, by keyboard only
  const one = await run("SuperBot", "Build the report");
  const add = p.locator(".msg.live").getByRole("button", { name: "Add a note" });
  await add.waitFor(); await add.focus(); await p.keyboard.press("Enter");
  const box = p.locator(".msg.live .notes textarea"); await until("focus", () => box.evaluate((e) => e === document.activeElement));
  ok(await p.getByText("Reads it at its next step.").isVisible(), "it says when it reads, before you send");
  await p.keyboard.type("Use euros"); await p.keyboard.press("Shift+Enter"); await p.keyboard.type("not dollars"); await axe(p, "note form, dark"); await shot(p, "chat-form-1280-dark"); await p.keyboard.press("Enter");
  await p.getByText("Sent, not read yet").waitFor(); ok((await p.locator(".n-text").innerText()) === "Use euros\nnot dollars", "Shift+Enter is a new line, Enter sends");
  mark(`step-${one}`); await p.getByText("Read, still working").waitFor(); ok(true, "read only once the harness says so"); await shot(p, "chat-read-1280-dark");
  ok(await add.evaluate((e) => e === document.activeElement), "the focus is back on the button");
  // The text stays through Close, another view, and the end of the run
  await add.click(); await box.fill("One more thing"); await p.keyboard.press("Escape"); await p.getByRole("button", { name: "Finish your note" }).click(); ok((await box.inputValue()) === "One more thing", "Esc closes the form and keeps the text");
  mark(`end-${one}`); await p.locator(".msg.live").waitFor({ state: "detached" }); await p.getByText("It ended before your note.").waitFor(); await shot(p, "chat-late-1280-dark");
  await p.locator(".noted").getByRole("button", { name: "Write it as a message" }).click(); ok((await p.locator(".composer textarea").inputValue()) === "One more thing", "too late: it becomes a message to send"); ok((await get("/api/bots").then((l) => l[0])).working === false, "and nothing was sent by itself");
  await p.locator(".composer textarea").fill("");
  // It gave its answer but lives on: the choice comes instead
  const two = await run("SuperBot", "Second report"); mark(`linger-${two}`); await add.click(); await box.fill("Late one"); mark(`end-${two}`); await p.getByText("Finished: Second report").waitFor(); await box.press("Enter");
  await p.getByText("It has already given its answer.").waitFor(); await p.getByRole("button", { name: "Leave note" }).click(); await p.locator(".msg.you", { hasText: "Late one" }).waitFor(); mark(`bye-${two}`); ok(true, "after its answer: the note can wait for the end");
  const three = await until("the note's own run", async () => { const b = await bot("SuperBot"); return b.run !== two && b.run; }); mark(`end-${three}`); await until("idle", async () => !(await bot("SuperBot")).working);
  // A task of a Codex Bot, on the Bridge: the choice, and a confirm for the restart
  const boss = await bot("SuperBot"), ben = await bot("Ben");
  const task = await delegate(boss.id, ben.id, "Write the importer"); await until("Ben at work", async () => (await get(`/api/tasks/${task}`)).status === "running");
  await openChat(p, "Ben"); await p.getByRole("button", { name: "Add a note" }).click(); await p.getByText("It can't read notes while it works.").waitFor();
  const t = p.locator(".notes textarea"); await t.fill("Accept semicolons too"); await p.getByText("Stop now and restart with the note").click(); await axe(p, "Bridge, the choice, dark"); await wide(p, "Bridge 1280"); await shot(p, "bridge-choice-1280-dark");
  await p.getByRole("button", { name: "Stop and restart…" }).click(); await p.locator(".dlg-confirm[open]").waitFor(); await shot(p, "bridge-confirm-1280-dark"); await p.locator(".dlg-confirm").getByRole("button", { name: "Cancel" }).click();
  ok((await get(`/api/bots/${ben.id}/notes`)).length === 0 && (await t.inputValue()) === "Accept semicolons too", "Cancel: nothing stopped, the text is still there");
  await p.getByRole("button", { name: "Stop and restart…" }).click(); await p.locator(".dlg-go:visible").click();
  const next = await until("the task goes on", async () => (await get("/api/tasks?all=1&since=0")).find((x) => x.continues === task)); ok(await until("the first run stopped", async () => (await get(`/api/tasks/${task}`)).status === "cancelled"), "restart: the first run stops, a second one carries the note");
  await p.keyboard.press("Alt+4"); const row = p.locator('.tl section:has(#tl-stop) .tl-row1', { hasText: "Write the importer" }); await row.focus(); await p.keyboard.press("Enter"); await p.locator(".tk").waitFor();
  await p.locator(".tk .n-st", { hasText: `Goes on in #${next.id}` }).waitFor(); await shot(p, "task-1280-dark"); ok(true, "the old task links the new one");
  await p.locator(".tk .n-st .link").click(); await p.locator(".tk-id", { hasText: `#${next.id}` }).waitFor(); mark(`end-${next.id}`);
}
async function phone() {
  const p = await page({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "light", reducedMotion: "reduce" });
  const id = await run("Cat", "Tidy the photos");
  await p.locator(".bot-row, .row", { hasText: "Cat" }).first().tap(); await p.getByRole("button", { name: "Add a note" }).tap();
  await p.locator(".notes textarea").fill("A long word: " + "x".repeat(120)); await wide(p, "chat 390"); await axe(p, "note form, light, phone"); await shot(p, "chat-form-390-light");
  ok(await p.locator(".notes :is(button, textarea)").evaluateAll((l) => l.every((e) => e.getBoundingClientRect().height >= 44)), "targets of 44px");
  // No answer from the server: the text stays, and trying again makes one note
  let cut = true; await p.route("**/notes", async (r) => { if (cut && r.request().method() === "POST") { cut = false; await r.fetch(); return r.abort(); } return r.continue(); });
  await p.getByRole("button", { name: "Send note" }).tap(); await p.getByText("No answer from the server.").waitFor(); await p.getByRole("button", { name: "Send note" }).tap(); await p.getByText("Sent, not read yet").waitFor();
  ok((await get(`/api/bots/${(await bot("Cat")).id}/notes`)).length === 1, "sent twice, there once");
  // Stopped with the note unread
  await p.locator(".stop").tap(); await p.locator(".noted").getByText("Didn't reach it").waitFor(); await p.locator(".toast, .toasts").getByText("Your note didn't reach Cat.").waitFor(); await wide(p, "a missed note 390"); await axe(p, "a missed note, light"); await shot(p, "chat-missed-390-light");
  mark(`end-${id}`); await p.reload(); await p.locator(".noted").getByText("Didn't reach it").waitFor().catch(async () => { await p.locator(".bot-row, .row", { hasText: "Cat" }).first().tap(); await p.locator(".noted").getByText("Didn't reach it").waitFor(); }); ok(true, "still there after a reload");
}
/** As `botctl delegate` does: from the asker's own run, with a Bot's token, which only the harness has. Here straight into the queue. */
async function delegate(from, to, text) {
  const db = new DatabaseSync(`${root}/data/app.sqlite`); db.exec("PRAGMA busy_timeout=5000"); const at = Date.now();
  const id = Number(db.prepare("INSERT INTO messages (bot_id, role, text, status, from_bot, created_at, thread_id) VALUES (?, 'peer', ?, 'queued', ?, ?, 1)").run(to, text, from, at).lastInsertRowid);
  db.prepare("INSERT INTO tasks (id, bot_id, asker_id, status, title, dir, created_at, priority) VALUES (?, ?, ?, 'queued', ?, ?, ?, 0)").run(id, to, from, text, `${root}/ws/tasks/${id}`, at); db.close();
  const wake = await run("Dan", "wake the queue"); mark(`end-${wake}`); // any run that ends looks at the queue
  return id;
}
try {
  await until("botd", () => get("/api/bots").then((b) => b.length, () => false));
  const db = new DatabaseSync(`${root}/data/app.sqlite`); db.exec("PRAGMA busy_timeout=5000");
  for (const [id, name, h] of [["t0000001", "Ben", "codex"], ["t0000002", "Cat", "claude"], ["t0000003", "Dan", "codex"]]) {
    db.prepare("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES (?, ?, '#f59e0b', 'bean', ?, ?)").run(id, name, h, Date.now());
    fs.mkdirSync(`${root}/data/bots/${id}`, { recursive: true }); fs.writeFileSync(`${root}/data/bots/${id}/MEMORY.md`, `# ${name}\n`);
  }
  db.exec("UPDATE bots SET name = 'SuperBot' WHERE primary_bot = 1"); db.close();
  const done = await Promise.allSettled([desktop(), phone()]);
  for (const [i, r] of done.entries()) if (r.status === "rejected") { fails++; console.log("FAIL", ["desktop", "phone"][i], String(r.reason?.stack ?? r.reason).split("\n").slice(0, 6).join("\n")); }
  ok(!errors.length, "no page errors", errors.join("; "));
} catch (e) { fails++; console.log("FAIL", e.stack); }
if (fails && shots) for (const [i, c] of br.contexts().entries()) for (const p of c.pages()) await p.screenshot({ path: `${shots}/fail-${i}.png` }).catch(() => {});
await br.close(); botd.kill(); await new Promise((r) => botd.once("exit", r)); fs.rmSync(root, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
