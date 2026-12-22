// Phone keyboard (simulated visualViewport): messages stay >= 40% of the visible height, the field is capped at 4 lines,
// dragging the messages closes the keyboard, dragging the field itself does not. Needs `npm run build`; DIST/OUT/PW via env.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname, out = process.env.OUT, tag = process.env.TAG ?? "after";
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = { id: "b1", name: "Ada", color: "#4aa3ff", shape: "circle", harness: "claude", model: "sonnet", effort: "medium", primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] };
const thread = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, botId: "b1", role: i % 2 ? "user" : "bot", text: `Message number ${i + 1}, a line of some length to look real.`, question: null, error: false, fromBot: null, replyTo: null, at: Date.now() - (30 - i) * 60000 }));
const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
let posts = 0;
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/api/bots/b1/messages") { if (q.method === "POST") { posts++; return json(r, { ok: true }); } return json(r, thread); }
  if (u.endsWith("/models")) return json(r, []);
  if (u.startsWith("/api/bots/b1/away")) return json(r, null);
  if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
// __kb: only the visual viewport shrinks (Safari tab). layout: the real viewport shrinks (iPhone PWA: 479 with the keyboard,
// Android resizes-content); there the dock must sit on the keyboard with plain CSS.
for (const [W, H, mode] of [[390, 844, "__kb"], [430, 932, "__kb"], [440, 956, "layout"], [440, 897, "layout"]]) {
  const ctx = await br.newContext({ viewport: { width: W, height: H }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await ctx.addInitScript(() => { // a visualViewport the test can shrink, like the iOS keyboard does
    const t = new EventTarget(); const vv = Object.assign(t, { offsetTop: 0, scale: 1 });
    // the real height, read late: with isMobile it is not final when this script runs
    const nat = Object.getOwnPropertyDescriptor(window, "innerHeight") ?? Object.getOwnPropertyDescriptor(Window.prototype, "innerHeight"), H0 = () => nat.get.call(window);
    let h = null; Object.defineProperties(vv, { height: { get: () => h ?? H0(), set: (v) => (h = v) }, width: { get: () => innerWidth } });
    Object.defineProperty(window, "visualViewport", { value: vv });
    window.__kb = (px) => { vv.height = px ? H0() - px : null; vv.dispatchEvent(new Event("resize")); };
  });
  const kb = async (open) => { if (mode === "__kb") await p.evaluate((px) => window.__kb(px), open ? 340 : 0); else await p.setViewportSize({ width: W, height: open ? 479 : H }); };
  const p = await ctx.newPage(); const cdp = await ctx.newCDPSession(p);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, bottom: 34, left: 0, right: 0 } }); // notch iPhone
  await p.goto(url); await p.getByText("Ada").first().click();
  const ta = p.locator(".composer textarea"); await ta.waitFor(); await p.waitForTimeout(500);
  const tag2 = `${W}x${H}${mode === "__kb" ? "" : "-layout"}`;
  await ta.fill("La barra in alto su iPhone con la PWA aperta e di colore diverso rispetto all'app e il box di inserimento del testo mi sembra un po troppo in alto, praticamente non vedo niente e dovrebbe togliere la tastiera quando inizio a scorrere sul testo nella chat\nriga\nriga\nriga\nriga");
  await ta.focus(); await kb(1); await p.waitForTimeout(500);
  if (out) await p.screenshot({ path: path.join(out, `${tag}-${tag2}.png`) });
  const m = await p.evaluate(() => { const t = document.querySelector(".composer textarea"), r = (s) => document.querySelector(s).getBoundingClientRect();
    return { dock: r(".dock").bottom, comp: r(".composer").bottom, ih: innerHeight, vis: visualViewport.height, msgs: r(".messages").height, ta: t.clientHeight, taScroll: t.scrollHeight, line: parseFloat(getComputedStyle(t).lineHeight), dockPad: parseFloat(getComputedStyle(document.querySelector(".dock")).paddingBottom), kb: document.documentElement.hasAttribute("data-kb"), vp: document.querySelector(".composer-bar").getBoundingClientRect().width <= innerWidth };
  });
  console.log(tag2, JSON.stringify(m));
  ok(m.kb, `${tag2}: data-kb set`);
  // usable height: what the keyboard leaves, minus the status bar band (59) in the real-resize case
  const use = m.vis - (mode === "__kb" ? 0 : 59);
  ok(m.msgs >= 0.4 * use, `${tag2}: messages ${Math.round(m.msgs)} >= 40% of ${use}`);
  ok(m.ta <= 4 * m.line + 1 && m.taScroll > m.ta, `${tag2}: field capped at 4 lines and scrolls inside`);
  ok(m.dockPad <= 4, `${tag2}: no bottom padding with keyboard`);
  if (mode !== "__kb") ok(m.ih === 479 && m.dock === 479 && m.comp <= 479, `${tag2}: dock on the keyboard (dock ${m.dock}, composer ${m.comp}, viewport ${m.ih}), no JS sizes`);
  const drag = async (x, y0, y1) => { const e = (type, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    await e("touchStart", y0); for (let i = 1; i <= 6; i++) await e("touchMove", y0 + (y1 - y0) * i / 6); await e("touchEnd", y1); await p.waitForTimeout(150); };
  const box = await p.locator(".composer textarea").boundingBox();
  await drag(box.x + 40, box.y + box.height - 10, box.y + 10);
  ok(await p.evaluate(() => document.activeElement?.matches(".composer textarea")), `${tag2}: dragging the field keeps the keyboard`);
  const list = await p.locator(".messages").boundingBox();
  await drag(W / 2, list.y + list.height / 2, list.y + list.height / 2 + 150);
  ok(await p.evaluate(() => !document.activeElement?.matches(".composer textarea")), `${tag2}: dragging the messages closes the keyboard`);
  await ta.focus(); await ta.fill("ciao"); await ta.press("Enter"); await p.waitForTimeout(300);
  ok(posts > 0, `${tag2}: send still works`);
  await kb(0); await p.waitForTimeout(300);
  ok(await p.evaluate(() => !document.documentElement.hasAttribute("data-kb")), `${tag2}: data-kb cleared when the keyboard closes`);
  // closed, iOS standalone black-translucent: visualViewport.height 59px short (the status bar); the app still fills the screen
  await p.evaluate(() => { visualViewport.height = innerHeight - 59; visualViewport.dispatchEvent(new Event("resize")); }); await p.waitForTimeout(350);
  const c = await p.evaluate(() => ({ kb: document.documentElement.hasAttribute("data-kb"), body: document.body.getBoundingClientRect().bottom,
    gap: innerHeight - document.querySelector(".composer").getBoundingClientRect().bottom, pad: parseFloat(getComputedStyle(document.querySelector(".dock")).paddingBottom), ih: innerHeight }));
  console.log(tag2, "closed", JSON.stringify(c));
  ok(!c.kb && c.body === c.ih, `${tag2}: closed, body ends at the screen bottom (${c.body} of ${c.ih})`);
  ok(c.pad === 34 && c.gap === 34, `${tag2}: closed, under the composer only the home bar (${c.gap}px)`);
  // Chromium's 100dvh is right, iOS black-translucent's is short by the status bar: the full-screen boxes must not use it
  const dvh = await p.evaluate(() => { const bad = [], walk = (rules) => { for (const r of rules) { if (r.cssRules) walk(r.cssRules);
    if (r.selectorText && /(^|[\s,])(body|dialog\.dialog|dialog\.dlg|\.nb\b)/.test(r.selectorText) && /dvh/.test(r.style.height + r.style.maxHeight)) bad.push(r.selectorText); } };
    for (const sh of document.styleSheets) walk(sh.cssRules); return bad; });
  ok(dvh.length === 0, `${tag2}: no dvh heights on body or sheets ${dvh.join(" ")}`);
  if (out) await p.screenshot({ path: path.join(out, `${tag}-${tag2}-chiuso.png`) });
  const bg = await p.evaluate(() => [getComputedStyle(document.body).backgroundColor, [...document.querySelectorAll('meta[name=theme-color]')].map((x) => x.content + "|" + x.media).join(" ")]);
  console.log(tag2, "bg", bg.join(" ; "));
  await ctx.close();
}
await br.close(); srv.close(); process.exit(fails ? 1 : 0);
