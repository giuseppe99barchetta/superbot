// Message action bar: overlay (no layout shift), ">>" menu, Esc / outside tap closes, composer keeps focus. Needs `npm run build`.
// OUT=<dir> saves screenshots. Playwright path via env PW.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname, out = process.env.OUT, tag = process.env.TAG ?? "dopo";
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = { id: "b1", name: "Ada", color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] };
const msg = (id, role, text) => ({ id, botId: "b1", role, text, question: null, error: false, fromBot: null, replyTo: null, at: Date.now() - (9 - id) * 60000 });
const thread = [msg(1, "user", "ok"), msg(2, "bot", "Short reply."), msg(3, "user", "Show me a script please, a longer question that wraps on a phone."),
  msg(4, "bot", "Here it is:\n\n```sh\nnpm run build --prefix web && echo done\nsecond line\n```\n\nAnd a paragraph after the code block with enough words to wrap across several lines on a narrow screen."), msg(5, "bot", "Last one.")];
const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/api/bots/b1/messages") return json(r, thread);
  if (u.endsWith("/models")) return json(r, []);
  if (u.startsWith("/api/bots/b1/away")) return json(r, null);
  if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const [name, vp, touch] of [["desktop", { width: 1280, height: 800 }, false], ["phone", { width: 390, height: 844 }, true]]) {
  const p = await (await br.newContext({ viewport: vp, hasTouch: touch, isMobile: touch, colorScheme: "dark" })).newPage();
  await p.goto(url); await p.getByText("Ada").first().click();
  const ta = p.locator(".composer textarea"); await ta.waitFor(); await p.waitForTimeout(500);
  const shot = (n) => out && p.screenshot({ path: `${out}/${tag}-${name}-${n}.png` });
  const heights = () => p.$$eval(".msg", (a) => a.map((e) => Math.round(e.getBoundingClientRect().height)));
  const h0 = await heights();
  const msgs = p.locator(".msg[data-mid='4']"), user = p.locator(".msg[data-mid='3']");
  const open = async (m) => { if (touch) await m.locator(".msg-body, .bubble").first().tap({ position: { x: 20, y: 8 } }); else await m.hover(); await p.waitForTimeout(250); };
  await open(msgs); await shot("barra-bot");
  await open(user); await shot("barra-utente");
  ok(JSON.stringify(await heights()) === JSON.stringify(h0), `${name}: heights unchanged with bar shown`);
  const more = msgs.locator("button.more"), hasMore = await more.count();
  if (tag === "dopo") {
    await open(msgs);
    ok(hasMore === 1, `${name}: >> button`);
    const bx = await more.boundingBox(); ok(bx.width >= (touch ? 44 : 24) && bx.height >= (touch ? 44 : 24), `${name}: target ${bx.width}x${bx.height}`);
    if (touch) for (const b of await msgs.locator(".msg-actions > button").all()) { const x = await b.boundingBox(); ok(x.width >= 44 && x.height >= 44, `${name}: bar button ≥44`); }
    await more.click(); await p.waitForTimeout(250); await shot("menu");
    ok(await more.getAttribute("aria-expanded") === "true", `${name}: aria-expanded true`);
    const items = msgs.locator("[role^=menuitem]"); ok(await items.count() >= 3, `${name}: menu items`);
    const inView = await msgs.locator("[role=menu]").evaluate((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; });
    ok(inView, `${name}: menu inside viewport`);
    ok(JSON.stringify(await heights()) === JSON.stringify(h0), `${name}: heights unchanged with menu open`);
    await more.click(); await p.waitForTimeout(100); // close, then reopen with the keyboard
    await more.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(150);
    ok(await p.evaluate(() => document.activeElement?.getAttribute("role")?.startsWith("menuitem")), `${name}: keyboard open focuses first item`);
    await p.keyboard.press("ArrowDown"); await p.keyboard.press("ArrowDown"); ok(await p.evaluate(() => document.activeElement?.dataset.act) === "download", `${name}: arrows move between items`);
    await p.keyboard.press("Escape"); await p.waitForTimeout(150);
    ok(await msgs.locator("[role=menu]").count() === 0, `${name}: Esc closes`); ok(await p.evaluate(() => document.activeElement?.classList.contains("more")), `${name}: focus back on >>`);
    await open(msgs); await more.click(); await p.mouse.click(5, 300); await p.waitForTimeout(150);
    ok(await msgs.locator("[role=menu]").count() === 0, `${name}: outside click closes`);
    // composer keeps focus while the bar is shown
    await ta.focus(); await open(user);
    ok(await p.evaluate(() => document.activeElement === document.querySelector(".composer textarea")) || touch, `${name}: composer focus kept (hover/bar)`);
  }
  // copy button vs first code line
  const g = await p.evaluate(() => { const pre = document.querySelector(".msg[data-mid='4'] pre"), c = pre.querySelector("code").getBoundingClientRect(), b = pre.querySelector("button.copy").getBoundingClientRect(); return { codeTop: c.top, btnBottom: b.bottom, overlapV: b.bottom > c.top, overlapH: b.left < c.right && b.right > c.left, preTop: pre.getBoundingClientRect().top, codeW: c.width }; });
  console.log(name, JSON.stringify(g)); ok(!(g.overlapV && g.overlapH), `${name}: Copy does not overlap the code text`);
  await p.locator(".msg[data-mid='4'] pre").scrollIntoViewIfNeeded(); await shot("codice");
  ok(!(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)), `${name}: no horizontal overflow`);
}
await br.close(); srv.close(); process.exit(fails ? 1 : 0);
