// What a task changed (ADR 0031): its files, their lines, a comment on one and Fix, against a real botd: its own HOME and DATA, a fake harness, a real git repository. Each screen has its own server, all at once.
// Run: BOTD=<botd> PW=<playwright/index.mjs> [AXE=<axe.min.js>] [SHOTS=dir] node e2e/changes-real.mjs   (needs `vite build`; botctl next to botd; jq, git)
import { spawn, execFileSync } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
const { chromium } = await import(process.env.PW ?? "playwright");
const PASS = "pw-real-test", S = process.env.SHOTS ?? "shots", dist = new URL("../dist", import.meta.url).pathname; fs.mkdirSync(S, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : x); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const br = await chromium.launch();

async function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "changes-")), repo = `${root}/code`; fs.mkdirSync(`${root}/bin`); fs.mkdirSync(`${repo}/src`, { recursive: true }); fs.mkdirSync(`${root}/ws`);
  // The first run changes files; the one after the comments keeps what it was told, and waits for `go`.
  fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash
case "$*" in *"-p /usage"*) echo '{}'; exit;; esac
IFS= read -r -t 20 L; P=$(printf %s "$L" | jq -r .message.content)
case "$P" in
  *"commented on it"*) printf %s "$P" > ${root}/told; for i in $(seq 150); do [ -e ${root}/go ] && break; sleep .1; done; echo later > src/later.txt;;
  *) sed -i 's/^line 5$/line five, now with a good deal more to say than what fits on the screen of a phone/; 9d' src/list.txt; seq 3000 > src/long.txt; echo 'API_TOKEN=marker-abcdef-123' > .env; printf 'name = demo\\npassword = "marker-abcdef-456"\\n' > src/conf.toml; printf '\\0\\1' > logo.bin; : > src/empty.txt
     git add src/list.txt; git -c user.name=t -c user.email=t@t commit -qm "List: say more";;
esac
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Done."}]}}'; echo '{"type":"result","is_error":false,"result":"Done."}'
`, { mode: 0o755 });
  fs.writeFileSync(`${repo}/src/list.txt`, Array.from({ length: 12 }, (_, i) => `line ${i + 1}\n`).join(""));
  for (const a of [["init", "-q"], ["add", "-A"], ["commit", "-qm", "first"]]) execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { env: { PATH: process.env.PATH, HOME: root } });
  fs.writeFileSync(`${root}/meminfo`, "MemTotal: 99999999 kB\nMemAvailable: 60000000 kB\n"); // room for a task, whatever this machine has
  const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const log = fs.openSync(`${root}/log`, "w");
  const botd = spawn(process.env.BOTD, [], { cwd: root, stdio: ["ignore", log, log], env: { PATH: `${root}/bin:${path.dirname(process.env.BOTD)}:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, WEB_DIR: dist, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off", RECALL: "off" } });
  const url = `http://127.0.0.1:${port}`, head = { "content-type": "application/json", origin: url, "x-requested-with": "SuperBot", "sec-fetch-site": "same-origin" };
  for (let i = 0; i < 100; i++) { try { await fetch(url + "/healthz"); break; } catch { await wait(50); } }
  head.cookie = (await fetch(url + "/api/login", { method: "POST", headers: head, body: JSON.stringify({ password: PASS, remember: false }) })).headers.get("set-cookie").split(";")[0];
  const call = async (method, p, body) => { const r = await fetch(url + p, { method, headers: head, body: body && JSON.stringify(body) }), t = await r.text(); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${t}`); try { return JSON.parse(t); } catch { return t; } };
  await call("POST", "/api/bots", { name: "Ned", harness: "claude" });
  const from = (await call("GET", "/api/state")).bots.find((b) => b.primary).id;
  const id = +(await call("POST", "/api/ask", { from, to: "Ned", text: "Say more in the list", wait: false, repo })).match(/#(\d+)/)[1];
  const over = async (n) => { for (let i = 0; i < 200; i++) { const t = await call("GET", `/api/tasks/${n}`); if (t.finishedAt) return t; await wait(50); } throw new Error(`#${n} never ended`); };
  await over(id);
  return { url, root, id, call, over, end: () => { botd.kill(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } };
}

async function scene([w, h], scheme) {
  const n = `${w}-${scheme}`, W = await world(), touch = w < 720, check = (c, m, x) => ok(c, `${n} ${m}`, x), errors = [];
  // no service worker: now and then Playwright doesn't see a request of a page it controls, and `route` can't hold it
  const c = await br.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, hasTouch: touch, isMobile: touch, reducedMotion: "reduce", serviceWorkers: "block" }), p = await c.newPage(); p.setDefaultTimeout(10000); p.on("pageerror", (e) => errors.push(String(e)));
  const ch = p.locator("section.ch"), file = (t) => ch.locator("details", { hasText: t }), line = (t) => ch.locator("li", { has: p.locator("code", { hasText: t }) });
  const press = (l) => (touch ? l.tap() : l.click()), shot = (k) => p.screenshot({ path: `${S}/${k}-${n}.png` });
  const onCode = async (t) => { const l = line(t).locator("code"); await l.scrollIntoViewIfNeeded(); const b = await l.boundingBox(); await p.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); };
  const axe = async (what) => { if (!process.env.AXE) return; if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE }); const v = await p.evaluate(async () => (await axe.run(document.querySelector("section.ch"))).violations.map((x) => `${x.id}: ${x.nodes.slice(0, 3).map((y) => y.target).join(" ")}`)); check(!v.length, `${what}: axe`, v.join("; ")); };
  const fits = () => p.evaluate(() => { const b = document.querySelector(".in-body"); return document.documentElement.scrollWidth <= innerWidth && b.scrollWidth <= b.clientWidth; });
  const focus = () => p.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
  try {
    await p.goto(`${W.url}/?task=${W.id}`); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click();
    await ch.locator("summary").first().waitFor();
    const sum = await ch.locator(".ch-sum").innerText(); check(/^6 files · \+3004 −2 · 1 commit · not all committed · task\/\d+$/.test(sum), "what changed, in one line", sum);
    check((await ch.locator(".ch-p").allInnerTexts()).join() === ".env,logo.bin,src/conf.toml,src/empty.txt,src/list.txt,src/long.txt", "every file, new ones too");
    await press(file(".env").locator("summary")); await file(".env").getByText("made to hold secrets").waitFor(); await press(file("logo.bin").locator("summary")); await file("logo.bin").getByText("Not text.").waitFor(); await press(file("empty.txt").locator("summary")); await file("empty.txt").getByText("No lines to show.").waitFor();
    await press(file("conf.toml").locator("summary")); await file("conf.toml").getByText("hidden: it may hold a secret").first().waitFor(); check(!(await p.content()).includes("marker-abcdef"), "no secret reaches the page");
    await press(file("long.txt").locator("summary")); await file("long.txt").getByText("only a part is shown").waitFor(); check(await file("long.txt").locator("li code").count() < 2000, "a long file is cut"); await press(file("long.txt").locator("summary"));
    await press(file("list.txt").locator("summary")); await line("line five").waitFor(); check(await fits(), "no sideways scroll"); await axe("lines"); await line("line five").scrollIntoViewIfNeeded(); await shot("1-lines");

    // A comment on a line: tapped anywhere on a phone, on its number or by keyboard on a desktop.
    if (touch) await onCode("line five"); else { await line("line 2").locator("button").focus(); await p.keyboard.press("ArrowDown"); check(await focus() === "Comment on line 3", "the arrows go through the lines", await focus()); await p.keyboard.press("ArrowDown"); await p.keyboard.press("ArrowDown"); check(await focus() === "Comment on removed line 5", "removed ones too", await focus()); await p.keyboard.press("ArrowDown"); await p.keyboard.press("Enter"); }
    const box = ch.locator("textarea"); await box.waitFor(); check(await p.evaluate(() => document.activeElement?.tagName) === "TEXTAREA", "ready to write");
    await box.fill("Too long: shorten it"); await axe("comment"); await shot("2-comment"); await press(ch.getByRole("button", { name: "Add comment" })); await ch.locator(".ch-said", { hasText: "Too long" }).waitFor(); check(await focus() === "Change the comment on line 5", "the focus is back on the line", await focus());
    await (touch ? onCode("line 9") : line("line 9").locator("button").click()); await box.fill("Why is it gone?"); await press(ch.getByRole("button", { name: "Add comment" }));
    await ch.getByText("2 comments").waitFor(); check(await fits(), "still no sideways scroll");

    // Read again in the middle of a comment: it stays, and Fix can be pressed.
    await (touch ? onCode("line 3") : line("line 3").locator("button").click()); await box.fill("half a comm"); await press(ch.getByRole("button", { name: "Read the changes again" }));
    await ch.getByText("3 comments").waitFor(); check(await ch.getByRole("button", { name: "Fix", exact: true }).isEnabled(), "read again: what was being written stays");
    await press(file("list.txt").locator("summary")); await (touch ? onCode("line 3") : line("line 3").locator("button").click()); await box.fill(""); await press(ch.getByRole("button", { name: "Remove comment" })); await ch.getByText("2 comments").waitFor();

    // They outlive the card, and one can be taken back.
    await press(p.getByRole("button", { name: "Close task" })); await ch.waitFor({ state: "detached" });
    if (touch) await press(p.locator(".view-head .seg button:visible", { hasText: "Tasks" })); await press(p.locator(":is(.tl-row1, .log button):visible", { hasText: "Say more in the list" }).first());
    await ch.getByText("2 comments").waitFor(); check(true, "the comments are kept while the page is open"); await press(file("list.txt").locator("summary")); await ch.locator(".ch-said").nth(1).waitFor(); await axe("two comments"); await line("line five").scrollIntoViewIfNeeded(); await shot("3-comments");
    if (touch) { const b = await ch.getByRole("button", { name: "Fix", exact: true }).boundingBox(); check(b.height >= 44 && b.y + b.height <= h, "Fix is in sight and big enough", JSON.stringify(b)); }

    // The server says no: it is told, and nothing is lost. Then one tap starts one task, and the card follows it.
    await p.route("**/fix", (r) => r.fulfill({ status: 409, contentType: "application/json", body: '{"error":"Task #7 is still working on this"}' })); await press(ch.getByRole("button", { name: "Fix", exact: true })); await ch.getByRole("alert").filter({ hasText: "#7" }).waitFor(); check(await ch.getByText("2 comments").isVisible(), "refused: said, the comments stay"); await p.unroute("**/fix");
    await press(ch.getByRole("button", { name: "Fix", exact: true })); await p.locator(".in-head .pill", { hasText: "Running" }).waitFor();
    const next = +(await p.locator(".tk-id").innerText()).slice(1); check(next !== W.id && !(await ch.getByText("2 comments").count()), "Fix: the card is the new task's");
    for (let i = 0; i < 100 && !fs.existsSync(`${W.root}/told`); i++) await wait(50); await wait(100); const told = fs.readFileSync(`${W.root}/told`, "utf8");
    check(told.includes("src/list.txt:5\n> line five, now") && told.includes("Too long: shorten it") && told.includes("src/list.txt:9 (a line you removed)\n> line 9\nWhy is it gone?"), "the Bot is told file, line and comment", told);
    await ch.locator("summary").first().waitFor(); check(!(await ch.locator("button.ch-n").count()) && !(await ch.getByText("Pick a line").count()), "no comments while it works");
    fs.writeFileSync(`${W.root}/go`, ""); await file("later.txt").waitFor(); const t = await W.over(next); check(t.continues === W.id && t.status === "done", "the same work goes on, and its changes show when it ends");
    check(!errors.length, "no errors in the page", errors.join("; "));
  } catch (e) { ok(false, `${n} scene`, e.stack); await p.screenshot({ path: `${S}/FAIL-${n}.png` }).catch(() => {}); }
  finally { await c.close(); W.end(); }
}
await Promise.all([scene([390, 844], "light"), scene([320, 640], "dark"), scene([1280, 800], "light"), scene([1280, 800], "dark")]);
await br.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
