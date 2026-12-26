// Webhooks section of the routine editor: create (shown once), copy, test, rotate, revoke, latest runs. 440x897 phone and 1280x800 desktop, dark and light.
// Needs `npm run build`; PW = playwright path, DIST = dist folder, SHOTS = screenshot folder. The API is a small stateful stand-in.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname;
const shots = process.env.SHOTS;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = { id: "b0", name: "Bot 0", color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] };
const routine = { id: "r1", bot_id: "b0", name: "Triage pushes", cron: "0 9 * * *", instruction: "Look at the push", enabled: true, last_run_at: null, created_at: Date.now(), condition: "always" };
const json = (r, v, c = 200) => r.writeHead(c, { "content-type": "application/json" }).end(JSON.stringify(v));
let hooks, runs, n, sent;
const reset = () => { hooks = [{ id: "w0", routineId: "r1", label: "Home Assistant", hint: "a1b2", signed: false, createdAt: 1, lastUsedAt: Date.now() - 3600_000, lastStatus: "202 queued" }]; runs = [{ id: 1, origin: "cron", status: "done", at: Date.now() - 7200_000, bytes: 0, signed: false }, { id: 2, origin: "webhook", webhookId: "w0", status: "failed", at: Date.now() - 3600_000, bytes: 40, signed: false }]; n = 3; sent = []; };
reset();
const made = (label, signed) => ({ id: "w" + n, routineId: "r1", label, hint: "9f3c", signed, createdAt: Date.now(), lastUsedAt: null, lastStatus: null });
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0]; let body = ""; q.on("data", d => body += d); q.on("end", () => {
    sent.push([q.method, u, body]);
    if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
    if (u === "/api/session") return json(r, { password: false, ok: true });
    if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
    if (u === "/api/routines/preview") return json(r, { runs: [Date.now() + 3600_000] });
    if (u === "/api/routines/r1/webhooks" && q.method === "GET") return json(r, hooks);
    if (u === "/api/routines/r1/webhooks" && q.method === "POST") { if (hooks.length >= 5) return json(r, { error: "At most 5 webhooks per routine." }, 409); const b = JSON.parse(body); const w = made(b.label, b.signed); hooks.push(w); return json(r, { ...w, path: "/hooks/TOKEN" + n++, token: "TOKEN", ...(b.signed ? { secret: "SECRET" + n } : {}) }, 201); }
    if (u === "/api/webhooks/w0/rotate") return json(r, { ...hooks[0], path: "/hooks/NEWTOKEN", token: "NEWTOKEN" }, 201);
    if (q.method === "DELETE" && u.startsWith("/api/webhooks/")) { hooks = hooks.filter(h => "/api/webhooks/" + h.id !== u); return json(r, { ok: true }); }
    if (u === "/api/routines/r1/test") { runs.unshift({ id: n, origin: "test", status: "queued", at: Date.now(), bytes: 2, signed: false }); return json(r, { status: "queued", run: n++ }, 202); }
    if (u === "/api/routines/r1/runs") return json(r, runs);
    if (u === "/api/bots/b0/routines") return json(r, [routine]);
    if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
    if (u.includes("/away")) return json(r, null);
    if (u.includes("/usage")) return json(r, []);
    if (u.endsWith("/messages") || u.endsWith("/models") || u.includes("task")) return json(r, []);
    if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") ? [] : {});
    const f = path.join(dist, u === "/" ? "index.html" : u);
    fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
  });
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch({ executablePath: process.env.CHROME });
for (const [name, vp, mobile] of [["phone", { width: 440, height: 897 }, true], ["desktop", { width: 1280, height: 800 }, false]])
  for (const scheme of ["dark", "light"]) {
    const tag = `${name}-${scheme}`; reset();
    const ctx = await br.newContext({ viewport: vp, colorScheme: scheme, permissions: ["clipboard-read", "clipboard-write"], ...(mobile ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}) });
    const p = await ctx.newPage(); const errs = []; p.on("pageerror", e => errs.push(String(e.stack).split("\n").slice(0,3).join(";")));
    const shot = (n) => shots && p.screenshot({ path: path.join(shots, `webhooks-${tag}-${n}.png`) });
    await p.goto(url); await p.locator(".bot-row").first().waitFor();
    if (mobile) await p.locator(".bot-row").first().click();
    await p.getByRole("button", { name: "Details" }).first().click();
    await p.locator(".routine-edit").first().click();
    const dlg = p.locator("dialog.dlg[open]"); await dlg.waitFor();
    const sec = dlg.locator("section.wh"); await sec.scrollIntoViewIfNeeded(); await p.waitForTimeout(300); if (process.env.DBG) console.log(JSON.stringify(await sec.innerText()).slice(0,500));
    ok(await sec.locator(".wh-list").getByText("Home Assistant").count() === 1 && /••••a1b2/.test(await sec.innerText()), `${tag}: list shows label and ••••hint`);
    ok(!/TOKEN|SECRET/.test(await sec.innerText()), `${tag}: no token in the list`);
    ok(await sec.locator(".wh-runs li").count() === 2 && /cron/.test(await sec.locator(".wh-runs").innerText()) && /webhook/.test(await sec.locator(".wh-runs").innerText()), `${tag}: latest runs with origin`);
    await shot("1-list");
    // create signed: shown once, copy works
    await sec.getByPlaceholder("GitHub pushes").fill("GitHub");
    await sec.getByRole("button", { name: "Add webhook" }).click();
    const fresh = sec.locator(".wh-new"); await fresh.waitFor();
    const urlv = await fresh.locator("input").nth(0).inputValue();
    ok(urlv.startsWith("http://127.0.0.1:") && urlv.includes("/hooks/TOKEN"), `${tag}: full URL with origin shown`);
    ok((await fresh.locator("input").nth(1).inputValue()).startsWith("SECRET"), `${tag}: secret shown`);
    ok(/openssl dgst -sha256 -hmac 'SECRET/.test(await fresh.locator("pre").innerText()) && /X-Hub-Signature-256/.test(await fresh.locator("pre").innerText()), `${tag}: curl example signs`);
    await fresh.getByRole("button", { name: "Copy", exact: true }).first().click();
    await fresh.getByText("URL copied").waitFor(); const cs = await fresh.locator("[role=status]").innerText(); if (process.env.DBG) console.log(cs);
    ok(/URL copied/.test(cs) && await p.evaluate(() => navigator.clipboard.readText()) === urlv, `${tag}: Copy puts the URL on the clipboard, status announced`);
    await fresh.scrollIntoViewIfNeeded(); await shot("2-created");
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag}: no sideways scroll`);
    // hide: values gone from the page
    await fresh.getByRole("button", { name: "Done, hide them" }).click();
    ok(await fresh.count() === 0 && !/TOKEN|SECRET/.test(await dlg.innerHTML()), `${tag}: hiding wipes token and secret from the DOM`);
    // reopen the editor: only the hint
    await dlg.getByRole("button", { name: "Close" }).click(); await p.locator(".routine-edit").first().click(); await dlg.waitFor(); await dlg.locator(".wh-list li").nth(1).waitFor();
    ok(!/TOKEN|SECRET/.test(await dlg.innerHTML()) && await dlg.locator(".wh-list li").count() === 2, `${tag}: reopening shows only ••••hint`);
    // test
    await sec.getByPlaceholder(/Optional JSON/).fill('{"a":1}'); await sec.getByRole("button", { name: "Run test" }).click();
    await sec.getByText(/Started \(run #\d+\)/).waitFor();
    await sec.locator(".wh-runs li").nth(2).waitFor(); // read again after that line
    ok(sent.some(([m, u, b]) => u === "/api/routines/r1/test" && JSON.parse(b).payload === '{"a":1}') && await sec.locator(".wh-runs li").first().innerText().then(t => /test/.test(t)), `${tag}: Test sends the payload and the run shows as test`);
    // revoke needs two clicks; rotate too
    const row = sec.locator(".wh-list li").first();
    await row.getByRole("button", { name: "Revoke" }).click();
    ok(!sent.some(([m]) => m === "DELETE") && await row.getByRole("button", { name: "Confirm revoke" }).count() === 1, `${tag}: first click only asks`);
    await row.getByRole("button", { name: "Regenerate" }).click(); // moving to another action resets the ask
    ok(await row.getByRole("button", { name: "Confirm new token" }).count() === 1 && await row.getByRole("button", { name: "Revoke" }).count() === 1, `${tag}: one question at a time`);
    await row.getByRole("button", { name: "Confirm new token" }).click(); await sec.locator(".wh-new").waitFor();
    ok((await sec.locator(".wh-new input").first().inputValue()).includes("NEWTOKEN") && await sec.locator(".wh-new input").count() === 1, `${tag}: rotate shows the new URL once (unsigned: no secret)`);
    await sec.getByRole("button", { name: "Done, hide them" }).click();
    await sec.locator(".wh-list li").first().getByRole("button", { name: "Revoke" }).click();
    await sec.locator(".wh-list li").first().getByRole("button", { name: "Confirm revoke" }).click();
    await p.waitForFunction(() => document.querySelectorAll(".wh-list li").length === 1);
    ok(sent.some(([m, u]) => m === "DELETE" && u === "/api/webhooks/w0"), `${tag}: revoke after confirm`);
    // limit and errors
    for (let i = 0; i < 4; i++) { await sec.getByRole("button", { name: "Add webhook" }).click(); await sec.locator(".wh-new").waitFor(); await sec.getByRole("button", { name: "Done, hide them" }).click(); }
    await sec.getByText(/At most 5/).waitFor(); // the list is read again after the new URL shows
    ok(await sec.getByRole("button", { name: "Add webhook" }).count() === 0 && /At most 5/.test(await sec.innerText()), `${tag}: no Add at 5`);
    // keyboard: Enter in the label never saves the routine
    ok(!sent.some(([m, u]) => m === "PATCH"), `${tag}: nothing saved the routine`);
    // Delete asks first, in the app's own dialog
    const title = dlg.getByRole("textbox", { name: "Name" }); await title.fill("Renamed, not saved");
    const del = dlg.locator("footer").getByRole("button", { name: "Delete" }), confirm = p.locator("dialog.dlg-confirm[open]");
    await del.dblclick(); await confirm.waitFor({ timeout: 3000 }).catch(() => {});
    ok(await confirm.count() === 1 && !sent.some(([m, u]) => m === "DELETE" && u === "/api/routines/r1"), `${tag}: a double click on Delete deletes nothing`);
    await p.keyboard.press("Escape"); ok(await confirm.count() === 0 && await title.inputValue() === "Renamed, not saved", `${tag}: Esc goes back to the editor, fields intact`);
    await del.click(); await confirm.getByRole("button", { name: "Cancel" }).click(); ok(await title.inputValue() === "Renamed, not saved", `${tag}: Cancel too`);
    await del.click(); await confirm.getByRole("button", { name: "Delete routine" }).click(); await p.locator("dialog.dlg[open]").first().waitFor({ state: "detached" });
    ok(sent.some(([m, u]) => m === "DELETE" && u === "/api/routines/r1"), `${tag}: deleted after the confirm`);
    ok(errs.length === 0, `${tag}: no page errors ${errs.join("|")}`);
    await ctx.close();
  }
await br.close(); srv.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
