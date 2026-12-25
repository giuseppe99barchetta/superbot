// Settings → Model router against a REAL botd in an isolated HOME/DATA (never production): a new install's v2 shadow policy, the real refusal with its line, shadow off, v1 conversion, history, Stats.
// BOTD = path of the botd binary (built with the current web/dist); PW = path of playwright; SHOTS = screenshot folder (optional).
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
const { chromium } = await import(process.env.PW ?? "playwright");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "bkreal-")), PASS = "pw-real-test", SECRET = "synthetic-pass-real-1";
const port = await new Promise((ok) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
fs.mkdirSync(`${root}/bin`); for (const h of ["claude", "codex", "pi"]) { fs.writeFileSync(`${root}/bin/${h}`, "#!/bin/sh\nexit 0\n", { mode: 0o755 }); }
const env = { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, PORT: String(port), AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", WEB_DIR: new URL("../dist", import.meta.url).pathname }; // WEB_DIR: the page under test, whatever the binary embeds
let botd = spawn(process.env.BOTD, [], { env, stdio: ["ignore", "ignore", fs.openSync(`${root}/stderr`, "a")] });
process.on("exit", () => botd.kill()); // also when a step throws
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 100; i++) { try { await fetch(base + "/api/session"); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const shots = process.env.SHOTS;
const br = await chromium.launch();
for (const [name, vp] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]]) {
  const phone = name === "phone";
  const ctx = await br.newContext({ viewport: vp, hasTouch: phone, isMobile: phone });
  const p = await ctx.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
  await p.goto(base);
  await p.locator("#login-password").fill(PASS); await p.locator("button.go").click();
  await p.getByRole("button", { name: "Settings" }).first().click();
  await p.locator("dialog[open]").waitFor();
  if (phone && !(await p.locator(".set-nav").isVisible())) await p.locator("#set-back").click();
  await p.locator("#set-go-router").click();
  const ta = p.locator("#set-router textarea"), status = p.locator("#set-router .rt-status").first();
  await ta.waitFor();
  const api = async () => (await fetch(base + "/api/router", { headers: { authorization: "Basic " + Buffer.from(`:${PASS}`).toString("base64") } })).json();
  const saveBtn = p.getByRole("button", { name: "Save policy" }), note = p.locator(".bk-note");
  const save = async (text) => { await ta.fill(text); await Promise.all([p.waitForResponse((r) => r.url().endsWith("/api/router") && r.request().method() === "PUT"), saveBtn.click()]); await p.waitForTimeout(200); };
  if (!phone) await save(""), await p.getByRole("button", { name: "Restore default" }).click(), await p.getByRole("button", { name: "Restore default" }).last().click(), await note.filter({ hasText: "Back to the built-in" }).waitFor();
  const first = await ta.inputValue();
  ok(/^version = 2/m.test(first) && /^shadow_mode = true/m.test(first), `${name}: a new install gets the v2 policy in shadow from the real server`);
  const st = await status.innerText();
  ok(/Shadow, nothing changes yet · policy v2/.test(st) && /built-in/.test(st), `${name}: status (${st.replace(/\s+/g, " ")})`);
  ok(/Claude 5h: no data/.test(await p.locator(".rt-quota").innerText()), `${name}: no quota reading is shown as no data`);
  ok(/claude-opus-5-5/.test(await p.locator("#set-router [aria-label='Model prices']").innerText()), `${name}: built-in prices`);
  ok(/No shadow decision/.test(await p.locator("#set-router").innerText()) && /No open proposal/.test(await p.locator("#set-router").innerText()), `${name}: empty report and proposals`);
  // A policy the server refuses: its message and line come from the real parser.
  await save(first.replace("enabled = true", "enabled = true\nnonsense_key = 1"));
  const err = await p.locator("#set-router [role=alert]").innerText();
  ok(/^Line \d+: /.test(err) && /nonsense_key|unknown/i.test(err) && !/nonsense_key/.test((await api()).text), `${name}: real refusal with a line, nothing saved (${err.slice(0, 60)})`);
  if (shots) await p.screenshot({ path: path.join(shots, `reale-${name}-errore.png`) });
  // The fake Codex lists no models, so keep only Claude's levels; then shadow off, v1 and back.
  const claude = first.replace(/\[levels\.codex\][^[]*\n(?=\[\[rule)/, "");
  await save(claude);
  ok((await api()).saved && (await api()).version === 2, `${name}: a Claude-only v2 policy saves`);
  await p.getByRole("button", { name: "Start routing" }).click(); await p.locator("dialog.dlg-confirm button[value=ok]").click();
  await status.filter({ hasText: "Active · policy v2" }).waitFor();
  ok((await api()).shadow === false, `${name}: shadow off, saved by the real server`);
  const v1 = 'enabled = true\nbots = []\nstart = "mid"\n\n[levels.claude]\nlow = { model = "haiku" }\nmid = { model = "sonnet" }\nhigh = { model = "opus" }\n';
  await save(v1);
  ok(/On · policy v1/.test(await status.innerText()), `${name}: a v1 policy is still v1`);
  await p.getByRole("button", { name: "Convert to v2" }).click();
  await note.filter({ hasText: "Converted to v2" }).waitFor();
  ok((await api()).version === 1, `${name}: converting saves nothing`);
  await save(await ta.inputValue());
  ok((await api()).version === 2 && (await api()).shadow === true, `${name}: the converted text saves as v2 in shadow`);
  const before = (await api()).history[1];
  await p.getByRole("button", { name: `Restore version ${before.id}` }).click(); await p.locator("dialog.dlg-confirm button[value=ok]").click();
  await p.locator(".rt-done", { hasText: `Version #${before.id} restored` }).waitFor();
  ok((await api()).version === 1 && (await api()).history[0].source === "restore", `${name}: restore from the history brings v1 back`);
  if (shots) await p.screenshot({ path: path.join(shots, `reale-${name}-storico.png`) });
  // Stats: no routed task yet, so no card, and no error
  if (phone) await p.locator("#set-back").click();
  await p.locator("#set-go-stats").click();
  await p.locator("#set-stats .d-empty", { hasText: "No runs" }).waitFor();
  ok((await p.locator("#set-stats h5", { hasText: "Model router" }).count()) === 0, `${name}: Stats (no runs yet) loads without a router card`);
  ok(errs.length === 0, `${name}: no page errors ${errs.join("|")}`);
  await ctx.close();
}
await br.close(); botd.kill("SIGTERM");
fs.rmSync(root, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
