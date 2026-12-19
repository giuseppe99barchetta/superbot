// Phone 390x844: the colour under the status bar (body background = <meta theme-color>) equals the background of the view on
// screen (list, chat, Settings; light and dark); the pane slide never changes it mid-way, never remounts, keeps the list scroll;
// the system Back (popstate) adds no animation. Needs `npm run build`; DIST/PW via env.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bots = Array.from({ length: 40 }, (_, i) => ({ id: "b" + i, name: "Bot " + i, color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: i === 0, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] }));
const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots, paused: {} });
  if (/\/messages$/.test(u)) return json(r, Array.from({ length: 40 }, (_, i) => ({ id: i + 1, botId: "b1", role: i % 2 ? "user" : "bot", text: "message " + i, question: null, error: false, fromBot: null, replyTo: null, at: Date.now() - 1e6 + i })));
  if (u.endsWith("/models")) return json(r, []);
  if (u.startsWith("/api/bots/") && u.includes("/away")) return json(r, null);
  if (u.startsWith("/api/")) return json(r, {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
const state = (p) => p.evaluate(async () => { // body background, active theme-color, background of the visible pane (as rgb)
  const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgb = (v) => { c.fillStyle = "#000"; c.fillStyle = v; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((n) => n.toString(16).padStart(2, "0")).join(""); };
  const metas = [...document.querySelectorAll('meta[name="theme-color"]')].filter((m) => matchMedia(m.media).matches);
  const app = document.querySelector(".app"), dlg = document.querySelector("dialog.dialog[open]");
  const el = dlg ?? app.querySelector({ list: ".side", main: ".main", panel: ".panel" }[app.dataset.view]);
  return { body: rgb(getComputedStyle(document.body).backgroundColor), meta: metas.map((m) => m.content.slice(1)), pane: rgb(getComputedStyle(el).backgroundColor), band: document.documentElement.hasAttribute("data-light-chrome"), img: getComputedStyle(dlg ?? document.body).backgroundImage, sb: document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.content };
});
for (const scheme of ["light", "dark"]) {
  const p = await (await br.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: scheme })).newPage();
  await p.goto(url); await p.locator(".bot-row").first().waitFor(); await p.waitForTimeout(150);
  const same = async (tag) => { await p.waitForTimeout(450); const s = await state(p); ok(s.body === s.pane && s.meta.length === 1 && s.meta[0] === s.pane, `${scheme} ${tag}: body ${s.body}, theme-color ${s.meta}, view ${s.pane}`); 
    // iOS black-translucent (white bar text): light view = dark band over the safe area, dark view = none (its own colour shows)
    ok(s.sb === "black-translucent" && s.band === (scheme === "light") && (scheme === "light") === s.img.includes("linear-gradient"), `${scheme} ${tag}: status-bar-style ${s.sb}, dark band ${s.band}`); return s; };
  const home = await same("home");
  // scroll the list, open a Bot, sample every frame of the slide, go back
  await p.evaluate(() => { document.querySelector(".bot-list").closest(".side").querySelectorAll("*").forEach((e) => { if (e.scrollHeight > e.clientHeight + 50 && getComputedStyle(e).overflowY !== "visible") e.dataset.sc = ""; }); });
  const sc = p.locator("[data-sc]").first(); await sc.evaluate((e) => (e.scrollTop = 400)); const top0 = await sc.evaluate((e) => e.scrollTop);
  ok(top0 > 100, `${scheme}: list scrolled (${top0})`);
  const sample = () => p.evaluate(async () => { const out = new Set(), vt = new Set(); const t0 = performance.now();
    while (performance.now() - t0 < 450) { out.add(getComputedStyle(document.body).backgroundColor); vt.add(document.documentElement.dataset.vt ?? ""); await new Promise(requestAnimationFrame); }
    return { colours: out.size, vt: [...vt] }; });
  let s = sample(); await p.locator(".bot-row").nth(10).click(); let r = await s;
  ok(r.colours <= 2 && r.vt.join("") === "", `${scheme} open: no data-vt, ${r.colours} body colour(s) during the slide`);
  const chat = await same("chat");
  const msgTop = await p.locator(".messages").evaluate((e) => (e.scrollTop = 100, e.scrollTop));
  s = sample(); await p.getByRole("button", { name: "Back to Bots" }).click(); r = await s;
  ok(r.colours <= 2 && r.vt.join("") === "", `${scheme} back: no data-vt, ${r.colours} body colour(s)`);
  await same("home again");
  const t1 = await sc.evaluate((e) => e.scrollTop); ok(t1 === top0, `${scheme}: list scrollTop kept after back (${t1})`);
  await p.locator(".bot-row").nth(10).click(); await p.waitForTimeout(450);
  ok(await p.locator(".messages").evaluate((e) => e.scrollTop) === msgTop, `${scheme}: chat scrollTop kept (${msgTop})`);
  // system Back: state only, no animation
  const anim = p.evaluate(async () => { let n = 0; const t0 = performance.now(); while (performance.now() - t0 < 300) { n += document.getAnimations().filter((a) => a.constructor === Animation).length + (document.querySelector(".app[data-slide]") ? 1 : 0); await new Promise(requestAnimationFrame); } return n; });
  await p.goBack(); ok(await anim === 0, `${scheme}: system Back adds no animation`);
  ok(await p.evaluate(() => document.querySelector(".app").dataset.view) === "list", `${scheme}: system Back shows the list`);
  ok(await sc.evaluate((e) => e.scrollTop) === top0, `${scheme}: list scrollTop kept after system Back`);
  await p.getByRole("button", { name: "Settings" }).click(); await same("Settings");
  await p.keyboard.press("Escape");
  await p.close();
}
// Settings changes the theme: colour follows
{ const p = await (await br.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "light" })).newPage();
  await p.goto(url); await p.locator(".bot-row").first().waitFor(); await p.waitForTimeout(150);
  const a = await state(p); await p.evaluate(() => { localStorage.setItem("color-scheme", "dark"); applyScheme("dark"); }); await p.waitForTimeout(300);
  const b = await state(p); ok(a.meta[0] !== b.meta[0] && b.body === b.meta[0] && b.meta[0] === b.pane, `theme switched in app: ${a.meta} -> ${b.meta} (body ${b.body})`); }
// iPhone PWA 440x956, black-translucent: safe area 59/34, visualViewport.height 59px short (WebKit reports it without the
// status bar), and that short viewport can pan. In every view and sheet, scrolled, nothing is drawn under the status bar,
// and the views reach the bottom edge (no strip under the composer).
for (const scheme of ["dark", "light"]) {
  const ctx = await br.newContext({ viewport: { width: 440, height: 956 }, hasTouch: true, isMobile: true, colorScheme: scheme });
  await ctx.addInitScript(() => {
    const vv = Object.assign(new EventTarget(), { offsetTop: 0, scale: 1 }); // read late: with isMobile innerHeight is not final yet
    Object.defineProperties(vv, { height: { get: () => innerHeight - 59 }, width: { get: () => innerWidth } });
    Object.defineProperty(window, "visualViewport", { value: vv });
    window.__pan = (px) => { vv.offsetTop = px; vv.dispatchEvent(new Event("scroll")); };
  });
  const p = await ctx.newPage();
  await (await ctx.newCDPSession(p)).send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
  await p.goto(url); await p.locator(".bot-row").first().waitFor(); await p.waitForTimeout(150);
  const check = async (tag) => {
    for (const pan of [0, 40]) {
      await p.evaluate((px) => window.__pan(px), pan); await p.waitForTimeout(60);
      const g = await p.evaluate((pan) => {
        // the open sheet, or the body; the status bar covers layout y pan..pan+59 (the visual viewport is panned by `pan`)
        const box = [...document.querySelectorAll("dialog[open]")].pop() ?? document.body, r = box.getBoundingClientRect();
        const bt = r.top + parseFloat(getComputedStyle(box).borderTopWidth); // a sheet's top border is the band (Chromium hit-tests clipped children there)
        const under = []; for (const y of [pan + 2, pan + 30, pan + 57].filter((y) => y >= bt)) for (const x of [20, 220, 420]) {
          const e = document.elementFromPoint(x, y); if (e && e !== box && e !== document.documentElement && e !== document.body) under.push(`${e.tagName}.${e.className}@${y}`); }
        return { top: r.top, bottom: r.bottom, ih: innerHeight, under, box: box.className };
      }, pan);
      ok(g.under.length === 0, `${scheme} ${tag} pan ${pan}: nothing under the status bar ${g.under.slice(0, 3).join(" ")}`);
      ok(g.top === pan && g.bottom === g.ih + pan, `${scheme} ${tag} pan ${pan}: ${g.box || "body"} fills the screen (${g.top}..${g.bottom}, innerHeight ${g.ih})`);
    }
    await p.evaluate(() => window.__pan(0));
  };
  const scrollAll = () => p.evaluate(() => { for (const e of document.querySelectorAll("*")) if (e.scrollHeight > e.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(e).overflowY)) e.scrollTop = 200; });
  await scrollAll(); await check("home");
  await p.locator(".nav-item", { hasText: "Today" }).click(); await p.waitForTimeout(450); await check("Today");
  await p.getByRole("button", { name: /Back/ }).first().click().catch(() => {}); await p.waitForTimeout(450);
  await p.locator(".bot-row").nth(3).click(); await p.waitForTimeout(450); await scrollAll(); await check("chat");
  const dock = await p.evaluate(() => { const d = document.querySelector(".dock").getBoundingClientRect(); return { gap: innerHeight - document.querySelector(".composer").getBoundingClientRect().bottom, bottom: d.bottom, ih: innerHeight }; });
  ok(dock.bottom === dock.ih && dock.gap === 34, `${scheme} chat: dock at the bottom edge, composer ${dock.gap}px above it (the home bar)`);
  await p.getByRole("button", { name: "Back to Bots" }).click(); await p.waitForTimeout(450);
  await p.getByRole("button", { name: "Settings" }).click(); await p.waitForTimeout(300); await scrollAll(); await check("Settings list");
  await p.locator("#set-go-bots").click(); await p.waitForTimeout(300); await scrollAll(); await check("Settings page");
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);
  await p.getByRole("button", { name: "New Bot" }).click(); await p.waitForTimeout(300); await scrollAll(); await check("New Bot sheet");
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);
  await p.evaluate(() => { const d = document.querySelector("dialog.dlg"); d.showModal(); }); await p.waitForTimeout(200); await scrollAll(); await check("dlg sheet");
  if (process.env.OUT) await p.screenshot({ path: path.join(process.env.OUT, `iphone-${scheme}-dlg.png`) });
  await ctx.close();
}
// Real iPhone PWA (WebKit 313800): innerHeight 897 = screen 956 minus the status bar, and WebKit paints nothing below 897,
// so a box laid out to 956 is cut (the user row was). Chromium paints there: elementFromPoint stands in for "visible",
// it returns nothing outside the viewport. Fix: html at least screen-tall (--fullh), which makes iOS grow the viewport
// to 956 (simulated with setViewportSize); before that, everything stays inside the short viewport.
for (const kb of [false, true]) {
  const ctx = await br.newContext({ viewport: { width: 440, height: 897 }, screen: { width: 440, height: 956 }, hasTouch: true, isMobile: true });
  await ctx.addInitScript(() => { Object.defineProperty(navigator, "standalone", { value: true });
    Object.defineProperty(Screen.prototype, "height", { get: () => 956 }); }); // setViewportSize resets the emulated screen; iOS keeps it
  const p = await ctx.newPage();
  await (await ctx.newCDPSession(p)).send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
  await p.goto(url); await p.locator(".bot-row").first().waitFor(); await p.waitForTimeout(150);
  const b = () => p.evaluate(() => ({ body: document.body.getBoundingClientRect().bottom, html: document.documentElement.getBoundingClientRect().height, ih: innerHeight, sh: screen.height, fullh: document.documentElement.style.getPropertyValue("--fullh") }));
  // sel fully above the home bar (34) and hit-testable at its centre: not cut by the viewport or an overflow ancestor
  const seen = (sel) => p.evaluate((sel) => { const e = document.querySelector(sel), r = e.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { ok: r.height > 0 && r.top >= 59 && r.bottom <= innerHeight - 34 && !!hit && e.contains(hit), top: r.top, bottom: r.bottom, ih: innerHeight }; }, sel);
  const views = async (tag) => {
    let u = await seen(".side-foot .me"); ok(u.ok, `PWA ${tag} home: user row visible above the home bar (${u.top}..${u.bottom}, innerHeight ${u.ih})`);
    await p.locator(".bot-row").nth(3).click(); await p.waitForTimeout(450);
    const d = await p.evaluate(() => ({ dock: document.querySelector(".dock").getBoundingClientRect().bottom, comp: document.querySelector(".composer").getBoundingClientRect().bottom, ih: innerHeight }));
    u = await seen(".composer"); ok(u.ok && d.dock === d.ih && d.ih - d.comp === 34, `PWA ${tag} chat: dock bottom ${d.dock}, composer ${d.ih - d.comp}px above the edge, visible ${u.ok}`);
    await p.getByRole("button", { name: "Back to Bots" }).click(); await p.waitForTimeout(450);
    await p.getByRole("button", { name: "Settings" }).click(); await p.waitForTimeout(300);
    const s = await p.evaluate(() => Math.round(document.querySelector("dialog.dialog[open]").getBoundingClientRect().bottom)); // subpixel from the open animation
    u = await seen("dialog.dialog[open] .set-row"); ok(s === d.ih && u.ok, `PWA ${tag} Settings: sheet bottom ${s} (innerHeight ${d.ih}), rows visible`);
    await p.keyboard.press("Escape"); await p.waitForTimeout(300);
  };
  if (!kb) {
    let g = await b(); ok(g.ih === 897 && g.fullh === "956px" && g.html >= 956 && g.body === 897, `PWA short viewport: html ${g.html} >= screen ${g.sh} (iOS grows), body bottom ${g.body} = innerHeight ${g.ih}`);
    await views("short");
    await p.setViewportSize({ width: 440, height: 956 }); await p.waitForTimeout(400); // iOS grew the viewport
    g = await b(); ok(g.fullh === "" && g.body === 956 && g.html === 956, `PWA grown: no --fullh, body bottom ${g.body}, html ${g.html} (innerHeight ${g.ih})`);
    await views("grown");
  } else { // keyboard: viewport shrinks to 479 with the composer focused; --fullh goes, --vvh rules
    await p.locator(".bot-row").nth(3).click(); await p.waitForTimeout(450);
    await p.locator(".composer textarea").focus(); await p.setViewportSize({ width: 440, height: 479 }); await p.waitForTimeout(400);
    const g = await b(); ok(g.fullh === "" && g.body === 479, `PWA keyboard open: no --fullh, body bottom ${g.body} (innerHeight ${g.ih})`);
    await p.locator(".composer textarea").blur(); await p.setViewportSize({ width: 440, height: 897 }); await p.waitForTimeout(400);
    const h = await b(); ok(h.fullh === "956px" && h.body === 897 && h.html >= 956, `PWA keyboard closed: body bottom ${h.body}, html ${h.html} (innerHeight ${h.ih}, --fullh ${h.fullh})`);
  }
  await ctx.close();
}
await br.close(); srv.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
