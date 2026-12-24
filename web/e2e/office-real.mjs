// The Office (ADR 0030) against a REAL botd in an isolated HOME/DATA (never production), with a fake `claude`: what it does reaches the page, and nothing else does.
// BOTD = path of the botd binary; PW = path of playwright; OLD = an older botd, to see that it starts on the same data (optional); SHOTS = screenshot folder (optional).
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import { DatabaseSync } from "node:sqlite";
const { chromium } = await import(process.env.PW ?? "playwright");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "office-")), PASS = "pw-real-test", MARK = "zebra-crossing", shots = process.env.SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : JSON.stringify(x)?.slice(0, 900)); };
const until = async (what, f) => { for (let i = 0; i < 200; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error("timed out: " + what); };
fs.mkdirSync(`${root}/bin`);
// Each step waits for its file, 40 s at most: a test that dies leaves nobody behind.
fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash
IFS= read -r L; case "$L" in *wake*) echo '{"type":"result","is_error":false}'; exit 0;; *"Ask me"*) jq -nc '{type:"assistant",message:{content:[{type:"text",text:"One thing.\\n\`\`\`question\\n{\\"title\\": \\"Which database?\\", \\"options\\": [\\"Postgres\\", \\"SQLite\\"]}\\n\`\`\`"}]}}'; echo '{"type":"result","is_error":false}'; exit 0;; esac
at() { n=0; while [ ! -e "$FAKE_DIR/$1-$BOT_RUN" ]; do n=$((n+1)); [ $n -gt 2000 ] && exit 1; sleep 0.02; done; }
use() { jq -nc --arg i "$1" --arg n "$2" --arg c "$3" '{type:"assistant",message:{id:$i,content:[{type:"tool_use",id:$i,name:$n,input:{command:$c,file_path:"/x/${MARK}"}}]}}'; }
end() { jq -nc --arg i "$1" '{type:"user",message:{role:"user",content:[{type:"tool_result",tool_use_id:$i,content:"${MARK}"}]}}'; }
at 1; use a Bash "cd /x/${MARK} && cargo test"; at 2; end a; at 3; use b Read ""
at 4; end b; at 5; use c Bash "npm test -- ${MARK}"; use d Bash "ls ${MARK}"; at 6; end c; at 7; end d
at 8; jq -nc '{type:"assistant",message:{content:[{type:"text",text:"All done"}]}}'; echo '{"type":"result","is_error":false}'
`, { mode: 0o755 });
const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const start = (bin) => spawn(bin, [], { env: { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, FAKE_DIR: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", WEB_DIR: new URL("../dist", import.meta.url).pathname }, stdio: "ignore" });
const stop = (b, sig) => new Promise((r) => { b.once("exit", r); b.kill(sig); });
let botd = start(process.env.BOTD);
const url = `http://127.0.0.1:${port}`, auth = { authorization: "Basic " + Buffer.from(`user:${PASS}`).toString("base64") };
const get = async (p) => (await fetch(url + p, { headers: auth })).json();
const send = async (method, p, body) => { const r = await fetch(url + p, { method, headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) }), v = await r.json(); if (!r.ok) throw new Error(`${p}: ${v.error}`); return v; };
const step = (n, run) => fs.writeFileSync(`${root}/${n}-${run}`, ""), up = () => until("botd", () => get("/api/bots").then((b) => b.length, () => false));
const bot = (name) => get("/api/bots").then((l) => l.find((b) => b.name === name)), db = (f) => { const d = new DatabaseSync(`${root}/data/app.sqlite`); d.exec("PRAGMA busy_timeout=5000"); try { return f(d); } finally { d.close(); } };
/** Every line of the live stream, as it comes. */
const lines = []; let feed;
const listen = async () => { feed = new AbortController(); const r = await fetch(`${url}/api/events`, { headers: auth, signal: feed.signal }); (async () => { let rest = ""; const d = new TextDecoder(); try { for await (const c of r.body) { const l = (rest + d.decode(c, { stream: true })).split("\n"); rest = l.pop(); lines.push(...l.filter((x) => x.startsWith("data:")).map((x) => x.slice(5).trim())); } } catch {} })(); };
const told = (run) => lines.map((l) => { try { return JSON.parse(l); } catch { return {}; } }).filter((e) => e.type === "activity" && e.run === run);
/** As `botctl delegate` does, here straight into the queue; any run that ends looks at it. */
const delegate = async (from, to, title) => { const at = Date.now(), id = db((d) => { const id = Number(d.prepare("INSERT INTO messages (bot_id, role, text, status, from_bot, created_at, thread_id) VALUES (?, 'peer', ?, 'queued', ?, ?, 1)").run(to, title, from, at).lastInsertRowid); d.prepare("INSERT INTO tasks (id, bot_id, asker_id, status, title, dir, created_at, priority) VALUES (?, ?, ?, 'queued', ?, ?, ?, 0)").run(id, to, from, title, `${root}/ws/tasks/${id}`, at); return id; });
  await send("POST", `/api/bots/${(await bot("Dan")).id}/messages`, { text: "wake the queue" }); await until("the task at work", async () => (await get(`/api/tasks/${id}`)).status === "running"); return id; };
const br = await chromium.launch(), errors = [];
try {
  await up(); await stop(botd, "SIGTERM");
  db((d) => { for (const [id, name] of [["t0000001", "Developer"], ["t0000002", "Architect"], ["t0000003", "Dan"]]) { d.prepare("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES (?, ?, '#e8702e', 'bean', 'claude', ?)").run(id, name, Date.now()); fs.mkdirSync(`${root}/data/bots/${id}`, { recursive: true }); fs.writeFileSync(`${root}/data/bots/${id}/MEMORY.md`, `# ${name}\n`); } d.exec("UPDATE bots SET name = 'SuperBot', harness = 'claude' WHERE primary_bot = 1"); });
  botd = start(process.env.BOTD); await up(); await listen();
  const p = await (await br.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" })).newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item").first().waitFor(); const nav = p.locator(".nav-item", { hasText: "Office" });
  ok((await get("/api/state")).office === false && (await nav.count()) === 0, "off by default: not in the menu"); await send("PUT", "/api/settings", { office: true }); await nav.click(); await p.locator(".office .bot").first().waitFor(); ok(true, "turned on in Settings: it comes without a reload");
  const seat = (name) => p.locator(".office .bot").filter({ has: p.locator(".nm", { hasText: name }) }), st = (name) => seat(name).getAttribute("data-st"), is = (name, want) => until(`${name}: ${want}`, async () => (await st(name)) === want);
  ok((await st("SuperBot")) === "idle", "nobody works: idle");
  // AC16: a tool, its end, a tool; then two at once
  const boss = await bot("SuperBot"), dev = await bot("Developer"), run = (await send("POST", `/api/bots/${boss.id}/messages`, { text: `Look at ${MARK}` })).id, n = (k) => until(`${k} activities`, () => told(run).length >= k && told(run));
  await is("SuperBot", "thinking"); step(1, run); await is("SuperBot", "testing"); const chat = await bot("SuperBot"); ok(chat.does === "testing" && chat.doesSince > 0, "a page opened now would know too", chat); step(2, run); await is("SuperBot", "thinking"); step(3, run); await is("SuperBot", "reading");
  // A task meanwhile: two Bots, each its own
  const task = await delegate(boss.id, dev.id, "Write the importer"); step(1, task); await is("Developer", "testing"); ok((await st("SuperBot")) === "delegating", "who asked hands over the work", await st("SuperBot")); await is("SuperBot", "reading"); ok((await st("Developer")) === "testing", "then two at work, each at its own"); ok((await get("/api/tasks?all=1&since=0")).find((t) => t.id === task).does === "testing", "a task says it too"); if (shots) await p.screenshot({ path: `${shots}/real-1280-dark.png` });
  step(4, run); step(5, run); await until("two tools", () => told(run).at(-1)?.does !== "thinking" && told(run).length > 4); const two = told(run).length; step(6, run); await new Promise((r) => setTimeout(r, 400)); ok(told(run).slice(two).every((e) => e.does !== "thinking"), "one of two tools ended: not thinking yet", told(run)); step(7, run); await until("thinking", () => told(run).at(-1).does === "thinking"); ok(true, "both ended: thinking");
  const all = told(run).map((e) => e.does); ok(["testing", "thinking", "reading", "thinking"].every((x, i) => all.filter((y, j) => j || y !== "thinking")[i] === x), "testing, thinking, reading, thinking", all);
  step(8, run); await is("SuperBot", "completed");
  // AC17
  const acts = lines.filter((l) => l.includes('"type":"activity"')); ok(acts.length > 6 && acts.every((l) => !l.includes(MARK) && Object.keys(JSON.parse(l)).sort().join() === "bot,does,run,since,task,type"), "an activity is a word and a time: no command, no path", acts); ok(!(await p.locator("#main").evaluate((e, m) => e.outerHTML.includes(m), MARK)), "nor is there any in the page");
  // AC18: botd dies in the middle of the task
  await stop(botd, "SIGKILL"); await p.locator(".conn").waitFor({ timeout: 20_000 }); ok((await st("Developer")) === "testing", "botd is gone: the office stays as it was"); if (shots) await p.screenshot({ path: `${shots}/real-lost-1280-dark.png` });
  feed.abort(); botd = start(process.env.BOTD); await up(); await p.locator(".conn").waitFor({ state: "detached", timeout: 60_000 }); const after = await get(`/api/tasks/${task}`); console.log(`      after the restart task ${task} is ${after.status}`); await is("Developer", after.status === "running" ? "thinking" : after.status === "queued" ? "idle" : "error"); ok(after.status !== "running" || after.attempts > 1, "after a restart: the Office says what the server says", after);
  await seat("Developer").click(); await p.locator(".of-card").waitFor(); await new Promise((r) => setTimeout(r, 500)); if (shots) await p.screenshot({ path: `${shots}/real-restart-1280-dark.png` });
  // The name of a person: only the user gives it, the page has it at once, and it survives the older botd
  await p.getByLabel("Name in the Office").fill("Bobby Tables"); await p.getByRole("button", { name: "Save" }).click(); await p.locator("#card-t", { hasText: "Bobby Tables · Developer" }).waitFor(); ok((await bot("Developer")).person === "Bobby Tables", "a person's name: saved, the Bot's own stays"); if (shots) await p.screenshot({ path: `${shots}/real-name-1280-dark.png` });
  // From the card, on a phone: a message with a file, the answer to what it asks, Stop
  const arch = await bot("Architect"), msgs = () => get(`/api/bots/${arch.id}/messages`), q = await (await br.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "light" })).newPage(); q.setDefaultTimeout(15000); q.on("pageerror", (e) => errors.push(String(e)));
  await q.goto(url); await q.locator("#login-password").fill(PASS); await q.locator("button.go").click(); const back = q.getByRole("button", { name: "Back to Bots" }), menu = q.locator(".nav-item", { hasText: "Office" }); await back.or(menu).first().waitFor({ state: "attached" }); if (await back.isVisible()) await back.tap(); await menu.tap(); await q.locator(".office .bot").filter({ has: q.locator(".nm", { hasText: "Architect" }) }).tap();
  const c = q.locator(".of-card"), box = c.locator(".say textarea"); await box.waitFor(); await new Promise((r) => setTimeout(r, 500)); await box.fill("Ask me"); await c.locator(".say input[type=file]").setInputFiles({ name: "list.csv", mimeType: "text/csv", buffer: Buffer.from("a,b") }); await until("the file in the draft", async () => (await box.inputValue()).includes("list.csv")); const kept = (await box.inputValue()).match(/File path: (.+)/)[1]; ok(fs.readFileSync(kept, "utf8") === "a,b" && !(await msgs()).length, "a file from the card: it is there, and nothing is sent yet");
  await c.getByRole("button", { name: "Send", exact: true }).tap(); await c.locator(".ask", { hasText: "Which database?" }).waitFor(); if (shots) await q.screenshot({ path: `${shots}/real-answer-390.png` }); ok((await msgs())[0].text.includes("Ask me\n\nAttachment: list.csv"), "sent from the card, and what it asks comes back in the card"); await new Promise((r) => setTimeout(r, 500));
  await c.getByRole("button", { name: "SQLite" }).tap(); await c.locator(".ask").waitFor({ state: "detached" }); const l = await msgs(); ok(l.find((m) => m.question).question.picked === 1 && l.filter((m) => m.role === "user").length === 2, "answered from the card: once", l.map((m) => [m.role, m.text])); const halt = c.getByRole("button", { name: /^Stop/ }); await halt.waitFor(); await new Promise((r) => setTimeout(r, 500)); await halt.tap(); await until("stopped", async () => !(await bot("Architect")).working); await halt.waitFor({ state: "detached" }); ok(true, "Stop ends the run it is at"); await q.context().close();
  await send("PUT", "/api/settings", { office: false }); await p.locator(".office").waitFor({ state: "detached" }); ok((await nav.count()) === 0, "turned off: gone, without a reload");
  await stop(botd, "SIGTERM"); if (process.env.OLD) { botd = start(process.env.OLD); await up(); ok((await get("/api/bots")).length === 4 && (await get("/api/tasks?all=1&since=0")).some((t) => t.id === task), "AC19: the older botd starts on the same data and reads it"); await stop(botd, "SIGTERM"); botd = start(process.env.BOTD); await up(); ok((await bot("Developer")).person === "Bobby Tables", "and back again: the name is still there"); await stop(botd, "SIGTERM"); }
  ok(!errors.length, "no page errors", errors);
} catch (e) { fails++; console.log("FAIL", e.stack.split("\n").slice(0, 5).join("\n")); if (shots) for (const c of br.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${root}-fail.png` }).catch(() => {}); }
await br.close(); if (botd.exitCode === null && botd.signalCode === null) await stop(botd, "SIGTERM"); fs.rmSync(root, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
