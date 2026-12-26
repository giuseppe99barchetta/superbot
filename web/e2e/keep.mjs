// Nothing gets out of reach or lost: a notice stays usable over a dialog, and unsaved text of Memory and of a file
// copy survives every way out. Phone and PC, mock API over the built app. Needs `npm run build`; PW = playwright, DIST and SHOTS optional.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = (id, name) => ({ id, name, color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: id === "b1", hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] });
let memory;
const json = (r, v, c = 200) => r.writeHead(c, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q, r) => {
  const url = new URL(q.url, "http://x"), u = url.pathname; let body = ""; q.on("data", (d) => (body += d)); q.on("end", () => {
    if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
    if (u === "/api/session") return json(r, { password: false, ok: true });
    if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot("b1", "Ada"), bot("b2", "Bea")], paused: {} });
    const mem = u.match(/^\/api\/bots\/(\w+)\/memory$/);
    if (mem && q.method === "PUT") { const b = JSON.parse(body); if (b.before !== memory[mem[1]]) return json(r, { error: "The memory changed. Reload before editing." }, 409); memory[mem[1]] = b.text; return json(r, { ok: true }); }
    if (mem) return json(r, { text: memory[mem[1]] });
    if (u.endsWith("/files")) {
      if (!url.searchParams.get("path")) return json(r, { entries: ["one.txt", "two.txt"].map((name) => ({ name, folder: false, size: 9, modified: 1 })) });
      return r.writeHead(200, { "content-type": "text/plain" }).end("first text of " + url.searchParams.get("path"));
    }
    if (u === "/api/projects") return json(r, { projects: [], threads: {} });
    if (u === "/api/tools") return json(r, { skills: [], mcp: [] });
    if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
    if (u === "/api/settings") return json(r, { settings: [], telegram: { on: false } });
    if (u === "/api/bots/b1/routines") return json(r, [{ id: "r1", bot_id: "b1", name: "Morning", cron: "0 9 * * *", instruction: "Look", enabled: true, last_run_at: null, created_at: 1, condition: "always" }]);
    if (u === "/api/routines/preview") return json(r, { runs: [] });
    if (u.includes("/away")) return json(r, null);
    if (u.startsWith("/api/")) return json(r, /messages|models|usage|routines|prompts|tasks|notes/.test(u) ? [] : {});
    const f = path.join(dist, u === "/" ? "index.html" : u);
    fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
  });
}).listen(0);
let fails = 0; const ok = (c, m, x = "") => { console.log(c ? "ok  " : "FAIL", m, c ? "" : x); if (!c) fails++; };
const br = await chromium.launch(), errors = [];

for (const [W, H, phone] of [[1280, 800, false], [390, 844, true], [320, 568, true]]) {
  memory = { b1: "Ada notes", b2: "Bea notes" };
  const ctx = await br.newContext({ viewport: { width: W, height: H }, hasTouch: phone, isMobile: phone }), p = await ctx.newPage(); p.setDefaultTimeout(4000);
  p.on("pageerror", (e) => errors.push(String(e.stack).split("\n").slice(0, 3).join(";")));
  await p.goto(`http://127.0.0.1:${srv.address().port}/`); await p.locator(".bot-row").first().waitFor();
  const step = async (name, f) => { try { await f(); } catch (e) { if (shots) await p.screenshot({ path: `${shots}/fail-${W}-${name[0]}.png` }); ok(false, `${W} ${name}`, e.message.split("\n").slice(0, 12).join(" / ")); } };
  const press = (name) => p.getByRole("button", { name, exact: true }).first().click();
  const toList = async () => {
    for (let i = 0; phone && i < 3 && (await p.locator(".app").getAttribute("data-view")) !== "list"; i++) {
      if ((await p.locator(".app").getAttribute("data-view")) === "panel") await p.goBack();
      else await p.locator("#main").getByRole("button", { name: /^Back/ }).first().click();
      await p.waitForTimeout(500);
    }
  };
  const workspace = async (tab) => { await toList(); await p.locator(".nav-item[title=Workspace]").click(); await p.locator(".workspace nav button", { hasText: tab }).click(); };
  const tab = (name) => p.locator(".workspace nav button", { hasText: name }).click();
  // Memory's list of Bots; on a phone it is a step: Back to the list first.
  const pick = async (id) => {
    if (phone && await p.locator(".workspace .memory section").count()) { await p.goBack(); await p.waitForTimeout(400); }
    await p.locator(".memory .bots button", { hasText: id === "b1" ? "Ada" : "Bea" }).click();
  };
  const area = p.getByLabel("Bot memory"), save = p.getByRole("button", { name: "Save", exact: true }), source = p.getByLabel("Artifact source");

  await step("memory draft", async () => {
    await workspace("Memory"); await pick("b1"); await area.waitFor();
    await area.fill("Ada, half written");
    const still = async (way) => { await area.waitFor(); ok(await area.inputValue() === "Ada, half written" && await save.isEnabled() && await p.getByRole("button", { name: "Undo changes" }).isEnabled(), `${W} memory text kept after ${way}`, await area.inputValue()); };
    await pick("b2"); await area.waitFor(); ok(await area.inputValue() === "Bea notes", `${W} the other Bot has its own`); await pick("b1"); await still("another Bot");
    await tab("Files"); await tab("Memory"); if (phone) await pick("b1"); await still("another tab");
    await toList(); await p.locator(".bot-row").first().click(); await workspace("Memory"); if (phone) await pick("b1"); await still("another view");
    memory.b1 = "Ada changed it";
    await tab("Files"); await tab("Memory"); if (phone) await pick("b1"); await area.waitFor(); await save.click(); await p.locator(".workspace [role=alert]").waitFor();
    ok(memory.b1 === "Ada changed it" && await area.inputValue() === "Ada, half written", `${W} memory changed meanwhile: save refused, text still there`, memory.b1);
    await press("Undo changes"); ok(await area.inputValue() === "Ada changed it" && await save.isDisabled(), `${W} Undo changes drops the draft`);
    await area.fill("on an old base"); memory.b1 = "changed while open"; await save.click(); await p.locator(".workspace [role=alert]").waitFor(); await p.waitForTimeout(200);
    await press("Undo changes"); ok(await area.inputValue() === "changed while open", `${W} refused with the view open: Undo changes shows the server's memory`, await area.inputValue());
    const undone = p.locator(".toast", { hasText: "Changes undone" }); ok(await undone.count() === 2, `${W} each dropped draft can be brought back`, await undone.count());
    while (await undone.count()) { const n = await undone.count(); await undone.first().getByRole("button", { name: "Close message" }).click(); await p.waitForFunction((n) => document.querySelectorAll(".toast").length < n, n); }
    memory.b1 = "Ada changed it"; await tab("Files"); await tab("Memory"); if (phone) await pick("b1"); await area.waitFor();
    await area.fill("Ada saved"); await save.click(); await p.locator(".toast", { hasText: "Memory saved" }).waitFor();
    await tab("Files"); await tab("Memory"); if (phone) await pick("b1"); await area.waitFor();
    ok(memory.b1 === "Ada saved" && await area.inputValue() === "Ada saved" && await save.isDisabled(), `${W} saved: no draft left`);
  });

  await step("toast over a dialog", async () => {
    await toList(); await p.evaluate(() => (window.region = document.querySelector(".toasts")));
    await press("Settings"); const dlg = p.locator("dialog.dialog[open]"); await dlg.waitFor(); await p.waitForTimeout(400);
    // inert or covered content is never what the pointer finds
    const reach = (l) => l.evaluate((e) => { const r = e.getBoundingClientRect(), at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return e === at || e.contains(at); });
    const saved = p.locator(".toast", { hasText: "Memory saved" }), undo = saved.getByRole("button", { name: "Undo" });
    ok(await reach(undo), `${W} a notice from before: Undo reachable over Settings`);
    await p.locator("#set-go-diagnostics").click(); await p.getByRole("button", { name: "Copy log" }).click();
    const empty = p.locator(".toast", { hasText: "log is empty" }); await empty.waitFor(); await p.waitForTimeout(300);
    const close = empty.getByRole("button", { name: "Close message" });
    ok(await reach(close), `${W} Copy log: the notice and its X are on top`);
    if (!phone) ok(await reach(dlg.locator(".set-x:visible")), `${W} the dialog's own Close stays free`);
    if (shots) await p.screenshot({ path: `${shots}/toast-settings-${W}.png` });
    if (phone) ok(await reach(p.locator("#set-back")) && await reach(dlg.locator(".set-x:visible")), `${W} Settings' Back and Close stay free`);
    const dots = await p.evaluate(() => { const dot = () => getComputedStyle(document.querySelector('.theme-opt[data-v="light"] .theme-prev > i:nth-child(3)'), "::after").backgroundColor, was = document.documentElement.dataset.accent;
      delete document.documentElement.dataset.accent; const plain = dot(); document.documentElement.dataset.accent = "iris"; const iris = dot();
      if (was) document.documentElement.dataset.accent = was; else delete document.documentElement.dataset.accent; return [plain, iris]; });
    ok(dots[0] !== dots[1], `${W} the theme preview's dot follows the accent`, dots.join(" "));
    await empty.locator("span").click(); ok(await dlg.count() === 1, `${W} a click on a notice keeps the dialog`);
    await close.click(); await empty.waitFor({ state: "detached" });
    await undo.click(); await p.locator(".toast", { hasText: "Memory restored" }).waitFor();
    ok(memory.b1 === "Ada changed it" && await dlg.count() === 1, `${W} Undo works inside the dialog`, memory.b1);
    await p.getByRole("button", { name: "Copy log" }).click(); await empty.waitFor();
    await p.keyboard.press("Escape"); await dlg.waitFor({ state: "detached" }); await p.waitForTimeout(300);
    ok(await reach(empty.getByRole("button", { name: "Close message" })) && await p.evaluate(() => window.region === document.querySelector(".toasts") && !window.region.closest("dialog") && !window.region.hasAttribute("popover")), `${W} dialog closed: same region, back home, notice still there`);

    // A dialog over a dialog (confirm over the routine editor), then one that closes on an outside tap.
    const x = empty.getByRole("button", { name: "Close message" });
    await toList(); await p.locator(".bot-row").first().click(); await press("Details"); await p.locator(".routine-edit").first().click();
    const editor = p.locator("dialog.dlg[open]").first(); await editor.waitFor(); await p.waitForTimeout(300);
    ok(await reach(x), `${W} a notice over the routine editor`);
    ok(await reach(editor.getByRole("button", { name: "Close", exact: true })), `${W} the editor's Close stays free`);
    if (W === 320) ok(await editor.evaluate((e) => e.scrollWidth <= e.clientWidth), `${W} the routine editor doesn't overflow sideways`, await editor.evaluate((e) => `${e.scrollWidth} in ${e.clientWidth}`));
    await editor.locator("footer").getByRole("button", { name: "Delete" }).click(); await p.locator("dialog.dlg-confirm[open]").waitFor(); await p.waitForTimeout(300);
    ok(await reach(x), `${W} and over the confirm on top of it`);
    for (const name of ["Cancel", "Delete routine"]) ok(await reach(p.locator("dialog.dlg-confirm[open]").getByRole("button", { name })), `${W} the confirm's ${name} stays free`);
    await p.locator("dialog.dlg-confirm[open]").getByRole("button", { name: "Cancel" }).click(); await p.waitForTimeout(200); ok(await reach(x), `${W} and back over the editor`);
    await p.keyboard.press("Escape"); await editor.waitFor({ state: "detached" });
    await toList(); await p.getByRole("button", { name: /new bot/i }).first().click(); const nb = p.locator("dialog.nb[open]"); await nb.waitFor(); await p.waitForTimeout(400);
    await empty.locator("span").click(); await p.waitForTimeout(200);
    ok(await nb.count() === 1 && await reach(x), `${W} a click on a notice doesn't light-dismiss the dialog`);
    await x.click(); await p.keyboard.press("Escape");
  });

  await step("file copy draft", async () => {
    await workspace("Files");
    // Notices from the steps before stand over the list on a narrow phone.
    for (const x of await p.getByRole("button", { name: "Close message" }).all()) await x.click().catch(() => {});
    const openFile = async (name) => { await p.locator(".workspace .line", { hasText: name }).click(); };
    const still = async (way) => { await source.waitFor(); ok(await source.inputValue() === "my edit" && await p.getByRole("button", { name: "Reset" }).isEnabled(), `${W} file text kept after ${way}`); };
    await openFile("one.txt"); await press("Edit copy"); await source.fill("my edit");
    await press("Back to files"); await openFile("two.txt"); await p.locator(".workspace pre").waitFor();
    ok(await source.count() === 0, `${W} another file has no draft`);
    await press("Back to files"); await openFile("one.txt"); await still("Back to files");
    const where = (v) => p.getByLabel("Location").selectOption(v);
    await where("b2"); await where("workspace"); await openFile("one.txt"); await still("a Bot's attachments and back");
    await tab("Memory"); await tab("Files"); await openFile("one.txt"); await still("another tab");
    await toList(); await p.locator(".bot-row").first().click(); await workspace("Files");
    if (!(await source.count())) await openFile("one.txt"); await still("another view");
    await press("Close editor"); await p.locator("dialog.dlg-confirm[open]").waitFor(); await press("Cancel"); await still("Cancel on Close editor");
    await press("Reset"); ok(await source.inputValue() === "first text of one.txt", `${W} Reset keeps the editor, with the file's text`);
    await source.fill("my edit"); await press("Close editor"); await press("Discard changes"); await p.locator(".workspace pre").waitFor();
    await press("Back to files"); await openFile("one.txt"); await p.locator(".workspace pre").waitFor();
    ok(await source.count() === 0, `${W} discarded: no draft left`);
  });
  await ctx.close();
}
ok(!errors.length, "no page errors", errors.join("|"));
await br.close(); srv.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
