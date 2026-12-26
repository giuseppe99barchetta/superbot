// Workspace: a button that is off looks off, Memory says whether it is saved, an error offers to try again without losing
// the focus, a document reads as text, files show date and size, and a routine reopens as it was chosen.
// Mock API over the built app. Needs `npm run build`; PW = playwright, AXE = axe.min.js, DIST and SHOTS optional. A width as argument (1440, 390, 320) runs only that one, a scheme after it (light, dark) only that.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bot = (id, name) => ({ id, name, color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: id === "b1", hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] });
const routine = (id, name, cron) => ({ id, bot_id: "b1", name, cron, instruction: "Look", enabled: true, last_run_at: null, created_at: 1, condition: "always" });
const secs = (d) => Math.floor(+d / 1000), today = new Date(); today.setHours(0, 5, 0, 0);
const DOC = "# A document\n\n" + "Words that somebody wrote to be read from the start to the end, line after line. ".repeat(12) + "\n\n> A quote.\n\n" + "More of it, so that it scrolls.\n\n".repeat(40);
let memory, down, lost, slow, patched;
const json = (r, v, c = 200) => r.writeHead(c, { "content-type": "application/json" }).end(JSON.stringify(v));
const srv = http.createServer((q, r) => {
  const url = new URL(q.url, "http://x"), u = url.pathname; let body = ""; q.on("data", (d) => (body += d)); q.on("end", () => {
    if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
    if (u === "/api/session") return json(r, { password: false, ok: true });
    if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot("b1", "Ada"), bot("b2", "Bea")], paused: {} });
    if (/\/memory$|\/files$/.test(u) && down) return setTimeout(() => json(r, { error: "The disk is busy" }, 500), 50);
    if (u.endsWith("/memory")) {
      if (q.method !== "PUT") return json(r, { text: memory });
      return setTimeout(() => {
        const b = JSON.parse(body);
        if (b.before !== memory) return json(r, { error: "Memory changed since you opened it." }, 409);
        memory = b.text;
        if (lost) { lost = false; return r.destroy(); }
        json(r, { ok: true });
      }, slow);
    }
    if (u.endsWith("/files")) {
      const p = url.searchParams.get("path");
      if (!p) return json(r, { entries: [{ name: "reports", folder: true, size: 4096, modified: secs(today) }, { name: "guide.md", folder: false, size: 5000, modified: secs(today) }, { name: "old.txt", folder: false, size: 9, modified: secs(new Date(2001, 2, 4, 12)) }] });
      return r.writeHead(200, { "content-type": "text/plain" }).end(p.endsWith(".md") ? DOC : "a long line of code ".repeat(40));
    }
    if (u === "/api/projects") return json(r, { projects: [], threads: {} });
    if (u === "/api/tools") return json(r, { skills: [], mcp: [] });
    if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
    if (u === "/api/settings") return json(r, { settings: [], telegram: { on: false } });
    if (u === "/api/bots/b1/routines") return json(r, [routine("r1", "Morning", "0 8 * * *"), routine("r2", "Sundays", "30 7 * * 7"), routine("r3", "Odd one", "*/7 9-18 * * *")]);
    if (u === "/api/routines/preview") return json(r, { runs: [] });
    if (u.startsWith("/api/routines/") && q.method === "PATCH") { patched = JSON.parse(body); return json(r, { ok: true }); }
    if (u.includes("/away")) return json(r, null);
    if (u.startsWith("/api/")) return json(r, /messages|models|usage|routines|prompts|tasks|notes|webhooks/.test(u) ? [] : {});
    const f = path.join(dist, u === "/" ? "index.html" : u);
    fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
  });
}).listen(0);
let fails = 0; const ok = (c, m, x = "") => { console.log(c ? "ok  " : "FAIL", m, c ? "" : x); if (!c) fails++; };
const br = await chromium.launch(), errors = [];

for (const [W, H, phone, scheme] of [[1440, 900, false, "light"], [1440, 900, false, "dark"], [390, 844, true, "light"], [390, 844, true, "dark"], [320, 568, true, "light"]].filter((v) => (!process.argv[2] || v[0] === +process.argv[2]) && (!process.argv[3] || v[3] === process.argv[3]))) {
  memory = "Ada notes"; down = lost = false; slow = 0; patched = null;
  const tag = `${W} ${scheme}`, ctx = await br.newContext({ viewport: { width: W, height: H }, hasTouch: phone, isMobile: phone, colorScheme: scheme, reducedMotion: "reduce" }), p = await ctx.newPage(); p.setDefaultTimeout(4000);
  p.on("pageerror", (e) => errors.push(String(e.stack).split("\n").slice(0, 3).join(";")));
  const step = async (name, f) => { try { await f(); } catch (e) { if (shots) await p.screenshot({ path: `${shots}/fail-${W}-${name[0]}.png` }); ok(false, `${tag} ${name}`, e.message.split("\n").slice(0, 8).join(" / ")); } };
  const look = async (what) => {
    if (shots) await p.screenshot({ path: `${shots}/${what}-${W}-${scheme}.png` });
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector(".view-body").scrollWidth <= document.querySelector(".view-body").clientWidth), `${tag} ${what}: nothing sideways`);
    if (!process.env.AXE) return;
    if (!(await p.evaluate(() => "axe" in window))) await p.addScriptTag({ path: process.env.AXE });
    const v = await p.evaluate(async () => (await window.axe.run(document.querySelector("dialog[open]") ?? document.querySelector("#main"), { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] })).violations.map((x) => `${x.id}: ${x.nodes.slice(0, 2).map((n) => n.html.slice(0, 160)).join(" | ")}`));
    ok(!v.length, `${tag} ${what}: axe`, v.join("; "));
  };
  const tab = (name) => p.locator(".workspace nav button", { hasText: name }).click();
  const button = (name) => p.locator(".workspace").getByRole("button", { name, exact: true });
  const focused = () => p.evaluate(() => { const e = document.activeElement; return e === document.body ? "the page" : e.getAttribute("aria-label") ?? e.textContent.trim(); });
  const dim = (l) => l.evaluate((e) => +getComputedStyle(e).opacity);
  const area = p.getByLabel("Bot memory"), save = button("Save"), undo = button("Undo changes"), again = button("Try again"), status = p.locator(".workspace .tools [role=status]"), alert = p.locator(".workspace [role=alert]");
  const shutAll = async () => { const x = p.locator(".toast").getByRole("button", { name: "Close message" }); while (await x.count()) { const n = await x.count(); await x.first().click(); await p.waitForFunction((n) => document.querySelectorAll(".toast").length < n, n); } };
  /** What of the row a notice covers, or what is out of the screen. */
  const covered = (row) => p.evaluate((row) => { const toasts = [...document.querySelectorAll(".toast")].map((t) => t.getBoundingClientRect());
    return [...document.querySelector(row).children].filter((c) => { const r = c.getBoundingClientRect(); return r.top < 0 || r.bottom > innerHeight || toasts.some((t) => t.top < r.bottom && t.bottom > r.top && t.left < r.right && t.right > r.left); }).map((c) => c.textContent).join(); }, row);
  /** Writing on at the end of the text: the notice over the caret's line (each is one row), if any. */
  const hides = async () => { await area.press("Control+End"); await area.pressSequentially("more"); await p.waitForTimeout(300);
    return area.evaluate((e) => { const s = getComputedStyle(e), h = parseFloat(s.lineHeight), y = e.getBoundingClientRect().top + parseFloat(s.borderTopWidth) + parseFloat(s.paddingTop) - e.scrollTop + (e.value.slice(0, e.selectionStart).split("\n").length - 1) * h;
      return [...document.querySelectorAll(".toast")].map((t) => t.getBoundingClientRect()).filter((t) => t.top < y + h && t.bottom > y).map((t) => `line at ${Math.round(y)}, notice ${Math.round(t.top)}-${Math.round(t.bottom)}`).join(); }); };
  /** From the end of the text, 60 times the up arrow: the first line (each is one row) whose caret is above the row's end. */
  const climbs = async (row) => { await area.press("Control+End");
    for (let i = 1; i <= 60; i++) { await area.press("ArrowUp"); await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const [y, end] = await area.evaluate((e, row) => { const s = getComputedStyle(e); return [e.getBoundingClientRect().top + parseFloat(s.borderTopWidth) + parseFloat(s.paddingTop) - e.scrollTop + (e.value.slice(0, e.selectionStart).split("\n").length - 1) * parseFloat(s.lineHeight), row.getBoundingClientRect().bottom]; }, await row.elementHandle());
      if (y < end - 1) return `up ${i}: caret at ${Math.round(y)}, the row ends at ${Math.round(end)}`; } };
  await p.goto(`http://127.0.0.1:${srv.address().port}/`); await p.locator(".bot-row").first().waitFor();
  await p.locator(".nav-item[title=Workspace]").click();

  await step("Memory", async () => {
    down = true; await tab("Memory"); if (phone) await p.locator(".workspace .bots button", { hasText: "Ada" }).click(); await again.waitFor();
    ok((await alert.innerText()).includes("The disk is busy") && await area.count() === 0, `${tag} memory not read: it says why`); await look("memory-error");
    await again.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(250);
    ok(await focused() === "Try again", `${tag} still failing: the focus stays on Try again`, await focused());
    down = false; await p.keyboard.press("Enter"); await area.waitFor(); await alert.waitFor({ state: "detached" });
    ok(await focused() === "Bot memory", `${tag} read at last: the focus is on the text`, await focused());
    ok(await status.innerText() === "Saved" && await save.isDisabled() && await dim(save) < .5 && await dim(undo) < .5, `${tag} nothing changed: Saved, both buttons look off`, `${await status.innerText()} ${await dim(save)}`); await look("memory");
    ok((await save.boundingBox()).y < (await area.boundingBox()).y, `${tag} Save and the state are above the text`);
    await area.press("End"); await area.pressSequentially("!");
    ok(await status.innerText() === "Not saved yet" && await save.isEnabled() && await dim(save) === 1, `${tag} one letter: Not saved yet, Save is on`, await status.innerText());
    slow = 300; await save.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(100);
    ok(await status.innerText() === "Saving…" && await focused() === "Save", `${tag} while saving the focus stays`, `${await status.innerText()} ${await focused()}`);
    await p.waitForTimeout(400); slow = 0;
    ok(memory === "Ada notes!" && await status.innerText() === "Saved" && await focused() === "Save", `${tag} saved, the focus still there`, `${memory} ${await focused()}`);
    await p.keyboard.press("Enter"); await p.waitForTimeout(100); ok(memory === "Ada notes!" && await alert.count() === 0, `${tag} Save that is off does nothing`);
    down = true; await area.fill("second"); await save.click(); await again.waitFor(); await p.waitForTimeout(150);
    ok(await area.inputValue() === "second" && await status.innerText() === "Not saved yet", `${tag} not saved: the text is kept`);
    ok(await again.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), `${tag} and Try again is in sight`); await look("memory-unsaved");
    down = false; await again.focus(); await p.keyboard.press("Enter"); await alert.waitFor({ state: "detached" }); await p.waitForTimeout(50);
    ok(memory === "second" && await status.innerText() === "Saved" && await focused() === "Bot memory", `${tag} Try again saves it`, `${memory} ${await focused()}`);
    lost = true; await area.fill("third"); await save.click(); await p.waitForTimeout(300);
    ok(memory === "third" && await alert.count() === 0 && await status.innerText() === "Saved", `${tag} saved but the answer got lost: no false error`, await status.innerText());
    memory = "by the Bot"; await area.fill("mine"); await save.click(); await alert.waitFor(); await p.waitForTimeout(150);
    ok(await again.count() === 0 && memory === "by the Bot" && await area.inputValue() === "mine", `${tag} changed meanwhile: nothing overwritten, no useless Try again`);
    await undo.click(); ok(await area.inputValue() === "by the Bot" && await alert.count() === 0, `${tag} Undo changes shows the Bot's`);
    const undone = p.locator(".toast", { hasText: "Changes undone" }), back = () => undone.first().getByRole("button", { name: "Undo" }).click();
    await back(); ok(await area.inputValue() === "mine" && await status.innerText() === "Not saved yet", `${tag} after a conflict the undone text comes back`, await area.inputValue());
    await save.click(); await alert.waitFor(); ok(memory === "by the Bot", `${tag} and still overwrites nothing`); await p.waitForTimeout(150);
    await undo.click(); await area.fill("newer"); await back();
    ok(await area.inputValue() === "mine", `${tag} Undo over newer text restores the old one`, await area.inputValue());
    await p.locator(".toast", { hasText: "Changes restored" }).getByRole("button", { name: "Undo" }).click();
    ok(await area.inputValue() === "newer", `${tag} and the newer one is not lost`, await area.inputValue());
    await shutAll();
    await undo.click(); await p.locator(".toast").getByRole("button", { name: "Close message" }).click();

    // Keyboard open: what is left of a phone's screen, with a long text and the caret at its end.
    const full = p.viewportSize(); if (phone) await p.setViewportSize({ width: W, height: Math.round(H * .6) });
    await area.fill("a line\n".repeat(80)); await area.press("Control+End"); await area.pressSequentially("!");
    await area.evaluate((e) => e.scrollIntoView({ block: "end" }));
    const seen = (l) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
    ok(await seen(save) && await seen(status), `${tag} Save and Not saved yet stay in sight while writing`); await look("memory-keyboard");
    if (!phone) await p.setViewportSize({ width: 1280, height: 600 });
    let hidden = await climbs(p.locator(".workspace .tools")); ok(!hidden, `${tag} 60 lines up from the end: the caret is never behind the row of Save`, hidden);
    await undo.click(); await shutAll();
    // Two notices at once: nothing of the row is under them.
    await area.fill("fourth"); await save.click(); await p.locator(".toast", { hasText: "Memory saved" }).waitFor(); await area.fill("a line\n".repeat(80)); await undo.click();
    await p.waitForFunction(() => document.querySelectorAll(".toast").length === 2); await p.waitForTimeout(400);
    if (W !== 320) { const under = await covered(".workspace .tools"); ok(!under, `${tag} two notices: Save, Undo changes and the state are whole`, under); await look("memory-notices"); await area.fill("a line\n".repeat(80)); const line = await hides(); ok(!line, `${tag} writing on at the end: no notice covers the line`, line); await look("memory-notices-end"); }
    await area.fill("fifth"); await save.click(); await p.waitForFunction(() => document.querySelector(".workspace .tools [role=status]").textContent === "Saved"); await p.waitForTimeout(300);
    ok(await undone.count() === 0 && await p.locator(".toast", { hasText: "Memory saved" }).count() === 2, `${tag} a save takes away the undo of an older text, and only that`);
    await shutAll(); await area.fill("by keyboard"); await undo.click(); await undone.waitFor();
    await undone.getByRole("button", { name: "Undo" }).focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(250);
    ok(await area.inputValue() === "by keyboard" && await focused() === "Bot memory", `${tag} Undo in the notice by keyboard: the focus goes to the text`, await focused());
    if (!phone) { await undo.click(); await undo.hover(); await p.waitForTimeout(300); ok(await undo.evaluate((e) => getComputedStyle(e).backgroundColor) === "rgba(0, 0, 0, 0)", `${tag} a button that is off doesn't light up under the mouse`, await undo.evaluate((e) => getComputedStyle(e).backgroundColor)); await shutAll(); }
    else { await undo.click(); await shutAll(); }
    await p.setViewportSize(full);
  });

  await step("Files", async () => {
    down = true; await tab("Files"); await again.waitFor(); await again.focus(); down = false; await p.keyboard.press("Enter");
    const row = (name) => p.locator(".workspace .line", { hasText: name }); await row("guide.md").waitFor();
    ok(await focused() === "Refresh files", `${tag} the list came: the focus is on a button that stays`, await focused());
    ok(await row("reports").locator("small").count() === 0 && await p.getByRole("button", { name: "reports, folder" }).count() === 1, `${tag} a folder has no date nor size`);
    ok(/^Today/.test(await row("guide.md").locator(".date").innerText()) && (await row("old.txt").locator(".date").innerText()).includes("2001"), `${tag} a file has its date, with the year when it is another`, await row("old.txt").innerText());
    ok(await row("guide.md").locator(".size").isVisible() === !phone && (await row("guide.md").locator(".size").textContent()) === "5 KB", `${tag} and its size, not on a phone`); await look("files");
    down = true; await row("guide.md").click(); await again.waitFor(); await look("file-error");
    await again.focus(); down = false; await p.keyboard.press("Enter"); const prose = p.locator(".workspace .prose"); await prose.waitFor();
    ok(await focused() === "Back to files", `${tag} the file came: the focus is on a button that stays`, await focused());
    const read = await prose.evaluate((e) => {
      const p = e.querySelector("p"), lines = [], range = document.createRange(), t = p.firstChild; let top;
      for (let i = 0; i < t.length; i++) { range.setStart(t, i); range.setEnd(t, i + 1); const r = range.getClientRects()[0]; if (!r?.width) continue; if (top === undefined || Math.abs(r.top - top) > 4) { lines.push(0); top = r.top; } lines[lines.length - 1]++; }
      return { p: getComputedStyle(p).color, quote: getComputedStyle(e.querySelector("blockquote p")).color, fg: getComputedStyle(document.body).color, dim: getComputedStyle(e.querySelector("blockquote")).color, longest: Math.max(...lines) };
    });
    ok(read.p === read.fg && read.quote === read.dim, `${tag} paragraphs are in the text's colour, a quote in its own`, JSON.stringify(read));
    ok(read.longest <= 68, `${tag} at most 68 characters a line`, read.longest); await look("document");
    const scrolls = (l) => l.evaluate((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY));
    ok(!await scrolls(prose) && await scrolls(p.locator(".view-body")), `${tag} reading: only the page scrolls`);
    await p.locator(".view-body").evaluate((e) => e.scrollTop = 0); await prose.focus(); await p.keyboard.press("PageDown"); await p.waitForTimeout(200);
    ok(await p.locator(".view-body").evaluate((e) => e.scrollTop) > 0, `${tag} and the keyboard scrolls it`);
    await button("Edit copy").click(); ok(await scrolls(prose) && await prose.getAttribute("tabindex") === "0", `${tag} beside the editor it keeps its box`); await button("Close editor").click();
    await button("Edit copy").click(); const reset = button("Reset"); ok(await reset.isDisabled() && await dim(reset) < .5, `${tag} Reset with nothing to undo looks off`); await button("Close editor").click();
    await button("Back to files").click(); await row("old.txt").click(); await p.locator(".workspace pre").waitFor(); await look("source");
  });

  await step("Routines", async () => {
    await tab("Workflows"); const dlg = p.locator("dialog.dlg[open]"), go = dlg.getByRole("button", { name: "Save", exact: true });
    const open = async (name) => { patched = null; await p.locator(".workspace .line", { hasText: name }).click(); await dlg.waitFor(); };
    const saves = async () => { await p.waitForTimeout(500); await go.click(); await dlg.waitFor({ state: "detached" }); return patched.cron; };
    await open("Morning");
    ok(await dlg.getByLabel("1 · Trigger").inputValue() === "daily" && await dlg.getByLabel("Time", { exact: true }).inputValue() === "08:00", `${tag} Every day at 8:00 reopens as chosen`); await look("routine");
    ok(await saves() === "0 8 * * *", `${tag} saved as it was: the same time`, patched?.cron);
    await open("Sundays"); ok(await dlg.getByLabel("1 · Trigger").inputValue() === "weekly" && await dlg.locator("select").nth(1).inputValue() === "0", `${tag} day 7 is Sunday`); ok(await saves() === "30 7 * * 0", `${tag} saved: still Sunday`, patched?.cron);
    await open("Odd one"); ok(await dlg.getByLabel("Cron expression").inputValue() === "*/7 9-18 * * *", `${tag} the others stay a cron`); ok(await saves() === "*/7 9-18 * * *", `${tag} saved untouched`, patched?.cron);
  });
  // The same Memory in the Bot's panel, beside the chat: there the panel is what scrolls.
  await step("Panel", async () => {
    const panel = p.locator(".panel"); const back = p.locator(".workspace").getByRole("button", { name: "Back", exact: true }), ada = p.locator(".bot-row", { hasText: "Ada" });
    for (let i = 0; phone && i < 9 && await back.isVisible(); i++) { await back.click(); await p.waitForTimeout(300); } await ada.click();
    await p.locator('.chat-head [aria-label="Details"]').click(); await panel.getByRole("tab", { name: "Memory" }).click(); await area.waitFor();
    await p.setViewportSize(phone ? { width: W, height: Math.round(H * .6) } : { width: 1280, height: 600 });
    await area.fill("a line\n".repeat(80)); await area.press("Control+End"); await area.pressSequentially("!"); await panel.evaluate((e) => e.scrollTop = 1e6);
    const row = panel.locator(".tools"), inSight = await row.evaluate((e) => [...e.children].filter((c) => { const r = c.getBoundingClientRect(); return !(r.top >= 0 && r.bottom <= innerHeight && c.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))); }).map((c) => `${c.textContent} ${Math.round(c.getBoundingClientRect().top)}`).join());
    ok(!inSight, `${tag} panel: Save and Not saved yet stay in sight while writing`, inSight);
    ok(await row.evaluate((e) => getComputedStyle(e).backgroundColor === getComputedStyle(e.closest(".panel")).backgroundColor), `${tag} panel: the row has the panel's colour`);
    ok(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth), `${tag} panel: nothing sideways`); if (shots) await p.screenshot({ path: `${shots}/panel-keyboard-${W}-${scheme}.png` });
    const hidden = await climbs(row); ok(!hidden, `${tag} panel: the caret is never behind the row of Save`, hidden);
    await panel.getByRole("button", { name: "Save", exact: true }).click(); await p.locator(".toast", { hasText: "Memory saved" }).waitFor(); await area.fill("x"); await panel.getByRole("button", { name: "Undo changes" }).click();
    await p.waitForFunction(() => document.querySelectorAll(".toast").length === 2); await p.waitForTimeout(400);
    if (phone && W !== 320) { const under = await covered(".panel .tools"); ok(!under, `${tag} panel: two notices leave the row whole`, under); await area.fill("a line\n".repeat(80)); const line = await hides(); ok(!line, `${tag} panel: writing on at the end: no notice covers the line`, line); }
    if (shots) await p.screenshot({ path: `${shots}/panel-notices-${W}-${scheme}.png` });
  });
  await ctx.close();
}
ok(!errors.length, "no page errors", errors.join("|"));
await br.close(); srv.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
