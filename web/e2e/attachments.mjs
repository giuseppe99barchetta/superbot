// Attachments in messages: pictures as clickable thumbnails (large in a dialog), other files as chips with size; in the user's, the "Attachment:/File path:" lines are hidden.
// A Bot's files look the same; pictures, Markdown and HTML (no script) open over the chat.
// Needs `npm run build`; DIST/PW via env.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname, out = process.env.OUT, tag = process.env.TAG ?? "dopo";
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = { id: "b1", name: "Ada", color: "#4aa3ff", shape: "circle", harness: "claude", model: "sonnet-5-5", effort: "medium", primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] };
const models = [{ id: "sonnet-5-5", label: "Sonnet 5.5", efforts: ["low", "medium", "high"] }, { id: "opus-5-5", label: "Opus 5.5", efforts: ["low", "medium", "high"] }];
const A = "a".repeat(32), B = "b".repeat(32), C = "c".repeat(32), D = "d".repeat(32);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");
const base = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, botId: "b1", role: i % 2 ? "user" : "bot", text: `Message ${i + 1}`, question: null, error: false, fromBot: null, replyTo: null, at: Date.now() - (12 - i) * 60000 }));
const att = [
  [13, `Attachment: my photo.png\nFile path: /d/bots/b1/attachments/${A}/my_photo.png\n\nguarda questa`],
  [14, `Attachment: relazione finale.pdf\r\nFile path: /d/bots/b1/attachments/${B}/relazione_finale.pdf\r\n\r\nAttachment: dati.csv\r\nFile path: /d/bots/b1/attachments/${C}/dati.csv`],
  [15, "Attachment: syslog.txt\nFile path: /var/log/syslog.txt\nsolo testo dopo"],
].map(([id, text]) => ({ id, botId: "b1", role: "user", text, question: null, error: false, fromBot: null, replyTo: null, at: Date.now() - 1000 * (20 - id) }));
const E = "e".repeat(32), F = "f".repeat(32), G = "1".repeat(32), H = "2".repeat(32), P = "3".repeat(32);
let SHOT; // a picture of real size, for the Bot: the 1x1 one above does not grow when it loads
// Another site: opening a file must not even connect to it, and a click on a link must not ask it for anything.
const seen = { connections: 0, asked: [] }, site = http.createServer((q, r) => { seen.asked.push(q.url); r.end("ELSEWHERE"); }).on("connection", () => seen.connections++);
await new Promise((k) => site.listen(0, "127.0.0.1", k)); const S = `http://127.0.0.1:${site.address().port}`;
const reach = `<link rel=prerender href=${S}/link><LINK rel=prerender href=${S}/upper><link/rel=prerender href=${S}/slash><li<link>nk rel=prerender href=${S}/split><svg><foreignObject><link rel=prerender href=${S}/svg></foreignObject></svg>
<iframe src=${S}/frame></iframe><iframe srcdoc="&lt;link rel=prerender href=${S}/nested>"></iframe><img src=${S}/img><style>@import "${S}/css";</style><meta http-equiv=refresh content="0;url=${S}/refresh"><a href="${S}/click">fuori</a>`;
const docs = { [`${E}/note.md`]: "# Titolo\n\n**forte** <img src=x onerror=\"window.pwned=1\">", [`${F}/pagina.html`]: `<!doctype html><html><head><link rel=stylesheet href=${S}/font.css><style>body{display:flex}</style></head><body><h1>Pagina</h1><p>"A" &amp;amp; B</p><script>parent.pwned=1;document.body.append('ESEGUITO')</script>${reach}</body></html>` };
const fromBot = { id: 16, botId: "b1", role: "bot", text: [`Fatto:`, `File path: /d/bots/b1/attachments/${P}/schermata.png`, `File path: /d/bots/b1/attachments/${E}/note.md`, `File path: /d/bots/b1/attachments/${F}/pagina.html`, `File path: /d/bots/b1/attachments/${G}/dati.zip`, `File path: /d/bots/b1/attachments/${H}/perso.md`].join("\n"), question: null, error: false, fromBot: null, replyTo: null, at: Date.now() };
const thread = [...base, ...att, fromBot];
const sizes = { [B]: ["relazione_finale.pdf", 2048000], [C]: ["dati.csv", 900], [G]: ["dati.zip", 900] };
const json = (r, v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q_, r) => { const q = q_;
  const u = q.url.split("?")[0];
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/api/bots/b1/files") { const q = new URL(q_.url, "http://x").searchParams, p = q.get("path");
    if (p === `${A}/my_photo.png`) return r.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment", "x-content-type-options": "nosniff" }).end(PNG);
    if (p === `${P}/schermata.png`) return void setTimeout(() => r.writeHead(200, { "content-type": "application/octet-stream" }).end(SHOT), 500); // after the chat has gone to the bottom
    if (docs[p]) return r.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment" }).end(docs[p]);
    if (sizes[p]) return json(r, { entries: [{ name: sizes[p][0], folder: false, size: sizes[p][1], modified: 1 }] });
    return r.writeHead(404).end(); }
  if (u === "/api/bots/b1/messages") return json(r, thread);
  if (u.endsWith("/models")) return json(r, models);
  if (u.startsWith("/api/bots/b1/away")) return json(r, null);
  if (u.startsWith("/api/")) return json(r, []);
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch({ channel: "chromium" }); // the whole browser: the headless shell never prerenders or connects ahead
const loaded = (img) => img.evaluate((i) => i.decode().then(() => i.naturalWidth > 0, () => false)); // decode() waits for the file
{ const p = await br.newPage(); await p.setContent("<body style=background:teal>"); SHOT = await p.screenshot(); await p.close(); }
for (const [W, H, mobile] of [[1280, 800, false], [390, 844, true]]) {
  const ctx = await br.newContext({ colorScheme: process.env.SCHEME ?? "light", viewport: { width: W, height: H }, hasTouch: mobile, isMobile: mobile });
  const p = await ctx.newPage(); 
  await p.goto(url); await p.getByText("Ada").first().click(); await p.locator(".msg.you").last().waitFor(); await p.locator("a.chip", { hasText: "900 B" }).waitFor(); await p.waitForTimeout(600);
  await loaded(p.locator('.msg.bot[data-mid="16"] .thumb img'));
  const under = await p.locator(".messages").evaluate((s) => new Promise((done) => requestAnimationFrame(() => done(s.scrollHeight - s.scrollTop - s.clientHeight))));
  ok(under < 2, `${W}: the chat stays at the bottom when a Bot's picture loads (${Math.round(under)}px under)`);
  const t = (await p.locator(".msg.you").allInnerTexts()).join("\n"); // a Bot's text is shown as it wrote it
  ok(!/Attachment:|File path:/.test(t), `${W}: no Attachment:/File path: lines in the chat`);
  ok(/guarda questa/.test(t) && /solo testo dopo/.test(t), `${W}: typed text stays`);
  const img = p.locator(".thumb img").first();
  ok(await loaded(img), `${W}: the picture renders from the files endpoint`);
  const r = await p.locator(".thumb").first().boundingBox(); ok(r.width >= 48 && r.x + r.width <= W, `${W}: thumbnail fits (${Math.round(r.width)}px)`);
  ok(await p.locator('a.chip[href*="relazione_finale.pdf"]').count() === 1 && /relazione finale\.pdf\s*2\.0 MB|relazione finale\.pdf\s*1953 KB/.test((await p.locator("a.chip").first().innerText()).replace(/\s+/g, " ")), `${W}: chip with name and size`);
  ok(/dati\.csv\s+900 B/.test((await p.locator(".chat").innerText()).replace(/\n/g, " ")), `${W}: second chip, size in bytes`);
  ok((await p.locator("a.chip").first().getAttribute("download")) === "relazione finale.pdf", `${W}: chip downloads under its name`);
  ok(await p.locator("span.chip", { hasText: "syslog.txt" }).count() === 1 && await p.locator("a.chip", { hasText: "syslog" }).count() === 0, `${W}: file outside /attachments/ shows a plain chip (no link)`);
  await p.locator(".thumb").first().click(); await p.locator("dialog.att-big[open]").waitFor();
  const big = await loaded(p.locator("dialog.att-big img"));
  ok(big, `${W}: click opens the picture large`);
  await p.keyboard.press("Escape"); await p.locator("dialog.att-big").waitFor({ state: "detached" }).catch(() => {});
  ok(await p.locator("dialog.att-big").count() === 0, `${W}: Escape closes it`);
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${W}: no horizontal scroll`);
  const mine = p.locator('.msg.bot[data-mid="16"]'), dlg = p.locator("dialog.att-big");
  await mine.locator("button.chip").last().scrollIntoViewIfNeeded();
  ok(await loaded(mine.locator(".thumb img")), `${W}: a Bot's picture has its thumbnail`);
  if (process.env.OUT) await p.waitForTimeout(600), await p.screenshot({ path: path.join(process.env.OUT, `bot-${W}x${H}.png`) });
  const shut = async () => { await dlg.getByRole("button", { name: "Close" }).click(); await dlg.waitFor({ state: "detached" }); };
  await mine.locator("button.chip", { hasText: "note.md" }).click(); await dlg.locator(".prose strong").waitFor();
  ok(await dlg.locator(".prose img").count() === 0, `${W}: Markdown opens over the chat, its HTML stays text`);
  if (process.env.OUT) await p.waitForTimeout(600), await p.screenshot({ path: path.join(process.env.OUT, `markdown-${W}x${H}.png`) });
  await shut();
  await mine.locator("button.chip", { hasText: "pagina.html" }).click();
  const frame = dlg.locator("iframe"), doc = dlg.frameLocator("iframe").frameLocator("iframe"), h1 = doc.getByRole("heading", { name: "Pagina" }), quiet = () => !seen.connections && !seen.asked.length; await h1.waitFor();
  ok(await frame.getAttribute("sandbox") === "" && !/ESEGUITO/.test(await doc.locator("body").innerText()), `${W}: HTML opens with no script`);
  ok(await doc.getByText('"A" &amp; B', { exact: true }).isVisible() && await h1.evaluate((e) => e.parentElement === document.body), `${W}: and looks as it is written, a stylesheet link in it or not`);
  await p.waitForTimeout(700); ok(quiet(), `${W}: opening it contacts no other site ${JSON.stringify(seen)}`);
  ok(await p.evaluate(() => !window.pwned), `${W}: nothing from the files ran`);
  if (process.env.OUT) await p.waitForTimeout(600), await p.screenshot({ path: path.join(process.env.OUT, `html-${W}x${H}.png`) });
  await doc.getByText("fuori").click(); await p.waitForTimeout(700); ok(!seen.asked.length, `${W}: a click on its link loads nothing ${seen.asked}`);
  await dlg.getByRole("button", { name: "Close" }).focus(); await p.keyboard.press("Escape"); await dlg.waitFor({ state: "detached" });
  { site.closeAllConnections(); seen.connections = 0; seen.asked = []; // the same file in Workspace
    const w = await ctx.newPage(); await w.goto(url); await w.getByText("Ada").first().click(); await w.locator("button.chip", { hasText: "pagina.html" }).click(); await w.locator("dialog.att-big").getByRole("button", { name: "Workspace" }).click();
    await w.getByRole("button", { name: "Back to files" }).waitFor(); await w.locator("dialog.att-big").waitFor({ state: "detached" });
    await w.frameLocator('iframe[title="Static HTML preview"]').frameLocator("iframe").getByRole("heading", { name: "Pagina" }).waitFor(); await w.waitForTimeout(700); ok(quiet(), `${W}: nor does Workspace ${JSON.stringify(seen)}`);
    if (process.env.OUT) await w.screenshot({ path: path.join(process.env.OUT, `html-workspace-${W}x${H}.png`) });
    await w.close(); seen.connections = 0; seen.asked = []; }
  await mine.locator("button.chip", { hasText: "perso.md" }).click(); await dlg.getByRole("alert").waitFor();
  ok(true, `${W}: a file that is gone says so`); await shut();
  ok(await mine.locator("button.chip", { hasText: "dati.zip" }).count() === 1, `${W}: another file of a Bot stays a button to Workspace`);
  await mine.locator(".thumb").click(); await dlg.getByRole("button", { name: "Workspace" }).click();
  await dlg.waitFor({ state: "detached" });
  await p.getByRole("button", { name: "Back to files" }).waitFor();
  ok(true, `${W}: the viewer leads to Workspace`);
  if (process.env.OUT) await p.screenshot({ path: path.join(process.env.OUT, `allegati-${W}x${H}.png`) });
  await ctx.close();
}
await br.close(); srv.close(); site.close(); process.exit(fails ? 1 : 0);
