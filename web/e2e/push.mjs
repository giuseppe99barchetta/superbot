// Settings > Notifications with Web Push, on a mock API over a built app (`npm run build` first), plus the real worker's push handler
// (delivered through the DevTools protocol). PW = path of playwright; SHOTS = screenshot folder. Never talks to a push service:
// PushManager.subscribe is faked in the page.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png", ".webmanifest": "application/json" };
const bot = { id: "b1", name: "Ada", color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: true, hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] };
const S = (key, value, min = 1, max = 10, type = "int") => ({ key, value, source: "default", default: value, min, max, type });
let settings = [S("max_workers", 3), S("telegram_approvals", 1, 0, 1, "bool"), S("push_approval", 1, 0, 1, "bool"), S("push_reply", 1, 0, 1, "bool"), S("push_failed", 1, 0, 1, "bool"), S("push_done", 0, 0, 1, "bool")];
const calls = []; let testStatus = 200;
const json = (r, v, s = 200) => r.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(v));
const body = (q) => new Promise((ok) => { let d = ""; q.on("data", (c) => (d += c)); q.on("end", () => ok(d ? JSON.parse(d) : {})); });
const KEY = Buffer.from(Array.from({ length: 65 }, (_, i) => (i * 7 + 4) % 256)).toString("base64url");
const srv = http.createServer(async (q, r) => {
  const u = q.url.split("?")[0];
  if (u.startsWith("/api/") && q.method !== "GET") calls.push(`${q.method} ${u} ${JSON.stringify(await body(q))}`);
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: true, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot], paused: {} });
  if (u === "/api/push/key") return json(r, { key: KEY });
  if (u === "/api/push/test") return testStatus === 200 ? json(r, { sent: 1, removed: 0, failed: 0 }) : json(r, { error: "Try again in 10 seconds" }, 429);
  if (u === "/api/settings") { if (q.method === "PUT") { const b = JSON.parse(calls.at(-1).split(" ").slice(2).join(" ")); settings = settings.map((s) => (s.key in b ? { ...s, value: Number(b[s.key]) } : s)); } return json(r, { settings, telegram: { on: false } }); }
  if (u === "/api/bots/b1/messages") return json(r, []);
  if (u === "/api/usage" || u === "/api/harnesses/claude/models") return json(r, []);
  if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
  if (u === "/api/version") return json(r, { commit: "dev", update: null, state: null });
  if (u.startsWith("/api/bots/b1/away")) return json(r, null);
  if (u.startsWith("/api/")) { if (process.env.DEBUG) console.log("fallback", u); return json(r, u === "/api/bots" || u.includes("tasks") || u.includes("routines") ? [] : {}); }
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
const called = async (f) => { for (let i = 0; i < 100 && !calls.some(f); i++) await new Promise((r) => setTimeout(r, 50)); return calls.some(f); }; // the page changes before its request is here
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch({ channel: "chromium" }); // the full one: the headless shell denies notifications
// A fake push service in the page: subscribe gives a fixed subscription made with the key it was given.
const fake = () => {
  let sub = null;
  const mk = (k) => ({ endpoint: "https://push.example/fake", options: { applicationServerKey: k.buffer ?? k }, toJSON: () => ({ endpoint: "https://push.example/fake", keys: { p256dh: "p", auth: "a" } }), unsubscribe: async () => ((sub = null), true) });
  PushManager.prototype.subscribe = async function (o) { return (sub = mk(new Uint8Array(o.applicationServerKey))); };
  PushManager.prototype.getSubscription = async () => sub;
};
for (const [name, vp] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]]) {
  const phone = name === "phone";
  settings = settings.map((s) => ({ ...s, value: s.key === "push_done" ? 0 : s.value })); calls.length = 0;
  const ctx = await br.newContext({ viewport: vp, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1 });
  await ctx.grantPermissions(["notifications"], { origin: new URL(url).origin });
  await ctx.addInitScript(fake);
  const p = await ctx.newPage();
  const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
  const cdp = await ctx.newCDPSession(p); await cdp.send("ServiceWorker.enable");
  let regId; cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => { regId = e.registrations.at(-1)?.registrationId; });
  await p.goto(url); await p.getByText("Ada").first().waitFor();
  await p.waitForFunction(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.active));
  await p.getByRole("button", { name: "Settings" }).first().click(); await p.locator("dialog[open]").waitFor();
  if (phone) await p.locator("#set-go-notifications").click(); else await p.locator("#set-go-notifications").click();
  const sw = p.locator("#set-notify");
  if (process.env.DEBUG) console.log("perm0", await p.evaluate(() => Notification.permission));
  await sw.waitFor();
  ok((await p.locator("label[for=set-notify] b").textContent()) === "Push notifications on this device", `${name}: the switch is the push one`);
  ok(await p.locator("#set-push-test").count() === 0 && await p.locator("#set-push_reply").count() === 0, `${name}: types and test hidden while off`);
  if (shots) await p.screenshot({ path: path.join(shots, `${name}-1-off.png`) });
  await sw.click();
  await p.locator("#set-push-test").waitFor();
  if (process.env.DEBUG) console.log("perm1", await p.evaluate(() => Notification.permission));
  ok(await called((c) => c.startsWith("PUT /api/push/subscription") && c.includes("push.example")), `${name}: subscription sent to the server`);
  ok(await p.evaluate(() => localStorage.getItem("push")) === "on", `${name}: flag kept`);
  ok(await p.locator("#set-push_approval").isChecked() && !(await p.locator("#set-push_done").isChecked()), `${name}: four types, server values`);
  await p.locator("#set-push_done").click();
  await p.waitForFunction(() => document.querySelector("#set-push_done")?.checked);
  ok(await called((c) => c === 'PUT /api/settings {"push_done":true}'), `${name}: a type saves on change`);
  if (shots) await p.screenshot({ path: path.join(shots, `${name}-2-on.png`) });
  await p.locator("#set-push-test").click();
  await p.getByText("Test sent to 1 device.").waitFor();
  ok(await p.locator("#set-push-test").isDisabled(), `${name}: test button waits 10 s`);
  if (shots) await p.screenshot({ path: path.join(shots, `${name}-3-test-sent.png`) });
  // The real worker shows the push and a click opens the chat.
  if (process.env.DEBUG) console.log("reg", regId, await p.evaluate(() => Notification.permission));
  const worker = ctx.serviceWorkers()[0]; await worker.evaluate(() => { self.told = 0; const show = registration.showNotification.bind(registration); registration.showNotification = async (...a) => { await show(...a); self.told++; }; });
  await cdp.send("ServiceWorker.deliverPushMessage", { origin: new URL(url).origin, registrationId: regId, data: JSON.stringify({ k: "approval", chat: "b1" }) });
  for (let i = 0; i < 200 && !(await worker.evaluate(() => self.told)); i++) await p.waitForTimeout(50); // the list is read only then: Chrome forgets a notification that is being shown meanwhile
  const n = await p.evaluate(async () => (await (await navigator.serviceWorker.getRegistration()).getNotifications()).map((x) => [x.title, x.body, x.tag, x.data]));
  if (process.env.DEBUG) console.log(JSON.stringify(n));
  ok(JSON.stringify(n) === JSON.stringify([["Approval needed", "Open SuperBot to read it.", "approval-b1", { chat: "b1" }]]), `${name}: the worker shows a generic notification`);
  // Off: the browser and the server forget this device.
  await sw.click();
  await p.locator("#set-push-test").waitFor({ state: "detached" });
  ok(await called((c) => c.startsWith("DELETE /api/push/subscription")) && await p.locator("#set-push-test").count() === 0, `${name}: off removes the device`);
  // Presence goes out when the page loses focus.
  await p.evaluate(() => dispatchEvent(new Event("blur")));
  ok(await called((c) => c.startsWith("POST /api/presence")), `${name}: presence sent`);
  ok(errs.length === 0, `${name}: no page errors ${errs.join(";")}`);
  await ctx.close();
}
// A browser without push (iOS Safari tab): the hint and the old switch.
{
  const ctx = await br.newContext({ viewport: { width: 390, height: 844 }, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15" });
  await ctx.addInitScript(() => { delete window.PushManager; });
  const p = await ctx.newPage(); await p.goto(url); await p.getByText("Ada").first().waitFor();
  await p.getByRole("button", { name: "Settings" }).first().click(); await p.locator("#set-go-notifications").click();
  ok((await p.locator("label[for=set-notify]").textContent()).includes("Share → Add to Home Screen") && await p.locator("label[for=set-notify] b").textContent() === "Browser notifications", "no PushManager: install hint, local switch");
  if (shots) await p.screenshot({ path: path.join(shots, "phone-4-ios-tab.png") });
  await ctx.close();
}
await br.close(); srv.close();
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
