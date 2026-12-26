// Files of a draft show as chips (never as lines) in the four fields, and the Bot is picked inside Workspace's content.
// Mock API over the built app. Needs `npm run build`; DIST/PW/AXE/SHOTS via env.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = (id, name, o = {}) => ({ id, name, color: "#4aa3ff", shape: "waddle", harness: "claude", model: null, effort: null, primary: id === "b1", hidden: false, unread: false, preview: "", working: false, active: 0, pending: [], ...o });
const bots = [bot("b1", "Ada", { working: true, run: 1, status: "working", steers: true }), bot("b2", "Bea"), bot("b3", "Old", { hidden: true })];
const ID = "a".repeat(32), PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");
let sent = [], messages = [], last = "";
const json = (r, v, s = 200) => r.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q, r) => {
  const url = new URL(q.url, "http://x"), u = url.pathname; let body = []; q.on("data", (d) => body.push(d)); q.on("end", () => {
    const m = u.match(/^\/api\/bots\/(\w+)\/(\w+)$/);
    if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
    if (u === "/api/session") return json(r, { password: false, ok: true });
    if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots, paused: {}, voice: true });
    if (u === "/api/transcribe") return json(r, { text: "said aloud" });
    if (m?.[2] === "attachments") { const name = url.searchParams.get("name").replace(/[^A-Za-z0-9._-]/g, "_"); return json(r, { name, path: `/d/bots/${m[1]}/attachments/${ID}/${name}` }); }
    if (m?.[2] === "messages" && q.method === "POST") { const text = JSON.parse(Buffer.concat(body)).text; sent.push(text); return json(r, { id: 100 + sent.length, botId: m[1] }, 202); }
    if (m?.[2] === "messages") return json(r, m[1] === "b1" ? messages : []);
    if (m?.[2] === "memory") return json(r, { text: `${m[1]} notes` });
    if (m?.[2] === "files") { if (url.searchParams.get("path")) return r.writeHead(200, { "content-type": "application/octet-stream" }).end(PNG); return json(r, { entries: [{ name: url.searchParams.get("area") + ".txt", folder: false, size: 9, modified: 1 }] }); }
    if (u === "/api/projects") return json(r, { projects: [], threads: {} });
    if (u.includes("/away")) return json(r, null);
    if (u.startsWith("/api/")) if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
    if (u === "/api/settings") return json(r, { settings: [], telegram: { on: false } });
    if (u === "/api/tools") return json(r, { skills: [], mcp: [] });
    if (u.startsWith("/api/")) return json(r, []);
    const f = path.join(dist, u === "/" ? "index.html" : u);
    fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
  });
}).listen(0);
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : JSON.stringify(x)?.slice(0, 600)); };
const br = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] }), errors = [];
const LONG = "a-very-long-file-name-that-never-seems-to-end-at-all-2026.pdf";
const file = (name) => ({ name, mimeType: name.endsWith("png") ? "image/png" : "application/pdf", buffer: PNG });
const raw = /Attachment:|File path:/;
// Sizes are read once nothing moves: in the sliding chat a 44 px button measures 43.99998.
const still = (p) => p.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))));

for (const [W, H, phone, theme] of [[1440, 900, false, "light"], [1440, 900, false, "dark"], [390, 844, true, "light"], [390, 844, true, "dark"], [320, 568, true, "light"]]) {
  const tag = `${W} ${theme}`, at = Date.now();
  sent = []; messages = [{ id: 1, botId: "b1", role: "bot", text: `Here it is.\n\nFile path: /d/bots/b1/attachments/${ID}/report.pdf`, question: null, error: false, fromBot: null, replyTo: null, thread: 1, at }];
  const ctx = await br.newContext({ viewport: { width: W, height: H }, hasTouch: phone, isMobile: phone, colorScheme: theme }), p = await ctx.newPage(); p.setDefaultTimeout(5000);
  p.on("pageerror", (e) => errors.push(last + " " + String(e.stack).split("\n").slice(0, 3).join(";")));
  await p.goto(`http://127.0.0.1:${srv.address().port}/`);
  const shot = async (n) => { if (shots) { await p.waitForTimeout(250); await p.screenshot({ path: `${shots}/${n}-${W}-${theme}.png` }); } };
  const fits = async (where) => ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag} ${where}: the page doesn't scroll sideways`);
  const axe = async (where) => {
    if (!process.env.AXE) return;
    await p.addScriptTag({ path: process.env.AXE }); await p.waitForTimeout(250);
    const found = await p.evaluate(async () => (await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa"] })).violations.map((v) => `${v.id} ${v.nodes[0].target}`));
    ok(!found.length, `${tag} ${where}: axe 0`, found);
  };
  const step = async (name, f) => { last = `${tag} ${name}`; try { await f(); } catch (e) { await shot(`fail-${name}`); ok(false, `${tag} ${name}`, e.message.split("\n").slice(0, 8).join(" / ")); } };
  const home = async () => { await p.goto(`http://127.0.0.1:${srv.address().port}/`); if (phone) { await p.evaluate(() => history.replaceState(null, "")); await p.reload(); } await p.locator(".bot-row").first().waitFor(); };

  await step("chat", async () => {
    await home(); await p.locator(".bot-row", { hasText: "Ada" }).click();
    const box = p.locator(".dock textarea"), chips = p.locator(".dock .draft-atts li"), send = p.locator(".dock .send");
    await box.waitFor();
    await p.locator(".msg.bot .atts .chip").waitFor();
    ok(!raw.test(await p.locator(".chat").innerText()), `${tag}: a Bot's answer shows the chip, not the line`);
    await p.locator(".dock input[type=file]").setInputFiles(["photo.png", LONG, "c.pdf", "d.pdf", "e.pdf", "f.pdf"].map(file));
    await chips.nth(5).waitFor();
    ok(await box.inputValue() === "" && await send.isEnabled(), `${tag}: only files: the field is empty and Send is on`, await box.inputValue());
    await fits("six files"); await shot("chat-six");
    await still(p); const size = await chips.first().locator("button").boundingBox();
    ok(!phone || (size.width >= 44 && size.height >= 44), `${tag}: ✕ is at least 44px`, size);
    ok((await chips.nth(1).locator(".n").boundingBox()).width <= 201, `${tag}: a long name is cut at 200px`);
    await box.pressSequentially("  two  spaces"); await p.keyboard.press("Shift+Enter"); await p.keyboard.type("second ");
    ok(await box.inputValue() === "  two  spaces\nsecond " && await box.evaluate((e) => e.selectionStart === e.value.length), `${tag}: spaces, lines and the cursor stay`, await box.inputValue());
    await box.evaluate((e) => e.setSelectionRange(2, 2)); await p.keyboard.type("X");
    ok(await box.inputValue() === "  Xtwo  spaces\nsecond " && await box.evaluate((e) => e.selectionStart === 3), `${tag}: typing in the middle doesn't move the cursor`);
    await p.reload(); await box.waitFor(); await chips.nth(5).waitFor();
    ok(await box.inputValue() === "  Xtwo  spaces\nsecond " && !raw.test(await box.inputValue()), `${tag}: the same after a reload`, await box.inputValue());
    await chips.nth(5).locator("button").focus(); await p.keyboard.press("Delete");
    ok(await chips.count() === 5 && await p.evaluate(() => document.activeElement?.tagName) === "TEXTAREA", `${tag}: Delete on the last ✕ removes it and focus goes to the field`);
    ok((await p.locator(".dock [role=status]", { hasText: "removed" }).textContent()) === "f.pdf removed", `${tag}: and says so`);
    await chips.nth(0).locator("button").focus(); await p.keyboard.press("Enter");
    ok(await p.evaluate(() => document.activeElement?.getAttribute("aria-label")) === `Remove ${LONG}`, `${tag}: Enter removes, focus goes to the next ✕`);
    await shot("chat-text"); await axe("chat");
    await send.click(); await p.waitForFunction(() => !document.querySelector(".dock .draft-atts"));
    ok(sent[0]?.startsWith("Xtwo  spaces\nsecond \n\nAttachment: " + LONG) && sent[0].includes(`Attachment: c.pdf\nFile path: /d/bots/b1/attachments/${ID}/c.pdf`), `${tag}: the Bot gets name and path of each file`, sent[0]);
    await p.locator(".dock input[type=file]").setInputFiles([file("x.pdf")]); await chips.first().waitFor();
    await chips.first().locator("button").click();
    ok(await chips.count() === 0 && await send.isDisabled() && await p.evaluate(() => document.activeElement?.tagName) === "TEXTAREA", `${tag}: the last ✕ with no words: Send off, focus in the field`);
    await box.evaluate((e) => { const d = new DataTransfer(); d.items.add(new File(["x"], "pasted.png", { type: "image/png" })); e.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true })); });
    await chips.first().waitFor(); ok(await box.inputValue() === "", `${tag}: pasted: a chip, nothing in the field`);
    await chips.first().locator("button").click();
  });

  // Markdown left open while typing: the files stay chips, also after a reload, and go with the message.
  const chipsAfter = async (box, chips, send, where) => {
    await chips.first().waitFor();
    await box.pressSequentially("see ~~~");
    ok(await chips.count() === 2 && await box.inputValue() === "see ~~~", `${tag} ${where}: three tildes leave the chips`, await box.inputValue());
    await send(); await box.pressSequentially("```js");
    ok(await chips.count() === 2 && !raw.test(await box.inputValue()), `${tag} ${where}: and three backticks`, await box.inputValue());
  };
  await step("fence", async () => {
    await home(); await p.locator(".bot-row", { hasText: "Ada" }).click();
    const box = p.locator(".dock textarea"), chips = p.locator(".dock .draft-atts li");
    await p.locator(".dock input[type=file]").setInputFiles(["a.pdf", "b.pdf"].map(file));
    await chipsAfter(box, chips, async () => { await box.press("Shift+Enter"); }, "chat");
    await shot("fence");
    await p.reload(); await box.waitFor(); await chips.nth(1).waitFor();
    ok(await box.inputValue() === "see ~~~\n```js", `${tag}: the same after a reload`, await box.inputValue());
    sent = []; await p.locator(".dock .send").click(); await p.waitForFunction(() => !document.querySelector(".dock .draft-atts"));
    ok(sent[0]?.startsWith("see ~~~\n```js\n\nAttachment: a.pdf\nFile path: ") && sent[0].includes("Attachment: b.pdf\nFile path: "), `${tag}: sent with both files`, sent[0]);
  });

  // What is said goes after the words, not after a file's path (chat, and a note).
  await step("dictation", async () => {
    await home(); await p.locator(".bot-row", { hasText: "Ada" }).click();
    const say = async (scope) => { await p.waitForTimeout(900); await scope.getByRole("button", { name: "Speak instead of typing" }).click(); await p.getByText("Listening").first().waitFor(); await p.waitForTimeout(700); await p.getByRole("button", { name: "Done" }).click(); };
    const dock = p.locator(".dock");
    await dock.locator("input[type=file]").setInputFiles([file("v.pdf")]); await dock.locator(".draft-atts li").waitFor();
    await dock.locator("textarea").fill("typed"); await say(dock);
    await p.waitForFunction(() => document.querySelector(".dock textarea").value === "typed said aloud");
    ok(await dock.locator(".draft-atts li").count() === 1, `${tag}: dictation in the chat keeps words and chip apart`);
    await dock.locator(".draft-atts button").click(); await dock.locator("textarea").fill("");
    await p.getByRole("button", { name: "Add a note" }).first().click();
    const form = p.locator(".notes form").first();
    await form.locator("input[type=file]").setInputFiles([file("w.pdf")]); await form.locator(".draft-atts li").waitFor();
    await say(form); await p.waitForFunction(() => document.querySelector(".notes form textarea").value === "said aloud");
    ok(await form.locator(".draft-atts li").count() === 1, `${tag}: and in a note`);
    await form.locator(".draft-atts button").click();
  });

  await step("note", async () => {
    await home(); await p.locator(".bot-row", { hasText: "Ada" }).click();
    await p.getByRole("button", { name: "Add a note" }).first().click();
    const form = p.locator(".notes form").first();
    await form.locator("input[type=file]").setInputFiles([file("n.pdf")]); await form.locator(".draft-atts li").waitFor();
    await form.locator("textarea").pressSequentially("look ");
    ok(await form.locator("textarea").inputValue() === "look ", `${tag}: a note shows words and chip apart`, await form.locator("textarea").inputValue());
    await form.locator(".draft-atts button").click(); ok(await form.locator(".draft-atts").count() === 0, `${tag}: and drops it`);
  });

  const workspace = async (name) => { await home(); await p.locator(".nav-item[title=Workspace]").click(); await p.locator(".workspace nav button", { hasText: name }).click(); };

  await step("memory", async () => {
    await workspace("Memory");
    ok(await p.getByLabel("Workspace Bot").count() === 0, `${tag}: no Bot menu under the tabs`);
    const list = p.locator(".memory .bots"), area = p.getByLabel("Bot memory"), row = (n) => list.locator("button", { hasText: n });
    ok(await row("Old").count() === 1 && await list.locator("h2", { hasText: "Hidden" }).count() === 1, `${tag}: hidden Bots are at the bottom`);
    if (phone) ok(await area.count() === 0, `${tag}: a phone shows the list first`);
    else ok(await row("Ada").getAttribute("aria-current") === "true" && await area.inputValue() === "b1 notes", `${tag}: the chat's Bot is open`);
    await shot("memory-list"); await axe("memory list");
    await row("Bea").click(); await area.waitFor(); await p.waitForFunction(() => document.querySelector(".memory textarea")?.value === "b2 notes");
    await area.fill("half written");
    if (phone) { await shot("memory-one"); await p.locator(".workspace .view-head button[aria-label=Back]").click(); await list.waitFor(); ok(await area.count() === 0, `${tag}: Back returns to the list`); }
    ok((await row("Bea").innerText()).includes("Not saved"), `${tag}: the draft is marked in the list`);
    await row("Bea").click(); await area.waitFor(); ok(await area.inputValue() === "half written", `${tag}: and kept`);
    await p.locator(".workspace nav button", { hasText: "Files" }).click(); await p.getByLabel("Location").waitFor();
    await p.locator(".workspace nav button", { hasText: "Memory" }).click(); await list.waitFor();
    if (phone) { await p.goBack(); await p.waitForTimeout(400); ok(await p.locator(".memory").count() === 0 || await area.count() === 0, `${tag}: no pile of history entries`); }
    await fits("memory");
  });

  await step("files", async () => {
    await workspace("Files");
    const where = p.getByLabel("Location");
    ok(await p.locator(".workspace select").count() === 1 && await where.inputValue() === "workspace", `${tag}: one menu, on the shared workspace`);
    ok((await where.locator("option").allTextContents()).join() === "Shared workspace,Ada,Bea,Old" && await where.locator("optgroup[label=Hidden] option").count() === 1, `${tag}: Bots and hidden Bots`);
    await where.selectOption("b2"); await p.locator(".line", { hasText: "attachments.txt" }).waitFor();
    await shot("files"); await axe("files"); await fits("files");
    await home(); await p.locator(".bot-row", { hasText: "Ada" }).click(); await p.locator(".msg.bot .atts .chip").click();
    await where.waitFor(); ok(await where.inputValue() === "b1", `${tag}: a file opened from the chat shows its place`, await where.inputValue());
  });

  await step("split", async () => {
    await workspace("Split view");
    const a = p.getByLabel("First Bot"), b = p.getByLabel("Second Bot"); await a.waitFor();
    await b.selectOption("b2"); await a.selectOption("b2");
    ok(await a.inputValue() === "b2" && await b.inputValue() === "b1", `${tag}: picking the other column's Bot swaps them`);
    const col = p.locator(".columns section").first();
    await col.locator("input[type=file]").setInputFiles([file("s.png")]); await col.locator(".draft-atts li").waitFor();
    ok(await col.locator("textarea").inputValue() === "", `${tag}: split view: a chip, no lines`);
    await col.locator("textarea").evaluate((e) => { const d = new DataTransfer(); d.items.add(new File(["x"], "drop.pdf")); e.dispatchEvent(new DragEvent("drop", { dataTransfer: d, bubbles: true, cancelable: true })); });
    await col.locator(".draft-atts li").nth(1).waitFor(); ok(!raw.test(await p.locator(".columns").innerText()), `${tag}: split view: no raw lines anywhere`);
    await shot("split"); await axe("split"); await fits("split");
    for (const x of await col.locator(".draft-atts button").all().then((l) => l.reverse())) await x.click();
  });

  await step("workflows", async () => {
    await workspace("Workflows"); const pick = p.getByLabel("Schedule for"); await pick.waitFor();
    await pick.selectOption("b2"); ok(await pick.inputValue() === "b2", `${tag}: the Bot is picked in the heading`);
    await shot("workflows"); await axe("workflows"); await fits("workflows");
  });
  await ctx.close();
}
ok(!errors.length, "no page errors", errors);
await br.close(); srv.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
