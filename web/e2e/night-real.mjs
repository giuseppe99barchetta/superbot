// Night work (ADR 0029): its settings and its line on the Bridge, against a real botd: its own HOME and DATA, a fake harness, a real git repository. Each screen has its own server, all at once.
// Run: BOTD=<botd> PW=<playwright/index.mjs> [AXE=<axe.min.js>] [SHOTS=dir] node e2e/night-real.mjs   (needs `vite build`; botctl next to botd; jq, git, bwrap)
import { spawn, execFileSync } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
const { chromium } = await import(process.env.PW ?? "playwright");
const PASS = "pw-real-test", S = process.env.SHOTS ?? "shots", dist = new URL("../dist", import.meta.url).pathname; fs.mkdirSync(S, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : x); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const hm = (add) => { const m = (new Date().getHours() * 60 + new Date().getMinutes() + add + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
const br = await chromium.launch();

async function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "night-")), repo = `${root}/ws/code`; fs.mkdirSync(`${root}/bin`); fs.mkdirSync(repo, { recursive: true });
  // "/usage" is the plan's limits; a job "slow" works until it's stopped, the others make done.txt.
  fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash
case "$*" in *"-p /usage"*) jq -cn '{type:"result",is_error:false,result:"Current session: 12% used · resets Jan 1, 8pm (UTC)\\nCurrent week (all models): 47% used · resets Jan 1, 8pm (UTC)"}'; exit;; esac
IFS= read -r -t 20 L; P=$(printf %s "$L" | jq -r .message.content)
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"On it."}]}}'
case "$P" in *slow*) sleep 60;; *) echo done > done.txt;; esac
echo '{"type":"result","is_error":false}'
`, { mode: 0o755 });
  const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { env: { PATH: process.env.PATH, HOME: root } });
  git("init", "-q"); fs.writeFileSync(`${repo}/check.sh`, "echo checking the work; test -e done.txt\n"); git("add", "-A"); git("commit", "-qm", "first");
  fs.writeFileSync(`${root}/meminfo`, "MemTotal: 99999999 kB\nMemAvailable: 60000000 kB\n"); // room for a job, whatever this machine has
  const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const log = fs.openSync(`${root}/log`, "w");
  const botd = spawn(process.env.BOTD, [], { cwd: root, stdio: ["ignore", log, log], env: { PATH: `${root}/bin:${path.dirname(process.env.BOTD)}:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, LIMITS_CACHE_SECS: "0", WEB_DIR: dist, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off" } });
  const url = `http://127.0.0.1:${port}`, head = { "content-type": "application/json", origin: url, "x-requested-with": "SuperBot", "sec-fetch-site": "same-origin" }; // a page's own: projects take no other
  for (let i = 0; i < 100; i++) { try { await fetch(url + "/healthz"); break; } catch { await wait(50); } }
  head.cookie = (await fetch(url + "/api/login", { method: "POST", headers: head, body: JSON.stringify({ password: PASS, remember: false }) })).headers.get("set-cookie").split(";")[0];
  const call = async (method, p, body) => { const r = await fetch(url + p, { method, headers: head, body: body && JSON.stringify(body) }); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`); return r.json(); };
  const get = (p) => call("GET", p);
  const code = await call("POST", "/api/projects", { name: "Code" }); await call("PATCH", `/api/projects/${code.id}`, { revision: code.revision, folder: repo });
  await call("POST", "/api/bots", { name: "Ned", harness: "claude" }); await call("POST", "/api/projects", { name: "Notes without a folder" });
  return { url, root, get, call, end: () => { botd.kill(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } };
}

async function scene([w, h], scheme) {
  const n = `${w}-${scheme}`, W = await world(), touch = w < 720, check = (c, m, x) => ok(c, `${n} ${m}`, x), errors = [];
  // no service worker: now and then Playwright doesn't see a request of a page it controls, and `route` can't hold it
  const c = await br.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, hasTouch: touch, isMobile: touch, reducedMotion: "reduce", serviceWorkers: "block" }), p = await c.newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e) => errors.push(String(e)));
  const sec = p.locator("#set-night"), line = sec.locator('.nl [role="status"]'), sure = p.locator("dialog.dlg-confirm[open]");
  const axe = async (what, on) => { if (!process.env.AXE) return; if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE }); const v = await p.evaluate(async (on) => (await axe.run(document.querySelector(on))).violations.map((x) => `${x.id}: ${x.nodes.slice(0, 3).map((y) => y.target).join(" ")}`), on); check(!v.length, `${what}: axe`, v.join("; ")); };
  const wide = () => p.evaluate(() => { const b = document.querySelector(".set-body"); return document.documentElement.scrollWidth <= innerWidth && b.scrollWidth <= b.clientWidth; });
  const shot = (k, l) => (l ? l.scrollIntoViewIfNeeded() : Promise.resolve()).then(() => p.screenshot({ path: `${S}/${k}-${n}.png` }));
  const saved = async (k, v) => { for (let i = 0; i < 60; i++) { if ((await W.get("/api/settings")).settings.find((s) => s.key === k).value === v) return true; await wait(50); } return false; };
  const says = async (re, l = line) => { try { await l.filter({ hasText: re }).waitFor(); return true; } catch { return false; } };
  const focus = () => p.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.slice(0, 20));
  const shut = async () => { if (await p.locator("dialog.dialog[open]").count()) { await p.locator(".set-x:visible").first().click(); await p.locator("dialog.dialog[open]").waitFor({ state: "detached" }).catch(() => {}); await wait(300); } }; // the phone's history steps back too
  const open = async () => { await shut(); for (let i = 0; i < 3 && !(await p.getByRole("button", { name: /^Settings/ }).first().isVisible()); i++) { await p.locator('.view-head button[aria-label="Back"]:visible, .panel button[aria-label="Close"]:visible, button[aria-label^="Back"]:visible').first().click(); await wait(300); } await p.getByRole("button", { name: /^Settings/ }).first().click(); if (await p.locator("#set-back").isVisible()) await p.locator("#set-back").click(); await p.locator("#set-go-night").click(); await line.waitFor(); };
  const addJob = async (text, test = "") => { await sec.getByLabel("Project", { exact: true }).selectOption({ label: "Code" }); await sec.getByLabel("Bot", { exact: true }).selectOption({ label: "Ned" }); await sec.getByLabel("What to do").fill(text); await sec.getByLabel(/^Test command/).fill(test); await sec.getByRole("button", { name: "Add job" }).click(); await sec.locator(".set-bots li", { hasText: text }).waitFor(); };
  try {
    await p.goto(W.url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item, .tabbar").first().waitFor();
    await open(); await sec.getByText("Allow a project below").waitFor();
    check(/Off$/.test(await line.innerText()) && await sec.getByLabel("Off", { exact: true }).isChecked() && !(await sec.getByRole("button", { name: "Stop" }).count()), "off at first, nothing to stop", await line.innerText());
    check(await sec.getByText("All Bots run as one Linux user").isVisible(), "the limit is always said");
    check(await sec.getByLabel(/^Notes without/).isDisabled(), "a project without a repository can't be allowed"); check(await wide(), "no sideways scroll"); await axe("empty", "#set-night"); await shot("1-empty");

    await sec.getByLabel("Code", { exact: true }).check(); await sec.getByLabel("What to do").waitFor(); check(await wide(), "form: no sideways scroll");
    await sec.getByRole("button", { name: "Add job" }).click(); check((await focus()) === "nj-project" && (await W.get("/api/night")).jobs.length === 0, "an empty form goes to its first field", await focus());
    await addJob("Make done.txt", "sh check.sh"); await p.waitForFunction(() => document.activeElement?.id === "nj-text").catch(() => {}); check((await focus()) === "nj-text" && !(await sec.getByLabel("What to do").inputValue()), "added, ready for the next", await focus());
    await sec.getByLabel("What to do").scrollIntoViewIfNeeded(); await axe("with a job", "#set-night"); await shot("2-jobs", sec.locator("form.nj"));

    // Hours far from now: observing says so. A whole new time is saved once it stays still.
    await sec.getByLabel("From", { exact: true }).fill(hm(120)); await sec.getByLabel("To", { exact: true }).fill(hm(300));
    const min = (t) => +t.slice(0, 2) * 60 + +t.slice(3); check(await saved("night_from", min(hm(120))) || await saved("night_from", min(hm(119))), "the hours are saved");
    await sec.getByLabel("Observe only").check(); check(await saved("night_mode", 1) && await says(/Observing: outside its hours, until/), "observes, and says why nothing starts", await line.innerText());

    // Active asks first, with the limit; Cancel changes nothing.
    await sec.getByLabel("Active", { exact: true }).click(); await sure.waitFor(); check(/one Linux user/.test(await sure.innerText()), "Active says the limit first"); check(!(await p.locator("#night-mode-2").isChecked()) && await p.locator("#night-mode-1").isChecked(), "not shown as on before the answer"); await axe("confirm", "dialog.dlg-confirm"); await shot("3-confirm");
    await sure.getByRole("button", { name: "Cancel" }).click(); await sure.waitFor({ state: "detached" }); check(await sec.getByLabel("Observe only").isChecked() && await saved("night_mode", 1), "Cancel: still observing");
    await sec.getByLabel("Active", { exact: true }).focus(); await p.keyboard.press("Space"); await sure.waitFor(); await sure.getByRole("button", { name: "Turn on" }).focus(); await p.keyboard.press("Enter");
    check(await saved("night_mode", 2) && await says(/Waiting: outside its hours/), "on, by keyboard", await line.innerText());

    // Inside the hours: the job runs, its tests pass in the sandbox.
    await sec.getByLabel("From", { exact: true }).fill(hm(-60));
    const job = sec.locator(".set-bots li", { hasText: "Make done.txt" }); await job.getByText("Completed, not reviewed").waitFor({ timeout: 25000 }); check(/Tests passed/.test(await job.innerText()), "done and tested", await job.innerText());
    check(/47% of the week/.test(await sec.locator(".nl").innerText()), "the quota it read", await sec.locator(".nl").innerText());
    await sec.locator(".nd").waitFor(); check(/#1 started/.test(await sec.locator(".nd").innerText()), "the night's log"); await shot("4-log", sec.locator(".nd"));

    // Another one runs: its line on the Bridge, and Stop there.
    await addJob("A slow one"); check(await says(/Working on #2/), "says what works", await line.innerText()); await shot("5-working");
    await axe("working", "#set-night"); check(await wide(), "jobs: no sideways scroll"); check(await job.locator("b").evaluate((e) => e.offsetHeight < 30) && await sec.locator(".nd").evaluate((e) => e.querySelector("ul").getBoundingClientRect().top >= e.querySelector("summary").getBoundingClientRect().bottom), "a title takes its line, a night its own rows");
    if (touch) { const small = await sec.locator("button:visible:not(.link), select:visible, input:visible:not([type=radio],[role=switch]), .mode label").evaluateAll((l) => l.filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.innerText || b.id)); check(!small.length, "44 px", small.join()); }
    await shut();
    await p.locator(".nav-item, .tabbar button", { hasText: "Bridge" }).first().click(); const row = p.locator(".bridge .nl"); await row.waitFor();
    check(await says(/Working on #2/, row), "the Bridge says it", await row.innerText()); check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Bridge: no sideways scroll");
    await axe("Bridge line", ".bridge .nl"); await wait(300); await shot("6-bridge");
    await row.getByRole("button", { name: "Open" }).click(); await line.waitFor(); check(await sec.isVisible(), "Open goes to its settings"); await shut();
    await row.getByRole("button", { name: "Stop" }).focus(); await p.keyboard.press("Enter"); await row.waitFor({ state: "detached" });
    for (let i = 0; i < 40 && (await focus()) !== "br-title"; i++) await wait(50);
    check(await saved("night_mode", 0) && (await focus()) === "br-title", "Stop there: off, the line goes, the focus stays on the page", await focus());
    let j; for (let i = 0; i < 100; i++) { j = (await W.get("/api/night")).jobs.find((x) => x.id === 2); if (j.state !== "running") break; await wait(100); }
    check(j.state === "waiting" && (await W.get(`/api/tasks/${j.taskId}`)).status === "cancelled", "and the job was stopped", JSON.stringify(j));

    // Removing asks, and the focus stays in the list.
    await open(); await sec.locator(".set-bots li", { hasText: "A slow one" }).getByRole("button", { name: "Remove" }).click(); await sure.getByRole("button", { name: "Remove" }).click();
    await sec.locator(".set-bots li", { hasText: "A slow one" }).waitFor({ state: "detached" }); await wait(100); check((await focus())?.startsWith("Jobs"), "removed, the focus is on the list's title", await focus());

    // The server doesn't answer: said, with a way to try again; what was read stays.
    await p.route("**/api/night", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"Broken for the test"}' })); await open(); await sec.getByText("Broken for the test").waitFor(); await shot("8-error");
    await p.unroute("**/api/night"); await sec.getByRole("button", { name: "Try again" }).click(); await sec.getByText("Broken for the test").waitFor({ state: "detached" }); check(true, "an error is said, and tried again");

    await job.getByRole("button", { name: /^Task #/ }).click(); await p.locator("dialog.dialog[open]").waitFor({ state: "detached" }).catch(() => {}); await wait(300); check(!(await p.locator("dialog.dialog[open]").count()) && await p.getByRole("heading", { name: "Make done.txt" }).isVisible(), "its task opens"); await shot("7-task");
    check(!errors.length, "no errors in the page", errors.join("; "));
  } catch (e) { ok(false, `${n} scene`, e.stack + "\n" + JSON.stringify(await W.get("/api/night").catch(String))); await p.screenshot({ path: `${S}/FAIL-${n}.png` }).catch(() => {}); }
  finally { await c.close(); W.end(); }
}
await Promise.all([scene([390, 844], "light"), scene([390, 844], "dark"), scene([1280, 800], "light"), scene([1280, 800], "dark")]);
await br.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
