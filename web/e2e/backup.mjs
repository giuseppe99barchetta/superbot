// Settings → Backup against a fake of the §5.1 API: Export → Download (encrypted) → Upload → Verify → Restore, phone and desktop, light and dark.
// PW = path of playwright; DIST = a dist folder (default ../dist, `npm run build` first); SHOTS = screenshot folder (optional).
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import os from "node:os";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname;
const shots = process.env.SHOTS;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = { id: "b1", name: "Ada", color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] };
const S = (key, value, min, max, type = "int") => ({ key, value, source: "default", default: value, min, max, type });
const settings = [S("max_workers", 3, 1, 10), S("backup_hours", 24, 0, 168), S("backup_keep", 7, 1, 90), S("backup_attachments", 0, 0, 1, "bool")];
const T = Date.now();
const item = (n, kind, ago, size, enc = false) => ({ name: `superbot-20261220-${n}-${kind}.sbk${enc ? ".enc" : ""}`, kind, size, createdAt: T - ago, attachments: false, encrypted: enc });
const base = [item("040000", "auto", 12 * 36e5, 11.2e6), item("040001", "auto", 36 * 36e5, 11.0e6), item("101500", "pre-restore", 5 * 864e5, 10.4e6)];
let items = [];
let lastRestore = null, restoreAt = 0, restoring = 0, busyBlock = false, downloads = [], restores = [], checks = [];
const json = (r, v, c = 200) => r.writeHead(c, { "content-type": "application/json" }).end(JSON.stringify(v));
const body = (q) => new Promise((ok) => { const c = []; q.on("data", (x) => c.push(x)); q.on("end", () => { const d = Buffer.concat(c); try { ok(JSON.parse(d.toString() || "{}")); } catch { ok({ raw: d.length }); } }); });
const report = (n) => ({ ok: true, createdAt: T - 12 * 36e5, commit: "abc1234", attachments: false, counts: { bots: 4, messages: 5210, tasks: 130, routines: 6, memories: 5, files: 5, bytes: 4200 }, diff: { botsAdded: ["Nina"], botsRemoved: [], messages: -312 }, neutralize: { queuedTasks: 2, queuedMessages: 1, telegramPending: 0, telegramIn: 0 }, disk: { need: 4e7, free: 9e10 }, blockers: busyBlock ? ["busy"] : [] });
const srv = http.createServer(async (q, r) => {
  const u = q.url.split("?")[0], m = q.method;
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: true, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/api/settings") return json(r, { settings, telegram: { on: false } });
  if (u === "/api/backups" && m === "GET") {
    if (restoring && Date.now() < restoring) { r.destroy(); return; }
    if (restoring) { restoring = 0; lastRestore = { at: Date.now(), ok: true, error: null, source: "x" }; }
    return json(r, { dir: "backups", items, last: { at: T - 12 * 36e5, ok: true, error: null }, next: T + 12 * 36e5, lastRestore, disk: { free: 85e9, total: 250e9 } });
  }
  if (u === "/api/backups" && m === "POST") { const it = item("161000", "manual", 0, 11.3e6); items = [it, ...items]; return void setTimeout(() => json(r, { item: it }, 201), 400); }
  if (u === "/api/backups/upload") { const b = await body(q); const it = item("161500", "uploaded", 0, 9.8e6, true); items = [it, ...items]; return json(r, { item: it }, 201); }
  const mm = u.match(/^\/api\/backups\/([^/]+)(?:\/(download|check|restore))?$/);
  if (mm) {
    const name = decodeURIComponent(mm[1]), act = mm[2], b = m === "DELETE" ? {} : await body(q);
    if (m === "DELETE") { items = items.filter((i) => i.name !== name); r.writeHead(204).end(); return; }
    if (act === "download") { downloads.push({ name, b }); if (!b.passphrase || b.passphrase.length < 12) return json(r, { error: "passphrase too short" }, 400); r.writeHead(200, { "content-type": "application/octet-stream" }).end(Buffer.from("SBKENC1\0fake")); return; }
    if (act === "check") { checks.push(b); if (items.find((i) => i.name === name)?.encrypted && b.passphrase !== "right-passphrase-1") return json(r, { error: "wrong_passphrase_or_damaged" }, 400); return json(r, report(name)); }
    if (act === "restore") { restores.push({ name, b }); if (b.confirm !== name) return json(r, { error: "confirm does not match" }, 400); if (busyBlock) return json(r, { error: "blocked", blockers: ["busy"] }, 409); restoring = Date.now() + 2500; return json(r, { restarting: true }, 202); }
  }
  if (/\/messages$|\/away/.test(u)) return json(r, u.endsWith("messages") ? [] : null);
  if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
  if (u === "/api/version") return json(r, { commit: "dev", update: null, state: null });
  if (u === "/api/harnesses/claude/models") return json(r, []);
  if (u === "/api/usage") return json(r, []);
  if (u.startsWith("/api/")) return json(r, {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bk-"));
fs.writeFileSync(path.join(tmp, "superbot-up.sbk.enc"), "SBKENC1\0xx");

for (const [name, vp] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]]) {
  const phone = name === "phone";
  for (const scheme of ["light", "dark"]) {
    const first = scheme === "light";
    const ctx = await br.newContext({ viewport: vp, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1, colorScheme: scheme, acceptDownloads: true });
    const p = await ctx.newPage();
    const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
    const shot = (n) => shots && p.screenshot({ path: path.join(shots, `${name}-${scheme}-${n}.png`) });
    items = base.map((i) => ({ ...i })); lastRestore = null; busyBlock = false; downloads = []; restores = []; checks = [];
    await p.goto(url); await p.getByText("Ada").first().waitFor();
    await p.getByRole("button", { name: "Settings" }).first().click();
    await p.locator("dialog[open]").waitFor();
    if (phone && !(await p.locator(".set-nav").isVisible())) await p.locator("#set-back").click();
    await p.locator("#set-go-backup").click();
    await p.waitForTimeout(100);
    await p.locator("#set-backup .bk-list li").first().waitFor();
    const overflow = () => p.evaluate(() => [...document.querySelectorAll("dialog[open] .set-body, dialog[open] .bk-dlg")].some((e) => e.scrollWidth > e.clientWidth + 1));
    ok(await p.locator("#set-backup .bk-list li").count() === 3, `${name}/${scheme}: list shows 3 backups`);
    ok(await p.locator("#w-backup_hours").count() === 1 && await p.locator("#set-bk-att").count() === 1, `${name}/${scheme}: settings controls shown`);
    ok(!(await overflow()), `${name}/${scheme}: no horizontal scroll`);
    if (phone) {
      const small = await p.locator("#set-backup button, #set-backup label.btn").evaluateAll((a) => a.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).length);
      ok(small === 0, `${name}: buttons >= 44px`);
    }
    await p.evaluate(() => document.querySelector("#set-backup")?.scrollIntoView());
    const TRUST = /Restore only backups you made yourself\. A backup holds routines, saved prompts and Bot instructions: one made by someone else can make the Bots run its commands on this server\./;
    ok(TRUST.test(await p.locator("#set-backup .bk-trust").first().innerText()) && await p.locator("#set-backup > .bk-trust, #set-backup .bk-trust").first().isVisible(), `${name}/${scheme}: trust warning next to Upload`);
    await p.locator("#set-backup .bk-act").scrollIntoViewIfNeeded(); await shot("1b-upload");
    await p.evaluate(() => document.querySelector("#set-backup")?.scrollIntoView());
    await shot("1-lista");

    // Export now → straight to the encrypted download dialog
    await p.getByRole("button", { name: "Export now" }).click(); const dim = (l) => l.evaluate((e) => +getComputedStyle(e).opacity), making = p.getByRole("button", { name: "Creating…" }); await making.waitFor();
    ok(await dim(making) === 1 && await making.isDisabled() && await dim(p.locator(".bk-act label")) < .5, "while it works: what it says is readable, the button beside it looks off");
    await p.locator("dialog.bk-dlg[open]").waitFor();
    ok(await p.locator("#set-backup .bk-list li").count() === 4, "export: new backup listed");
    ok(await p.evaluate(() => document.activeElement?.textContent?.trim()) === "Cancel", "download dialog: focus on Cancel");
    await p.locator(".bk-dlg input[type=password]").first().fill("short");
    ok(await p.getByRole("button", { name: "Encrypt and download" }).isDisabled(), "download: short passphrase refused");
    await p.locator(".bk-dlg input[type=password]").first().fill("a-long-passphrase-1");
    await p.locator(".bk-dlg input[type=password]").nth(1).fill("different-long-pass");
    ok(await p.getByRole("button", { name: "Encrypt and download" }).isDisabled(), "download: mismatch refused");
    await shot("2-scarica");
    await p.locator(".bk-dlg input[type=password]").nth(1).fill("a-long-passphrase-1");
    const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Encrypt and download" }).click()]);
    ok(dl.suggestedFilename().endsWith(".sbk.enc"), `download: file ends .sbk.enc (${dl.suggestedFilename().slice(0, 30)})`);
    ok(downloads.at(-1)?.b.passphrase === "a-long-passphrase-1" && !q(p.url()), "download: passphrase only in the body, not in the address");
    await p.locator("dialog.bk-dlg[open]").waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    await p.waitForTimeout(200);
    ok(await p.locator("dialog.bk-dlg[open]").count() === 0, "download: dialog closes");
    ok(/passphrase/.test(await p.locator(".bk-note").innerText()), "download: note about keeping the passphrase");

    // Upload an encrypted file, verify it (wrong, then right passphrase)
    await p.locator('#set-backup input[type=file]').setInputFiles(path.join(tmp, "superbot-up.sbk.enc"));
    await p.locator("#set-backup .bk-list li", { hasText: "Uploaded" }).waitFor();
    await p.locator("#set-backup .bk-list li", { hasText: "Uploaded" }).getByRole("button", { name: /^Verify/ }).click();
    await p.locator(".bk-dlg input[type=password]").fill("wrong-passphrase-x");
    await p.getByRole("button", { name: "Check" }).click();
    await p.locator(".bk-dlg [role=alert]").waitFor();
    ok(/Wrong passphrase/.test(await p.locator(".bk-dlg [role=alert]").innerText()), "verify: wrong passphrase said so");
    await p.locator(".bk-dlg input[type=password]").fill("right-passphrase-1");
    await p.getByRole("button", { name: "Check" }).click();
    await p.locator(".bk-report").waitFor();
    ok(await p.getByText("The backup is sound").count() === 1, "verify: report shows, nothing changed");
    await shot("3-verifica");
    await p.getByRole("button", { name: "Close" }).last().click();

    // Restore an unencrypted one: auto check, blocker, then confirm by name
    const row = p.locator("#set-backup .bk-list li").filter({ hasText: "Automatic" }).first();
    busyBlock = true;
    await row.getByRole("button", { name: /^Restore/ }).click();
    await p.locator(".bk-block").waitFor();
    ok(await p.getByRole("button", { name: "Restore and restart" }).count() === 0, "restore: a blocker hides the button");
    await shot("4-blocco");
    await p.getByRole("button", { name: "Cancel" }).last().click();
    busyBlock = false;
    await row.getByRole("button", { name: /^Restore/ }).click();
    await p.locator(".bk-report").waitFor();
    ok(TRUST.test(await p.locator(".bk-dlg .bk-trust").innerText()) && await p.locator(".bk-dlg .bk-trust").isVisible(), "restore dialog: trust warning before the confirm");
    const go = p.getByRole("button", { name: "Restore and restart" });
    ok(await go.isDisabled(), "restore: disabled until the name is typed");
    await p.locator(".bk-dlg .dlg-field input").fill("nope");
    ok(await go.isDisabled(), "restore: a wrong name keeps it disabled");
    await shot("5-ripristina");
    ok(!(await overflow()), `${name}/${scheme}: dialog has no horizontal scroll`);
    const name0 = await p.locator(".bk-dlg code").first().innerText();
    await p.locator(".bk-dlg .dlg-field input").fill(name0);
    await go.click();
    await p.getByText("Restarting…").waitFor();
    ok(true, "restore: restarting shown");
    await p.keyboard.press("Escape");
    ok(await p.locator("dialog.bk-dlg[open]").count() === 1, "restore: Esc doesn't close it while restarting");
    await shot("6-riavvio");
    await p.getByText("Restored.").waitFor({ timeout: 20000 });
    ok(restores.at(-1)?.b.confirm === name0, "restore: confirm = file name sent");
    await shot("7-esito");
    await p.getByRole("button", { name: "Done" }).click();
    await p.waitForTimeout(200);
    ok(/Last restore/.test(await p.locator("#set-backup").innerText()), "restore: outcome stays in the page");

    // Delete
    await p.locator("#set-backup .bk-list li").last().getByRole("button", { name: /^Delete/ }).click();
    await p.locator("dialog.dlg-confirm[open]").waitFor();
    await p.getByRole("button", { name: "Delete backup" }).click();
    ok(await p.waitForFunction(() => document.querySelectorAll("#set-backup .bk-list li").length === 4).then(() => true, () => false), "delete: one fewer");
    ok(errs.length === 0, `${name}/${scheme}: no page errors ${errs.join("|")}`);
    await ctx.close();
  }
}
function q(u) { return new URL(u).search; }
await br.close(); srv.close(); fs.rmSync(tmp, { recursive: true });
console.log(fails ? `${fails} FAILED` : "all ok");
process.exit(fails ? 1 : 0);
