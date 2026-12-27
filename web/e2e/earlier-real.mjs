// "Load earlier" at the top of the chat, against a REAL botd in an isolated HOME/DATA with made-up messages (never production).
// BOTD = path of the botd binary; PW = path of playwright; SHOTS = screenshot folder (optional).
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import { DatabaseSync } from "node:sqlite";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "earlier-")), PASS = "pw-real-test";
const port = await new Promise((ok) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
fs.mkdirSync(`${root}/bin`); for (const h of ["claude", "codex", "pi"]) fs.writeFileSync(`${root}/bin/${h}`, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
const env = { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, PORT: String(port), AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", WEB_DIR: process.env.WEB_DIR ?? new URL("../dist", import.meta.url).pathname };
const base = `http://127.0.0.1:${port}`, headers = { authorization: "Basic " + Buffer.from(`:${PASS}`).toString("base64"), "x-requested-with": "SuperBot", "content-type": "application/json" };
let botd;
const up = async () => {
  botd = spawn(process.env.BOTD, [], { env, stdio: ["ignore", "ignore", fs.openSync(`${root}/stderr`, "a")] });
  for (let i = 0; i < 100; i++) { try { await fetch(base + "/api/session"); return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  throw new Error("botd doesn't answer");
};
process.on("exit", () => { botd?.kill(); fs.rmSync(root, { recursive: true, force: true }); });
let fails = 0; const ok = (c, m, extra = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : extra); };
const call = async (method, url, body) => (await fetch(base + url, { method, headers, body: body && JSON.stringify(body) })).json();

await up();
const ann = (await call("GET", "/api/state")).bots.find((b) => b.primary).id;
const make = async (name) => { const r = await call("POST", "/api/bots", { name }); return (r.bot ?? r).id; };
const ben = await make("Ben"), cat = await make("Cat");
const db = new DatabaseSync(`${root}/data/app.sqlite`); db.exec("PRAGMA busy_timeout = 5000; DELETE FROM messages; BEGIN");
const add = db.prepare("INSERT INTO messages (id, bot_id, role, text, status, reply_to, thread_id, created_at) VALUES (?, ?, ?, ?, 'done', ?, ?, ?)");
/** Turns of five: a request, three steps that fold, the answer. `threads`: one for each request, or one for all. */
function chat(bot, from, n, threads) {
  for (let i = 0; i < n; i++) {
    const id = from + i, ask = id - (i % 5), at = Date.now() - (n - i) * 20 * 60_000;
    add.run(id, bot, i % 5 ? "bot" : "user", i % 5 === 0 ? `Request ${i + 1}` : i % 5 < 4 ? `Step ${i + 1}` : `Answer ${i + 1}. ${"The import takes both formats now. ".repeat(3 + (i % 4) * 5)}`, i % 5 ? ask : null, threads ? ask : from, at);
  }
}
chat(ann, 1, 603, true); // the last 200 start at a step alone, shown in full
chat(ben, 10_001, 602, true); // they start at two steps, folded
chat(cat, 20_001, 5, false);
db.exec("COMMIT");

const br = await chromium.launch({ executablePath: process.env.CHROME }), shots = process.env.SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
const top = (p, id) => p.evaluate((id) => Math.round(document.querySelector(`[data-mid="${id}"]`).getBoundingClientRect().top), id);
const ids = (p) => p.locator(".messages [data-mid]").evaluateAll((e) => e.map((x) => +x.dataset.mid));
const settle = (p) => p.waitForTimeout(350);
const still = async (p, id, was, m) => { await settle(p); const now = await top(p, id); ok(Math.abs(now - was) <= 1, m, `${was} -> ${now}`); };
const more = (p) => p.getByRole("button", { name: "Load earlier" });
const loaded = (p, n) => p.waitForFunction((n) => document.querySelectorAll(".messages [data-mid]").length === n, n);
const toTop = (p) => p.locator(".messages").evaluate((e) => (e.scrollTop = 0));

async function run(name, vp) {
  const phone = name === "phone", ctx = await br.newContext({ viewport: vp, hasTouch: phone, isMobile: phone, locale: "en-US", colorScheme: phone ? "light" : "dark", serviceWorkers: "block" });
  const p = await ctx.newPage(), errs = []; p.setDefaultTimeout(8000); p.on("pageerror", (e) => { errs.push(String(e)); console.log("page error:", String(e.stack).slice(0, 500)); });
  await p.addInitScript((pin) => localStorage.setItem("messagePins", JSON.stringify([pin])), { bot: ben, id: 10_100 });
  await p.goto(base); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click();
  const open = async (bot) => { if (phone && await p.getByRole("button", { name: "Back to Bots" }).isVisible()) await p.getByRole("button", { name: "Back to Bots" }).click(); await p.locator(".bot-row", { hasText: bot }).first().click(); await settle(p); };
  // On the phone without the browser's own scroll anchoring, as in Safari.
  if (phone) await p.addStyleTag({ content: ".messages { overflow-anchor: none !important }" });

  await open("Cat"); await p.locator('[data-mid="20005"]').waitFor();
  ok(!await more(p).count() && !await p.getByText("This is the start").count(), `${name}: a short chat says nothing`);

  const annName = (await call("GET", "/api/state")).bots.find((b) => b.id === ann).name;
  await open(annName); await p.locator('[data-mid="603"]').waitFor(); await toTop(p); await settle(p);
  ok((await ids(p)).length === 200, `${name}: the chat opens with the last 200`);
  ok(await more(p).isVisible(), `${name}: at the top there is "Load earlier"`);
  if (shots) await p.screenshot({ path: `${shots}/${name}-1-button.png` });
  if (!await more(p).count()) { await ctx.close(); return; }

  // No answer: it says so, and the button works again
  await p.route("**/messages?before=*", (r) => r.abort()); await more(p).click();
  await p.getByText("Couldn't load earlier messages").first().waitFor(); await p.unroute("**/messages?before=*");
  ok((await ids(p)).length === 200, `${name}: a failed load is told and changes nothing`);

  let was = await top(p, 404); await more(p).click(); await loaded(p, 400);
  await still(p, 404, was, `${name}: what you read stays where it was (a step alone at the edge)`);
  ok(await p.evaluate(() => document.activeElement?.dataset.mid) === "404", `${name}: the focus is where you read`, await p.evaluate(() => document.activeElement?.outerHTML.slice(0, 120)));
  if (shots) await p.screenshot({ path: `${shots}/${name}-2-loaded.png` });

  // Slow answer, two taps, and a message that comes meanwhile
  let asked = 0; await p.route("**/messages?before=*", async (r) => { asked++; await new Promise((ok) => setTimeout(ok, 700)); await r.continue(); });
  await toTop(p); await settle(p); const edge = (await ids(p))[0];
  const anchor = await p.evaluate(() => +[...document.querySelectorAll(".messages [data-mid]")].find((r) => !r.closest("details:not([open])")).dataset.mid);
  was = await top(p, anchor); await more(p).click(); const busy = p.locator(".earlier button"); await busy.click({ force: true });
  ok(await busy.innerText() === "Loading…", `${name}: it says it is loading`);
  if (name === "desktop") await call("POST", `/api/bots/${ann}/messages`, { text: "Just now" });
  await p.waitForFunction((e) => +document.querySelector(".messages [data-mid]").dataset.mid < e, edge);
  await still(p, anchor, was, `${name}: still there with a slow answer`);
  ok(asked === 1, `${name}: two taps, one request`, asked);
  if (name === "desktop") ok(await p.getByText("Just now", { exact: true }).count() >= 1, "desktop: the message that came meanwhile is there");
  await p.unroute("**/messages?before=*");

  await toTop(p); await settle(p); await more(p).click(); await p.getByText("This is the start").waitFor(); await toTop(p); await settle(p);
  const all = await ids(p);
  ok(!await more(p).count() && all[0] === 1 && all.filter((x) => x <= 603).length === 603 && new Set(all).size === all.length && all.every((x, i) => !i || all[i - 1] < x), `${name}: down to the first message, all once and in order`, all.length);
  if (shots) await p.screenshot({ path: `${shots}/${name}-3-start.png` });

  // The connection drops while you read far up: nothing goes away
  await p.locator('[data-mid="101"]').evaluate((e) => e.scrollIntoView({ block: "center" })); await settle(p); was = await top(p, 101);
  const again = p.waitForResponse((r) => Number(/\/messages\?before=(\d+)$/.exec(r.url())?.[1]) <= 200, { timeout: 20_000 });
  await p.evaluate(() => dispatchEvent(new Event("online"))); await again;
  await still(p, 101, was, `${name}: after a reconnect you are where you were`); ok((await ids(p))[0] === 1, `${name}: and what you loaded is still there`);

  // Steps you opened at the edge stay open
  await open("Ben"); await p.locator('[data-mid="10602"]').waitFor({ state: "attached" }); await toTop(p); await settle(p);
  await p.locator(".th-steps summary").first().click(); await toTop(p); await settle(p);
  const first = (await ids(p))[0]; was = await top(p, first); await more(p).click(); await loaded(p, 400);
  await still(p, first, was, `${name}: steps you opened stay open and in place`);
  ok(await p.locator(`[data-mid="${first}"]`).isVisible(), `${name}: the opened step is visible`);

  // An old message on its own: the button is in the gap, and fills it
  await p.locator(".pins summary").click(); await p.locator(".pins div button").first().click(); await p.locator('[data-mid="10100"]').waitFor(); await settle(p);
  const gap = p.locator(".earlier"); await gap.scrollIntoViewIfNeeded(); await settle(p);
  ok(await gap.evaluate((e) => /Recent messages/.test(e.nextElementSibling?.textContent ?? "")), `${name}: with an old message open, the button is above "Recent messages"`);
  if (shots) await p.screenshot({ path: `${shots}/${name}-4-gap.png` });
  await more(p).click(); await p.waitForFunction(() => !document.querySelector(".messages")?.textContent.includes("Recent messages") || document.querySelectorAll(".messages [data-mid]").length >= 600);
  for (let i = 0; i < 2 && await more(p).count(); i++) { await more(p).click(); await settle(p); }
  const bens = await ids(p); ok(bens.length === 602 && new Set(bens).size === 602, `${name}: the gap closes, each message once`, bens.length);
  ok(!errs.length, `${name}: no script errors`, errs.join("|"));
  await ctx.close();
}
// One view only: node earlier-real.mjs phone
for (const v of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]].filter(([n]) => !process.argv[2] || process.argv[2] === n)) await run(...v).catch((e) => ok(false, `${v[0]}: ran to its end`, String(e.stack).slice(0, 900)));
await br.close();
ok(!/panic/.test(fs.readFileSync(`${root}/stderr`, "utf8")), "no panic in the server log");
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
