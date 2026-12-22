// Workspace > Projects: "New project" opens a dialog; create (name only), list, reload, edit, remove. Needs `npm run build`. Playwright path via env PW.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bots = ["Ada", "Bo", "Cy", "Di", "Ed", "Flo", "Gus", "Hal", "Ida", "Jo"].map((name, i) => ({ id: "b" + i, name, color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: !i, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] }));
const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots, paused: {} });
  if (u.endsWith("/messages") || u.endsWith("/models")) return json(r, []);
  if (u === "/api/limits") return json(r, { claude: { five_hour: { used_percent: 1 }, week: { used_percent: 1 }, seen_at: Date.now() } });
  if (u === "/api/health") return json(r, { warnings: [] });
  if (u.includes("/away")) return json(r, null);
  if (u.startsWith("/api/")) return json(r, u.includes("task") ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const [name, vp, touch] of [["desktop", { width: 1280, height: 800 }, false], ["phone", { width: 390, height: 844 }, true]]) {
  const ctx = await br.newContext({ viewport: vp, hasTouch: touch, isMobile: touch, colorScheme: "dark" });
  const p = await ctx.newPage();
    const ws = async () => { await p.getByRole("heading", { name: "Workspace" }).waitFor({ timeout: 1500 }).catch(() => p.getByTitle("Workspace").click()); };
  const open = async () => { await p.goto(url); await p.getByTitle("Workspace").click(); };
  await open();
  const btn = p.getByRole("button", { name: "New project" });
  await btn.click();
  const dlg = p.getByRole("dialog", { name: "New project" });
  ok(await dlg.isVisible().catch(() => false), `${name}: New project opens a dialog`);
  if (touch) { await p.waitForTimeout(500); const b = await dlg.boundingBox(); ok(b && b.x >= 0 && b.x + b.width <= vp.width && b.y >= 0 && b.y + b.height <= vp.height, `${name}: dialog inside the viewport`); }
  if (process.env.OUT) await p.screenshot({ path: `${process.env.OUT}/${name}-dialog.png` });
  await dlg.getByLabel("Project name").fill("Alpha");
  { const b = await dlg.getByRole("button", { name: "Create project" }).boundingBox(); ok(b && b.y + b.height <= (touch ? vp.height / 2 : vp.height), `${name}: Create is on screen, on a phone above the keyboard, with ten Bots`); }
  await dlg.getByRole("button", { name: "Create project" }).click();
  await dlg.waitFor({ state: "hidden" }).catch(() => {}); ok(!(await dlg.isVisible()), `${name}: dialog closes`);
  await p.getByRole("heading", { name: "Alpha", level: 2 }).waitFor();
  ok(await p.getByLabel("Current project").inputValue() === "Alpha", `${name}: project in the list`);
  await p.locator(".columns section").first().getByRole("checkbox", { name: "Bo" }).check();
  ok(await p.locator(".columns section").first().getByRole("checkbox", { name: "Bo" }).isChecked() && !(await p.locator(".columns section").first().getByRole("checkbox", { name: "Ada" }).isChecked()), `${name}: Bot membership`);
  await p.reload(); await ws();
  ok(await p.getByLabel("Current project").inputValue() === "Alpha" && await p.locator(".columns section").first().getByRole("checkbox", { name: "Bo" }).isChecked(), `${name}: persists after reload`);
  await p.locator(".columns section").first().getByRole("checkbox", { name: "Ada" }).check();
  await p.reload(); await ws();
  ok(await p.locator(".columns section").first().getByRole("checkbox", { name: "Ada" }).isChecked(), `${name}: edit persists`);
  await btn.click(); await dlg.getByLabel("Project name").fill("alpha");
  ok(await dlg.getByRole("button", { name: "Create project" }).isDisabled(), `${name}: duplicate name refused`);
  await p.keyboard.press("Escape");
  await p.getByRole("button", { name: "Remove", exact: true }).click();
  ok(await p.getByLabel("Current project").count() === 0, `${name}: removed`);
  await p.reload(); await ws();
  ok(await p.getByLabel("Current project").count() === 0, `${name}: removal persists`);
}
await br.close(); srv.close(); process.exit(fails ? 1 : 0);
