// Threads in the chat: mock API + SSE over the built app. Needs `npm run build`; Playwright via env PW, axe-core via env AXE (optional). Screenshots to $SHOTS.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS ?? "shots"; fs.mkdirSync(shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const json = (r, v, s = 200) => r.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(v));
const T0 = new Date().setHours(8, 0, 0, 0), at = (min) => T0 + min * 60_000;
let fails = 0; const ok = (c, m, extra = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : extra); };

/** A server of its own for each page, so the runs can go side by side. */
function world({ big = false, one = false } = {}) {
  const bot = (id, name, o = {}) => ({ id, name, color: { b1: "#4aa3ff", b2: "#f59e0b", b3: "#a78bfa" }[id], shape: "bean", harness: "claude", model: null, effort: null, primary: id === "b1", hidden: false, unread: false, preview: "", working: false, active: 0, pending: [], ...o });
  const m = (id, thread, role, text, o = {}) => ({ id, botId: "b1", role, text, question: null, error: false, fromBot: null, replyTo: null, thread, at: at(id), ...o });
  const q = { title: "Which date format should the import accept?", options: ["Both", "Only 2026-12-22"] };
  const ask = { title: "Which release name do we use?", options: ["2.4", "3.0"] };
  let msgs = [
    m(5, 5, "routine", "Morning summary: say what happened overnight"), m(6, 5, "bot", "Nothing broke overnight.", { replyTo: 5 }),
    m(10, 10, "user", "Bulk import: people want to load a whole spreadsheet at once"), m(11, 10, "bot", "On it. Architect writes the spec.", { replyTo: 10 }),
    m(20, 20, "user", "Get release 2.4 out today"), m(21, 20, "bot", "", { replyTo: 20, question: ask }),
    m(30, 10, "reply", "The spec is done.", { fromBot: "b3", replyTo: 900 }), m(31, 10, "bot", "Developer starts now.", { replyTo: 30 }), m(32, 10, "bot", "One more check first.", { replyTo: 30 }),
    m(33, 10, "reply", "First version ready.", { fromBot: "b2", replyTo: 901 }), m(34, 10, "reply", "The build failed: missing dependency", { fromBot: "b2", replyTo: 902, error: true }), m(35, 10, "bot", "Developer fixes the build.", { replyTo: 34 }),
    m(40, 40, "user", "Is the disk filling up again?"), m(41, 40, "bot", "Looking.", { replyTo: 40 }), m(42, 40, "bot", "**No, 61% used.** It grows about 2% a month.", { replyTo: 40 }),
    m(50, 50, "user", "Pricing options for spring"), m(51, 50, "bot", "Three options are in the file.", { replyTo: 50 }),
    m(60, 60, "user", "Compare three backup tools"), m(61, 60, "bot", "Take the second one.", { replyTo: 60 }),
    m(70, 70, "user", "The router drops the connection every evening. Why?"),
    m(80, 80, "user", "CSV export, for people who want their data in a spreadsheet"),
  ];
  if (one) msgs = msgs.filter((x) => x.thread === 40);
  if (big) for (let i = 100; i < 300; i++) msgs.push(m(i, 100 + Math.floor((i % 40) / 4), i % 4 ? (i % 4 === 3 ? "bot" : "reply") : "user", `Row ${i} with **some** text and \`code\`.`, { replyTo: i % 4 ? i - 1 : null, fromBot: "b2", at: at(100 + (i - 100) / 4) }));
  const old = m(9, 10, "bot", "The very first note, before what the chat loaded.", { at: at(9) }); // only in ?thread=10
  const w = { sse: null, posts: [], moves: [], bots: [bot("b1", "SuperBot", one ? {} : { working: true, active: 1, status: "Thinking", thread: 70, pending: [{ id: 21, thread: 20, ...ask }], attention: "wait" }), bot("b2", "Developer", one ? {} : { pending: [{ id: 95, thread: 10, ...q }], attention: "wait" }), bot("b3", "Reviewer")] };
  const T = (id, title, state, o = {}) => ({ id, botId: "b1", title, at: at(id), lastAt: at(id), state, tasks: 0, openTasks: 0, cards: 0, bots: ["b1"], costUsd: null, ...o });
  w.threads = one ? [T(40, "Is the disk filling up again?", "closed")] : [T(80, "CSV export, for people who want their data in a spreadsheet", "running"), T(70, "The router drops the connection every evening. Why?", "running"),
    T(60, "Compare three backup tools", "closed"), T(50, "Pricing options for spring", "closed"), T(40, "Is the disk filling up again?", "closed"),
    T(10, "Bulk import: people want to load a whole spreadsheet at once", "waits", { tasks: 3, openTasks: 1, cards: 1, bots: ["b1", "b2", "b3"], costUsd: 1.25 }), T(20, "Get release 2.4 out today", "waits", { cards: 1 })];
  w.send = (e) => w.sse?.write(`data: ${JSON.stringify(e)}\n\n`);
  w.message = (...a) => { const x = m(...a); msgs.push(x); w.send({ type: "message", message: x }); return x; };
  w.next = 400;
  w.srv = http.createServer((r0, r) => {
    const url = new URL(r0.url, "http://x"), u = url.pathname;
    if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); w.sse = r; return; }
    if (u === "/api/session") return json(r, { password: false, ok: true });
    if (u === "/api/state") return json(r, { me: { name: "Ann" }, harnesses: ["claude"], defaultHarness: "claude", bots: w.bots, paused: {} });
    if (u === "/api/threads") return json(r, url.searchParams.get("bot") === "b1" ? w.threads : []);
    if (/^\/api\/messages\/\d+\/thread$/.test(u)) {
      let b = ""; r0.on("data", (d) => (b += d)).on("end", () => {
        b = JSON.parse(b); const id = Number(u.split("/")[3]), x = msgs.find((y) => y.id === id), from = x.thread, to = b.thread ?? id; w.moves.push({ id, ...b });
        if (w.refuse) return json(r, { error: "No such thread in this chat" }, 400);
        const moved = Object.fromEntries(msgs.filter((y) => y.thread === from && (b.all || y.id === id || y.replyTo === id)).map((y) => [y.id, (y.thread = to)]));
        if (from === id) w.threads = w.threads.filter((y) => y.id !== id); else if (to === id) w.threads = [T(id, x.text, "closed"), ...w.threads];
        json(r, { thread: to, closed: w.closes ?? 0, ...(b.all ? {} : { undo: { thread: from === id ? null : from } }) }); w.send({ type: "threads", moved });
      }); return;
    }
    if (u.endsWith("/messages") && r0.method === "POST") {
      let b = ""; r0.on("data", (d) => (b += d)).on("end", () => {
        b = JSON.parse(b); w.posts.push(b);
        if (b.answer?.dismiss) {
          const id = u.split("/")[3], card = w.bots.find((x) => x.id === id); card.pending = [];
          const x = { ...(msgs.find((y) => y.id === b.answer.messageId) ?? m(95, 10, "bot", "", { botId: id })), question: { ...q, options: ["Dismissed"], picked: 0, expired: true } };
          json(r, x, 202); w.send({ type: "message", message: x, bot: card }); return;
        }
        if (w.down) return r.writeHead(502).end(); // a proxy: it may have arrived
        const id = ++w.next, x = m(id, b.thread ?? id, "user", b.text, { at: Date.now() }), of = w.bots[0]; msgs.push(x); json(r, x, 202);
        of.pending = of.pending.filter((c) => c.thread !== x.thread); w.send({ type: "message", message: x, bot: of }); // written in its thread: closed, as botd does
      }); return;
    }
    if (u === "/api/bots/b1/messages") { const t = Number(url.searchParams.get("thread")); return json(r, t ? (t === 10 ? [old] : []).concat(msgs.filter((x) => x.thread === t)) : msgs); }
    if (u.endsWith("/messages") || u.endsWith("/models") || u === "/api/tasks" || u.endsWith("/prompts")) return json(r, []);
    if (u.endsWith("/away")) return json(r, null);
    if (u === "/api/health") return json(r, { error: "x" }, 500);
    if (u.startsWith("/api/")) return json(r, u.endsWith("/notes") ? [] : {});
    const f = path.join(dist, u === "/" ? "index.html" : u);
    fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
  }).listen(0);
  w.url = `http://127.0.0.1:${w.srv.address().port}/`;
  return w;
}

const br = await chromium.launch();
const PHONE = { width: 390, height: 844 };
async function open(w, vp, scheme, o = {}) {
  const phone = vp.width < 720, ctx = await br.newContext({ viewport: vp, colorScheme: scheme, hasTouch: phone, isMobile: phone, ...o });
  const p = await ctx.newPage(); p.setDefaultTimeout(15000); p.errors = []; p.on("pageerror", (e) => p.errors.push(String(e.stack).slice(0, 600)));
  await p.goto(w.url);
  if (phone) await p.locator(".bot-row").first().click();
  await p.locator(".messages .msg.you").first().waitFor(); await p.waitForTimeout(500);
  return p;
}
const strip = (p) => p.locator(".ths"), chip = (p, t) => p.locator(".ths-row .th-chip", { hasText: t });
const top = (p) => p.locator(".messages").evaluate((e) => Math.round(e.scrollTop));
const box = (p) => p.locator(".composer textarea");
const noScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector(".messages").scrollWidth <= document.querySelector(".messages").clientWidth);

async function look(vp, scheme) {
  const tag = `${vp.width}-${scheme}`, phone = vp.width < 720, w = world(), p = await open(w, vp, scheme);
  const shot = (n) => p.screenshot({ path: path.join(shots, `threads-${n}-${tag}.png`) });
  const chips = await p.locator(".ths-row .th-chip .th-t").allTextContents();
  ok(chips.length === 6 && chips[0].startsWith("Bulk") && chips[1].startsWith("Get release") && chips[2].startsWith("CSV") && chips[4].startsWith("Compare"), `${tag}: strip = needs you, open, last two closed`, chips);
  ok(/Needs you/.test(await chip(p, "Bulk").textContent()) && /Working/.test(await chip(p, "router").textContent()) && /Up next/.test(await chip(p, "CSV").textContent()), `${tag}: Needs you / Working / Up next in words`);
  ok((await p.locator(".sg[aria-label^='Thread: Bulk']").count()) === 2 && (await p.locator(".th-label", { hasText: "Bulk" }).count()) === 2, `${tag}: the thread starts once and resumes once, each with its title`);
  const steps = p.locator(".th-steps:not(.routine)");
  ok((await steps.count()) === 2 && !(await steps.first().evaluate((e) => e.open)), `${tag}: the steps and the result alone, closed`, await steps.count());
  const alone = (await steps.nth(1).locator("summary").innerText()).replace(/\s+/g, " ");
  ok(/^Reply from Developer \d\d:\d\d/.test(alone.trim()) && !(await p.getByText("First version ready.").isVisible()), `${tag}: a result alone says who and when`, alone);
  ok(await p.locator(".msg.peer.is-error .msg-flag", { hasText: "Failed" }).isVisible(), `${tag}: a failed job says Failed`);
  ok(/2 steps/.test(await steps.first().textContent()) && /Reviewer, SuperBot/.test(await steps.first().locator("summary").textContent()), `${tag}: it says how many and who`, await steps.first().locator("summary").textContent());
  ok(await p.getByText("The build failed: missing dependency").isVisible() && await p.locator("#main .ask-q", { hasText: "Which release name" }).isVisible(), `${tag}: errors and cards are never folded`);
  ok(await p.getByText("Looking.").isVisible(), `${tag}: a single step stays written in full`);
  ok(!(await p.getByText("Nothing broke overnight.").isVisible()) && await p.locator(".th-steps.routine summary", { hasText: "Morning summary" }).count() === 1, `${tag}: a routine is one row`);
  ok(await noScroll(p), `${tag}: no sideways scroll`);
  ok(await p.locator(".sg", { hasText: "The router" }).last().locator(".msg.live").count() === 1 || await p.locator(".sg[aria-label^='Thread: The router'] .msg.live").count() === 1, `${tag}: the live answer sits in its thread`);
  await shot("all");
  await p.locator(".messages").evaluate((e) => (e.scrollTop = 150)); await p.waitForTimeout(100); await shot("top");
  if (phone) {
    const small = await p.locator(".th-chip, .to, .th-label, .th-move, .th-steps summary, .to-row .btn-icon").evaluateAll((es) => es.filter((e) => e.offsetHeight && e.offsetHeight < 44).map((e) => e.className));
    ok(!small.length, `${tag}: new controls are 44px`, small);
    const [msg, wide] = await p.evaluate(() => [document.querySelector(".sg .msg.bot").getBoundingClientRect(), document.querySelector(".messages").clientWidth].map((x) => x.width ?? x));
    ok(msg === wide - 32, `${tag}: messages lose no width to the line`, [msg, wide]);
  }
  // One thread alone, from its label; back to the very same point.
  await box(p).fill("unsent words"); const was = await top(p);
  await p.locator(".th-label", { hasText: "Bulk" }).last().click(); await p.locator(".th-head").waitFor(); await p.waitForTimeout(250);
  ok(/Needs you · started .* · 3 jobs · \$1\.25/.test(await p.locator(".th-head").textContent()), `${tag}: title, state, start, jobs, cost`, await p.locator(".th-head").textContent());
  ok(await p.getByText("The very first note").count() === 1 && !(await p.getByText("61% used").count()), `${tag}: the whole thread and nothing else`);
  ok(await p.locator(".ask", { hasText: "Which date format" }).getByText("Developer").count() > 0, `${tag}: another Bot's card is here with its name`);
  ok(await p.evaluate(() => document.activeElement?.tagName) === "H2" && await box(p).inputValue() === "unsent words" && await box(p).getAttribute("placeholder") === "Reply in this thread…", `${tag}: focus on the title, text kept, it goes to this thread`);
  ok(await p.locator(".elsewhere").textContent().then((t) => /SuperBot is writing in The router/.test(t)), `${tag}: says the Bot writes elsewhere`);
  ok(await noScroll(p), `${tag}: no sideways scroll in a thread`); await shot("one");
  w.message(350, 60, "bot", "News in another thread", { replyTo: 60 }); await p.getByText("1 new").first().waitFor();
  ok((await strip(p).locator(".th-chip").first().textContent()).includes("1 new"), `${tag}: news of other threads counted on All`);
  if (phone) await p.goBack(); else { await box(p).focus(); await p.keyboard.press("Escape"); }
  await p.locator(".th-head").waitFor({ state: "detached" }); await p.waitForTimeout(250);
  ok(Math.abs((await top(p)) - was) <= 1, `${tag}: ${phone ? "Back" : "Esc"} returns to the same point`, [was, await top(p)]);
  ok(await box(p).inputValue() === "unsent words" && await p.locator(".to:not(.pp) .th-t").first().textContent().then((t) => t.startsWith("Bulk")), `${tag}: the draft keeps its text and its thread`);
  if (!phone) { await p.keyboard.press("Escape"); ok(await p.locator(".to:not(.pp) .th-t").first().textContent() === "New thread" && await box(p).inputValue() === "unsent words", `${tag}: a second Esc only drops the destination`); }
  else { await p.getByRole("button", { name: "Start a new thread instead" }).click(); ok(await p.locator(".to:not(.pp) .th-t").first().textContent() === "New thread", `${tag}: X goes back to a new thread`); }
  // Where it goes, chosen from the menu; then a new one again.
  await p.locator(".to[popovertarget=th-menu-to]").click(); await p.locator("#th-menu-to li").first().waitFor(); await p.waitForTimeout(150); await shot("menu");
  const r = await p.locator("#th-menu-to").boundingBox(); ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= vp.width, `${tag}: the menu is inside the window`, r);
  await p.locator("#th-menu-to li button", { hasText: "Pricing" }).click();
  if (phone) await p.locator(".send").click(); else { ok(await p.evaluate(() => document.activeElement?.tagName) === "TEXTAREA", `${tag}: focus back in the field`); await p.keyboard.press("Enter"); }
  await p.waitForTimeout(250);
  ok(w.posts.at(-1).thread === 50 && w.posts.at(-1).text === "unsent words", `${tag}: sent to the chosen thread`, w.posts.at(-1));
  ok(await p.locator(".to:not(.pp) .th-t").first().textContent() === "New thread" && await p.getByText("unsent words").isVisible(), `${tag}: then a new thread again`);
  await box(p).fill("brand new"); await p.locator(".send").click(); await p.waitForTimeout(200);
  ok(!("thread" in w.posts.at(-1)), `${tag}: without a choice it opens a new one`);
  // It may have arrived: other threads in between, Enter never sends it again; Send again does, to the first thread, with its id.
  await chip(p, "Pricing").click(); await p.locator(".th-head").waitFor(); await box(p).fill("only once"); w.down = true; const n = w.posts.length;
  await p.locator(".send").click(); await p.locator(".send-error").waitFor(); const first = w.posts.at(-1);
  await p.getByRole("button", { name: "Show all" }).click(); await p.locator(".th-head").waitFor({ state: "detached" }); await chip(p, "Compare").click(); await p.locator(".th-head").waitFor();
  await box(p).focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(150);
  ok(w.posts.length === n + 1 && await p.locator(".send").isDisabled() && await box(p).inputValue() === "only once", `${tag}: an unsure message isn't sent twice from another thread`, w.posts.slice(n));
  ok(/Pricing/.test(await p.locator(".send-error").textContent()), `${tag}: the error says where Send again goes`); await shot("unsure");
  await chip(p, "Pricing").click(); await box(p).focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(150); ok(w.posts.length === n + 1, `${tag}: nor back in its own`);
  await chip(p, "Compare").click(); w.down = false; await p.getByRole("button", { name: "Send again" }).click(); await p.locator(".send-error").waitFor({ state: "detached" });
  ok(w.posts.length === n + 2 && w.posts.at(-1).thread === 50 && w.posts.at(-1).clientId === first.clientId, `${tag}: Send again: same thread, same id`, w.posts.slice(n));
  await p.getByRole("button", { name: "Show all" }).click(); await p.locator(".th-head").waitFor({ state: "detached" });
  // The open question, one tap; and dismissing it.
  await p.locator(".to.answer").click(); ok(await p.locator(".to:not(.pp) .th-t").first().textContent() === "Get release 2.4 out today", `${tag}: Answer: … chooses the question's thread`);
  await p.locator(".ask", { hasText: "Which release name" }).getByRole("button", { name: "Dismiss" }).click(); await p.getByText("Dismissed", { exact: true }).waitFor(); await p.waitForTimeout(400);
  const over = p.locator("#main .ask[data-state=expired]"), size = await over.boundingBox();
  ok(size.height <= 44, `${tag}: a card that is over is one line`, size); ok(await over.evaluate((e) => e === document.activeElement), `${tag}: the focus stays on the card`);
  ok(w.posts.at(-1).answer.dismiss === true && w.posts.at(-1).answer.messageId === 21 && !(await p.locator(".to.answer").count()), `${tag}: Dismiss closes the card`);
  // Closed thread, from the strip: read from its start; its chip again shows everything.
  await chip(p, "Compare").click(); await p.waitForTimeout(200); ok(await top(p) === 0 && await chip(p, "Compare").getAttribute("aria-pressed") === "true", `${tag}: a closed thread opens at its start`);
  await chip(p, "Compare").click(); await p.waitForTimeout(200); ok(!(await p.locator(".th-head").count()), `${tag}: a second tap shows everything`);
  await p.getByRole("button", { name: "All threads" }).click(); await p.locator("#th-menu-only button", { hasText: "Routines" }).click(); await p.waitForTimeout(200);
  ok(await p.getByText("Nothing broke overnight.").isVisible(), `${tag}: Routines together, open`);
  if (process.env.AXE) { await p.addScriptTag({ path: process.env.AXE }); const v = await p.evaluate(async () => (await axe.run(document.querySelector("#main"), { rules: { "aria-allowed-role": { enabled: false } } })).violations.map((x) => `${x.id}: ${x.nodes[0].html.slice(0, 120)}`)); ok(!v.length, `${tag}: axe`, v); }
  await p.getByRole("button", { name: "Show all" }).click();
  if (process.env.AXE) { await p.waitForTimeout(300); const v = await p.evaluate(async () => (await axe.run(document.querySelector("#main"), { rules: { "aria-allowed-role": { enabled: false } } })).violations.map((x) => `${x.id}: ${x.nodes[0].html.slice(0, 160)}`)); ok(!v.length, `${tag}: axe, everything shown`, v); }
  ok(await p.evaluate(() => document.body.scrollHeight <= innerHeight && !document.body.scrollTop), `${tag}: the page itself never scrolls`, await p.evaluate(() => [document.body.scrollHeight, innerHeight]));
  ok(!p.errors.length, `${tag}: no page errors`, p.errors); await p.context().close(); w.srv.close();
}

/** Writing in a question's thread closes its card, at once and after a reload. */
async function closed() {
  const w = world(), p = await open(w, { width: 1280, height: 800 }, "dark");
  const card = p.locator("#main .ask", { hasText: "Which release name" });
  ok(await card.locator(".opt").count() > 0, "question: open");
  await p.locator(".to.answer").click(); await box(p).fill("neither of them"); await p.keyboard.press("Enter");
  await card.getByText("Closed: you wrote in the chat instead").waitFor(); ok(!(await card.locator("button").count()), "question: closed by writing, nothing left to press");
  await p.reload(); await card.getByText("Closed: you wrote in the chat instead").waitFor(); ok(!(await card.locator("button").count()), "question: closed after a reload too");
  ok(!p.errors.length, "question: no page errors", p.errors); await p.context().close(); w.srv.close();
}

async function keyboard() {
  const w = world(), p = await open(w, { width: 1280, height: 800 }, "dark", { reducedMotion: "reduce" });
  await chip(p, "Bulk").focus(); await p.keyboard.press("Enter"); await p.locator(".th-head").waitFor();
  ok(await p.evaluate(() => document.activeElement?.dataset.k) === "t-10", "keyboard: from the strip the focus stays on the chip");
  ok(await p.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== "none"), "keyboard: visible focus");
  // New activity elsewhere: nothing changes place while the strip has the focus.
  const before = await p.locator(".ths-row .th-t").allTextContents();
  w.threads = [w.threads.find((t) => t.id === 60), ...w.threads.filter((t) => t.id !== 60)].map((t) => t.id === 60 ? { ...t, state: "waits" } : t); w.message(351, 60, "bot", "again", { replyTo: 60 }); await p.waitForTimeout(300);
  ok(JSON.stringify(await p.locator(".ths-row .th-t").allTextContents()) === JSON.stringify(before) && /Needs you/.test(await chip(p, "Compare").textContent()), "keyboard: the strip keeps its order, not its states");
  await p.keyboard.press("Escape"); await p.locator(".th-head").waitFor({ state: "detached" }); await p.waitForTimeout(100);
  ok(await p.evaluate(() => document.activeElement?.dataset.k) === "t-10", "keyboard: Esc gives the focus back");
  await box(p).focus(); await p.waitForTimeout(100);
  ok((await p.locator(".ths-row .th-t").first().textContent()).startsWith("Compare"), "strip: the order follows once the focus is elsewhere");
  // Menu with the arrows, Esc closes only the menu.
  await p.getByRole("button", { name: "All threads" }).focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(100); await p.keyboard.press("ArrowDown"); await p.keyboard.press("ArrowDown");
  ok(await p.evaluate(() => !!document.activeElement?.closest("#th-menu-only")), "keyboard: arrows move in the menu");
  await p.keyboard.press("Enter"); await p.locator(".th-head").waitFor();
  await p.getByRole("button", { name: "All threads" }).focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(100); await p.keyboard.press("Escape"); await p.waitForTimeout(100);
  ok(await p.locator(".th-head").count() === 1 && await p.evaluate(() => document.activeElement?.getAttribute("aria-label")) === "All threads", "keyboard: Esc closes the menu first, focus on its button");
  await p.keyboard.press("Escape"); await p.waitForTimeout(100); ok(!(await p.locator(".th-head").count()), "keyboard: the next Esc leaves the thread");
  // Reply and Quote; only this thread from a message.
  const msg = p.locator(".msg", { hasText: "61% used" }); await msg.hover(); await msg.getByRole("button", { name: "Reply in this thread" }).click(); await p.waitForTimeout(50);
  ok((await p.locator(".to:not(.pp) .th-t").first().textContent()).startsWith("Is the disk") && await p.evaluate(() => document.activeElement?.tagName) === "TEXTAREA", "Reply aims at the message's thread");
  await p.reload(); await p.locator(".msg.you").first().waitFor(); await p.waitForTimeout(300);
  ok((await p.locator(".to:not(.pp) .th-t").first().textContent()).startsWith("Is the disk"), "the destination survives a reload");
  const m2 = p.locator(".msg", { hasText: "Three options" }); await m2.hover(); await m2.getByRole("button", { name: "Quote" }).click(); await p.waitForTimeout(50);
  ok((await box(p).inputValue()).startsWith("> Three options") && (await p.locator(".to:not(.pp) .th-t").first().textContent()).startsWith("Pricing"), "Quote aims at the quoted thread");
  await m2.hover(); await m2.getByRole("button", { name: "More actions" }).click(); await m2.getByRole("menuitem", { name: "Show only this thread" }).click(); ok((await p.locator(".th-head h2").textContent()).startsWith("Pricing"), "a message shows its thread alone");
  await p.getByRole("button", { name: "Show all" }).click();
  // What arrives while you look stays open; it folds when the chat opens again.
  w.message(360, 70, "bot", "An intermediate word", { replyTo: 70 }); w.message(361, 70, "bot", "Another intermediate word", { replyTo: 70 }); w.message(362, 70, "bot", "The last word", { replyTo: 70 }); await p.waitForTimeout(300);
  ok(await p.getByText("An intermediate word").isVisible(), "what arrives while you look is not folded");
  await p.locator(".bot-row", { hasText: "Developer" }).click(); await p.waitForTimeout(200); await p.locator(".bot-row", { hasText: "SuperBot" }).first().click(); await p.waitForTimeout(400);
  ok(!(await p.getByText("An intermediate word").isVisible()) && await p.getByText("The last word").isVisible(), "folded when the chat opens again, the last word stays");
  ok(!p.errors.length, "keyboard: no page errors", p.errors); await p.context().close(); w.srv.close();
}

/** Move: a turn to another thread and back, one of its own, and a whole thread into another. */
async function moving(vp, scheme) {
  const tag = `move ${vp.width}`, w = world(), p = await open(w, vp, scheme), menu = p.locator("#th-menu-move");
  const row = (id) => p.locator(`.th-in:has([data-k="m-${id}"])`), shot = (n) => p.screenshot({ path: path.join(shots, `threads-move-${n}-${vp.width}.png`) });
  ok(/^In: Pricing options for spring\s*·\s*Move$/.test((await row(50).innerText()).replace(/\s+/g, " ").trim()), `${tag}: over the message, its thread and Move`, await row(50).innerText());
  await row(50).getByRole("button", { name: "Move to another thread" }).click(); await menu.locator("li").first().waitFor(); await p.waitForTimeout(150); await shot("menu");
  const r = await menu.boundingBox(), names = await menu.locator("li .th-t").allTextContents();
  ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= vp.width && r.y + r.height <= vp.height, `${tag}: the menu is inside the window`, r);
  ok(!names.includes("New thread") && !names.some((n) => n.startsWith("Pricing")) && names.some((n) => n.startsWith("Is the disk")), `${tag}: not where it is already`, names);
  w.closes = 1; await menu.locator("button", { hasText: "Is the disk" }).click(); await p.locator(".toast", { hasText: "A question there closed" }).waitFor(); await p.waitForTimeout(400); w.closes = 0;
  ok(JSON.stringify(w.moves.at(-1)) === '{"id":50,"thread":40,"all":false}' && /In: Is the disk/.test(await row(50).innerText()) && !(await chip(p, "Pricing").count()), `${tag}: it is there, with its answer`, await row(50).innerText()); await shot("done");
  await p.getByRole("button", { name: "Undo" }).click(); await p.waitForTimeout(400);
  ok(w.moves.at(-1).thread === null && /In: Pricing/.test(await row(50).innerText()), `${tag}: Undo takes it back`, w.moves.at(-1));
  // Refused: it says so, and nothing moves.
  w.refuse = true; await row(60).getByRole("button", { name: "Move" }).click(); await menu.locator("button", { hasText: "Pricing" }).click(); await p.locator(".toast", { hasText: "Couldn't move it" }).waitFor(); w.refuse = false;
  ok(/In: Compare/.test(await row(60).innerText()), `${tag}: a refused move changes nothing`);
  for (const x of await p.locator('.toast').getByRole('button', { name: 'Close message' }).all()) await x.click().catch(() => {}); await p.waitForTimeout(250); // they cover the strip
  // A whole thread, from its own view, with the draft that was going there: both follow.
  await chip(p, "Compare").click(); await p.locator(".th-head").waitFor(); await box(p).fill("a draft for it"); await shot("head");
  if (process.env.AXE) { await p.addScriptTag({ path: process.env.AXE }); const v = await p.evaluate(async () => (await axe.run(document.querySelector("#main"), { rules: { "aria-allowed-role": { enabled: false } } })).violations.map((x) => `${x.id}: ${x.nodes[0].html.slice(0, 160)}`)); ok(!v.length, `${tag}: axe`, v); }
  const merge = p.getByRole("button", { name: "Merge into…" }); await merge.focus(); await p.keyboard.press("Enter"); await menu.locator("li").first().waitFor(); await p.waitForTimeout(100);
  ok(await p.evaluate(() => !!document.activeElement?.closest("#th-menu-move")), `${tag}: the keyboard goes into the menu`);
  await p.keyboard.press("Escape"); await p.waitForTimeout(100); ok(await merge.evaluate((e) => e === document.activeElement), `${tag}: Esc closes it, the focus is back`);
  await merge.click(); await menu.locator("button", { hasText: "Pricing" }).click(); await p.waitForTimeout(500);
  ok(w.moves.at(-1).all === true && w.moves.at(-1).thread === 50 && (await p.locator(".th-head h2").textContent()).startsWith("Pricing") && await p.getByText("Take the second one.").isVisible(), `${tag}: the view follows the merged thread`, w.moves.at(-1));
  ok((await p.locator(".to:not(.pp) .th-t").first().textContent()).startsWith("Pricing") && await box(p).inputValue() === "a draft for it", `${tag}: and so does the draft`);
  ok(await noScroll(p) && !p.errors.length, `${tag}: no sideways scroll, no page errors`, p.errors); await p.context().close(); w.srv.close();
}

async function plain() { // one thread: the chat as it always was, but for the destination
  const w = world({ one: true }), p = await open(w, { width: 1280, height: 800 }, "dark");
  ok(!(await p.locator(".ths, .rail, .th-label, .th-steps").count()) && await p.getByText("Looking.").isVisible() && await p.locator(".to:not(.pp) .th-t").first().textContent() === "New thread" && /^Reply: /.test(await p.locator(".to.answer").innerText()), "one thread: nothing new but the destination, and one press to go on there");
  await p.screenshot({ path: path.join(shots, "threads-single-1280-dark.png") }); await p.context().close(); w.srv.close();
}

async function speed() { // 200 more messages
  const w = world({ big: true }), p = await open(w, { width: 1280, height: 800 }, "dark");
  const ms = []; // script time of opening one thread and coming back
  for (let i = 0; i < 5; i++) { ms.push(await p.evaluate(async () => { const t = performance.now(), c = [...document.querySelectorAll(".ths-row .th-chip")].at(-1); c.click(); await new Promise(requestAnimationFrame); c.click(); await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); return performance.now() - t; })); }
  const med = ms.sort((a, b) => a - b)[2]; ok(med < 600, `200 messages: filter and back in ${Math.round(med)} ms`); await p.context().close(); w.srv.close();
}

await Promise.all([look(PHONE, "light"), look(PHONE, "dark"), look({ width: 1280, height: 800 }, "light"), look({ width: 1440, height: 900 }, "dark"), keyboard(), closed(), plain(), moving(PHONE, "dark"), moving({ width: 1280, height: 800 }, "light")].map((x) => x.catch((e) => { fails++; console.log("FAIL", String(e).split("\n").slice(0, 6).join(" | ")); })));
await speed();
await br.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
