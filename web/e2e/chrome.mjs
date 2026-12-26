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
  if (u === "/api/day") return json(r, { runs: [], cards: [] });
  if (u.startsWith("/api/")) return json(r, /\/(notes|usage|threads)$/.test(u) ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
// Things are measured where they stop, not on the way there: the animations end first, however long it takes here (a spinner never does).
const still = (p) => p.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))));
const state = (p) => p.evaluate(async () => { // body background, active theme-color, background of the visible pane (as rgb)
  const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgb = (v) => { c.fillStyle = "#000"; c.fillStyle = v; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((n) => n.toString(16).padStart(2, "0")).join(""); };
  const metas = [...document.querySelectorAll('meta[name="theme-color"]')].filter((m) => matchMedia(m.media).matches);
  const app = document.querySelector(".app"), dlg = document.querySelector("dialog.dialog[open]");
  const el = dlg ?? app.querySelector(innerWidth > 720 ? ".main" : { list: ".side", main: ".main", panel: ".panel" }[app.dataset.view]);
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
// Settings changes the theme: colour follows, on a phone and on a computer (the window bar of the installed web app)
for (const [width, height] of [[390, 844], [1280, 800]]) { const p = await (await br.newContext({ viewport: { width, height }, hasTouch: width < 721, colorScheme: "light" })).newPage();
  await p.goto(url); await p.locator(".bot-row").first().waitFor(); await p.waitForTimeout(150);
  const a = await state(p); await p.evaluate(() => { localStorage.setItem("color-scheme", "dark"); applyScheme("dark"); }); await p.waitForTimeout(300);
  const b = await state(p); ok(a.meta[0] !== b.meta[0] && b.body === b.meta[0] && b.meta[0] === b.pane, `${width}px, theme switched in app: ${a.meta} -> ${b.meta} (body ${b.body})`); }
// macOS app (mocked shell): WebKit paints the strip behind the native bar. A fixed or sticky opaque box along the top edge gives it
// a colour it never samples again; with none it uses the background of <html>. Theme picked with real clicks in Settings.
{ const p = await (await br.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "light" })).newPage();
  await p.addInitScript(() => { window.themes = []; localStorage.setItem("color-scheme", "dark");
    Object.defineProperty(navigator, "userAgentData", { get: () => undefined }); Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });
    window.__TAURI__ = { core: { invoke: async () => {} }, window: { getCurrentWindow: () => ({ setTheme: async (t) => { themes.push(t); } }) } }; });
  await p.goto(url); await p.locator(".bot-row").first().waitFor(); await p.waitForTimeout(150);
  const edge = () => p.evaluate(() => { const out = [];
    for (let e = document.elementFromPoint(innerWidth / 2, 4); e; e = e.parentElement) { const c = getComputedStyle(e);
      if (/fixed|sticky/.test(c.position) && c.backdropFilter === "none" && e.getBoundingClientRect().width >= innerWidth * .9) out.push(e.tagName + "." + e.className); }
    const b = document.body.getBoundingClientRect();
    return { out, html: getComputedStyle(document.documentElement).backgroundColor, fills: b.top === 0 && b.left === 0 && b.width === innerWidth && b.height === innerHeight && document.documentElement.scrollHeight === innerHeight }; });
  const a = await edge(); ok(!a.out.length && a.fills, `macOS app: nothing fixed along the top edge (${a.out}), body fills the window ${a.fills}`);
  await p.locator(".bot-row").nth(3).click(); await p.waitForTimeout(300); await p.evaluate(() => document.querySelector('[aria-label*="ollapse"]')?.click()); await p.waitForTimeout(300);
  const c = await edge(); ok(!c.out.length && c.fills, `macOS app: same with a chat open (${c.out})`);
  await p.getByRole("button", { name: "Settings" }).click(); await p.locator('.theme-opt[data-v="light"]').click(); await p.waitForTimeout(300);
  const b = await edge(); ok(a.html !== b.html, `macOS app: the background of <html> follows the pick (${a.html} -> ${b.html})`);
  const t = await p.evaluate(() => themes.join()); ok(t === "dark,light", `macOS app: a pick in Settings reaches the shell (${t})`);
  await p.evaluate(() => document.querySelector("#set-debug").click());
  const d = await p.locator(".dbg pre").textContent(); ok(/native theme light accepted .* body absolute/.test(d), `macOS app: Diagnostics shows the shell's answer (${d.split("\n").pop()})`);
  await p.close(); }
// iPhone PWA 440x956, black-translucent: safe area 59/34, visualViewport.height 59px short (WebKit reports it without the
// status bar). In every view and sheet, scrolled, nothing is drawn under the status bar, and the views reach the bottom edge
// (no strip under the composer). Panning the visual viewport is the browser's job now: plain flow, no JS follows it.
for (const scheme of ["dark", "light"]) {
  const ctx = await br.newContext({ viewport: { width: 440, height: 956 }, hasTouch: true, isMobile: true, colorScheme: scheme });
  await ctx.addInitScript(() => {
    const vv = Object.assign(new EventTarget(), { offsetTop: 0, scale: 1 }); // read late: with isMobile innerHeight is not final yet
    Object.defineProperties(vv, { height: { get: () => innerHeight - 59 }, width: { get: () => innerWidth } });
    Object.defineProperty(window, "visualViewport", { value: vv });
  });
  const p = await ctx.newPage();
  await (await ctx.newCDPSession(p)).send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
  await p.goto(url); await p.locator(".bot-row").first().waitFor(); await p.waitForTimeout(150);
  const check = async (tag) => {
    await still(p);
    const g = await p.evaluate(() => {
      // the open sheet (rounded: subpixel from its open animation), or the body; the status bar covers layout y 0..59
      const box = [...document.querySelectorAll("dialog[open]")].pop() ?? document.body, r = box.getBoundingClientRect();
      const bt = r.top + parseFloat(getComputedStyle(box).borderTopWidth); // a sheet's top border is the band (Chromium hit-tests clipped children there)
      const under = []; for (const y of [2, 30, 57].filter((y) => y >= bt)) for (const x of [20, 220, 420]) {
        const e = document.elementFromPoint(x, y); if (e && e !== box && e !== document.documentElement && e !== document.body) under.push(`${e.tagName}.${e.className}@${y}`); }
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), ih: innerHeight, under, box: box.className, scroll: document.documentElement.scrollHeight - innerHeight };
    });
    ok(g.under.length === 0, `${scheme} ${tag}: nothing under the status bar ${g.under.slice(0, 3).join(" ")}`);
    ok(g.top === 0 && g.bottom === g.ih && g.scroll === 0, `${scheme} ${tag}: ${g.box || "body"} fills the screen (${g.top}..${g.bottom}, innerHeight ${g.ih}), page scroll ${g.scroll}`);
  };
  const scrollAll = () => p.evaluate(() => { for (const e of document.querySelectorAll("*")) if (e.scrollHeight > e.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(e).overflowY)) e.scrollTop = 200; });
  await scrollAll(); await check("home");
  await p.locator(".nav-item", { hasText: "Bridge" }).click(); await p.waitForTimeout(450); await check("Bridge");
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
  await p.evaluate(() => { [...document.querySelectorAll("dialog.dlg:not(.dlg-confirm)")].find((d) => !d.parentElement.closest("dialog")).showModal(); }); await p.waitForTimeout(200); await scrollAll(); await check("dlg sheet");
  if (process.env.OUT) await p.screenshot({ path: path.join(process.env.OUT, `iphone-${scheme}-dlg.png`) });
  await ctx.close();
}
// Real iPhone PWA (WebKit 313800): innerHeight 897 = screen 956 minus the status bar, and 440x956 (the full screen).
// Variant D of /lab (html/body 100%, body min-height 100lvh, plain flow): body, the chat dock and Settings reach the bottom of
// the viewport, the composer sits 34px (home bar) above it; the keyboard shrinks the layout viewport to 479 and the dock rides
// on top of it with no JS sizes. Chromium's lvh equals innerHeight, so the iOS case lvh > innerHeight is not reproduced here.
for (const [H, kb] of [[897, false], [897, true], [956, false], [956, true]]) {
  const ctx = await br.newContext({ viewport: { width: 440, height: H }, screen: { width: 440, height: 956 }, hasTouch: true, isMobile: true });
  await ctx.addInitScript(() => { Object.defineProperty(navigator, "standalone", { value: true });
    Object.defineProperty(Screen.prototype, "height", { get: () => 956 }); // setViewportSize resets the emulated screen; iOS keeps it
    // every style write on html/body, from the first frame: sizes must never be written from script
    window.__styleWrites = []; new MutationObserver((l) => { for (const m of l) window.__styleWrites.push(`${m.target.tagName} ${m.target.getAttribute("style")}`); })
      .observe(document, { subtree: true, attributes: true, attributeFilter: ["style"] }); });
  const p = await ctx.newPage(); const tag = `PWA 440x${H}`;
  await (await ctx.newCDPSession(p)).send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
  await p.goto(url); await p.locator(".bot-row").first().waitFor(); await p.waitForTimeout(150);
  const b = () => still(p).then(() => p.evaluate(() => { const lvh = document.createElement("div"); lvh.style.cssText = "position:fixed;height:100lvh"; document.body.append(lvh);
    const r = { body: document.body.getBoundingClientRect().bottom, ih: innerHeight, lvh: lvh.getBoundingClientRect().height, scroll: document.documentElement.scrollHeight - innerHeight, kb: document.documentElement.hasAttribute("data-kb"),
      dock: document.querySelector(".dock")?.getBoundingClientRect().bottom, comp: document.querySelector(".composer")?.getBoundingClientRect().bottom };
    lvh.remove(); return r; }));
  const roots = () => p.evaluate(() => [document.documentElement, document.body].map((e) => e.getAttribute("style") ?? "").join(" | "));
  if (!kb) {
    const g = await b(); ok(g.body === Math.max(g.ih, g.lvh) && g.scroll === 0, `${tag} home: body bottom ${g.body} (innerHeight ${g.ih}, lvh ${g.lvh}), page scroll ${g.scroll}`);
    const foot = await p.evaluate(() => { const f = document.querySelector(".side-foot"), r = f.getBoundingClientRect(); return { gap: innerHeight - r.bottom, pad: parseFloat(getComputedStyle(f).paddingBottom), last: [...f.children].pop().getBoundingClientRect().bottom, ih: innerHeight }; });
    ok(foot.gap === 0 && foot.pad === 34 && foot.last <= foot.ih - 34, `${tag} home: side footer at the bottom edge, user row above the home bar (row bottom ${foot.last}, viewport ${foot.ih})`);
    const top = await p.evaluate(() => { const r = (q) => document.querySelector(q).getBoundingClientRect(), hit = [...document.querySelectorAll(".side-top button, .side-nav button, .filter-btn")].map((e) => e.getBoundingClientRect());
      return { head: r(".side-top").top, btn: r(".side-top button").top, list: r(".bot-list").top, over: r(".side-nav").bottom - r(".filter-btn").top, small: hit.filter((q) => q.width < 44 || q.height < 44).length }; });
    ok(top.head === 59 && top.btn === 59 && top.list <= 59 + 140, `${tag} home: the name right under the status bar, the Bots soon after (${JSON.stringify(top)})`);
    ok(top.small === 0 && top.over <= 0, `${tag} home: 44px targets at the top, the filter clear of the tabs`);
    await p.locator(".bot-row").nth(3).click(); await p.waitForTimeout(450);
    const d = await b(); ok(d.dock === d.ih && d.ih - d.comp === 34, `${tag} chat: dock bottom ${d.dock}, composer ${d.ih - d.comp}px above the bottom edge`);
    await p.getByRole("button", { name: "Back to Bots" }).click(); await p.waitForTimeout(450);
    await p.getByRole("button", { name: "Settings" }).click(); await p.waitForTimeout(300); await still(p);
    const s = await p.evaluate(() => [Math.round(document.querySelector("dialog.dialog[open]").getBoundingClientRect().bottom), innerHeight]);
    ok(s[0] === s[1], `${tag} Settings: sheet bottom ${s[0]} of ${s[1]}`);
  } else { // keyboard: the layout viewport shrinks to 479 (real iPhone numbers) with the composer focused
    await p.locator(".bot-row").nth(3).click(); await p.waitForTimeout(450);
    const n0 = await p.evaluate(() => window.__styleWrites.length);
    for (let i = 0; i < 3; i++) { // open and close the keyboard repeatedly
      await p.locator(".composer textarea").focus(); await p.setViewportSize({ width: 440, height: 479 }); await p.waitForTimeout(400);
      const g = await b(); ok(g.kb && g.body === 479 && g.dock === 479 && g.comp <= 479 && g.scroll === 0, `${tag} keyboard open ${i + 1}: data-kb, body ${g.body}, dock ${g.dock}, composer ${g.comp} above the keyboard (innerHeight ${g.ih})`);
      await p.locator(".composer textarea").blur(); await p.setViewportSize({ width: 440, height: H }); await p.waitForTimeout(400);
      const h = await b(); ok(!h.kb && h.body === H && h.dock === H && H - h.comp === 34, `${tag} keyboard closed ${i + 1}: body ${h.body}, composer ${H - h.comp}px above the bottom`);
    }
    const w = await p.evaluate((n) => window.__styleWrites.slice(n), n0); await p.waitForTimeout(800);
    const n1 = await p.evaluate(() => window.__styleWrites.length); await p.waitForTimeout(800);
    const n2 = await p.evaluate(() => window.__styleWrites.length), after = await roots();
    // html only carries colour and measured-element vars (--chrome, --dock-h for toasts, --side-w): never a size of its own
    ok(w.filter((x) => /^BODY /.test(x)).length === 0 && after.endsWith("| "), `${tag}: body style never written across 3 keyboard cycles (html "${after}")`);
    ok(n1 === n2, `${tag}: style writes settle after the resizes (${n1} -> ${n2}, no loop)`);
    const sizes = await p.evaluate(() => window.__styleWrites.filter((x) => /^(HTML|BODY) /.test(x) && /(^|[\s;])(height|min-height|max-height|top|bottom|inset|--vv|--fullh)/.test(x.slice(5))));
    ok(sizes.length === 0, `${tag}: no size ever written on html/body ${sizes.slice(0, 2).join(" ; ")}`);
  }
  await ctx.close();
}
await br.close(); srv.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
