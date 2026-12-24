// Title bar with a mocked window.__TAURI__. Needs `npm run build` first; Playwright and axe-core paths via env.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const AXE = fs.readFileSync(process.env.AXE ?? "/tmp/p3axe/node_modules/axe-core/axe.min.js", "utf8");
const dist = new URL("../dist/", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const srv = http.createServer((q, r) => {
  const f = path.join(dist, q.url === "/" || q.url.startsWith("/api") ? "index.html" : q.url.split("?")[0]);
  if (q.url.startsWith("/api")) { r.writeHead(401).end("{}"); return; }
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const mock = (platform, invokeFails) => `
  window.calls = []; let max = false;
  if (${JSON.stringify(platform)}) Object.defineProperty(navigator, "userAgentData", { get: () => undefined });
  if (${JSON.stringify(platform)}) Object.defineProperty(navigator, "platform", { get: () => ${JSON.stringify(platform)} });
  window.__TAURI__ = {
    core: { invoke: (c) => { calls.push(c); return ${invokeFails} ? Promise.reject("no") : Promise.resolve(); } },
    window: { getCurrentWindow: () => ({
      minimize: async () => calls.push("minimize"), close: async () => calls.push("close"),
      toggleMaximize: async () => { calls.push("toggleMaximize"); max = !max; dispatchEvent(new Event("resize")); },
      setTheme: async (t) => { calls.push("theme:" + t); if (${invokeFails}) throw "no"; },
      isMaximized: async () => max }) } };`;
const b = await chromium.launch();
for (const scheme of ["light", "dark"]) {
  const ctx = await b.newContext({ colorScheme: scheme, reducedMotion: "reduce" });
  const p = await ctx.newPage();
  await p.addInitScript(mock("Win32", false));
  await p.goto(url); await p.waitForSelector("[data-titlebar]"); await p.waitForFunction(() => calls.includes("titlebar_ready"));
  ok(await p.evaluate(() => calls.includes("titlebar_ready")), `${scheme}: shell asked to drop the native bar`);
  ok(await p.locator("[data-titlebar] [data-tauri-drag-region]").count() >= 1, `${scheme}: drag region`);
  ok(await p.locator("[data-titlebar] button[title][aria-label]").count() === 3, `${scheme}: 3 buttons with tooltip and aria-label`);
  ok(Math.round((await p.locator("[data-titlebar]").boundingBox()).height) === 32, `${scheme}: 32px high`);
  await p.getByRole("button", { name: "Minimize" }).click();
  await p.getByRole("button", { name: "Maximize" }).click();
  ok(await p.getByRole("button", { name: "Restore" }).count() === 1, `${scheme}: maximized state flips the label`);
  await p.getByRole("button", { name: "Restore" }).click();
  ok(await p.getByRole("button", { name: "Maximize" }).count() === 1, `${scheme}: restored`);
  await p.getByRole("button", { name: "Close" }).click();
  const calls = await p.evaluate(() => calls);
  ok(["minimize", "toggleMaximize", "close"].every((c) => calls.includes(c)), `${scheme}: calls ${calls}`);
  await p.keyboard.press("Tab"); await p.getByRole("button", { name: "Minimize" }).focus();
  ok(await p.locator(".wc:focus-visible").evaluate((e) => getComputedStyle(e).outlineStyle !== "none"), `${scheme}: visible focus`);
  await p.getByRole("button", { name: "Close" }).hover(); await p.waitForTimeout(200); // less motion still fades colours (120 ms)
  ok(await p.locator(".wc.close").evaluate((e) => getComputedStyle(e).backgroundColor) === "rgb(196, 43, 28)", `${scheme}: close red on hover`);
  await p.screenshot({ path: `titlebar-${scheme}.png`, clip: { x: 0, y: 0, width: 700, height: 120 } });
  await p.addScriptTag({ content: AXE });
  const v = await p.evaluate(() => axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] }).then((r) => r.violations.map((x) => x.id + ":" + x.nodes.map((n) => n.target).join("|"))));
  ok(v.length === 0, `${scheme}: axe ${v.join(" ")}`);
  await ctx.close();
}
for (const [name, init] of [["plain browser", ""], ["macOS", mock("MacIntel", false)], ["invoke fails", mock("Win32", true)]]) {
  const p = await b.newPage(); if (init) await p.addInitScript(init);
  await p.goto(url); await p.waitForTimeout(500);
  ok(await p.locator("[data-titlebar]").count() === 0, `${name}: no bar`);
  await p.close();
}
{ // macOS: the native bar gets the saved theme at start (login page included) and every change; an old app refuses without errors
  for (const fails of [false, true]) {
    const p = await b.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(String(e))); p.on("console", (m) => { if (m.type() === "error" && !/401/.test(m.text())) errs.push(m.text()); });
    await p.addInitScript(mock("MacIntel", fails)); await p.addInitScript(() => localStorage.getItem("color-scheme") ?? localStorage.setItem("color-scheme", "dark"));
    await p.goto(url); await p.waitForFunction(() => calls.includes("theme:dark"));
    for (const v of ["light", null]) await p.evaluate((v) => { v ? localStorage.setItem("color-scheme", v) : localStorage.removeItem("color-scheme"); dispatchEvent(new StorageEvent("storage")); }, v);
    const t = await p.evaluate(() => calls.filter((c) => c.startsWith("theme:")).join());
    ok(t === "theme:dark,theme:light,theme:null" && !errs.length, `macOS, shell ${fails ? "refuses" : "accepts"}: ${t} ${errs}`);
    await p.close();
  }
}
{ // reply never arrives: the native bar may already be gone, so the custom bar must stay
  const p = await b.newPage(); await p.addInitScript(mock("Win32", false).replace("Promise.resolve()", "new Promise(() => {})"));
  await p.goto(url); await p.waitForFunction(() => calls.includes("titlebar_ready")); await p.waitForTimeout(300);
  ok(await p.locator("[data-titlebar]").count() === 1, "reply lost: bar stays");
  await p.close();
}
await b.close(); srv.close(); process.exit(fails ? 1 : 0);
