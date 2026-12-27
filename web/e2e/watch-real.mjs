// Watched actions (ADR 0040): Settings > Actions and a project's free pushes, against a real botd: its own HOME and DATA, a fake harness, a real git repository.
// Run: BOTD=<botd> PW=<playwright/index.mjs> [AXE=<axe.min.js>] [SHOTS=dir] node e2e/watch-real.mjs   (needs `vite build`; botctl next to botd; git)
import { spawn, execFileSync } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
const { chromium } = await import(process.env.PW ?? "playwright");
const PASS = "pw-real-test", S = process.env.SHOTS ?? "shots", dist = new URL("../dist", import.meta.url).pathname; fs.mkdirSync(S, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : x); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 200; i++) { if (await f()) return true; await wait(50); } return false; };

const root = fs.mkdtempSync(path.join(os.tmpdir(), "watch-")), repo = `${root}/ws/code`; fs.mkdirSync(`${root}/bin`); fs.mkdirSync(repo, { recursive: true });
const call = (name, input, i) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: `t${i}`, name, input }] } });
const CALLS = [["Bash", { command: `cd ${repo} && git push origin main` }], ["Bash", { command: "ssh SECRETHOST uptime" }], ["Bash", { command: "rm -rf /srv/SECRETHOST" }], ["mcp__mail__send_message", { to: "SECRETHOST" }]];
fs.writeFileSync(`${root}/said`, [...CALLS.map(([n, x], i) => call(n, x, i)), '{"type":"assistant","message":{"content":[{"type":"text","text":"Done."}]}}', '{"type":"result","is_error":false}', ""].join("\n"));
fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash\ncase "$*" in *"-p /usage"*) exit;; esac\nIFS= read -r -t 20 L\ncat "${root}/said"\n`, { mode: 0o755 });
const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { env: { PATH: process.env.PATH, HOME: root } });
git("init", "-q"); git("commit", "-q", "--allow-empty", "-m", "first");
fs.writeFileSync(`${root}/meminfo`, "MemTotal: 99999999 kB\nMemAvailable: 60000000 kB\n");
const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const log = fs.openSync(`${root}/log`, "w");
const botd = spawn(process.env.BOTD, [], { cwd: root, stdio: ["ignore", log, log], env: { PATH: `${root}/bin:${path.dirname(process.env.BOTD)}:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, WEB_DIR: dist, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off" } });
const br = await chromium.launch();
try {
  const url = `http://127.0.0.1:${port}`, head = { "content-type": "application/json", origin: url, "x-requested-with": "SuperBot", "sec-fetch-site": "same-origin" }; // a page's own
  await until(() => fetch(url + "/healthz").then(() => true, () => false));
  head.cookie = (await fetch(url + "/api/login", { method: "POST", headers: head, body: JSON.stringify({ password: PASS, remember: false }) })).headers.get("set-cookie").split(";")[0];
  const api = async (method, p, body) => { const r = await fetch(url + p, { method, headers: head, body: body && JSON.stringify(body) }); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`); return r.json(); };
  const code = await api("POST", "/api/projects", { name: "Code" }); await api("PATCH", `/api/projects/${code.id}`, { revision: code.revision, folder: repo });
  const ned = await api("POST", "/api/bots", { name: "Ned", harness: "claude" });
  const rows = async () => (await api("GET", "/api/actions")).actions.length;
  const said = async () => (await api("GET", `/api/bots/${ned.id}/messages`)).filter((m) => m.role === "bot").length;
  const work = async (n) => { const had = await said(); await api("POST", `/api/bots/${ned.id}/messages`, { text: "go" }); return (await until(async () => (await said()) > had)) && until(async () => (await rows()) === n); };
  ok(await work(0) && !(await wait(300)) && (await rows()) === 0, "off: a run leaves nothing");

  for (const [w, h, scheme] of [[1280, 800, "light"], [390, 844, "dark"]]) {
    const n = `${w}-${scheme}`, touch = w < 720, errors = [], check = (c, m, x) => ok(c, `${n} ${m}`, x);
    await api("PUT", "/api/settings", { guard_mode: 0 }); await api("PUT", `/api/actions/projects/${code.id}`, { free: false });
    const had = await rows();
    const c = await br.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, hasTouch: touch, isMobile: touch, reducedMotion: "reduce", serviceWorkers: "block" }), p = await c.newPage(); p.setDefaultTimeout(8000); p.on("pageerror", (e) => errors.push(String(e)));
    const sec = p.locator("#set-actions"), sw = p.locator("#set-guard_mode"), push = p.locator("#push-free"), latest = sec.getByRole("list", { name: "Latest actions" }).getByRole("listitem");
    const axe = async (what, on) => { if (!process.env.AXE) return; if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE }); const v = await p.evaluate(async (on) => (await axe.run(document.querySelector(on))).violations.map((x) => `${x.id}: ${x.nodes.slice(0, 3).map((y) => y.target).join(" ")}`), on); check(!v.length, `${what}: axe`, v.join("; ")); };
    const start = async () => { await p.goto("about:blank"); await p.goto(url); await p.locator(".nav-item, .tabbar").first().waitFor(); };
    const settings = async () => { await start(); await p.getByRole("button", { name: /^Settings/ }).first().click(); if (await p.locator("#set-back").isVisible()) await p.locator("#set-back").click(); await p.locator("#set-go-actions").click(); await sec.getByText("Last 7 days").waitFor(); };
    const project = async () => { await start(); await p.locator(".nav-item, .tabbar button", { hasText: /Workspace|Files/ }).first().click(); await p.getByRole("tab", { name: "Projects" }).or(p.getByRole("button", { name: "Projects", exact: true })).first().click(); const row = p.locator(`[data-id="${code.id}"]`), folder = p.getByRole("heading", { name: "Folder" }); await row.or(folder).first().waitFor(); if (await row.isVisible()) await row.click(); await folder.waitFor(); };
    const top = async () => (await latest.allInnerTexts()).slice(0, 4).join("\n");
    await p.goto(url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item, .tabbar").first().waitFor();

    await settings(); check(!(await sw.isChecked()), "off at first"); check(await sec.getByText("The list isn't complete.").isVisible(), "says what it misses");
    if (!had) check(await sec.getByText("Nothing yet.").isVisible(), "empty: says so");
    await sw.focus(); await p.keyboard.press("Space"); check(await until(async () => (await api("GET", "/api/settings")).settings.find((s) => s.key === "guard_mode").value === 1), "on, by keyboard");
    check(await work(had + 4), "the four actions of a run");
    await settings(); await latest.first().waitFor(); const text = await top();
    check(/ssh/.test(text) && /rm -r/.test(text) && /mcp__mail__send_message/.test(text) && /git push[^]*?Ned · Claude Code · Code[^]*?Would ask/.test(text), "the list: action, Bot, project, decision", text);
    check(/would have asked: \d+/.test(await sec.innerText()) && !/SECRETHOST/.test(await sec.innerHTML()), "the week's counts, and no word of a command");
    check(await p.evaluate(() => { const b = document.querySelector(".set-body"); return document.documentElement.scrollWidth <= innerWidth && b.scrollWidth <= b.clientWidth; }), "no sideways scroll");
    await axe("settings", "#set-actions"); await p.screenshot({ path: `${S}/watch-settings-${n}.png` });

    // The project's page: the switch is there only while actions are watched.
    await project(); await push.waitFor(); check(!(await push.isChecked()), "pushes aren't free at first");
    await push.click(); check(await until(async () => (await api("GET", "/api/projects")).projects[0].pushFree), "the user frees them");
    await push.scrollIntoViewIfNeeded(); await axe("project", ".pg > aside"); await p.screenshot({ path: `${S}/watch-project-${n}.png` });
    check(await work(had + 8), "another run"); await settings(); await latest.first().waitFor(); check(/git push[^]*?Free/.test(await top()), "then the push is free", await top());
    await api("PUT", "/api/settings", { guard_mode: 0 }); await project(); await wait(400); check(!(await push.count()), "off: a project's page is as before");
    check(!errors.length, "no page errors", errors.join("; ")); await c.close();
  }
} catch (e) { ok(false, "it ran to the end", e.stack); } finally { await br.close(); botd.kill(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
