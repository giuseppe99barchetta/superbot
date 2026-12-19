// Bots filter: icon button + menu (checkmark, dot, Esc, outside tap, arrows). DIST=<dir> OUT=<dir> TAG=prima|dopo. Playwright via env PW.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname, out = process.env.OUT, tag = process.env.TAG ?? "dopo";
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const mk = (i, name, o = {}) => ({ id: "b" + i, name, color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: i === 1, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [], ...o });
const bots = [mk(1, "Ada"), mk(2, "Bruno", { working: true, active: 1 }), mk(3, "Carla"), mk(4, "Dino", { working: true, active: 1 }), mk(5, "Elsa")];
const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots, paused: {} });
  if (u.includes("/messages")) return json(r, []);
  if (u.startsWith("/api/")) return json(r, u.endsWith("/models") ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const [name, vp, touch] of [["desktop", { width: 1280, height: 800 }, false], ["phone", { width: 390, height: 844 }, true]]) {
  const p = await (await br.newContext({ viewport: vp, hasTouch: touch, isMobile: touch, colorScheme: "dark" })).newPage();
  await p.goto(url); await p.locator(".bot-list").waitFor(); await p.waitForTimeout(500);
  const shot = async (s) => out && p.screenshot({ path: `${out}/filtro-${tag}-${name}-${s}.png` });
  await shot("chiuso");
  if (tag === "prima") { await p.selectOption('select[aria-label="Filter Bots"]', "work"); await shot("attivo"); continue; }
  const btn = p.locator(".filter-btn"), items = p.locator('.menu [role=menuitemradio]');
  ok((await btn.getAttribute("aria-haspopup")) === "menu" && (await btn.getAttribute("aria-expanded")) === "false", `${name}: aria-haspopup/expanded chiuso`);
  const bb = await btn.boundingBox(); ok(!touch || (bb.width >= 44 && bb.height >= 44), `${name}: bersaglio ${bb.width}x${bb.height}`);
  await btn.click(); await p.waitForTimeout(150); await shot("aperto");
  ok(await items.count() === 5 && (await btn.getAttribute("aria-expanded")) === "true", `${name}: menu aperto, 5 voci`);
  ok(await p.locator('.menu [aria-checked=true]').innerText().then(t => t.trim() === "All"), `${name}: All spuntato`);
  await p.keyboard.press("Escape"); ok(await p.locator(".menu").count() === 0, `${name}: Esc chiude`);
  await btn.click(); await p.mouse.click(vp.width / 2, vp.height - 20); ok(await p.locator(".menu").count() === 0, `${name}: tap fuori chiude`);
  await btn.click(); await items.nth(1).click();
  ok(await p.locator(".bot-row").count() === 2 && await p.locator(".filter-dot").count() === 1, `${name}: filtro Working = 2 Bot, puntino`);
  ok((await p.locator("#bots-label").innerText()).replace(/\s+/g, " ").includes("2 / 5"), `${name}: intestazione 2 / 5`);
  await shot("attivo"); await btn.click(); await p.waitForTimeout(150); await shot("attivo-aperto");
  ok(await p.locator('.menu [aria-checked=true]').innerText().then(t => t.trim() === "Working"), `${name}: Working spuntato`);
  await p.keyboard.press("Escape");
  await btn.focus(); await p.keyboard.press("Enter"); await p.keyboard.press("ArrowDown");
  ok(await p.evaluate(() => document.activeElement?.textContent?.trim()) === "Idle", `${name}: frecce (tastiera)`);
  await p.keyboard.press("Enter"); ok(await p.locator(".bot-row").count() === 3 && await p.evaluate(() => document.activeElement?.classList.contains("filter-btn")), `${name}: Enter sceglie Idle, focus torna al pulsante`);
}
await br.close(); srv.close(); process.exit(fails ? 1 : 0);
