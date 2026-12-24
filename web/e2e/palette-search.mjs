// Palette server search: mock API over the built app. Needs `npm run build`; Playwright via env PW. Screenshots to $SHOTS (default ./shots).
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS ?? "shots"; fs.mkdirSync(shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const json = (r, v, s = 200) => r.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(v));
const bot = (id, name, o = {}) => ({ id, name, color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: id === "b1", hidden: false, unread: false, preview: "", working: false, active: 0, pending: [], ...o });
const msg = (id, text) => ({ id, botId: "b2", role: "bot", text, question: null, error: false, fromBot: null, replyTo: null, at: Date.now() - 9e6 });
const E = "\uE000", F = "\uE001";
const answer = { messages: [{ id: 812, botId: "b2", at: Date.now() - 9e6, role: "bot", snippet: `the ${E}deploy${F} failed <script>window.pwned=1</script> on the third step of a long line that goes on` }],
  tasks: [{ id: 5, bot: "b1", status: "done", title: "Ship it", snippet: `${E}deploy${F} to production` }], memories: [{ botId: "b1", line: 14, snippet: `rule: ${E}deploy${F} only on Friday` }] };
let mode = "ok", calls = [], tasksOpened = 0;
const srv = http.createServer((q, r) => {
  const [u, qs] = q.url.split("?"), sp = new URLSearchParams(qs);
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot("b1", "Ada"), bot("b2", "Bob")], paused: {} });
  if (u === "/api/search") {
    calls.push(sp.get("q"));
    if (mode === "fail") return json(r, { error: "x" }, 500);
    if (mode === "none") return json(r, { messages: [], tasks: [], memories: [] });
    if (mode === "slow") return setTimeout(() => json(r, answer), 1500);
    return json(r, answer);
  }
  if (u === "/api/bots/b2/messages" && sp.get("around")) return json(r, Array.from({ length: 30 }, (_, i) => msg(800 + i, `line ${800 + i}`)));
  if (u === "/api/bots/b1/memory") return json(r, { text: "# Memory\nrule: deploy only on Friday" });
  if (/\/api\/tasks\/5$/.test(u)) { tasksOpened++; return json(r, { id: 5, bot: "b1", status: "done", title: "Ship it", text: "x" }); }
  if (u.endsWith("/messages")) return json(r, u.includes("b2") ? [msg(900, "recent")] : []);
  if (u.endsWith("/models")) return json(r, []);
  if (u.endsWith("/away")) return json(r, null);
  if (u === "/api/day") return json(r, { runs: [], cards: [] });
  if (u.startsWith("/api/")) return json(r, /\/(tasks|usage|threads)$/.test(u) ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const [name, vp] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]]) for (const scheme of ["light", "dark"]) {
  const tag = `${name}-${scheme}`;
  const open = async (m = "ok") => {
    mode = m; calls = [];
    const p = await (await br.newContext({ viewport: vp, colorScheme: scheme, hasTouch: name === "phone" })).newPage();
    await p.goto(url); await p.getByRole("button", { name: "Search and commands" }).waitFor();
    await p.keyboard.press("Control+k"); await p.getByRole("combobox", { name: /Search chats, tasks/ }).waitFor();
    return p;
  };
  let p = await open();
  await p.keyboard.type("deploy");
  await p.getByRole("option", { name: /Bob, Message/ }).waitFor({ timeout: 15000 });
  ok(true, `${tag}: results come`);
  ok(calls.length === 1 && calls[0] === "deploy", `${tag}: one request after debounce (${calls.length})`);
  const heads = await p.locator(".cp-head").allTextContents();
  ok(["Messages", "Tasks", "Memories"].every((h) => heads.includes(h)), `${tag}: headings ${heads}`);
  ok(await p.locator(".cp-snip mark").first().textContent() === "deploy", `${tag}: hit marked`);
  ok(await p.locator(".cp-opt script, .cp-snip script").count() === 0 && await p.evaluate(() => !window.pwned), `${tag}: <script> stays text`);
  ok((await p.locator(".cp-snip").first().textContent()).includes("<script>"), `${tag}: markup shown as text`);
  await p.keyboard.press("End"); ok(await p.locator('[aria-selected="true"]').textContent().then((t) => t.includes("See all")), `${tag}: End reaches the last row`);
  await p.keyboard.press("Home");
  for (let i = 0; i < 8; i++) { if ((await p.locator('[aria-selected="true"]').getAttribute("aria-label"))?.includes("Memory")) break; await p.keyboard.press("ArrowDown"); }
  ok((await p.locator('[aria-selected="true"]').getAttribute("aria-label"))?.includes("Memory"), `${tag}: arrows reach the memory group`);
  await p.screenshot({ path: `${shots}/palette-${tag}-results.png` });
  // Enter on the message: chat open, scrolled and highlighted
  while (!(await p.locator('[aria-selected="true"]').getAttribute("aria-label"))?.includes("Message")) await p.keyboard.press("ArrowUp");
  await p.keyboard.press("Enter");
  await p.locator('[data-mid="812"].found').waitFor({ timeout: 15000 }).then(() => ok(true, `${tag}: message highlighted`), () => ok(false, `${tag}: message highlighted`));
  ok(await p.locator('[data-mid="812"]').evaluate((el) => { const b = el.getBoundingClientRect(), s = el.closest("[class*=scroll], .chat, main")?.getBoundingClientRect(); return !s || (b.top >= s.top - 1 && b.bottom <= s.bottom + 1); }), `${tag}: message in view`);
  // task and memory
  await p.keyboard.press("Control+k"); await p.keyboard.type("deploy");
  await p.getByRole("option", { name: /Ship it, Task/ }).click(); for (let i = 0; i < 100 && !tasksOpened; i++) await p.waitForTimeout(50);
  ok(tasksOpened > 0, `${tag}: task opened`);
  await p.keyboard.press("Control+k"); await p.keyboard.type("deploy");
  await p.getByRole("option", { name: /memory, line 14/ }).click();
  await p.getByRole("tab", { name: "Memory", selected: true }).waitFor({ timeout: 15000 }).then(() => ok(true, `${tag}: Details on Memory`), () => ok(false, `${tag}: Details on Memory`));
  await p.context().close();
  // states
  p = await open("slow"); await p.keyboard.type("deploy"); await p.getByText("Searching…").first().waitFor({ timeout: 15000 }); ok(true, `${tag}: loading`); await p.screenshot({ path: `${shots}/palette-${tag}-loading.png` }); await p.context().close();
  p = await open("fail"); await p.keyboard.type("deploy"); await p.getByRole("button", { name: "retry" }).waitFor({ timeout: 15000 }); ok(true, `${tag}: error row`);
  await p.screenshot({ path: `${shots}/palette-${tag}-error.png` }); mode = "ok"; await p.getByRole("button", { name: "retry" }).click(); await p.getByRole("option", { name: /Bob, Message/ }).waitFor({ timeout: 15000 }); ok(true, `${tag}: retry works`); await p.context().close();
  p = await open("none"); await p.keyboard.type("zzzq"); await p.getByText("No matches").first().waitFor({ timeout: 15000 }); ok(true, `${tag}: no results`); await p.screenshot({ path: `${shots}/palette-${tag}-none.png` });
  await p.keyboard.press("Escape"); await p.waitForTimeout(300); ok(await p.locator("dialog.cp").evaluate((d) => !d.open), `${tag}: Esc closes`); await p.context().close();
  p = await open(); await p.keyboard.type("d"); await p.waitForTimeout(500); ok(calls.length === 0, `${tag}: 1 char, no request`); await p.keyboard.press("Control+a"); await p.keyboard.type("#5"); await p.waitForTimeout(500); ok(calls.length === 0, `${tag}: #5, no request`); await p.context().close();
}
await br.close(); srv.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
