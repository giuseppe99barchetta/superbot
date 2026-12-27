// Speaking instead of typing (ADR 0037) against a REAL botd in an isolated HOME/DATA (never production), with a fake microphone (Chromium's), a fake harness and a stand-in for TELEGRAM_STT_CMD.
// BOTD = path of the botd binary; needs web/dist; PW = path of playwright; AXE = axe.min.js (optional); SHOTS = screenshot folder (optional).
// To try the real thing: STT = a transcription program, WAV = a wav file with speech (then only that runs).
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import { DatabaseSync } from "node:sqlite";
const { chromium } = await import(process.env.PW ?? "playwright");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "voice-")), PASS = "pw-real-test", { SHOTS: shots, STT, WAV } = process.env; if (shots) fs.mkdirSync(shots, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : JSON.stringify(x)?.slice(0, 600)); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, f) => { for (let i = 0; i < 200; i++) { const v = await f(); if (v) return v; await wait(50); } throw new Error("timed out: " + what); };
fs.mkdirSync(`${root}/bin`);
fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash
case "$*" in *"-p /usage"*) echo '{}'; exit;; esac
IFS= read -r L; n=0; while [ ! -e "$FAKE_DIR/end-$BOT_RUN" ] && [ $n -lt 1500 ]; do sleep 0.05; n=$((n+1)); done
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Finished"}]}}'; echo '{"type":"result","is_error":false}'
`, { mode: 0o755 });
// It says what the file `words` holds; `slow` keeps it at work, `mute` makes it hear nothing. It notes what it got.
fs.writeFileSync(`${root}/bin/stt`, `#!/bin/bash
cd ${root}; echo "$(stat -c '%a %s' "$1") $(head -c 12 "$1" | tail -c 8 | tr -dc a-z0-9)" >> heard
n=0; while [ -e slow ] && [ $n -lt 400 ]; do sleep 0.05; n=$((n+1)); done
[ -e mute ] && exit 1; cat words
`, { mode: 0o755 });
const mark = (n, on = true) => (on ? fs.writeFileSync(`${root}/${n}`, "") : fs.rmSync(`${root}/${n}`, { force: true })), words = (t) => fs.writeFileSync(`${root}/words`, t);
const heard = () => (fs.existsSync(`${root}/heard`) ? fs.readFileSync(`${root}/heard`, "utf8").trim().split("\n") : []);
const kept = () => { try { return fs.readdirSync(`${root}/data/tmp`).filter((f) => f.startsWith("voice-")); } catch { return []; } };
const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const start = () => spawn(process.env.BOTD, [], { env: { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, FAKE_DIR: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", TELEGRAM_STT_CMD: STT ?? `${root}/bin/stt`, WEB_DIR: new URL("../dist", import.meta.url).pathname }, stdio: "ignore" });
let botd = start();
process.on("exit", () => botd.kill());
const url = `http://127.0.0.1:${port}`, auth = { authorization: "Basic " + Buffer.from(`user:${PASS}`).toString("base64") };
const get = async (p) => (await fetch(url + p, { headers: auth })).json();
const post = (p, body, method = "POST") => fetch(url + p, { method, headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const hear = (body, headers = auth) => fetch(`${url}/api/transcribe`, { method: "POST", headers, body });
const bot = (name) => get("/api/bots").then((l) => l.find((b) => b.name === name));
const run = async (name, text) => { const b = await bot(name), m = await post(`/api/bots/${b.id}/messages`, { text }); await until(`${name} at work`, async () => (await bot(name)).run === m.id); return m.id; };
const br = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", ...(WAV ? [`--use-file-for-fake-audio-capture=${WAV}`] : [])] }), errors = [];
const page = async (o) => {
  const c = await br.newContext({ ...o, serviceWorkers: "block" }), p = await c.newPage(); await c.addInitScript(() => localStorage.setItem("officeMorning", "off")); p.setDefaultTimeout(10000); p.on("pageerror", (e) => errors.push(String(e)));
  p.sent = []; p.on("request", (r) => { if (r.method() === "POST" && /\/(messages|notes)$/.test(r.url())) p.sent.push(r.postData()); });
  await p.goto(url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item").first().waitFor(); return p;
};
const axe = async (p, what) => {
  if (!process.env.AXE) return;
  if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE });
  const v = await p.evaluate(async () => (await window.axe.run(document.querySelector("#main"), { rules: { "aria-allowed-role": { enabled: false }, "heading-order": { enabled: false } } /* as in notes-real */ })).violations.map((x) => `${x.id}: ${x.nodes[0].target}`));
  ok(!v.length, `axe: ${what}`, v);
};
const shot = (p, n) => shots && p.screenshot({ path: `${shots}/${n}.png` });
const at = (p) => p.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent?.trim() || document.activeElement?.tagName);
const tall = (p, box) => p.locator(`${box} .v button, ${box} .mic, ${box} .send-error button`).evaluateAll((l) => l.filter((e) => e.offsetParent).every((e) => { const r = e.getBoundingClientRect(); return r.height >= 44 && r.width >= 44; }));
const wide = (p) => p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
const openBot = (p, name) => p.locator(".bot-row:visible", { hasText: name }).first().click();

/** Chat, 1280, dark: the keyboard alone, then the mouse held down. */
async function desktop() {
  const p = await page({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" }), c = p.locator(".composer"), box = c.locator("textarea"), mic = c.getByRole("button", { name: "Speak instead of typing" }), v = c.locator(".v");
  await openBot(p, "Ben"); await box.fill("First this."); await mic.focus(); await p.keyboard.press("Enter"); await v.getByText("Listening").waitFor();
  await until("the focus on Done", async () => (await at(p)) === "Done"); ok(!(await box.isVisible()) && !(await c.locator(".send").isVisible()), "listening: it takes the place of the field, and there is no Send"); await axe(p, "listening, dark"); await shot(p, "chat-listening-1280-dark");
  words("Then that.\n"); mark("slow"); await wait(700); await p.keyboard.press("Enter"); await v.getByText("Writing it down…").waitFor(); await p.keyboard.press("Enter"); ok(await v.isVisible(), "Enter twice doesn't cancel it"); await axe(p, "writing it down, dark"); await shot(p, "chat-writing-1280-dark");
  const f = await until("the audio on disk", async () => kept()[0]); ok((fs.statSync(`${root}/data/tmp/${f}`).mode & 0o777) === 0o600, "the audio is only the server's");
  ok((await hear("x")).status === 429, "one at a time: the second is told to wait");
  mark("slow", false); await box.waitFor(); ok((await box.inputValue()) === "First this. Then that.", "the words come after what was there", await box.inputValue()); ok(await c.getByText("Read it before you send.").isVisible() && (await at(p)) === "Speak instead of typing", "it says to read it; the focus isn't in the field", await at(p)); ok(!p.sent.length && !kept().length, "nothing was sent, and the audio is gone", [p.sent, kept()]); await shot(p, "chat-read-1280-dark");
  // Cancel while it writes: the program stops, its file goes
  mark("slow"); await wait(450); await mic.focus(); await p.keyboard.press("Space"); await v.getByText("Listening").waitFor(); await wait(700); await p.keyboard.press("Space"); await v.getByText("Writing it down…").waitFor(); await until("the audio on disk", async () => kept()[0]);
  await p.keyboard.press("Escape"); await box.waitFor(); ok((await box.inputValue()) === "First this. Then that.", "Esc: the draft is as it was"); await until("the file gone", async () => !kept().length); ok(true, "cancelled: the audio is gone too"); mark("slow", false); await until("free again", async () => (await hear("x")).status === 200);
  // Held down with the mouse, up to letting go
  words("Held."); await box.fill(""); await wait(450); const r = await mic.boundingBox(); await p.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await p.mouse.down(); await v.getByText("Listening").waitFor(); await wait(800); await p.mouse.up(); await until("the words", async () => (await box.inputValue()) === "Held."); ok(true, "held, then let go: written down");
  // No words, then no network: what was written stays, and so does what was said
  mark("mute"); await wait(450); await mic.click(); await v.getByText("Listening").waitFor(); await wait(700); await v.getByRole("button", { name: "Done" }).click(); await c.getByText("No words were heard. What you had written is still here.").waitFor(); ok((await box.inputValue()) === "Held.", "nothing heard: the draft stays"); await axe(p, "no words, dark"); await shot(p, "chat-nowords-1280-dark"); mark("mute", false);
  await p.route("**/api/transcribe", (x) => x.abort()); words("Kept."); await wait(450); await c.getByRole("button", { name: "Try again" }).click(); await v.getByText("Listening").waitFor(); await wait(700); await v.getByRole("button", { name: "Done" }).click(); await c.getByText("The server didn't answer. What you said is kept.").waitFor(); ok(await mic.isDisabled(), "no answer: first that, then something new");
  await p.unroute("**/api/transcribe"); await wait(450); await c.getByRole("button", { name: "Try again" }).click(); await until("the words", async () => (await box.inputValue()) === "Held. Kept."); ok(true, "Try again sends what was said, not a new one");
  // To another chat halfway: the words are for the Bot it began with
  words("For Ben."); await wait(450); await mic.click(); await v.getByText("Listening").waitFor(); await wait(700); await openBot(p, "Cat"); await p.getByText("What you said goes in your draft to Ben, not sent.").waitFor(); ok((await box.inputValue()) === "" && !(await v.isVisible()), "Cat's chat has nothing of it"); await openBot(p, "Ben"); await until("the words", async () => (await box.inputValue()) === "Held. Kept. For Ben."); ok(!p.sent.length, "and they are in Ben's draft, still not sent", p.sent);
  await wait(450); await c.locator(".send").click(); await until("sent", async () => p.sent.length === 1); ok(p.sent[0].includes("Held. Kept. For Ben."), "only Send sends");
  // A note to a job at work, that ends while you speak
  const id = await run("Dan", "Build it"); await openBot(p, "Dan"); await p.getByRole("button", { name: "Add a note" }).click(); const n = p.locator(".notes"); words("Use euros"); await n.getByRole("button", { name: "Speak instead of typing" }).click(); await n.locator(".v").getByText("Listening").waitFor(); await axe(p, "a note, listening"); await shot(p, "note-listening-1280-dark"); await wait(700);
  mark(`end-${id}`); await p.getByText("It ended before your note.").waitFor(); ok((await p.locator(".notes textarea").inputValue()) === "Use euros", "the job ended meanwhile: a note, not sent"); ok(p.sent.length === 1, "and nothing went by itself", p.sent); await shot(p, "note-late-1280-dark");
}
/** The Office's card on a phone, light, by touch, with reduced motion. */
async function phone() {
  const p = await page({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "light", reducedMotion: "reduce" }), cdp = await p.context().newCDPSession(p);
  const finger = async (el, ms, move = 0) => { const r = await el.boundingBox(), x = r.x + r.width / 2, y = r.y + r.height / 2; await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }); if (move) for (let i = 1; i <= 5; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + (move * i) / 5 }] }); await wait(ms); await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); };
  await p.locator(".nav-item", { hasText: "Office" }).tap(); await p.locator('.office li[data-id="t0000002"] button').first().tap(); const c = p.locator(".of-card"), box = c.locator(".say textarea"), mic = c.getByRole("button", { name: "Speak instead of typing" }), v = c.locator(".v"); await mic.waitFor(); await wait(500);
  ok(await tall(p, ".of-card"), "the microphone is 44 px"); await axe(p, "the card, light"); await shot(p, "office-mic-390-light");
  words("Held on a phone"); await finger(mic, 900, 60); await until("the words", async () => (await box.inputValue()) === "Held on a phone"); ok((await p.evaluate(() => String(getSelection()))) === "" && !(await p.locator(".menu:visible").count()), "held and moved: no selection, no menu, no scroll"); ok(await c.getByText("Read it before you send.").isVisible(), "read it first"); ok((await p.evaluate(() => document.activeElement.tagName)) !== "TEXTAREA", "the keyboard stays down"); await shot(p, "office-read-390-light");
  await wait(450); await finger(mic, 60); await v.getByText("Listening").waitFor(); await wait(900); ok(await v.isVisible(), "a short tap: it goes on with your hands free"); ok(await tall(p, ".of-card") && !(await wide(p)), "targets of 44 px, nothing wider than the screen"); ok((await v.locator(".live-dot").evaluate((e) => getComputedStyle(e).animationName)) === "none", "reduced motion: the dot is still"); await axe(p, "listening, light"); await shot(p, "office-listening-390-light");
  words("and hands free"); await v.getByRole("button", { name: "Done" }).tap(); await until("the words", async () => (await box.inputValue()) === "Held on a phone and hands free"); ok(true, "Done writes it down");
  // The card closes halfway
  words("then more"); await wait(450); await finger(mic, 60); await v.getByText("Listening").waitFor(); await wait(700); await c.getByRole("button", { name: "Close" }).tap(); await p.getByText("What you said goes in your draft to Cat, not sent.").waitFor(); await p.locator('.office li[data-id="t0000002"] button').first().tap(); await until("the words", async () => (await box.inputValue()) === "Held on a phone and hands free then more"); ok(!p.sent.length, "the card closed: the words are in its draft, not sent", p.sent);
  // Off for this app
  await p.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", "NotAllowedError")); }); await wait(500); await finger(mic, 60); await c.getByText("The microphone is off for this app.").waitFor(); ok((await box.inputValue()).endsWith("then more"), "not allowed: the draft stays"); await wait(450); ok(await tall(p, ".of-card"), "44 px here too"); await axe(p, "the microphone is off, light"); await shot(p, "office-off-390-light");
}
async function server() {
  ok((await hear("x", {})).status === 401 && (await hear("x", { authorization: "Bearer nope" })).status === 401, "not without a login");
  ok((await hear("")).status === 400, "no audio: 400"); ok((await hear(Buffer.alloc(4 * 1024 * 1024 + 1))).status === 413, "over 4 MB: 413"); ok((await get("/api/state")).voice === true, "the page knows it can");
}
/** Killed at work: the next start deletes what was left. */
async function killed() {
  mark("slow"); const cut = hear("x").catch(() => 0); await until("the audio on disk", async () => kept()[0]); botd.kill("SIGKILL"); await new Promise((r) => botd.once("exit", r)); await cut; ok(kept().length === 1, "killed: the file is still there"); mark("slow", false);
  botd = start(); await until("botd again", () => get("/api/bots").then((b) => b.length, () => false)); ok(!kept().length, "and gone at the next start");
}
/** The real program on real speech, from the microphone to the draft. */
async function real() {
  const p = await page({ viewport: { width: 1280, height: 800 } }), c = p.locator(".composer"); await openBot(p, "Ben"); await c.getByRole("button", { name: "Speak instead of typing" }).click(); await c.locator(".v").getByText("Listening").waitFor(); await wait(+(process.env.SECONDS_OF ?? 10) * 1000);
  const t = Date.now(); await c.getByRole("button", { name: "Done" }).click(); await until("the words", async () => (await c.locator("textarea").inputValue()) || (await c.locator(".send-error").count())); const got = await c.locator("textarea").inputValue(); ok(got, "words from the real program"); console.log(`      ${((Date.now() - t) / 1000).toFixed(1)} s: ${got}`); ok(!kept().length, "no audio left");
}
try {
  await until("botd", () => get("/api/bots").then((b) => b.length, () => false));
  const db = new DatabaseSync(`${root}/data/app.sqlite`); db.exec("PRAGMA busy_timeout=5000");
  for (const [id, name] of [["t0000001", "Ben"], ["t0000002", "Cat"], ["t0000003", "Dan"]]) { db.prepare("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES (?, ?, '#f59e0b', 'bean', 'claude', ?)").run(id, name, Date.now()); fs.mkdirSync(`${root}/data/bots/${id}`, { recursive: true }); fs.writeFileSync(`${root}/data/bots/${id}/MEMORY.md`, `# ${name}\n`); }
  db.close(); await post("/api/settings", { office: true }, "PUT");
  // One at a time: the server writes down only one thing at once.
  for (const f of WAV ? [real] : [desktop, phone, server, killed]) try { await f(); } catch (e) { fails++; console.log("FAIL", f.name, String(e.stack).split("\n").slice(0, 6).join("\n")); if (shots) for (const [i, c] of br.contexts().entries()) for (const p of c.pages()) await p.screenshot({ path: `${shots}/fail-${f.name}-${i}.png` }).catch(() => {}); }
  if (!WAV) ok(heard().some((l) => /^600 \d{4,}/.test(l)), "the program got real recordings", heard());
  ok(!errors.length, "no page errors", errors);
} catch (e) { fails++; console.log("FAIL", e.stack); }
await br.close(); botd.kill(); await new Promise((r) => (botd.exitCode !== null || botd.signalCode ? r() : botd.once("exit", r))); fs.rmSync(root, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
