// Routines that run once, stay silent, or watch a command (ADR 0039), against a REAL botd in an isolated HOME/DATA with a fake harness (never production).
// Run: BOTD=<botd> PW=<playwright/index.mjs> [CHROME=<chrome>] [SHOTS=dir] node e2e/routines-real.mjs   (needs `vite build`; botctl next to botd; jq)
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import { DatabaseSync } from "node:sqlite";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "routines-")), PASS = "pw-real-test";
const port = await new Promise((ok) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
fs.mkdirSync(`${root}/bin`);
fs.writeFileSync(`${root}/bin/claude`, `#!/bin/sh
case "$*" in *--input-format*) IFS= read -r LINE; PROMPT=$(printf %s "$LINE" | jq -j .message.content);; *) PROMPT=$(cat);; esac
say() { printf '{"type":"assistant","message":{"content":[{"type":"text","text":"%s"}]}}\\n' "$1"; }
case "$PROMPT" in
  *"(Routine started by webhook"*) sleep 2; say "Looking"; say "[SILENT]";;
  *"watch the release"*) botctl routine add --check "git ls-remote origin main || true" "Release" "*/10 * * * *" "Tell me what is new" > /dev/null 2>&1; say "It is watched";;
  *) say ok;;
esac
`, { mode: 0o755 });
const env = { PATH: `${root}/bin:${path.dirname(process.env.BOTD)}:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, PORT: String(port), AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", WEB_DIR: process.env.WEB_DIR ?? new URL("../dist", import.meta.url).pathname };
const base = `http://127.0.0.1:${port}`, headers = { authorization: "Basic " + Buffer.from(`:${PASS}`).toString("base64"), "x-requested-with": "SuperBot", "content-type": "application/json" };
const botd = spawn(process.env.BOTD, [], { env, stdio: ["ignore", "ignore", fs.openSync(`${root}/stderr`, "a")] });
process.on("exit", () => { botd.kill(); fs.rmSync(root, { recursive: true, force: true }); });
for (let i = 0; i < 100; i++) { try { await fetch(base + "/api/session"); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
let fails = 0; const ok = (c, m, extra = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : extra); };
const call = async (method, url, body) => (await fetch(base + url, { method, headers, body: body && JSON.stringify(body) })).json();
const bot = (await call("GET", "/api/state")).bots.find((b) => b.primary);
const list = () => call("GET", `/api/bots/${bot.id}/routines`);
const br = await chromium.launch({ executablePath: process.env.CHROME }), shots = process.env.SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });

async function run(name, viewport, colorScheme) {
  const phone = viewport.width < 720, ctx = await br.newContext({ viewport, colorScheme, hasTouch: phone, isMobile: phone, locale: "en-GB" });
  const p = await ctx.newPage(), errs = []; p.setDefaultTimeout(8000); p.on("pageerror", (e) => errs.push(String(e)));
  const shot = (n) => shots && p.screenshot({ path: `${shots}/${name}-${n}.png` });
  for (const r of await list()) await call("DELETE", `/api/routines/${r.id}`);
  await p.goto(base); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click();
  if (phone) await p.locator(".bot-row", { hasText: bot.name }).first().click();
  await p.locator(".composer textarea, .composer [contenteditable]").first().waitFor();
  const details = async () => { if (!await p.getByRole("button", { name: "New routine" }).count()) await p.locator('[aria-label*="etails"]').first().click(); await p.getByRole("button", { name: "New routine" }).first().waitFor(); };
  await details();

  // Once
  const dlg = p.locator("dialog.dlg[open]"), save = dlg.locator("button[type=submit]");
  await p.getByRole("button", { name: "New routine" }).first().click();
  await dlg.getByLabel("Name").fill("Call the dentist"); await dlg.getByLabel("1 · Trigger").selectOption("once");
  ok(await dlg.getByLabel("Catch up after downtime").isChecked() && !await dlg.getByLabel("2 · Condition").count(), `${name}: once catches up and has no condition`);
  await dlg.getByLabel("3 · Instructions").fill("Remind me");
  ok(await save.isDisabled(), `${name}: not without a time`);
  const d = new Date(Date.now() + 3 * 86_400_000), two = (n) => String(n).padStart(2, "0"), at = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T18:06`;
  await dlg.getByLabel("Date and time").fill("2020-01-01T10:00"); await dlg.getByText("That time has passed").waitFor();
  ok(await save.isDisabled(), `${name}: not in the past`);
  await dlg.getByLabel("Date and time").fill(at); await dlg.locator(".schedule-preview li").waitFor();
  await dlg.getByLabel("Stay silent when").check(); await dlg.getByLabel("Start from a clean").check(); await shot("1-once");
  ok(await dlg.evaluate((e) => e.scrollWidth <= e.clientWidth), `${name}: nothing sticks out of the dialog`);
  await save.click(); await dlg.waitFor({ state: "detached" }).catch(() => {});
  await p.getByText(`Once, ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`).waitFor();
  let [r] = await list();
  ok(r.once && r.quiet && r.clean && r.catch_up && r.once_at === +new Date(at), `${name}: saved as chosen`, JSON.stringify(r));
  // The name alone: its time stays
  await p.locator(".routine-edit").first().click();
  ok(await dlg.getByLabel("Date and time").inputValue() === at, `${name}: it opens with its time`);
  await dlg.getByLabel("Name").fill("Dentist"); await save.click(); await p.locator(".routine-edit", { hasText: "Dentist" }).waitFor();
  const again = (await list())[0]; ok(again.once_at === r.once_at && again.enabled, `${name}: a new name keeps the time`);

  // The user's own command, and why it doesn't work
  await p.locator(".routine-edit").first().click(); await dlg.getByLabel("1 · Trigger").selectOption("hourly"); await dlg.getByLabel("2 · Condition").selectOption("check");
  ok(await save.isDisabled(), `${name}: not without the command`);
  await dlg.getByRole("textbox", { name: "Command" }).fill("df --output=pcent / | tail -1"); await dlg.getByLabel("Stop after the first change").check(); await dlg.locator(".schedule-preview li").first().waitFor();
  await dlg.getByRole("textbox", { name: "Command" }).scrollIntoViewIfNeeded(); await shot("2-check"); await save.click(); await p.locator(".routine-edit", { hasText: "Every hour" }).waitFor();
  [r] = await list(); ok(r.condition === "check" && r.check_cmd === "df --output=pcent / | tail -1" && r.once && r.once_at === null, `${name}: the command is saved`, JSON.stringify(r));
  const db = new DatabaseSync(`${root}/data/app.sqlite`); db.exec("PRAGMA busy_timeout = 5000; UPDATE routines SET check_error = 'The command ended with code 2:\nno such host'"); db.close();
  await call("PATCH", `/api/routines/${r.id}`, { name: "Disk" }); await p.getByText("The command ended with code 2").waitFor(); await shot("3-error");

  // Nothing to say: its line comes and goes
  const quiet = await call("POST", `/api/bots/${bot.id}/routines`, { name: "Night look", cron: "0 0 1 1 *", instruction: "look", quiet: true });
  if (phone) await p.goBack();
  const line = p.locator(".messages").getByText("Night look: look");
  await call("POST", `/api/routines/${quiet.id}/test`, {}); await line.waitFor(); await line.waitFor({ state: "hidden" });
  ok(!await p.getByText("Looking").count() && !await p.getByText("[SILENT]").count(), `${name}: the silent run left nothing`);
  await details(); await p.getByText("nothing to say").first().waitFor(); await shot("4-silent"); if (phone) await p.goBack();

  // A Bot's command waits for the user
  await call("POST", `/api/bots/${bot.id}/messages`, { text: "watch the release" });
  await p.locator(".ask", { hasText: "Command: git ls-remote origin main || true" }).waitFor(); await shot("5-card");
  ok(!(await list()).some((x) => x.name === "Release"), `${name}: nothing saved before the answer`);
  await p.locator(".ask .opt", { hasText: "Approve" }).click(); await p.locator("dialog.dlg-confirm[open]").getByRole("button", { name: "Approve" }).click(); await p.getByText("It is watched").last().waitFor();
  ok((await list()).some((x) => x.name === "Release" && x.check_cmd === "git ls-remote origin main || true"), `${name}: approved and saved`);
  ok(!errs.length, `${name}: no page error`, errs.join("; "));
  await ctx.close();
}
for (const [n, v, c] of [["desk-dark", { width: 1280, height: 900 }, "dark"], ["phone-light", { width: 390, height: 844 }, "light"], ["desk-light", { width: 1280, height: 900 }, "light"], ["phone-dark", { width: 390, height: 844 }, "dark"]]) {
  const c2 = new DatabaseSync(`${root}/data/app.sqlite`); c2.exec("PRAGMA busy_timeout = 5000; DELETE FROM messages"); c2.close();
  try { await run(n, v, c); } catch (e) { fails++; console.log("FAIL", n, String(e).slice(0, 600)); }
}
await br.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
