// Screen panel: the stream fills the frame (16:10, no bands), state badge, Take over / Give back, wide, fullscreen button. Needs `npm run build`; PW env; shots to $SHOTS.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS ?? "shots"; fs.mkdirSync(shots, { recursive: true });
const tag = process.env.TAG ?? "after";
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const bot = { id: "b1", name: "SuperBot", color: "#4aa3ff", shape: "circle", harness: "claude", primary: true, hidden: false, unread: false, preview: "ok", working: false, active: 0, pending: [] };
// Stand-in for voxl: a 1280x800 desktop scaled to fit (contain) inside the frame, like noVNC does.
const fake = `<body style="margin:0;background:#000;height:100vh;display:grid;place-items:center"><div style="aspect-ratio:16/10;max-width:100%;max-height:100%;width:100%;background:#fff;color:#111;font:5vw sans-serif;padding:3vw;box-sizing:border-box">r/homeassistant<br><small style="font-size:2.4vw">Readable text at full width</small></div>`;
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/fake") return r.writeHead(200, { "content-type": "text/html" }).end(fake);
  if (u.endsWith("/screen/preview") && lit) return r.writeHead(200, { "content-type": "image/svg+xml" }).end('<svg xmlns="http://www.w3.org/2000/svg"/>');
  if (u.endsWith("/screen")) return json(r, { url: "/fake" });
  if (u.startsWith("/api/")) return json(r, []);
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let lit = false;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const [name, vp] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 390, height: 844 }]]) {
  const pg = await (await br.newContext({ viewport: vp, hasTouch: name === "mobile", isMobile: name === "mobile" })).newPage();
  await pg.goto(url); if (name === "mobile") await pg.locator(".bot-row").first().click(); await pg.waitForSelector(".chat-head");
  if (name === "desktop") await pg.getByRole("button", { name: "Screen", exact: true }).click();
  else { await pg.locator(".chat-head [aria-pressed]").last().click(); await pg.getByRole("button", { name: /Watch/ }).first().click(); }
  await pg.waitForSelector(".screen-view iframe"); await pg.waitForTimeout(500);
  await pg.screenshot({ path: `${shots}/${tag}-${name}-view.png` });
  const m = await pg.evaluate(() => { const v = document.querySelector(".screen-view").getBoundingClientRect(), p = document.querySelector(".panel.screen").getBoundingClientRect(); return { w: v.width, h: v.height, pw: p.width }; });
  if (tag === "after") {
    ok(Math.abs(m.w / m.h - 1.6) < 0.02, `${name}: frame is 16:10 (${m.w.toFixed(0)}x${m.h.toFixed(0)})`);
    ok(await pg.locator(".screen-state .pill").innerText() === "Bot is working", `${name}: badge working`);
    await pg.getByRole("button", { name: "Take over", exact: true }).click();
    ok((await pg.locator(".screen-state .pill").innerText()) === "You're in control", `${name}: badge you`);
    await pg.waitForTimeout(400); await pg.screenshot({ path: `${shots}/${tag}-${name}-taken.png` });
    await pg.getByRole("button", { name: "Give back" }).click();
    ok(await pg.getByRole("button", { name: "Take over", exact: true }).count() === 1, `${name}: give back`);
    if (name === "desktop") {
      await pg.getByRole("button", { name: "Wider panel" }).click(); await pg.waitForTimeout(300);
      const w2 = await pg.evaluate(() => document.querySelector(".panel.screen").getBoundingClientRect().width);
      ok(w2 > m.pw + 100, `wide panel ${m.pw.toFixed(0)} -> ${w2.toFixed(0)}`);
      await pg.screenshot({ path: `${shots}/${tag}-${name}-wide.png` });
    }
    ok(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: no horizontal scroll`);
  }
  await pg.close();
}
{ // On a phone the chat's Screen button comes when the screen goes on halfway through a job.
  bot.working = true; bot.active = 1;
  const pg = await (await br.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage(), btn = pg.locator(".chat-tools").getByRole("button", { name: "Screen", exact: true });
  await pg.clock.install(); await pg.goto(url); await pg.locator(".bot-row").first().click(); await pg.waitForSelector(".chat-head"); await pg.clock.runFor(16_000);
  ok(!(await btn.isVisible()), "mobile, at work, screen off: no Screen button");
  lit = true; await pg.clock.runFor(16_000);
  ok(await btn.waitFor({ timeout: 5000 }).then(() => true, () => false), "mobile: it comes when the screen goes on, the job still running");
  await pg.close();
}
await br.close(); srv.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
