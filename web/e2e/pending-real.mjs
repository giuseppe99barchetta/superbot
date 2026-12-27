// The pending list (ADR 0026) against a real botd: its own HOME and DATA, a fake harness. Each screen size has its own server, all at once.
// Run: BOTD=<botd> PW=<playwright/index.mjs> [AXE=<axe.min.js>] [SHOTS=dir] node e2e/pending-real.mjs   (needs `vite build`; botctl next to botd; jq)
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
const { chromium } = await import(process.env.PW ?? "playwright");
const PASS = "pw-real-test", S = process.env.SHOTS ?? "shots", dist = new URL("../dist", import.meta.url).pathname; fs.mkdirSync(S, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : x); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (add) => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() + add); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const LONG = "x".repeat(300);
const br = await chromium.launch();

async function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pend-")); fs.mkdirSync(`${root}/bin`);
  fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash
IFS= read -r L; P=$(printf %s "$L" | jq -r .message.content)
case "$(tail -n1 <<< "$P")" in
  *seed*) botctl pending add "Renew the backup key and check last night's copy"; botctl pending add "${LONG}"; botctl pending add "Choose the new price for spring"
    botctl pending add "Clean the old copies" --until ${iso(9)}; botctl approve --work "Commit, push and deploy the new import on branch feature/import";;
  *more*) botctl pending add "One more thing";;
esac >&2
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Done."}]}}'; echo '{"type":"result","is_error":false}'
`, { mode: 0o755 });
  const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const log = fs.openSync(`${root}/log`, "w");
  const botd = spawn(process.env.BOTD, [], { cwd: root, stdio: ["ignore", log, log], env: { PATH: `${root}/bin:${path.dirname(process.env.BOTD)}:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, WEB_DIR: dist, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off" } });
  const url = `http://127.0.0.1:${port}`, head = { authorization: "Basic " + Buffer.from(`user:${PASS}`).toString("base64"), "content-type": "application/json" };
  for (let i = 0; i < 100; i++) { try { await fetch(url + "/healthz"); break; } catch { await wait(50); } }
  const get = async (p) => (await fetch(url + p, { headers: head })).json(), bot = (await get("/api/bots"))[0].id;
  const say = (text) => fetch(`${url}/api/bots/${bot}/messages`, { method: "POST", headers: head, body: JSON.stringify({ text }) });
  const items = async () => (await get("/api/pending")).items;
  await say("seed the list"); let card;
  for (let i = 0; i < 100 && !card; i++) { card = (await get(`/api/bots/${bot}/messages`)).find((m) => m.question?.work); await wait(50); }
  await fetch(`${url}/api/bots/${bot}/messages`, { method: "POST", headers: head, body: JSON.stringify({ text: "Approve", answer: { messageId: card.id, option: 0, workDays: 3 } }) });
  const add = async (name) => (await (await fetch(`${url}/api/bots`, { method: "POST", headers: head, body: JSON.stringify({ name }) })).json()).id;
  return { url, say, items, get, bot, add, end: () => { botd.kill(); fs.rmSync(root, { recursive: true, force: true }); } };
}

async function scene([w, h], scheme) {
  const n = `${w}-${scheme}`, W = await world(), touch = w < 720, check = (c, m, x) => ok(c, `${n} ${m}`, x), errors = [];
  // no service worker: now and then Playwright doesn't see a request of a page it controls, and `route` can't hold it
  const c = await br.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, hasTouch: touch, isMobile: touch, reducedMotion: "reduce", serviceWorkers: "block" }), p = await c.newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e) => errors.push(String(e)));
  const main = async () => p.evaluate(() => document.querySelector("#main").clientWidth), sect = (k) => p.locator(`.pd [data-group="${k}"]`), row = (t) => p.locator(".pd li[data-row]", { hasText: t });
  const where = () => p.evaluate(() => { const a = document.activeElement; return a === document.body ? "body" : a.closest("li[data-row]") ? "row:" + a.closest("li[data-row]").innerText.slice(0, 30) : a.tagName + ":" + a.innerText.slice(0, 30); });
  const nums = async () => { const b = p.locator('.nums [data-k="todo"]'); return (await b.count()) ? +(await b.locator("b").innerText()) : 0; };
  const same = async (what) => { const rows = await sect("todo").locator("li").count(), k = await nums(); check(rows === k, `${what}: the number is the rows of To do`, `${k} ${rows}`); return rows; };
  const side = async (what) => check(await p.evaluate(() => { const b = document.querySelector(".pd").closest(".pd-wide, .br-decide"); return document.documentElement.scrollWidth <= innerWidth && b.scrollWidth <= b.clientWidth; }), `${what}: no sideways scroll`);
  const axe = async (what) => { if (!process.env.AXE) return; if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE }); const v = await p.evaluate(async () => (await axe.run(document.querySelector(".pd"))).violations.map((x) => `${x.id}: ${x.nodes[0].target}`)); check(!v.length, `${what}: axe`, v.join("; ")); };
  /** Once the row is done with what it was doing: until then its buttons are off, and a key does nothing. */
  const press = async (l, on = p) => { await l.and(on.locator(':not([aria-disabled="true"])')).focus(); await on.keyboard.press("Enter"); };
  const toast = (t) => p.locator(".toast", { hasText: t }).last();
  const go = async () => { await p.locator('.nums [data-k="todo"]').click(); await sect("todo").waitFor(); };
  try {
    await p.goto(W.url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item, .tabbar").first().waitFor();
    await p.locator(".nav-item", { hasText: "Bridge" }).first().click(); await p.locator('.nums [data-k="todo"]').waitFor();
    const roomy = (await main()) >= 860;
    const tabs = await p.locator('.view-head .seg button:visible').allInnerTexts();
    check(roomy ? tabs.join().replace(/\d|\s/g, "") === "Map,Tasks,Pending" : tabs.length === 4 && !tabs.join().includes("Pending"), "the parts", tabs.join());
    await go();
    check(roomy ? !(await p.locator(".br-time:visible, .br-lanes:visible, .stage:visible").count()) && await p.locator(".br-decide:visible").count() === 1 : (await where()).startsWith("H2:To do"), "the list opens in its place", await where());
    check(await same("at first") === 3 && await sect("off").locator("li").count() === 1 && await sect("held").locator("li").count() === 1, "three to do, one put off, one approved");
    const t = row(LONG); check(await t.locator(".pd-t p").first().evaluate((e) => e.innerText.length === 300 && e.scrollWidth <= e.clientWidth && getComputedStyle(e).textOverflow !== "ellipsis"), "300 characters without a space, whole");
    check(/For:\s*seed the list/.test(await row("Renew").innerText()), "says the request it came from", await row("Renew").innerText());
    const from = await row("Renew").locator(".pd-for").evaluate((e) => { const [a, b] = e.children, t = b.firstChild, was = t.data; t.data = "A request with a long title, ".repeat(4); const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); const r = { gap: y.left - x.right, line: y.top < x.bottom && x.top < y.bottom, h: y.height, fits: y.right <= e.getBoundingClientRect().right + 1, cut: b.scrollWidth > b.clientWidth }; t.data = was; return r; });
    check(from.gap <= 6 && from.line && from.fits && (w > 1000 || from.cut) && (!touch || from.h >= 44), "a long title stays on the line of its For", JSON.stringify(from));
    await side("list"); await axe("list"); await p.screenshot({ path: `${S}/B-list-${n}.png` });
    if (touch) { const small = await p.locator(".pd button:visible").evaluateAll((l) => l.filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.innerText)); check(!small.length, "44 px", small.join()); }

    // Another device: it comes by itself, and the focus stays where it is.
    await row("Renew").getByRole("button", { name: "Drop" }).focus(); await W.say("more"); await row("One more thing").waitFor(); check((await where()).startsWith("row:Renew"), "a live change leaves the focus", await where()); await same("one more");

    // Later, by keyboard.
    await press(row("Choose the new").getByRole("button", { name: "Later" })); const menu = p.locator("#pd-later"); await menu.waitFor();
    await wait(100); check(await menu.evaluate((m) => m.contains(document.activeElement)) && !(await menu.getByRole("button", { name: "Now" }).count()), "Later opens, with the focus in it");
    await axe("menu"); await p.screenshot({ path: `${S}/B-later-${n}.png` });
    await menu.locator("input").fill(iso(5)); await wait(250); check(await menu.isVisible() && (await W.items()).find((i) => i.title.startsWith("Choose")).until === null, "choosing a date changes nothing yet");
    await menu.getByRole("button", { name: "Put off" }).focus(); await p.keyboard.press("Enter"); await sect("off").getByText("Choose the new").waitFor();
    check((await W.items()).find((i) => i.title.startsWith("Choose")).day === iso(5) && (await where()).startsWith("row:"), "put off to that day, and the focus goes to the next row", await where());
    check((await sect("off").locator("li").first().innerText()).includes("Choose"), "by date"); await same("put off");
    await toast("Put off until").getByRole("button", { name: "Undo" }).click(); await sect("todo").getByText("Choose the new").waitFor(); check((await W.items()).find((i) => i.title.startsWith("Choose")).until === null, "undone");
    await press(row("Clean the old").getByRole("button", { name: "Later" })); await menu.getByRole("button", { name: "Tomorrow" }).click(); await toast("Put off until").getByRole("button", { name: "Undo" }).waitFor(); await wait(200);
    check((await W.items()).find((i) => i.title.startsWith("Clean")).day === iso(1), "moved to tomorrow"); await toast("Put off until").getByRole("button", { name: "Undo" }).click(); let day; for (let i = 0; i < 100 && day !== iso(9); i++) { if (i) await wait(50); day = (await W.items()).find((x) => x.title.startsWith("Clean")).day; } check(day === iso(9), "undone to the day it had", day);
    await press(row("Clean the old").getByRole("button", { name: "Later" })); await menu.waitFor(); await p.keyboard.press("Escape"); await wait(100); check(!(await menu.isVisible()) && await p.locator(".pd").isVisible() && (await where()).startsWith("row:Clean"), "Esc closes the menu only", await where());
    await press(row("Clean the old").getByRole("button", { name: "Later" })); await menu.getByRole("button", { name: "Now" }).click(); await sect("todo").getByText("Clean the old").waitFor(); check((await where()) !== "body", "Now", await where());

    // Drop, and what another device changed meanwhile.
    await press(row("One more thing").getByRole("button", { name: "Drop" })); await toast("Dropped").waitFor(); await sect("closed").waitFor(); await wait(150); check((await where()).startsWith("row:"), "dropped by keyboard", await where());
    await toast("Dropped").getByRole("button", { name: "Undo" }).click(); await sect("todo").getByText("One more thing").waitFor();

    // Do: one message, one row in Doing.
    await press(row("Renew").getByRole("button", { name: "Do", exact: true })); await toast("Sent to").waitFor(); await sect("doing").getByText("Renew").waitFor(); check((await where()).startsWith("row:"), "done by keyboard", await where());
    check((await W.get(`/api/bots/${W.bot}/messages`)).filter((m) => m.role === "user" && m.text.startsWith("Do this now, from the pending list (#1): Renew")).length === 1, "one message"); await same("doing");
    await p.screenshot({ path: `${S}/B-doing-${n}.png` });
    await press(sect("doing").getByRole("button", { name: "Back to to do" })); await sect("todo").getByText("Renew").waitFor(); check((await where()).startsWith("H2"), "its group went: the focus is on a heading", await where());
    await row("Renew").getByRole("button", { name: "Do", exact: true }).click(); await sect("doing").waitFor(); await sect("doing").getByRole("button", { name: "Done" }).click(); await sect("doing").waitFor({ state: "detached" });

    // Another page did it, and this one still shows it to do: its Later and Drop are refused, and nothing starts twice.
    const old = await W.get("/api/pending"), q = await c.newPage(); q.setDefaultTimeout(15000); await q.route("**/api/pending", (r) => r.fulfill({ json: old }));
    await q.goto(W.url); await q.locator(".nav-item", { hasText: "Bridge" }).first().click(); await q.locator('.nums [data-k="todo"]').click(); const behind = q.locator('.pd [data-group="todo"] li', { hasText: "One more thing" }); await behind.waitFor();
    await row("One more thing").getByRole("button", { name: "Do", exact: true }).click(); await sect("doing").getByText("One more thing").waitFor();
    const refused = async () => { const said = q.locator(".toast", { hasText: "already changed elsewhere" }); await said.waitFor(); const one = await said.count() === 1; await said.getByRole("button", { name: "Close message" }).click(); await said.waitFor({ state: "detached" }); return one; };
    await behind.getByRole("button", { name: "Later" }).click(); await q.locator("#pd-later").getByRole("button", { name: "Tomorrow" }).click(); check(await refused(), "a page left behind can't put it off");
    await press(behind.getByRole("button", { name: "Drop" }), q); check(await refused(), "nor drop it"); await press(behind.getByRole("button", { name: "Do", exact: true }), q); check(await refused(), "nor start it again");
    const it = (await W.items()).find((i) => i.title === "One more thing"); check(it.state === "doing" && (await W.get(`/api/bots/${W.bot}/messages`)).filter((m) => m.text.startsWith(`Do this now, from the pending list (#${it.id})`)).length === 1, "still being done, one message"); await q.close();
    await sect("doing").getByRole("button", { name: "Done" }).click(); await sect("doing").waitFor({ state: "detached" });

    check(await p.locator(".toast").count() <= 1, "one message at a time, however many changes", (await p.locator(".toast").allInnerTexts()).join(" | "));
    // Offline: the list stays, nothing can be pressed.
    await c.setOffline(true); await p.getByText("Offline. You can act when").waitFor(); const drop = row("Choose the new").getByRole("button", { name: "Drop" }); check(await drop.getAttribute("aria-disabled") === "true", "offline: off"); await drop.focus(); await p.keyboard.press("Enter"); await axe("offline");
    await c.setOffline(false); await p.waitForFunction(() => !document.querySelector('.pd [aria-disabled="true"]'), null, { timeout: 20000 }); check((await W.items()).find((i) => i.title.startsWith("Choose")).state === "open", "and it did nothing");

    // "Give to…": to another Bot, and only the window's button sends it.
    const ben = await W.add("Ben"); await W.say("one more"); await sect("todo").getByText("One more thing").waitFor(); const win = p.locator("dialog.give[open]"), theirs = async () => (await W.get(`/api/bots/${ben}/messages`)).filter((m) => m.role === "user");
    await press(row("One more thing").getByRole("button", { name: "Give to…" })); await win.waitFor(); check(await win.locator(".dlg-go").isDisabled(), "nobody is chosen yet"); await win.locator("label", { hasText: "Ben" }).click(); await p.keyboard.press("Enter"); await wait(300); check(!(await theirs()).length, "chosen, and nothing sent"); await p.screenshot({ path: `${S}/B-give-${n}.png` });
    await win.getByRole("button", { name: "Give to Ben" }).click(); await toast("Sent to Ben").waitFor(); const to = await theirs(), given = (await W.items()).find((i) => i.title === "One more thing" && i.state === "doing"); check(to.length === 1 && to[0].text === `Do this now, from the pending list (#${given?.id}): One more thing` && given.chat.botId === ben && given.botId === W.bot, "Ben has it, once", JSON.stringify([to, given])); check((await where()) !== "body", "given, the focus stays in the list", await where()); await side("given"); await press(sect("doing").getByRole("button", { name: "Done" })); await sect("doing").waitFor({ state: "detached" });

    // Withdraw, then the closed ones.
    await press(sect("held").getByRole("button", { name: "Withdraw" })); await sect("held").waitFor({ state: "detached" }); check((await where()) !== "body", "withdrawn by keyboard", await where()); check(await toast("Steps already under way aren’t stopped").isVisible() && await p.locator(".toast").count() === 1, "and it says so"); await p.screenshot({ path: `${S}/B-withdrawn-${n}.png` });
    await press(sect("closed").locator("summary")); await sect("closed").getByText("Renew").waitFor(); await side("closed"); await axe("closed"); await sect("closed").scrollIntoViewIfNeeded(); await p.screenshot({ path: `${S}/B-closed-${n}.png` });
    await press(sect("closed").locator("li", { hasText: "Renew" }).getByRole("button", { name: "Reopen" })); await sect("todo").getByText("Renew").waitFor(); check((await where()) !== "body", "reopened", await where());

    if (roomy) { // looking back has no list
      await p.locator(".view-head .seg button", { hasText: "Map" }).click(); check(!(await p.locator(".pd").count()), "the map comes back");
      await p.getByRole("button", { name: "Previous event" }).click(); check(!(await p.locator('.nums [data-k="todo"]').count()), "looking back there is no number");
      await p.locator(".view-head .seg button", { hasText: "Pending" }).click(); await p.locator(".pd").waitFor(); check(await p.locator(".bridge").getAttribute("data-live") === "true", "Pending goes live");
      await p.setViewportSize({ width: 700, height: 800 }); await wait(300); check(await p.locator(".br-decide .pd").isVisible() && await p.locator(".view-head .seg button:visible").count() === 4, "made narrow: under the decisions"); await side("made narrow");
    }
    // Nothing left.
    for (const i of await W.items()) if (["open", "doing"].includes(i.state)) await p.evaluate(([id, seen]) => fetch(`/api/pending/${id}`, { method: "PATCH", headers: { "content-type": "application/json", "x-requested-with": "SuperBot" }, body: JSON.stringify({ action: "drop", seen }) }), [i.id, i.updatedAt]);
    await p.getByText("Nothing pending").waitFor(); check(!(await p.locator('.nums [data-k="todo"]').count()), "empty: no number"); await p.screenshot({ path: `${S}/B-empty-${n}.png` });
    check(!errors.length, "no page errors", errors.join("; "));
  } catch (e) { check(false, "stopped", e.message.split("\n").slice(0, 4).join(" | ")); await p.screenshot({ path: `${S}/fail-${n}.png` }); } finally { await c.close(); W.end(); }
}
const only = process.argv[2];
const all = [[[320, 640], "light"], [[390, 844], "light"], [[390, 844], "dark"], [[859, 900], "light"], [[1280, 800], "light"], [[1280, 800], "dark"], [[1140, 800], "dark"]].filter(([s]) => !only || s[0] === +only);
await Promise.all(all.map((s) => scene(...s)));
await br.close(); console.log(fails ? `${fails} failed` : "all ok"); process.exit(fails ? 1 : 0);
