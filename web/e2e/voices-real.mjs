// Settings → Voices (ADR 0049) against a REAL botd in an isolated HOME/DATA (never production), with a stand-in for TTS_CMD.
// BOTD = path of the botd binary; needs web/dist; PW = path of playwright; SHOTS = screenshot folder (optional); TTS = a real voice program.
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
const { chromium } = await import(process.env.PW ?? "playwright");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "voices-")), PASS = "pw-real-test", { SHOTS: shots, TTS } = process.env; if (shots) fs.mkdirSync(shots, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : JSON.stringify(x)?.slice(0, 600)); };
// A second of silence; `mute` writes nothing.
const wav = Buffer.alloc(44 + 16000); wav.write("RIFF"); wav.writeUInt32LE(36 + 16000, 4); wav.write("WAVEfmt ", 8); [[16, 16], [20, 1], [22, 1], [34, 16]].forEach(([at, v]) => wav.writeUInt16LE(v, at)); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.write("data", 36); wav.writeUInt32LE(16000, 40);
fs.writeFileSync(`${root}/silence.wav`, wav);
fs.writeFileSync(`${root}/tts`, `#!/bin/sh
case "$1" in voices) printf 'anna\\tAnna\\nbruno\\tBruno\\nmute\\tBroken voice\\n';; say) [ "$2" = mute ] || cp ${root}/silence.wav "$3";; esac
`, { mode: 0o755 });
const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const botd = spawn(process.env.BOTD, [], { env: { PATH: "/usr/bin:/bin", HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", TTS_CMD: TTS ?? `${root}/tts`, WEB_DIR: new URL("../dist", import.meta.url).pathname }, stdio: "ignore" });
process.on("exit", () => botd.kill());
const url = `http://127.0.0.1:${port}`;
for (let i = 0; i < 200; i++) { if (await fetch(url).then(() => true, () => false)) break; await new Promise((r) => setTimeout(r, 50)); }
const br = await chromium.launch(), errors = [];
for (const [name, o] of [["390-light", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "light" }], ["1280-dark", { viewport: { width: 1280, height: 800 }, colorScheme: "dark" }]]) {
  const p = await (await br.newContext({ ...o, serviceWorkers: "block" })).newPage(); p.setDefaultTimeout(120000); p.on("pageerror", (e) => errors.push(String(e)));
  await p.addInitScript(() => localStorage.setItem("officeMorning", "off"));
  const before = fs.existsSync(`${root}/data/tts-voice`) ? fs.readFileSync(`${root}/data/tts-voice`, "utf8") : "";
  await p.goto(url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click();
  await p.getByRole("button", { name: "Settings" }).first().click(); await p.locator("#set-go-voices").click();
  const sec = p.locator("#set-voices"), radios = sec.getByRole("radio"); await radios.first().waitFor();
  const first = sec.locator("li").first(), second = sec.locator("li").nth(1);
  await first.getByRole("button").click(); await first.locator("audio").waitFor();
  ok((await first.locator("audio").evaluate((a) => new Promise((r) => a.readyState ? r(a.duration) : (a.onloadedmetadata = () => r(a.duration))))) > 0.5, `${name}: the trial phrase is a sound the browser plays`);
  // Each pass picks another one: a tap on the chosen one changes nothing.
  const pick = o.hasTouch ? second : first; await pick.locator("label").click(); await sec.getByText("Saved", { exact: true }).waitFor();
  const saved = fs.readFileSync(`${root}/data/tts-voice`, "utf8"); ok(saved !== before && await pick.getByRole("radio").isChecked(), `${name}: the choice is in DATA_DIR/tts-voice`, saved);
  if (!TTS) { await sec.getByRole("button", { name: "Listen to Broken voice" }).click(); await sec.getByText("The voice program failed").waitFor(); ok(true, `${name}: a failure is said`); }
  ok(!(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)), `${name}: nothing wider than the screen`);
  ok((await sec.locator("li button, li label").evaluateAll((l) => l.every((e) => e.getBoundingClientRect().height >= (matchMedia("(pointer: coarse)").matches ? 44 : 24)))), `${name}: big enough to tap`);
  if (shots) await p.screenshot({ path: `${shots}/voices-${name}.png` });
  await p.close();
}
ok(!errors.length, "no page errors", errors);
await br.close(); process.exit(fails ? 1 : 0);
