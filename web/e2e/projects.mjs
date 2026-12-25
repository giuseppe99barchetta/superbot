// Projects (ADR 0023) against REAL botds in isolated HOME/DATA folders (never production), with a fake `claude`, and two browsers side by side.
// BOTD = path of the botd binary; PW = path of playwright; AXE = axe.min.js (optional); SHOTS = screenshot folder (optional). Needs `npm run build`.
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import { DatabaseSync } from "node:sqlite";
const { chromium } = await import(process.env.PW ?? "playwright");
const PASS = "pw-real-test", shots = process.env.SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : x); };
const until = async (what, f) => { let v; for (let i = 0; i < 160; i++) { v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error("timed out: " + what); };
const br = await chromium.launch(), errors = [];
const nth = (n) => `t${String(n).padStart(7, "0")}`;

async function server(bots) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "projects-"));
  fs.mkdirSync(`${root}/bin`); fs.mkdirSync(`${root}/code/app`, { recursive: true }); fs.mkdirSync(`${root}/code/site`);
  fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash
IFS= read -r L; printf '%s' "$L" | jq -r .message.content >> "$FAKE_DIR/prompts"
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Done."}]}}'; echo '{"type":"result","is_error":false}'
`, { mode: 0o755 });
  const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const url = `http://127.0.0.1:${port}`;
  const s = { root, url, child: null };
  s.db = (f) => { const db = new DatabaseSync(`${root}/data/app.sqlite`); db.exec("PRAGMA busy_timeout=5000"); try { return f(db); } finally { db.close(); } };
  s.up = async () => {
    s.child = spawn(process.env.BOTD, [], { env: { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, FAKE_DIR: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", WEB_DIR: new URL("../dist", import.meta.url).pathname }, stdio: "ignore" });
    await until("botd", () => fetch(`${url}/api/session`).then((r) => r.ok, () => false));
  };
  s.down = async () => { s.child.kill(); if (s.child.exitCode === null) await new Promise((r) => s.child.once("exit", r)); };
  await s.up();
  s.db((db) => {
    db.exec("UPDATE bots SET name = 'Lead' WHERE primary_bot = 1");
    for (let i = 1; i < bots; i++) db.prepare("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES (?, ?, '#f59e0b', 'bean', 'claude', ?)").run(nth(i), `Bot ${i}`, Date.now());
  });
  for (let i = 1; i < bots; i++) { fs.mkdirSync(`${root}/data/bots/${nth(i)}`, { recursive: true }); fs.writeFileSync(`${root}/data/bots/${nth(i)}/MEMORY.md`, "# Bot\n"); }
  /** A past request and a task it had, done in `dir`. */
  s.past = (text, dir) => s.db((db) => {
    const lead = db.prepare("SELECT id FROM bots WHERE primary_bot = 1").get().id, at = Date.now() - 60_000;
    const put = (bot, role, from, thread) => Number(db.prepare("INSERT INTO messages (bot_id, role, text, status, from_bot, created_at, thread_id) VALUES (?, ?, ?, 'done', ?, ?, ?)").run(bot, role, text, from, at, thread).lastInsertRowid);
    const thread = put(lead, "user", null, null); db.prepare("UPDATE messages SET thread_id = id WHERE id = ?").run(thread);
    const task = put(nth(1), "peer", lead, thread);
    db.prepare("INSERT INTO tasks (id, bot_id, asker_id, status, title, dir, created_at, started_at, finished_at, priority) VALUES (?, ?, ?, 'done', ?, ?, ?, ?, ?, 0)").run(task, nth(1), lead, `Task of ${text}`, dir, at, at, at + 1000);
    return { thread, task };
  });
  return s;
}
/** A device: its own storage (`keep` is there from before), logged in. */
async function device(s, o = {}, keep = {}, before) {
  // no service worker: now and then Playwright doesn't see a request of a page it controls, and `route` can't hold it
  const c = await br.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce", serviceWorkers: "block", ...o }), p = await c.newPage(); p.setDefaultTimeout(15000);
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.addInitScript((k) => { for (const [n, v] of Object.entries(k)) if (localStorage.getItem(n) === null) localStorage.setItem(n, v); }, keep);
  await before?.(p);
  await p.goto(s.url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".nav-item").first().waitFor();
  p.call = (method, u, body) => p.evaluate(async ([method, u, body]) => { const r = await fetch(u, { method, headers: { "x-requested-with": "SuperBot", "content-type": "application/json" }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; }, [method, u, body]);
  p.kept = () => p.evaluate(() => JSON.stringify(Object.entries(localStorage).filter(([k]) => k === "projects.v1" || k.startsWith("plan:")).sort()));
  p.projects = async () => (await p.call("GET", "/api/projects")).projects;
  return p;
}
const workspace = async (p) => { await p.getByTitle("Workspace").click(); await p.locator(".workspace h1").waitFor(); };
const openProject = async (p, name) => { await p.locator(".pl button", { hasText: name }).click(); await p.locator(".ph h2", { hasText: name }).waitFor(); };
const shot = async (p, n) => { if (shots) { await p.waitForTimeout(250); await p.screenshot({ path: `${shots}/${n}.png` }); } };
const axe = async (p, what, where = "body") => {
  if (!process.env.AXE) return;
  await p.addScriptTag({ path: process.env.AXE }); await p.waitForTimeout(250);
  const v = await p.evaluate(async (w) => (await window.axe.run(document.querySelector(w), { rules: { "aria-allowed-role": { enabled: false }, "heading-order": { enabled: false }, region: { enabled: false } } })).violations.map((x) => `${x.id}: ${x.nodes.slice(0, 2).map((n) => n.html.slice(0, 160)).join(" | ")}`), where);
  ok(!v.length, `axe: ${what}`, v.join("; "));
};
const wide = async (p, what) => ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".view-body")].every((e) => e.scrollWidth <= e.clientWidth + 1)), `nothing wider than the screen: ${what}`);
const targets = async (p, sel, what) => { const small = await p.locator(sel).evaluateAll((l) => l.filter((e) => e.checkVisibility() && e.getBoundingClientRect().height < 44).map((e) => `${e.getAttribute("aria-label") ?? e.textContent.trim().slice(0, 30)} ${Math.round(e.getBoundingClientRect().height)}`)); ok(!small.length, `44 px to touch: ${what}`, small.join(", ")); };

const old = (name, o = {}) => ({ name, bots: [], files: [], tasks: [], ...o });
const plan = JSON.stringify([{ instruction: "Write it", bot: nth(1), after: -1 }, { instruction: "Check it", bot: "", after: 0 }]);
const keeps = (list, plans = {}) => ({ "projects.v1": JSON.stringify(list), ...Object.fromEntries(Object.entries(plans).map(([k, v]) => [`plan:${k}`, v])) });

// AC2-5: projects kept in browsers
async function imports() {
  const s = await server(3);
  try {
    const { thread, task } = s.past("[Project · Alpha]\n\nThe old shared chat", `${s.root}/ws`);
    await s.down(); fs.cpSync(`${s.root}/data/app.sqlite`, `${s.root}/before.sqlite`); await s.up();
    const A = keeps([old("Alpha", { memory: "Goal one", bots: [nth(1), "gone0001"], files: [{ bot: nth(1), area: "workspace", path: "docs/a.md" }, { nonsense: 1 }], tasks: [task, 999999] }), old("Beta", { memory: "Beta from A" }), old("Gamma"), old("Delta", { memory: "same" })], { Alpha: plan });
    const B = keeps([old("Beta", { memory: "Beta from B" }), old("Gamma", { memory: "Only B wrote this" }), old("Delta", { memory: "same" })]);
    let came = 0; const count = (p) => p.on("response", (r) => { if (r.url().endsWith("/projects/import")) came++; });
    const [a, b] = await Promise.all([device(s, {}, A, count), device(s, {}, B, count)]);
    await until("all came in", () => came === 7); // five projects are there before the last two are in
    const list = await a.projects(), by = (n) => list.filter((p) => p.name.startsWith(n));
    ok(by("Alpha").length === 1 && by("Alpha")[0].notes === "Goal one" && by("Alpha")[0].plan?.length === 2 && by("Alpha")[0].files.length === 1 && by("Alpha")[0].bots.length === 2, "two browsers at once: notes, workflow, files and Bots came", JSON.stringify(by("Alpha")));
    ok(by("Beta").map((p) => p.notes).sort().join() === "Beta from A,Beta from B", "different notes with one name: two projects, no text lost");
    ok(by("Gamma").length === 1 && by("Gamma")[0].notes === "Only B wrote this" && by("Delta").length === 1, "empty or equal notes: one project");
    ok((await a.call("GET", "/api/projects")).threads[thread] === by("Alpha")[0].id, "its linked task, and the old project chat, are in it");
    await workspace(a); await a.locator(".from").waitFor(); const said = await a.locator(".from").innerText();
    ok(/now on the server for all your devices: Alpha, /.test(said) && /1 file, 1 task/.test(said), "it says what came and what didn't", said); await shot(a, "import-1280-light");
    await openProject(a, "Alpha"); await a.locator(".rq", { hasText: /The old shared chat|\[Project · Alpha\]/ }).waitFor(); ok(true, "the old chat is on its page");
    ok(!(await a.locator(".bt").innerText()).includes("gone0001"), "a deleted Bot isn't shown");
    await a.locator(".rq li > button").first().click(); await a.locator(".messages", { hasText: "The old shared chat" }).waitFor(); ok(true, "AC15: old project messages can be read in the chat");
    // AC3: changed on the server, then the browsers open again
    const alpha = by("Alpha")[0], delta = by("Delta")[0], gamma = by("Gamma")[0];
    await a.call("PATCH", `/api/projects/${alpha.id}`, { revision: alpha.revision, name: "Alpha two", notes: "New goal" });
    await a.call("PATCH", `/api/projects/${delta.id}`, { revision: delta.revision, archived: true });
    await a.call("PATCH", `/api/projects/${gamma.id}`, { revision: gamma.revision, notes: "" });
    const sum = async () => JSON.stringify((await a.projects()).map((p) => [p.id, p.name, p.notes, !!p.archivedAt]).sort()), was = await sum();
    let sent = 0; for (const p of [a, b]) p.on("response", (r) => { if (r.url().endsWith("/projects/import")) sent++; });
    await Promise.all([a.reload(), b.reload()]); await until("sent again", () => sent === 7); await workspace(a);
    ok(await sum() === was && !await a.locator(".from").count(), "opened again after a rename, an archive and new notes: nothing comes back, nothing is said");
    // AC2, cut half way: the first goes, the second gets no answer
    let n = 0; const c = await device(s, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, keeps([old("One"), old("Two"), old("Three")]), (p) => p.route("**/projects/import", (r) => (++n === 2 ? r.abort() : r.continue())));
    await workspace(c); await c.locator(".from", { hasText: "2 projects are still only in this browser" }).waitFor(); await shot(c, "import-cut-390-light"); await wide(c, "the news, 390");
    ok(!(await c.projects()).some((p) => p.name === "Two"), "no answer: it says so"); await c.reload(); await until("the others came", async () => (await c.projects()).filter((p) => ["One", "Two", "Three"].includes(p.name)).length === 3); ok(true, "and sends them at the next start, once each");
    const d = await device(s, {}, { "projects.v1": "[{oops" }); await workspace(d); await d.locator(".from", { hasText: "Can't read the projects kept in this browser" }).waitFor();
    ok(await d.kept() === JSON.stringify([["projects.v1", "[{oops"]]), "unreadable: told, and left as it is");
    // AC5: the server goes back to a backup from before the projects
    await s.down(); for (const x of ["-wal", "-shm"]) fs.rmSync(`${s.root}/data/app.sqlite${x}`, { force: true }); fs.cpSync(`${s.root}/before.sqlite`, `${s.root}/data/app.sqlite`); await s.up();
    const back = async (p) => { await p.goto(s.url); await p.locator("#login-password, .nav-item").first().waitFor(); if (await p.locator("#login-password").count()) { await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); } await p.locator(".nav-item").first().waitFor(); };
    await back(a); await back(b); await until("they are back", async () => (await a.projects()).length === 5); ok((await a.projects()).find((p) => p.name === "Alpha")?.notes === "Goal one", "after an old backup: they come back from the browsers");
    const same = (k) => JSON.stringify(Object.entries(k).sort());
    ok(await a.kept() === same(A) && await b.kept() === same(B), "AC4: what the browsers keep is the same, byte for byte");
  } finally { await s.down(); fs.rmSync(s.root, { recursive: true, force: true }); }
}

// AC9, 14-16 and the pages
async function work() {
  const s = await server(5);
  try {
    const one = s.past("Fix the importer", `${s.root}/code/app`), two = s.past("Write the site", `${s.root}/code/site`);
    const [a, m] = await Promise.all([device(s), device(s, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "dark" })]);
    // From the composer, by keyboard: a new project, and the message goes in it
    await a.locator(".composer .to.pp").focus(); await a.keyboard.press("Enter"); const menu = a.locator(".th-menu:popover-open"); await menu.waitFor();
    ok(await until("focus", () => a.evaluate(() => document.activeElement?.textContent === "No project")), "the menu opens on what is chosen"); await axe(a, "the menu, light", ".dock"); await shot(a, "menu-1280-light");
    await a.keyboard.press("Escape"); ok(await a.evaluate(() => document.activeElement?.classList.contains("pp")), "Esc closes it, the focus is back");
    await a.keyboard.press("Enter"); await until("focus in the menu", () => menu.evaluate((e) => e.contains(document.activeElement)).catch(() => false)); await a.keyboard.press("End"); await a.keyboard.press("Enter"); await a.locator(".np[open]").waitFor(); await axe(a, "New project, light", ".np");
    await a.keyboard.type("Shop"); await a.keyboard.press("Enter"); await a.locator(".to.pp", { hasText: "Shop" }).waitFor(); await a.locator(".np[open]").waitFor({ state: "detached" });
    ok(!(await a.locator(".msg.you", { hasText: "Shop" }).count()) && !(await a.projects())[0].requests, "Create sends no message"); await shot(a, "composer-1280-light");
    await a.reload(); await a.locator(".to.pp", { hasText: "Shop" }).waitFor(); ok(true, "the choice survives a reload");
    const area = a.locator(".composer textarea"); await area.fill("Sell the first thing"); await a.keyboard.press("Enter"); await a.locator(".to.pp", { hasText: "No project" }).waitFor(); ok(true, "sent: the next one starts in no project");
    const shop = (await a.projects()).find((p) => p.name === "Shop"); ok(await until("its request", async () => (await a.projects()).find((p) => p.id === shop.id).requests === 1), "the request is in it");
    // AC9: moved here, seen on the phone without a reload; Undo forgets the choice
    await workspace(m); await openProject(m, "Shop"); await m.locator(".rq", { hasText: "Sell the first thing" }).waitFor();
    await a.locator(".th-tag, .th-label", { hasText: "Fix the importer" }).first().click().catch(() => {});
    await a.locator(".to[popovertarget='th-menu-to']").click(); await a.locator("#th-menu-to li button", { hasText: "Fix the importer" }).click();
    await a.locator(".to.pp").click(); await a.locator(".th-menu:popover-open li button", { hasText: "Shop" }).click(); await a.locator(".toast", { hasText: "Moved to Shop" }).waitFor();
    await m.locator(".rq", { hasText: "Fix the importer" }).waitFor(); ok(true, "AC9: moved in a chat, it shows on the other device");
    const stats = async () => (await a.call("GET", "/api/stats?days=1")).groups.project.map((g) => g.name).join(); ok((await stats()).includes("Shop"), "and in Statistics", await stats());
    await a.keyboard.press("Alt+4"); await a.evaluate(() => 0); await a.getByTitle("Bridge").click(); await a.keyboard.press("Alt+4"); await a.locator(".tl-row1", { hasText: "Task of Fix the importer" }).first().click(); await a.locator(".tk .facts", { hasText: "Shop" }).waitFor(); ok(true, "and on its task"); await shot(a, "task-1280-light");
    await a.locator(".toast", { hasText: "Moved to Shop" }).getByRole("button", { name: "Undo" }).click(); await m.locator(".rq", { hasText: "Fix the importer" }).waitFor({ state: "detached" });
    ok(s.db((db) => db.prepare("SELECT count(*) n FROM thread_project WHERE thread_id = ?").get(one.thread).n) === 0, "Undo: gone there too, and as if nobody had decided");
    // On the phone, moved from the page
    await targets(m, ".workspace :is(.view-body button, .view-body textarea, .view-body input)", "the project's page"); await wide(m, "a project, 390"); await axe(m, "a project, dark, phone", "#main"); await shot(m, "progetto-390-dark");
    await m.locator(".rq .btn-icon").first().click(); await m.locator(".th-menu:popover-open").waitFor(); const box = await m.locator(".th-menu:popover-open").boundingBox(); ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844, "the menu of a row is all on the screen"); await targets(m, ".th-menu:popover-open button", "that menu"); await shot(m, "menu-390-dark"); await m.keyboard.press("Escape");
    // AC14: notes on two devices
    await workspace(a); await openProject(a, "Shop"); const na = a.locator("#pn"), nm = m.locator("#pn");
    await na.fill("Cheap things only"); await na.blur(); await until("the phone follows", async () => (await nm.inputValue()) === "Cheap things only"); ok(true, "notes: saved by themselves, and the other device follows");
    await m.route("**/api/projects/*", async (r) => { if (r.request().method() === "PATCH") await new Promise((w) => setTimeout(w, 700)); await r.continue(); });
    await nm.focus(); await nm.fill("From the phone"); await nm.blur(); await na.fill("From the desk"); await na.blur(); await m.locator(".clash").waitFor(); await m.unroute("**/api/projects/*");
    ok(await nm.inputValue() === "From the phone" && (await m.locator(".clash").innerText()).includes("From the desk"), "AC14: both texts are there"); await axe(m, "two notes, dark, phone", "#main"); await targets(m, ".clash button", "the choice"); await m.locator(".clash").scrollIntoViewIfNeeded(); await shot(m, "note-conflitto-390-dark");
    await m.reload(); await m.locator(".clash").waitFor(); ok(await nm.inputValue() === "From the phone", "even after a reload"); await m.getByRole("button", { name: "Keep mine" }).click(); await until("the desk follows", async () => (await na.inputValue()) === "From the phone"); ok(true, "Keep mine: it is saved");
    // Written and left at once: it goes to the right project
    await a.call("POST", "/api/projects", { name: "Other" }); await na.fill("Shop's own"); await a.getByRole("button", { name: "All projects" }).click(); await openProject(a, "Other"); ok(await na.inputValue() === "", "another project has its own notes");
    await until("saved in Shop", async () => (await a.projects()).find((p) => p.name === "Shop").notes === "Shop's own"); ok((await a.projects()).find((p) => p.name === "Other").notes === "", "left while writing: saved in the right one");
    // Folder: past requests only if asked, and only for what was seen
    await a.getByRole("button", { name: "Choose a folder" }).click(); await a.getByLabel("Folder on the server").fill("/no/such/place"); { const o = (await a.projects()).find((p) => p.name === "Other"); await m.call("PATCH", `/api/projects/${o.id}`, { revision: o.revision, files: [{ bot: nth(1), area: "workspace", path: "docs/plan.md" }] }); } await a.locator(".fl", { hasText: "docs/plan.md" }).waitFor(); ok(await a.getByLabel("Folder on the server").inputValue() === "/no/such/place", "changed on another device: the form being filled stays open"); await a.locator(".fd").getByRole("button", { name: "Save" }).click(); await a.locator(".fd [role=alert]").waitFor(); ok(true, "a folder that isn't there: said");
    await axe(a, "choosing a folder, light", "#main"); await shot(a, "cartella-1280-light"); await a.locator(".fd li button", { hasText: "code/app" }).click(); const offer = a.locator("aside .notice"); await offer.waitFor(); ok((await offer.innerText()).includes("1 earlier request worked in"), "it counts the past requests");
    const other = (await a.projects()).find((p) => p.name === "Other"); await m.call("PATCH", `/api/projects/${other.id}`, { revision: other.revision, folder: `${s.root}/code/site` }); await a.locator(".fp", { hasText: "code/site" }).waitFor();
    await offer.getByRole("button", { name: "Add it" }).click(); await offer.locator(":scope", { hasText: "changed meanwhile" }).waitFor(); let now = (await a.call("GET", "/api/projects")).threads; ok(!now[one.thread] && !now[two.thread] && (await offer.innerText()).includes("“site”"), "changed since: nothing is added, and it asks again for the new folder"); await shot(a, "adopt-1280-light");
    await offer.getByRole("button", { name: "Add them" }).click(); await a.locator(".rq", { hasText: "Write the site" }).waitFor(); now = (await a.call("GET", "/api/projects")).threads; ok(now[two.thread] === other.id && !now[one.thread], "confirmed: only that folder's");
    // Bots, workflow
    await a.locator(".bt button", { hasText: "Bot 1" }).click(); await a.locator(".bt button", { hasText: "Bot 2" }).click(); await until("two Bots", async () => (await a.projects()).find((p) => p.name === "Other").bots.length === 2); ok(true, "two quick clicks: both Bots are in");
    await a.locator(".workspace nav button", { hasText: "Workflows" }).click(); await a.getByLabel("Step 1 instructions").fill("Draw the logo"); await a.getByRole("button", { name: "Save", exact: true }).click(); await a.locator(".toast", { hasText: "Workflow saved" }).waitFor();
    ok((await a.projects()).find((p) => p.name === "Other").plan[0].instruction === "Draw the logo" && !(await a.kept()).includes("plan:"), "the workflow is on the server, not in the browser");
    await a.reload(); await workspace(a); await openProject(a, "Other"); await a.locator(".workspace nav button", { hasText: "Workflows" }).click(); ok(await a.getByLabel("Step 1 instructions").inputValue() === "Draw the logo", "and it is there after a reload"); await axe(a, "workflows, light", "#main"); await shot(a, "workflow-1280-light");
    await a.getByRole("button", { name: "Run 1 step" }).click(); await a.locator(".toast", { hasText: "Workflow queued" }).waitFor(); await a.locator(".workspace nav button", { hasText: "Projects" }).click(); await a.locator(".rq", { hasText: "Draw the logo" }).or(a.locator(".rq li:nth-child(2)")).first().waitFor(); ok(true, "run: its request is in the project");
    // AC15
    const text = await a.locator("#main").innerText(); ok(!/Link recent task|Server copies|Shared memory|Team chat|Unlink/i.test(text) && await a.getByLabel("Current project").count() === 0, "AC15: the old parts are gone");
    await axe(a, "a project, light", "#main"); await wide(a, "a project, 1280"); await shot(a, "progetto-1280-light");
    // Archive, a name taken, restore
    await a.getByRole("button", { name: "Archive", exact: true }).click(); await a.locator(".arch").waitFor(); await a.call("POST", "/api/projects", { name: "other" }); await a.locator(".arch summary").click(); await a.getByRole("button", { name: "Restore Other" }).click(); await a.locator(".toast", { hasText: "There is already a project named" }).waitFor(); ok(true, "restore with its name taken: it says so");
    await axe(a, "the list, light", "#main"); await shot(a, "elenco-1280-light"); await a.emulateMedia({ colorScheme: "dark" }); await axe(a, "the list, dark", "#main"); await shot(a, "elenco-1280-dark");
    // The phone's Back
    await m.locator(".workspace nav button", { hasText: "Files" }).click(); await m.locator(".view-body select").first().waitFor(); await m.goBack(); await m.locator(".ph h2").waitFor(); await m.goBack(); await m.locator(".pl").waitFor(); ok(true, "phone: Back goes from Files to the project, then to the list"); await wide(m, "the list, 390"); await targets(m, ".view-body button", "the list"); await shot(m, "elenco-390-dark"); await m.goBack(); await m.getByTitle("Workspace").waitFor(); ok(await m.getByTitle("Workspace").isVisible(), "then out");
  } finally { await s.down(); fs.rmSync(s.root, { recursive: true, force: true }); }
}

// AC14, the hard ways: two tabs of one browser, and a backup restored under a text not saved yet
async function drafts() {
  const s = await server(2);
  try {
    const a = await device(s), { id } = await a.call("POST", "/api/projects", { name: "Shop" }), get = async () => (await a.projects()).find((p) => p.id === id);
    const b = await a.context().newPage(); b.setDefaultTimeout(15000); b.on("pageerror", (e) => errors.push(String(e))); await b.goto(s.url);
    const patch = "**/api/projects/*", open = async (p) => { await workspace(p); await openProject(p, "Shop"); return p.locator("#pn"); }, kept = () => a.evaluate(() => Object.entries(localStorage).filter(([k, v]) => k.startsWith("notes:") && "text" in JSON.parse(v)).length);
    const [na, nb] = await Promise.all([open(a), open(b)]);
    let go; const held = new Promise((r) => (go = r)); await a.route(patch, async (r) => { await held; await r.continue(); }); await b.route(patch, (r) => r.abort());
    await na.fill("From tab A"); await na.blur(); await nb.fill("From tab B"); await nb.blur(); await b.getByText("This browser keeps them.").waitFor();
    go(); await until("A is saved", async () => (await get()).notes === "From tab A"); await until("A drops its own", async () => await kept() === 1); ok(true, "two tabs: one is saved, the draft of the other stays");
    await a.unroute(patch); await b.unroute(patch); await b.reload(); await open(b); await b.locator(".clash").waitFor();
    ok(await nb.inputValue() === "From tab B" && (await b.locator(".clash").innerText()).includes("From tab A"), "after a reload both texts are there"); await b.getByRole("button", { name: "Keep mine" }).click(); await until("saved", async () => (await get()).notes === "From tab B" && await kept() === 0); ok(true, "chosen: nothing is left behind");
    // A draft that failed here is taken over by a tab opened after; then the notes go back, or on: the old draft never comes again
    let c = b, sent = 0; const count = (p) => p.on("request", (r) => { if (r.method() === "PATCH") sent++; }); count(a);
    const fails = (r) => (r.request().method() === "PATCH" ? r.abort() : r.continue());
    for (const last of ["online", "new"]) {
      await na.fill("online"); await na.blur(); await until("online", async () => (await get()).notes === "online" && await kept() === 0);
      await a.route(patch, fails); await na.fill("draft"); await na.blur(); await a.getByText("This browser keeps them.").waitFor();
      await c.close(); c = await a.context().newPage(); c.setDefaultTimeout(15000); await c.goto(s.url); const nc = await open(c); await until("taken over", async () => (await get()).notes === "draft" && await kept() === 0);
      ok(await until("A lets go", async () => await na.inputValue() === "draft" && !(await a.getByText("This browser keeps them.").count())), `${last}: a tab opened after saves the draft, the first lets it go`);
      await nc.fill(last); await nc.blur(); await until("the last text", async () => (await get()).notes === last); await a.unroute(patch); sent = 0; count(c);
      await a.context().setOffline(true); await a.waitForTimeout(100); await a.context().setOffline(false); await until("A follows", async () => await na.inputValue() === last);
      await a.reload(); await open(a); await c.reload(); await open(c); await a.waitForTimeout(700);
      ok(sent === 0 && (await get()).notes === last && await na.inputValue() === last && !(await a.locator(".clash").count()) && !(await c.locator(".clash").count()), `${last}: back on line and opened again, nothing is written or asked`, `${sent} PATCH, ${(await get()).notes}`);
    }
    await c.close();
    // Saved, but the answer is lost; another device puts the notes back
    await a.route(patch, async (r) => { if (r.request().method() !== "PATCH") return r.continue(); await r.fetch(); await r.abort(); });
    await na.fill("no answer"); await na.blur(); await a.getByText("This browser keeps them.").waitFor(); await a.unroute(patch); const lost = await get(); ok(lost.notes === "no answer", "the answer is lost, the text arrived");
    await a.call("PATCH", `/api/projects/${id}`, { revision: lost.revision, notes: "new" }); await a.reload(); await open(a); await a.locator(".clash").waitFor();
    ok((await get()).notes === "new" && await na.inputValue() === "no answer", "put back elsewhere: asked, not written again"); await a.getByRole("button", { name: "Use the others" }).click(); await until("settled", async () => await kept() === 0);
    await na.fill("From tab B"); await na.blur(); await until("saved", async () => (await get()).notes === "From tab B");
    // A backup, then two more texts here: one saved, one not
    s.db((db) => db.exec(`VACUUM INTO '${s.root}/before.sqlite'`)); await a.reload(); await open(a);
    await na.fill("New base"); await na.blur(); await until("the new base", async () => (await get()).notes === "New base"); await a.route(patch, (r) => r.abort()); await na.fill("Draft"); await na.blur(); await a.getByText("This browser keeps them.").waitFor();
    await s.down(); for (const x of ["-wal", "-shm"]) fs.rmSync(`${s.root}/data/app.sqlite${x}`, { force: true }); fs.cpSync(`${s.root}/before.sqlite`, `${s.root}/data/app.sqlite`); await s.up(); await a.unroute(patch);
    await a.goto(s.url); await a.locator("#login-password, .nav-item").first().waitFor(); if (await a.locator("#login-password").count()) { await a.locator("#login-password").fill(PASS); await a.locator("button.go").click(); } await open(a); await a.locator(".clash").waitFor();
    ok((await get()).notes === "From tab B" && await na.inputValue() === "Draft", "after a restore: the server's notes are not replaced without asking");
  } finally { await s.down(); fs.rmSync(s.root, { recursive: true, force: true }); }
}

// AC13: a name is enough, at every size
async function sizes() {
  for (const bots of [10, 30]) {
    const s = await server(bots);
    try {
      for (const [w, h] of [[320, 568], [390, 844], [440, 956], [1280, 800], [1920, 1080]]) {
        const touch = w < 700, p = await device(s, { viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch }), name = `P ${w}`, tag = `${w} px, ${bots} Bots`;
        await workspace(p); await p.getByRole("button", { name: "New project" }).click(); const dlg = p.locator(".np[open]"), go = dlg.getByRole("button", { name: "Create" }); await dlg.waitFor();
        const seen = async () => { const b = await go.boundingBox(); return b && b.x >= 0 && b.x + b.width <= w && b.y + b.height <= (touch ? h * 0.55 : h); };
        ok(await seen(), `${tag}: Create is in sight${touch ? ", above the keyboard" : ""}`);
        await dlg.getByLabel("Name").fill(name); await go.click(); await p.locator(".ph h2", { hasText: name }).waitFor();
        await p.getByRole("button", { name: "All projects" }).click(); await p.getByRole("button", { name: "New project" }).click(); ok(await dlg.getByLabel("Name").inputValue() === "", `${tag}: opened again, empty`); await dlg.getByLabel("Name").fill(name.toLowerCase()); await go.click(); await dlg.getByRole("alert").waitFor();
        ok(await dlg.getByLabel("Name").inputValue() === name.toLowerCase() && await seen(), `${tag}: refused, the name stays`); await wide(p, tag);
        if (bots === 30 && w === 320) await shot(p, "nuovo-320-light");
        await p.context().close();
      }
    } finally { await s.down(); fs.rmSync(s.root, { recursive: true, force: true }); }
  }
}

// A workflow sent without an answer comes back with its page: saved, it never replaces what another device wrote meanwhile without asking
async function flows() {
  const s = await server(2);
  try {
    const a = await device(s), { id } = await a.call("POST", "/api/projects", { name: "Shop" }), get = async () => (await a.projects()).find((p) => p.id === id);
    const saved = async () => (await get()).plan.map((x) => x.instruction).join(), remote = async (text) => { const r = await a.call("PATCH", `/api/projects/${id}`, { revision: (await get()).revision, plan: [{ instruction: text, bot: "", after: -1 }], bots: [nth(1)] }); if (r.status !== 200) throw new Error(JSON.stringify(r)); };
    const tab = (name) => a.locator(".workspace nav button", { hasText: name }).click(), step = a.getByLabel("Step 1 instructions"), save = a.getByRole("button", { name: "Save", exact: true }), asked = a.getByText("Replace the workflow of Shop?");
    const back = async () => { await tab("Workflows"); await step.waitFor(); return step.inputValue(); }, asks = async () => { await save.click(); return asked.waitFor({ timeout: 2000 }).then(() => true, () => false); };
    await remote("first"); await workspace(a); await openProject(a, "Shop"); await tab("Workflows"); await until("the server's", async () => (await step.inputValue()) === "first");
    let runs = 0; await a.route("**/api/workflows/run", async (r) => { await r.fetch(); runs++; await r.abort(); });
    await step.fill("mine"); for (const n of [1, 2]) { await a.getByRole("button", { name: "Run 1 step" }).click(); await until("no answer", async () => runs === n && await a.getByText("Not sure it started").isVisible()); await tab("Projects"); if (n === 1) ok(await back() === "mine", "no answer: the steps are there again"); }
    await remote("remote edit"); ok(await back() === "mine" && await asks() && await saved() === "remote edit", "tried twice, changed elsewhere, then Save: it asks first", await saved());
    await a.getByRole("button", { name: "Keep editing" }).click(); ok(await saved() === "remote edit" && await step.inputValue() === "mine", "Keep editing: the other device's stays, and so do these steps");
    await tab("Projects"); await back(); await asks(); await a.getByRole("button", { name: "Replace with mine" }).click(); await until("replaced", async () => (await saved()) === "mine"); ok(true, "Replace: only then");
    await tab("Projects"); await remote("first"); await tab("Workflows"); await until("follows the old one", async () => (await step.inputValue()) === "first"); ok(await saved() === "first", "saved, then put back elsewhere to what it was: the page follows, nothing old is left to save");
    await step.fill("again"); await remote("remote edit"); ok(await asks() && await saved() === "remote edit", "never left the page: it asks too"); await a.getByRole("button", { name: "Keep editing" }).click();
    await a.reload(); await workspace(a); await openProject(a, "Shop"); ok(await back() === "remote edit", "after a reload: the server's");
    // Run as it was saved: nothing of one's own to keep, so it follows
    await a.getByRole("button", { name: "Run 1 step" }).click(); await until("no answer", async () => runs === 3 && await a.getByText("Not sure it started").isVisible()); await tab("Projects"); await remote("newer"); await tab("Workflows"); await until("follows", async () => (await step.inputValue()) === "newer"); ok(await saved() === "newer", "sent as it was saved, then changed elsewhere: the page follows");
  } finally { await s.down(); fs.rmSync(s.root, { recursive: true, force: true }); }
}

// The Bridge with one project on show (AC9, AC12): botd's own costs, and a request moved on another device
async function bridge() {
  const s = await server(3);
  try {
    const l = ["Fix the importer", "Write the site", "Ask around", "Old thing"].map((t) => s.past(t, `${s.root}/code`)), costs = [1, 0.5, 0.25, 2];
    s.db((db) => { const lead = db.prepare("SELECT id FROM bots WHERE primary_bot = 1").get().id; const put = db.prepare("INSERT INTO usage (bot_id, harness, msg_id, task_id, input, output, cached, ms, created_at, cost_run) VALUES (?, 'claude', ?, ?, 100, 10, 0, 1000, ?, ?)");
      l.forEach((x, i) => put.run(nth(1), x.task, x.task, Date.now(), costs[i])); put.run(lead, null, null, Date.now(), 0.125); });
    const [a, m] = await Promise.all([device(s), device(s)]), make = async (name, thread) => { const { id } = await a.call("POST", "/api/projects", { name }); await a.call("PUT", `/api/threads/${thread}/project`, { project: id }); return id; };
    const shop = await make("Shop", l[0].thread), site = await make("Site", l[1].thread), old = await make("Old", l[3].thread);
    await a.call("PATCH", `/api/projects/${old}`, { revision: (await a.projects()).find((p) => p.id === old).revision, archived: true });
    await m.getByTitle("Bridge").click(); await m.locator(".br-proj option", { hasText: "Site" }).waitFor({ state: "attached" });
    const read = async (v) => { await m.locator(".br-proj").selectOption(v); await until(`the cost of ${v || "all"}`, async () => !(await m.locator(".nums [data-k=cost]").innerText()).includes("—")); return [+(await m.locator(".nums [data-k=done] b").innerText()), +(await m.locator(".nums [data-k=cost] b").innerText()).replace("$", "")]; };
    const all = await read(""), parts = []; for (const v of [shop, site, "none"]) parts.push(await read(v));
    ok(JSON.stringify([all, ...parts]) === "[[4,3.88],[1,1],[1,0.5],[2,2.38]]", "AC12: tasks and costs of the projects and of none make the total, an archived one is in none", JSON.stringify([all, ...parts]));
    await read(shop); await a.call("PUT", `/api/threads/${l[2].thread}/project`, { project: shop });
    await until("the move", async () => (await m.locator(".nums [data-k=done] b").innerText()) === "2" && (await m.locator(".nums [data-k=cost] b").innerText()) === "$1.25"); ok(true, "AC9: a request moved on another device brings its task and its cost");
    await shot(m, "bridge-1280-light");
  } finally { await s.down(); fs.rmSync(s.root, { recursive: true, force: true }); }
}

const groups = { imports, work, drafts, flows, sizes, bridge }, wanted = process.env.ONLY ? process.env.ONLY.split(",") : Object.keys(groups);
const done = await Promise.allSettled(wanted.map((g) => groups[g]()));
for (const [i, r] of done.entries()) if (r.status === "rejected") { fails++; console.log("FAIL", wanted[i], String(r.reason?.stack ?? r.reason).split("\n").slice(0, 12).join("\n")); }
ok(!errors.length, "no page errors", errors.join("; "));
if (fails && shots) for (const [i, c] of br.contexts().entries()) for (const p of c.pages()) await p.screenshot({ path: `${shots}/fail-${i}.png` }).catch(() => {});
await br.close(); console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
