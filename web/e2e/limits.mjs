// Usage meters (sidebar footer) and the Settings fields on a phone: 440x897 and desktop 1280x800, dark and light.
// Needs `npm run build`; PW = playwright path, DIST = dist folder, SHOTS = screenshot folder.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname;
const shots = process.env.SHOTS;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bots = Array.from({ length: 12 }, (_, i) => ({ id: "b" + i, name: "Bot " + i, color: "#4aa3ff", shape: "circle", harness: i % 2 ? "codex" : "claude", model: null, effort: null, primary: i === 0, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] }));
const json = (r, v, c = 200) => r.writeHead(c, { "content-type": "application/json" }).end(JSON.stringify(v));
let mode = "ok", hits = 0; const inH = (h) => Date.now() + h * 3600_000;
const LIMITS = {
  ok: () => ({ claude: { five_hour: { used_percent: 35, resets: new Date(Date.now() + 3.33 * 3600_000).toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" }).replace(" ", "").toLowerCase() }, week: { used_percent: 2, resets: "Dec 30, 9pm" }, seen_at: Date.now() },
    codex: { five_hour: { used_percent: 93, resets_at: inH(1.5) }, week: { used_percent: 41, resets_at: inH(70) }, seen_at: Date.now() - 2 * 3600_000 } }),
  one: () => ({ codex: { week: { used_percent: 80, resets_at: inH(30) }, seen_at: Date.now() } }),
  empty: () => ({}),
};
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude", "codex"], defaultHarness: "claude", bots, paused: {} });
  if (u === "/api/limits") { hits++; return mode === "error" ? json(r, { error: "x" }, 500) : mode === "slow" ? setTimeout(() => json(r, LIMITS.ok()), 1500) : json(r, LIMITS[mode]()); }
  if (u === "/api/settings") return json(r, { settings: [{ key: "max_workers", value: 3, source: "default", default: 3, min: 1, max: 10, type: "int" }, { key: "max_workers_per_bot", value: 2, source: "default", default: 2, min: 1, max: 10, type: "int" }], telegram: { on: false } });
  if (/\/messages$/.test(u)) return json(r, []);
  if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
  if (u.includes("/away")) return json(r, null);
  if (u.endsWith("/models") || u.endsWith("/routines") || u.includes("task")) return json(r, []);
  if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") ? [] : {}); // unknown endpoints
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const shot = (p, n) => shots && p.screenshot({ path: path.join(shots, `limits-${n}.png`) });
const br = await chromium.launch();
const open = async (vp, scheme, extra = {}) => { const p = await (await br.newContext({ viewport: vp, colorScheme: scheme, ...extra })).newPage(); p.errs = []; p.on("pageerror", (e) => p.errs.push(e.stack?.split("\n").slice(0,3).join("|"))); await p.goto(url); await p.locator(".bot-row").first().waitFor(); return p; };

for (const [name, vp, mobile] of [["phone", { width: 440, height: 897 }, true], ["desktop", { width: 1280, height: 800 }, false]])
  for (const scheme of ["dark", "light"]) {
    const tag = `${name}-${scheme}`; mode = "ok";
    const p = await open(vp, scheme, mobile ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {});
    await p.locator(".meter").first().waitFor(); await p.waitForTimeout(600);
    const m = p.locator(".meter");
    ok(await m.count() === 2 && !(await p.locator(".meters").evaluate((e) => getComputedStyle(e).gridTemplateColumns.includes(" "))), `${tag}: one row per harness, stacked`);
    const t0 = await m.nth(0).innerText(), t1 = await m.nth(1).innerText();
    ok(/Claude\s+5h/.test(t0) && /35%/.test(t0) && /Week 2%/.test(t0) && /resets in 3h 2\d m|resets in 3h 3\dm|resets in 3h 20m|resets in 3h 19m/.test(t0), `${tag}: Claude 5h, week and relative reset: ${JSON.stringify(t0)}`);
    ok(/Codex\s+5h/.test(t1) && /93%/.test(t1) && /Week 41%/.test(t1) && /Updated/.test(t1), `${tag}: Codex same format, old data marked: ${JSON.stringify(t1)}`);
    ok(await m.nth(1).evaluate((e) => +getComputedStyle(e.querySelector(".meter-track")).opacity) === 0.5 && await m.nth(0).evaluate((e) => +getComputedStyle(e.querySelector(".meter-track")).opacity) === 1, `${tag}: old data dims only its bar`);
    const h = await p.locator(".meters").evaluate((e) => e.getBoundingClientRect().height);
    ok(h <= 96, `${tag}: meters block ${Math.round(h)}px <= 96`);
    ok(await p.locator('[role="meter"]').evaluateAll((a) => a.length === 2 && a.every((e) => e.getAttribute("aria-valuetext") && e.getAttribute("aria-valuetext") === e.getAttribute("aria-label") && e.getAttribute("aria-valuenow"))), `${tag}: role=meter with label, valuetext, valuenow`);
    ok(await p.locator(".meter-track").first().evaluate((e) => e.getBoundingClientRect().height === 6), `${tag}: bar 6px`);
    ok(await p.locator(".meter-sub, .meter-win").evaluateAll((a) => a.every((e) => parseFloat(getComputedStyle(e).fontSize) >= 12)), `${tag}: no text under 12px`);
    // last Bot reachable above the footer
    await p.locator(".bot-list").evaluate((e) => (e.scrollTop = e.scrollHeight)); await p.waitForTimeout(100);
    const last = await p.locator(".bot-row").last().boundingBox(), foot = await p.locator(".side-foot").boundingBox();
    ok(last.y + last.height <= foot.y + 1, `${tag}: last Bot (bottom ${Math.round(last.y + last.height)}) ends above the footer (${Math.round(foot.y)})`);
    if (mobile) ok(foot.y + foot.height <= vp.height + 1, `${tag}: footer inside the screen`);
    const me = await p.locator(".me").boundingBox(); ok(me.y + me.height <= vp.height && me.height >= 30, `${tag}: user row whole`);
    await shot(p, tag);
    ok(!p.errs.length, `${tag}: no page errors ${p.errs}`);
    if (mobile && scheme === "dark") { // a 360 px screen: nothing clipped
      await p.setViewportSize({ width: 360, height: 740 }); await p.waitForTimeout(200);
      ok(await p.locator(".meters").evaluate((e) => e.scrollWidth <= e.clientWidth + 1 && [...e.querySelectorAll(".meter-sub, .meter-row")].every((c) => c.scrollWidth <= c.clientWidth + 1)), `${tag}: 360px nothing clipped`);
      await shot(p, "phone-360");
    }
    await p.context().close();
  }

// states: one harness (week only), nothing to show, loading, error + Retry, reduced motion
{
  mode = "one"; let p = await open({ width: 440, height: 897 }, "dark");
  await p.locator(".meter").waitFor();
  const t = await p.locator(".meter").innerText();
  ok(await p.locator(".meter").count() === 1 && /Codex\s+Week/.test(t) && /80%/.test(t) && /resets Mon|resets \w{3} \d\d:\d\d/.test(t), `one harness, week only: ${JSON.stringify(t)}`);
  ok(await p.locator(".meter").evaluate((e) => e.dataset.lvl) === "high", "80% is high"); await p.context().close();
  mode = "empty"; p = await open({ width: 440, height: 897 }, "dark"); await p.waitForTimeout(300);
  ok(await p.locator(".meters").count() === 0, "no data and no error: block absent"); await p.context().close();
  mode = "slow"; p = await open({ width: 440, height: 897 }, "dark");
  ok(await p.locator(".meters[data-loading]").count() === 1 && await p.locator(".meters[aria-busy=true]").count() === 1 && !(await p.locator(".meters").innerText()).trim(), "loading: two skeleton bars, no text");
  await shot(p, "loading");
  await p.locator(".meter .meter-win").first().waitFor({ timeout: 4000 }); ok(true, "loading ends with the data"); await p.context().close();
  mode = "error"; p = await open({ width: 440, height: 897 }, "dark"); await p.getByText("Limits unavailable").waitFor();
  const retry = p.getByRole("button", { name: "Retry" });
  ok((await retry.boundingBox()).height >= 44, "Retry is 44px"); await shot(p, "error");
  mode = "ok"; const before = hits; await retry.click(); await p.locator(".meter").first().waitFor();
  ok(hits === before + 1 && await p.getByText("Limits unavailable").count() === 0, "Retry loads the limits again"); await p.context().close();
  mode = "ok"; p = await open({ width: 440, height: 897 }, "dark", { reducedMotion: "reduce" }); await p.locator(".meter").first().waitFor();
  ok(await p.locator(".meter-track span").first().evaluate((e) => getComputedStyle(e).transitionDuration) === "0s", "reduced motion: bar does not animate");
  await p.context().close();
  p = await open({ width: 440, height: 897 }, "dark"); await p.locator(".meter").first().waitFor();
  ok(await p.locator(".meter-track span").first().evaluate((e) => parseFloat(getComputedStyle(e).transitionDuration) === 0.42 && getComputedStyle(e).transitionProperty === "transform"), "motion on: 420ms transform only");
  await p.context().close();
}

// Settings on a phone: the label never breaks per letter, the header clears the status bar
for (const scheme of ["dark", "light"]) {
  mode = "ok";
  const p = await open({ width: 440, height: 897 }, scheme, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const cdp = await p.context().newCDPSession(p);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
  await p.getByRole("button", { name: "Settings" }).first().click(); await p.locator("dialog[open]").waitFor();
  await p.locator("#set-go-general").click(); await p.locator("#accent").waitFor(); await p.waitForTimeout(500);
  const lw = await p.locator('label[for="accent"]').boundingBox(), sel = await p.locator("#accent").boundingBox(), body = await p.locator(".set-body").boundingBox();
  ok(lw.width >= 0.6 * (body.width - 32) && lw.height < 80, `${scheme}: Accent label ${Math.round(lw.width)}x${Math.round(lw.height)}`);
  ok(sel.height >= 44 && sel.y >= lw.y + lw.height - 1 && sel.width >= 0.9 * lw.width, `${scheme}: select below the label, full width ${Math.round(sel.width)}x${Math.round(sel.height)}`);
  ok(await p.locator("#set-compact").evaluate((e) => e.getBoundingClientRect().height >= 24), `${scheme}: switch row unchanged (label left, control right)`);
  const hd = await p.locator(".set-head").boundingBox(), h3 = await p.locator(".set-head h3").boundingBox();
  ok(h3.y >= 59, `${scheme}: title (y ${Math.round(h3.y)}) under the 59px status bar`);
  await p.locator(".set-body").evaluate((e) => (e.scrollTop = 200)); await p.waitForTimeout(100);
  ok((await p.locator(".set-head h3").boundingBox()).y >= 59 && await p.locator(".set-head").evaluate((e) => getComputedStyle(e).backgroundColor !== "rgba(0, 0, 0, 0)"), `${scheme}: after scrolling the header stays below the clock, opaque`);
  ok(await p.evaluate(() => getComputedStyle(document.body).position !== "fixed" && !document.documentElement.style.height && !document.body.style.height), `${scheme}: no fixed body, no JS height`);
  await shot(p, `settings-${scheme}`);
  await p.locator("#accent").focus(); await p.keyboard.press("Tab"); await p.keyboard.press("Shift+Tab");
  ok(await p.locator("#accent").evaluate((e) => getComputedStyle(e).outlineStyle !== "none" || getComputedStyle(e).boxShadow !== "none"), `${scheme}: select focus visible`);
  // the Limits section: the steppers
  await p.locator("#set-back").click(); await p.locator("#set-go-limits").click(); await p.waitForTimeout(400);
  await shot(p, `settings-limits-${scheme}`);
  await p.context().close();
}
await br.close(); srv.close();
console.log(fails ? `${fails} FAIL` : "all ok"); process.exit(fails ? 1 : 0);
