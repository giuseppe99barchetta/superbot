// Settings → Model router against a REAL botd in an isolated HOME/DATA (never production): the real policy, the real refusal with its line, switch, default, Stats.
// BOTD = path of the botd binary (built with the current web/dist); PW = path of playwright; SHOTS = screenshot folder (optional).
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
const { chromium } = await import(process.env.PW ?? "playwright");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "bkreal-")), PASS = "pw-real-test", SECRET = "synthetic-pass-real-1";
const port = await new Promise((ok) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
fs.mkdirSync(`${root}/bin`); for (const h of ["claude", "codex", "pi"]) { fs.writeFileSync(`${root}/bin/${h}`, "#!/bin/sh\nexit 0\n", { mode: 0o755 }); }
const env = { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, PORT: String(port), AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", WEB_DIR: new URL("../dist", import.meta.url).pathname }; // WEB_DIR: the page under test, whatever the binary embeds
let botd = spawn(process.env.BOTD, [], { env, stdio: ["ignore", "ignore", fs.openSync(`${root}/stderr`, "a")] });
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
  const ta = p.locator("#set-router textarea"), sw = p.locator("#set-router input[role=switch]");
  await ta.waitFor();
  const first = await ta.inputValue();
  ok(/^enabled = false/m.test(first) && /\[levels\.claude\]/.test(first), `${name}: the built-in policy from the real server`);
  const status = await p.locator(".rt-status").innerText();
  ok(/Off/.test(status) && /built-in/.test(status), `${name}: off and built-in (${status.replace(/\s+/g, " ")})`);
  // A policy the server refuses: its message and line come from the real parser
  const bad = first.replace("enabled = false", "enabled = false\nnonsense_key = 1");
  await ta.fill(bad); await p.getByRole("button", { name: "Save policy" }).click();
  await p.locator("#set-router [role=alert]").waitFor();
  const err = await p.locator("#set-router [role=alert]").innerText();
  ok(/^Line \d+: /.test(err) && /nonsense_key|unknown/i.test(err), `${name}: real refusal with a line (${err.slice(0, 60)})`);
  if (shots) await p.screenshot({ path: path.join(shots, `reale-${name}-errore.png`) });
  const g = await (await fetch(base + "/api/router", { headers: { authorization: "Basic " + Buffer.from(`:${PASS}`).toString("base64") } })).json();
  ok(!/nonsense_key/.test(g.text), `${name}: nothing saved after the refusal`);
  // The switch: the real server either saves it or says why (a model its harness doesn't list)
  await p.getByRole("button", { name: "Revert" }).click();
  await Promise.all([p.waitForResponse((r) => r.url().endsWith("/api/router") && r.request().method() === "PUT"), sw.click()]);
  await p.waitForTimeout(300);
  const on = await sw.isChecked();
  const after = await (await fetch(base + "/api/router", { headers: { authorization: "Basic " + Buffer.from(`:${PASS}`).toString("base64") } })).json();
  ok(on ? after.enabled && after.saved : (await p.locator("#set-router [role=alert]").count()) === 1 && !after.saved, `${name}: switch ${on ? "saved, server says enabled" : "refused with a message, nothing saved"}`);
  if (shots) await p.screenshot({ path: path.join(shots, `reale-${name}-interruttore.png`) });
  if (on) {
    await p.getByRole("button", { name: "Restore default" }).click(); await p.getByRole("button", { name: "Restore default" }).last().click();
    await p.locator(".bk-note", { hasText: "Back to the built-in" }).waitFor();
    ok(!(await sw.isChecked()), `${name}: Restore default goes back to off`);
  }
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
