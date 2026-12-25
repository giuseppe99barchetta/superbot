// Memory and files against a REAL botd in an isolated HOME/DATA (never production): a real folder is indexed, searched, opened, rebuilt.
// BOTD = path of the botd binary; PW = path of playwright; SHOTS = screenshot folder (optional).
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
const { chromium } = await import(process.env.PW ?? "playwright");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rcreal-")), PASS = "pw-real-test";
const port = await new Promise((ok) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
fs.mkdirSync(`${root}/bin`); for (const h of ["claude", "codex", "pi"]) fs.writeFileSync(`${root}/bin/${h}`, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
fs.mkdirSync(`${root}/proj`);
fs.writeFileSync(`${root}/proj/decisioni.md`, "# Decisioni\n\nAbbiamo deciso che il deploy del zebrafish avviene solo il venerdi, con approvazione.\n\n## Altro\n\nTesto <b>non</b> in grassetto.\n");
const env = { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, PORT: String(port), AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0",
  RECALL_ROOTS: `progetto=${root}/proj`, RECALL_SCAN_SECS: "60", WEB_DIR: new URL("../dist", import.meta.url).pathname };
const botd = spawn(process.env.BOTD, [], { env, stdio: ["ignore", "ignore", fs.openSync(`${root}/stderr`, "a")] });
process.on("exit", () => botd.kill()); // also when a step throws
const base = `http://127.0.0.1:${port}`, auth = { authorization: "Basic " + Buffer.from(`:${PASS}`).toString("base64") };
for (let i = 0; i < 100; i++) { try { await fetch(base + "/api/session"); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const status = async () => (await fetch(base + "/api/recall/status", { headers: auth })).json();
let s; for (let i = 0; i < 100; i++) { s = await status(); if (!s.indexing && s.roots?.[0]?.files === 1) break; await new Promise((r) => setTimeout(r, 200)); }
ok(s.roots?.[0]?.files === 1, `the folder is indexed (${JSON.stringify(s.roots)})`);
const shots = process.env.SHOTS, br = await chromium.launch();
for (const [name, vp] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]]) {
  const phone = name === "phone";
  const ctx = await br.newContext({ viewport: vp, hasTouch: phone, isMobile: phone });
  const p = await ctx.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
  await p.goto(base); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click();
  await p.getByRole("button", { name: "Settings" }).first().click(); await p.locator("dialog[open]").waitFor();
  if (phone && !(await p.locator(".set-nav").isVisible())) await p.locator("#set-back").click();
  await p.locator("#set-go-recall").click();
  const sc = p.locator("#set-recall"); await sc.getByText("What is indexed").waitFor();
  const t = await sc.innerText();
  ok(/progetto/.test(t) && /team · 1 files/.test(t) && /Up to date/.test(t), `${name}: real state shows the folder and "Up to date"`);
  if (shots) await p.screenshot({ path: path.join(shots, `reale-${name}-settings.png`) });
  await Promise.all([p.waitForResponse((r) => r.url().endsWith("/api/recall/reindex") && r.status() === 202), (async () => { await sc.getByRole("button", { name: "Rebuild index" }).click(); await p.getByRole("button", { name: "Rebuild", exact: true }).last().click(); })()]);
  await p.waitForFunction(() => /Up to date/.test(document.querySelector("#set-recall")?.textContent ?? ""), null, { timeout: 20000 });
  ok(true, `${name}: Rebuild accepted by the real server, back to "Up to date"`);
  await p.keyboard.press("Escape"); await p.locator("dialog[open]").waitFor({ state: "detached" });
  // Search → Memory and files
  await p.getByRole("button", { name: "Search and commands" }).first().click(); await p.locator("input.cp-input").fill("search");
  await p.locator(".cp-list li", { hasText: "Search chats" }).first().click();
  await p.locator("main input[type=search]").fill("zebrafish");
  const sec = p.locator("section.rc"); await sec.locator("article").first().waitFor({ timeout: 15000 });
  const text = await sec.innerText();
  ok(/decisioni\.md|Decisioni/.test(text) && /File/.test(text) && /Every Bot/.test(text) && (await sec.locator("mark", { hasText: /zebrafish/i }).count()) >= 1, `${name}: the real hit, kind, who sees it, marked word`);
  if (shots) await p.screenshot({ path: path.join(shots, `reale-${name}-ricerca.png`) });
  await sec.getByRole("button", { name: /Open source/ }).first().click();
  await p.locator("dialog.rc-dlg[open] pre").waitFor();
  const ex = await p.locator("dialog.rc-dlg pre").innerText();
  ok(/zebrafish/.test(ex) && /<b>non<\/b>/.test(ex) && (await p.locator("dialog.rc-dlg b").count()) === 0, `${name}: the real excerpt, markup shown as text`);
  await p.keyboard.press("Escape");
  const bots = await (await fetch(base + "/api/state", { headers: auth })).json();
  const other = bots.bots[0]?.id;
  await sec.locator("select").selectOption(other);
  await p.waitForFunction(() => !document.querySelector("section.rc [role=alert]"), null, { timeout: 15000 });
  await p.waitForTimeout(600);
  ok((await sec.locator("[role=alert]").count()) === 0 && /Showing only what/.test(await sec.innerText()), `${name}: View as a Bot is accepted by the real server`);
  ok(errs.length === 0, `${name}: no page errors ${errs.join("|")}`);
  await ctx.close();
}
await br.close(); botd.kill("SIGTERM");
const log = fs.readFileSync(`${root}/stderr`, "utf8"); ok(!/panic/.test(log), "no panic in the server log");
fs.rmSync(root, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
