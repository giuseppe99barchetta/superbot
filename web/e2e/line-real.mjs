// The verdict of a line's review in its task's card (ADR 0033), against a real botd: its own HOME and DATA, a fake harness.
// Run: BOTD=<botd> PW=<playwright/index.mjs> [AXE=<axe.min.js>] [SHOTS=dir] node e2e/line-real.mjs   (needs `vite build`; botctl next to botd; jq, git)
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
const { chromium } = await import(process.env.PW ?? "playwright");
const PASS = "pw-real-test", S = process.env.SHOTS, dist = new URL("../dist", import.meta.url).pathname; if (S) fs.mkdirSync(S, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : x); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "line-")), NOTE = "The total is wrong when the cart is empty, and averyverylongnamewithoutanyspaceinit_that_would_push_the_page_sideways has no test";
for (const d of ["bin", "ws", "code"]) fs.mkdirSync(`${root}/${d}`);
fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash
case "$*" in *"-p /usage"*) echo '{}'; exit;; esac
IFS= read -r -t 20 L; P=$(printf %s "$L" | jq -r .message.content)
case "$P" in
  *"This is a review"*"the tax"*) botctl verdict approved "Fine" > /dev/null; echo boom >&2; exit 1;;
  *"Check only what"*) botctl verdict approved "Both are fixed" > /dev/null;;
  *"This is a review"*) botctl verdict changes "${NOTE}" > /dev/null;;
esac
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Done."}]}}'; echo '{"type":"result","is_error":false,"result":"Done."}'
`, { mode: 0o755 });
fs.writeFileSync(`${root}/meminfo`, "MemTotal: 99999999 kB\nMemAvailable: 60000000 kB\n"); // room for a task, whatever this machine has
const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const log = fs.openSync(`${root}/log`, "w");
const botd = spawn(process.env.BOTD, [], { cwd: root, stdio: ["ignore", log, log], env: { PATH: `${root}/bin:${path.dirname(process.env.BOTD)}:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, WEB_DIR: dist, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off", RECALL: "off" } });
const br = await chromium.launch();
try {
  const url = `http://127.0.0.1:${port}`, head = { "content-type": "application/json", origin: url, "x-requested-with": "SuperBot", "sec-fetch-site": "same-origin" };
  for (let i = 0; i < 100; i++) { try { await fetch(url + "/healthz"); break; } catch { await wait(50); } }
  head.cookie = (await fetch(url + "/api/login", { method: "POST", headers: head, body: JSON.stringify({ password: PASS, remember: false }) })).headers.get("set-cookie").split(";")[0];
  const call = async (method, p, body) => { const r = await fetch(url + p, { method, headers: head, body: body && JSON.stringify(body) }), t = await r.text(); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${t}`); try { return JSON.parse(t); } catch { return t; } };
  for (const name of ["Ned", "Rev"]) await call("POST", "/api/bots", { name, harness: "claude" });
  const from = (await call("GET", "/api/state")).bots.find((b) => b.primary).id;
  const id = +(await call("POST", "/api/ask", { from, to: "Ned", text: "Add up the cart", wait: false, dir: fs.realpathSync(`${root}/code`), review: "Rev" })).match(/#(\d+)/)[1];
  let line = [];
  for (let i = 0; i < 400 && !(line.length === 4 && line.every((t) => t.finishedAt)); i++) { await wait(50); line = (await call("GET", "/api/tasks?all=1")).filter((t) => t.line === id).sort((a, b) => a.id - b.id); }
  ok(line.map((t) => t.verdict?.code ?? "-").join() === "-,changes,-,approved", "a line of four steps", JSON.stringify(line.map((t) => [t.id, t.status, t.verdict])));

  // A review that says "approved" and then fails approves nothing: its card must not say so.
  const tax = +(await call("POST", "/api/ask", { from, to: "Ned", text: "Add up the tax", wait: false, dir: fs.realpathSync(`${root}/code`), review: "Rev" })).match(/#(\d+)/)[1];
  let failed; for (let i = 0; i < 400 && !failed?.finishedAt; i++) { await wait(50); failed = await call("GET", `/api/tasks/${tax + 1}`); }
  ok(failed.status === "failed" && failed.verdict?.code === "approved", "a review that failed after its verdict", JSON.stringify([failed.status, failed.verdict]));

  await Promise.all([[390, 844, "light"], [390, 844, "dark"], [1280, 800, "light"], [1280, 800, "dark"]].map(async ([width, height, colorScheme]) => {
    const n = `${width}-${colorScheme}`, c = await br.newContext({ viewport: { width, height }, colorScheme, reducedMotion: "reduce", hasTouch: width < 720, isMobile: width < 720 }), p = await c.newPage(); p.setDefaultTimeout(15000);
    await p.goto(`${url}/?task=${line[1].id}`); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click();
    const row = p.locator(".tk-verdict"); await row.waitFor();
    ok((await row.innerText()).trim() === `Asked for changes: ${NOTE}`, `${n} the review's card says how it ended`, await row.innerText());
    ok(await p.evaluate(() => { const b = document.querySelector(".in-body"); return document.documentElement.scrollWidth <= innerWidth && b.scrollWidth <= b.clientWidth; }), `${n} no sideways scroll`);
    if (process.env.AXE) { await p.addScriptTag({ path: process.env.AXE }); const v = await p.evaluate(async () => (await axe.run(document.querySelector(".tk-verdict"))).violations.map((x) => x.id)); ok(!v.length, `${n} axe`, v.join()); }
    if (S) await p.screenshot({ path: `${S}/verdict-${n}.png` });
    await p.goto(`${url}/?task=${id}`); await p.locator(".tk-result").waitFor(); ok(!(await row.count()), `${n} none on a task without a verdict`);
    await p.goto(`${url}/?task=${tax + 1}`); await p.locator(".tk-err").waitFor(); ok(!(await row.count()), `${n} none on a review that failed`);
    await c.close();
  }));
} catch (e) { ok(false, "it ran to the end", `${e.stack}\n${fs.readFileSync(`${root}/log`, "utf8").slice(-2000)}`); }
finally { await br.close(); botd.kill(); await wait(200); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
console.log(fails ? `${fails} failed` : "all ok"); process.exit(fails ? 1 : 0);
