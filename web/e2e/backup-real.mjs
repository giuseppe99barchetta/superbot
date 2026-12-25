// Settings → Backup against a REAL botd in an isolated HOME/DATA (never production): Export → encrypted download → upload it back → verify → restore.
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
  const ctx = await br.newContext({ viewport: vp, hasTouch: phone, isMobile: phone, acceptDownloads: true });
  const p = await ctx.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
  await p.goto(base);
  await p.locator("#login-password").fill(PASS); await p.locator("button.go").click();
  await p.getByRole("button", { name: "Settings" }).first().click();
  await p.locator("dialog[open]").waitFor();
  if (phone && !(await p.locator(".set-nav").isVisible())) await p.locator("#set-back").click();
  await p.locator("#set-go-backup").click();
  await p.getByRole("button", { name: "Export now" }).waitFor();
  // Export → encrypted download
  await p.getByRole("button", { name: "Export now" }).click();
  await p.locator("dialog.bk-dlg[open]").waitFor();
  await p.locator(".bk-dlg input[type=password]").nth(0).fill(SECRET); await p.locator(".bk-dlg input[type=password]").nth(1).fill(SECRET);
  const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Encrypt and download" }).click()]);
  const file = path.join(root, `${name}.sbk.enc`); await dl.saveAs(file);
  const head = fs.readFileSync(file).subarray(0, 7).toString();
  ok(head === "SBKENC1" && fs.statSync(file).size > 1000, `${name}: downloaded file is a real encrypted backup (${fs.statSync(file).size} B)`);
  await p.waitForTimeout(300);
  // Upload it back, verify (wrong then right passphrase), restore it
  await p.locator("#set-backup input[type=file]").setInputFiles(file);
  const row = p.locator("#set-backup .bk-list li", { hasText: "Uploaded" }).first();
  await row.waitFor();
  await row.getByRole("button", { name: /^Verify/ }).click();
  await p.locator(".bk-dlg input[type=password]").fill("wrong-passphrase-x"); await p.getByRole("button", { name: "Check" }).click();
  await p.locator(".bk-dlg [role=alert]").waitFor();
  ok(/Wrong passphrase/.test(await p.locator(".bk-dlg [role=alert]").innerText()), `${name}: wrong passphrase refused by the server`);
  await p.locator(".bk-dlg input[type=password]").fill(SECRET); await p.getByRole("button", { name: "Check" }).click();
  await p.locator(".bk-report").waitFor();
  ok(await p.getByText("The backup is sound").count() === 1, `${name}: verify report from the real server`);
  if (shots) await p.screenshot({ path: path.join(shots, `reale-${name}-verifica.png`) });
  await p.getByRole("button", { name: "Close" }).last().click();
  await row.getByRole("button", { name: /^Restore/ }).click();
  await p.locator(".bk-dlg input[type=password]").fill(SECRET); await p.getByRole("button", { name: "Check" }).click();
  await p.locator(".bk-report").waitFor();
  ok(await p.locator(".bk-dlg .bk-trust").isVisible(), `${name}: trust warning in the restore dialog`);
  await p.locator(".bk-dlg .dlg-field input").fill(await p.locator(".bk-dlg code").first().innerText());
  if (shots) await p.screenshot({ path: path.join(shots, `reale-${name}-ripristina.png`) });
  const gone = new Promise((r) => botd.once("exit", r)); // before the click: it can exit at once
  await p.getByRole("button", { name: "Restore and restart" }).click();
  await p.getByText("Restarting…").waitFor();
  // no systemd here: after the clean exit, start botd again like systemd would; the page must see it and report the outcome
  await gone;
  botd = spawn(process.env.BOTD, [], { env, stdio: ["ignore", "ignore", fs.openSync(`${root}/stderr`, "a")] });
  await p.getByText(/Restored\.|The restore failed/).waitFor({ timeout: 60000 });
  ok(await p.getByText("Restored.").count() === 1, `${name}: restore done after the restart, outcome shown`);
  if (shots) await p.screenshot({ path: path.join(shots, `reale-${name}-esito.png`) });
  await p.getByRole("button", { name: "Done" }).click();
  ok(errs.length === 0, `${name}: no page errors ${errs.join("|")}`);
  await ctx.close();
}
await br.close(); botd.kill("SIGTERM");
const leak = fs.readFileSync(`${root}/stderr`, "utf8").includes(SECRET);
ok(!leak, "passphrase not in the server log");
fs.rmSync(root, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
