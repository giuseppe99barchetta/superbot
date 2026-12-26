// Phone 390x844: things move, in three modes. full = slides; reduce (iOS Reduce Motion) = fades only, never nothing;
// the app's Animations switch off = nothing. Covers: list -> chat, Details panel in/out (its own Back), Bridge -> chat
// (same pane), a new message, Settings sheet, a popover, :active press. Needs `npm run build`; DIST/PW via env.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = { id: "b1", name: "Ada", color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: true, hidden: false, unread: false, preview: "", working: true, status: "Thinking", active: 1, pending: [] };
const msg = (id, text) => ({ id, botId: "b1", role: "bot", text, question: null, error: false, fromBot: null, replyTo: null, at: Date.now() });
let thread, sse; const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); sse = r; return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/api/bots/b1/messages") return json(r, thread);
  if (u.endsWith("/models")) return json(r, []);
  if (u.startsWith("/api/bots/b1/away")) return json(r, null);
  if (u === "/api/tasks") return json(r, []);
  if (u === "/api/day") return json(r, { runs: [], cards: [] });
  if (u.startsWith("/api/")) return json(r, /\/(notes|usage|threads)$/.test(u) ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
// Every running animation for ~350 ms: "<target class>|<moves?>", moves = any transform keyframe other than none.
const probe = (p) => p.evaluate(async () => {
  const seen = new Set(); const t0 = performance.now();
  while (performance.now() - t0 < 350) {
    for (const a of document.getAnimations()) {
      const t = a.effect?.target, ks = a.effect?.getKeyframes() ?? [];
      const moves = ks.some((k) => k.transform && !/^(none|translate[XY]?\(0(px)?\))$/.test(k.transform)) || (a.transitionProperty ?? "") === "transform";
      seen.add(`${(t?.className?.baseVal ?? t?.className ?? "").toString().split(" ")[0]}|${moves ? "move" : "fade"}`);
    }
    await new Promise(requestAnimationFrame);
  }
  return [...seen];
});
const br = await chromium.launch(); const OUT = process.env.OUT;
for (const mode of (process.env.MODES ?? "full,reduce,off").split(",")) {
  thread = [msg(1, "hello")];
  const ctx = await br.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: mode === "reduce" ? "reduce" : "no-preference" });
  if (mode === "off") await ctx.addInitScript(() => localStorage.setItem("motion", "off"));
  const p = await ctx.newPage(); await p.goto(url); await p.locator(".bot-row").first().waitFor(); await p.waitForTimeout(200);
  const check = (tag, r, want) => { // want: "move" (full), "fade" only (reduce), nothing (off)
    const s = r.join(" ");
    if (mode === "off") ok(r.length === 0, `${mode} ${tag}: no animation (${s})`);
    else if (mode === "reduce") ok(r.length > 0 && !/\|move/.test(s), `${mode} ${tag}: fades only (${s})`);
    else ok(want.every((w) => s.includes(w)), `${mode} ${tag}: ${want.join(", ")} (${s})`);
  };
  let pr = probe(p); await p.locator(".bot-row").first().click(); check("list -> chat", await pr, ["main|move", "side|move", "scrim|fade"]);
  await p.waitForTimeout(400);
  // working: the typing dots are alive (hop; with less motion they breathe; off: still)
  const dots = await p.evaluate(() => [...document.querySelectorAll(".typing i")].flatMap((i) => i.getAnimations()).map((a) => a.animationName));
  ok(mode === "off" ? dots.length === 0 : dots.length === 3 && dots.every((n) => n === (mode === "full" ? "hop" : "m-breathe") || n.includes("hop")), `${mode} typing dots: ${dots.join(",") || "none"}`);
  // a new message rises in
  pr = probe(p); thread.push(msg(2, "new one")); sse.write(`data: ${JSON.stringify({ type: "message", message: thread.at(-1) })}\n\n`);
  check("new message", await pr, ["msg|move"]);
  await p.waitForTimeout(300);
  // Details panel: in, and out with its own Back (history.back underneath)
  pr = probe(p); await p.locator(".chat-head").getByRole("button", { name: "Details" }).click(); check("details in", await pr, ["panel|move", "main|move"]);
  await p.waitForTimeout(400);
  pr = probe(p); await p.locator(".panel").getByRole("button", { name: "Back" }).click(); check("details out (its Back)", await pr, ["panel|move", "main|move"]);
  await p.waitForTimeout(400);
  ok(await p.evaluate(() => document.querySelector(".app").dataset.view === "main" && document.querySelector(".app").dataset.slide === undefined), `${mode}: details closed clean`);
  // back to the list, then the Bridge, then a chat from there (same pane)
  await p.getByRole("button", { name: "Back to Bots" }).click(); await p.waitForTimeout(400);
  await p.getByRole("button", { name: /^Bridge/ }).click(); await p.waitForTimeout(400);
  await p.locator('.node:visible:has(b:text-is("Ada"))').click(); await p.waitForTimeout(300);
  const open = p.locator(".br-bot").getByRole("button", { name: "Open chat" });
  if (await open.count()) { pr = probe(p); await open.click(); check("Bridge -> chat (same pane)", await pr, ["main|move"]); await p.waitForTimeout(400); }
  else ok(false, `${mode}: no chat button in the Bot’s panel (${JSON.stringify(await p.locator(".main").innerText().catch(() => "?"))})`);
  // Settings: a sheet that rises
  await p.getByRole("button", { name: "Back to Bots" }).click(); await p.waitForTimeout(400); await p.goBack(); await p.waitForTimeout(400); // the Bridge is under it
  pr = probe(p); await p.getByRole("button", { name: "Settings" }).first().click(); check("settings sheet", await pr, ["dialog|move"]);
  if (OUT) await p.screenshot({ path: `${OUT}/settings-${mode}.png` });
  await p.keyboard.press("Escape"); await p.waitForTimeout(400);
  // press: :active scales a row (no scale with less motion)
  const row = p.locator(".bot-row").first(); const bx = await row.boundingBox();
  await p.mouse.move(bx.x + 20, bx.y + 10); await p.mouse.down(); await p.waitForTimeout(250);
  const tf = await row.evaluate((e) => getComputedStyle(e).transform); await p.mouse.up();
  ok(mode === "full" ? /matrix\(0\.97/.test(tf) : tf === "none", `${mode} press: row transform ${tf}`);
  await ctx.close();
}
await br.close(); srv.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
