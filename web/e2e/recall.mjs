// Recall UI against a FAKE /api/recall*: "Memory and files" in Search (hits, snippets as text, View as, open source, Previous/Next),
// refs in a Bot's message as buttons (a fake ref or a URL is not), index state and Rebuild in Settings. Phone and desktop, light and dark.
// PW = path of playwright; SHOTS = screenshot folder (optional). Needs `npm run build` first.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = await import(process.env.PW ?? "playwright");
const dist = new URL("../dist/", import.meta.url).pathname, shots = process.env.SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const json = (r, v, s = 200) => r.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(v));
const bot = (id, name) => ({ id, name, color: "#4aa3ff", shape: "circle", harness: "claude", model: null, effort: null, primary: id === "b1", hidden: false, unread: false, preview: "", working: false, active: 0, pending: [] });
const E = "\uE000", F = "\uE001", T0 = Date.now() - 9e6;
const REFS = ["file:progetto/incarichi/spec.md#L10-20", "chat:b1:41", "task:7#L1-9", "mem:b1#L2-4"];
const botText = `Decided last week, see ${REFS[0]} and \`${REFS[1]}\`, task ${REFS[2]}. Not sources: file:progetto/../../etc/passwd#L1-2, https://example.com/file:progetto/a.md#L1-2, file:x#L1-2.`;
const msgs = [{ id: 40, botId: "b1", role: "user", text: "what did we decide?", question: null, error: false, fromBot: null, replyTo: null, at: T0 }, { id: 41, botId: "b1", role: "bot", text: botText, question: null, error: false, fromBot: null, replyTo: null, at: T0 + 1000 }];
const hit = (n, o) => ({ n, kind: "file", title: "spec.md", at: T0, untrusted: true, visibleTo: ["*"], ...o });
const hitsFor = (as) => as === "b2" ? [hit(1, { ref: REFS[0], snippet: `the ${E}deploy${F} rule` })]
  : [hit(1, { ref: REFS[0], snippet: `the ${E}deploy${F} rule <script>window.pwned=1</script>`, visibleTo: ["*"] }), hit(2, { ref: REFS[3], kind: "memory", title: "Ada memory", botId: "b1", untrusted: false, visibleTo: ["b1"], snippet: `${E}deploy${F} on Friday` }),
    hit(3, { ref: "task:7#L1-9", kind: "task", title: "Ship it", botId: "b1", visibleTo: ["b1"], snippet: `${E}deploy${F} to prod` }), hit(4, { ref: "user#L1-2", kind: "user", title: "About you", untrusted: false, visibleTo: ["user"], snippet: `${E}deploy${F} habits` })];
const CH = { [REFS[0]]: { title: "spec.md", text: "middle part\n\n<b>not bold</b>", prev: "file:progetto/incarichi/spec.md#L1-9", next: "file:progetto/incarichi/spec.md#L21-30" }, "file:progetto/incarichi/spec.md#L1-9": { title: "spec.md", text: "first part", prev: null, next: REFS[0] }, "file:progetto/incarichi/spec.md#L21-30": { title: "spec.md", text: "last part", prev: REFS[0], next: null }, "user#L1-2": { title: "About you", text: "Prefers Italian.", prev: null, next: null } };
let calls, opens, reindexed, status, indexing;
const srv = http.createServer((q, r) => {
  const [u, qs] = q.url.split("?"), sp = new URLSearchParams(qs);
  if (u === "/api/events") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(":\n\n"); return; }
  if (u === "/api/session") return json(r, { password: false, ok: true });
  if (u === "/api/state") return json(r, { me: { name: "G" }, harnesses: ["claude"], defaultHarness: "claude", bots: [bot("b1", "Ada"), bot("b2", "Bob")], paused: {} });
  if (u === "/api/settings") return json(r, { settings: [], telegram: { on: false } });
  if (u === "/api/health") return json(r, { checkedAt: Date.now(), level: "ok", disk: null, mem: null, backup: null, telegram: { on: false, lastOkAt: null }, warnings: [] });
  if (u === "/api/version") return json(r, { commit: "dev", update: null, state: null });
  if (u === "/api/usage") return json(r, []);
  if (u === "/api/search") return json(r, { messages: [{ id: 41, botId: "b1", at: T0, role: "bot", snippet: `${E}deploy${F}` }], tasks: [], memories: [] });
  if (u === "/api/messages/search") return json(r, [{ ...msgs[1], text: "we will deploy on Friday" }]);
  if (u === "/api/recall") { calls.push({ q: sp.get("q"), as: sp.get("as"), kind: sp.get("kind") }); return json(r, { hits: sp.get("q") === "nothing" ? [] : hitsFor(sp.get("as")), took: 3, indexing }); }
  if (u === "/api/recall/open") { opens.push({ ref: sp.get("ref"), as: sp.get("as") }); const c = CH[sp.get("ref")]; return c ? json(r, { ref: sp.get("ref"), kind: "file", at: T0, untrusted: true, ...c }) : json(r, { error: "Not found" }, 404); }
  if (u === "/api/recall/status") return json(r, status);
  if (u === "/api/recall/reindex") { reindexed++; indexing = true; status = { ...status, indexing: true, progress: 12 }; return json(r, { ok: true }, 202); }
  if (u === "/api/bots/b1/messages" && sp.get("around")) return json(r, msgs);
  if (u === "/api/bots/b1/messages") return json(r, msgs);
  if (/\/api\/tasks\/7$/.test(u)) return json(r, { id: 7, bot: "b1", status: "done", title: "Ship it", text: "x", createdAt: T0, startedAt: T0, finishedAt: T0 + 6e4, updatedAt: T0 + 6e4, attempts: 1, nested: false, priority: 0, asker: "user", origin: null, botName: "Ada" });
  if (u.endsWith("/messages")) return json(r, []);
  if (u.endsWith("/models")) return json(r, []);
  if (u.endsWith("/away")) return json(r, null);
  if (u === "/api/day") return json(r, { runs: [], cards: [] });
  if (/\/(notes|usage|threads)$/.test(u)) return json(r, []);
  if (u.startsWith("/api/")) return json(r, u === "/api/tasks" ? [] : {});
  const f = path.join(dist, u === "/" ? "index.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const [name, vp] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]]) for (const scheme of ["light", "dark"]) {
  const phone = name === "phone", tag = `${name}/${scheme}`;
  calls = []; opens = []; reindexed = 0; indexing = false;
  status = { enabled: true, indexing: false, progress: 0, bytes: 2_400_000, lastScan: T0, dropped: { secret: 3, toobig: 1, deny: 0 }, sources: { memory: { n: 2, chunks: 9 }, file: { n: 40, chunks: 300 } }, roots: [{ label: "progetto", scope: "team", files: 40, chunks: 300 }], usage: { b1: { calls: 5, bytesOut: 4000, bytesSrc: 44000 } } };
  const ctx = await br.newContext({ viewport: vp, hasTouch: phone, isMobile: phone, colorScheme: scheme });
  const p = await ctx.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(process.env.DBG ? String(e.stack).slice(0, 600) : String(e)));
  const shot = (n) => shots && p.screenshot({ path: path.join(shots, `${name}-${scheme}-${n}.png`) });
  await p.goto(url); await p.getByText("Ada").first().waitFor();
  // 1. Settings (first: a phone leaves Search only by Back)
  await p.getByRole("button", { name: "Settings" }).first().click(); await p.locator("dialog[open]").waitFor();
  if (phone && !(await p.locator(".set-nav").isVisible())) await p.locator("#set-back").click();
  await p.locator("#set-go-recall").click();
  const sc = p.locator("#set-recall"); await sc.getByText("What is indexed").waitFor();
  const st = await sc.innerText();
  if (process.env.DBG) console.log(JSON.stringify(st));
  ok(/Up to date/.test(st) && /40 sources · 300 excerpts/.test(st) && /progetto/.test(st) && /Left out: 3 excerpts/.test(st) && /10,000 tokens saved \(estimate\)/.test(st), `${tag}: index state, folders, left out, estimate`);
  await shot("settings");
  await sc.getByRole("button", { name: "Rebuild index" }).click();
  await p.getByRole("button", { name: "Rebuild", exact: true }).last().click();
  await sc.getByText(/Indexing… 12 sources/).waitFor();
  ok(reindexed === 1 && await sc.getByRole("button", { name: "Rebuild index" }).isDisabled(), `${tag}: Rebuild asks once, then waits`);
  await p.keyboard.press("Escape"); await p.locator("dialog[open]").waitFor({ state: "detached" });
  // 2. refs in a Bot's message
  await p.locator(".bot-row, [data-bot], button", { hasText: "Ada" }).first().click();
  const refBtns = p.locator(".msg-body button.ref");
  await refBtns.first().waitFor();
  const got = await refBtns.evaluateAll((b) => b.map((x) => x.dataset.ref));
  ok(JSON.stringify(got) === JSON.stringify(REFS.slice(0, 3)), `${tag}: only real refs are buttons (${got.join(" ")})`);
  ok((await p.locator(".msg-body a button, .msg-body button.ref[href]").count()) === 0, `${tag}: no link around, no href`);
  await shot("chat");
  await refBtns.first().click();
  await p.locator("dialog.rc-dlg[open] pre").waitFor();
  ok((await p.locator("dialog.rc-dlg pre").innerText()).includes("<b>not bold</b>") && (await p.locator("dialog.rc-dlg b").count()) === 0, `${tag}: excerpt is text, not HTML`);
  await p.waitForTimeout(600); await shot("panel");
  await p.getByRole("button", { name: "Next" }).click(); await p.locator("dialog.rc-dlg pre", { hasText: "last part" }).waitFor();
  ok(await p.getByRole("button", { name: "Next" }).isDisabled(), `${tag}: Next ends at the last excerpt`);
  await p.getByRole("button", { name: "Previous" }).click(); await p.getByRole("button", { name: "Previous" }).click();
  await p.locator("dialog.rc-dlg pre", { hasText: "first part" }).waitFor();
  ok(await p.getByRole("button", { name: "Previous" }).isDisabled(), `${tag}: Previous ends at the first one`);
  await p.keyboard.press("Escape"); await p.locator("dialog.rc-dlg[open]").waitFor({ state: "detached" }).catch(() => {});
  ok((await p.locator("dialog.rc-dlg[open]").count()) === 0, `${tag}: Esc closes the panel`);
  await refBtns.nth(2).click(); // task:7
  await p.waitForTimeout(300);
  ok(opens.every((o) => !o.ref.startsWith("task:")) && (await p.locator("dialog.rc-dlg[open]").count()) === 0, `${tag}: a task ref opens the task view, not the panel`);
  // 2. Search view
  await p.keyboard.press("Control+k"); await p.locator("input.cp-input").fill("deploy");
  await p.getByText("See all results in Search").click();
  const sec = p.locator("section.rc"); await sec.locator("article").first().waitFor();
  ok((await sec.locator("article").count()) === 4 && calls.at(-1).kind === "memory,user,task,attachment,file" && calls.at(-1).as === null, `${tag}: 4 hits, kinds asked, as You`);
  ok((await sec.locator("mark").count()) === 4 && (await sec.locator("script").count()) === 0 && (await p.evaluate(() => window.pwned)) === undefined, `${tag}: snippets marked, text only`);
  const t = await sec.innerText();
  ok(/Every Bot/.test(t) && /Only Ada/.test(t) && /Only you/.test(t), `${tag}: who can see each hit`);
  await shot("search");
  await sec.locator("select").selectOption("b2");
  await sec.locator("article").nth(0).waitFor(); await p.waitForFunction(() => document.querySelectorAll("section.rc article").length === 1);
  ok(calls.at(-1).as === "b2" && /Showing only what Bob can find/.test(await sec.innerText()), `${tag}: View as Bob changes results`);
  await sec.getByRole("button", { name: /Open source/ }).click(); await p.locator("dialog.rc-dlg[open] pre").waitFor();
  ok(opens.at(-1).as === "b2", `${tag}: the panel opens as Bob`);
  await p.keyboard.press("Escape");
  await sec.locator("select").selectOption("");
  await p.waitForFunction(() => document.querySelectorAll("section.rc article").length === 4);
  await p.locator("input[type=search]").fill("nothing");
  await p.getByText("Nothing in memory or files.").waitFor();
  ok(true, `${tag}: empty answer says so`);
  ok(errs.length === 0, `${tag}: no page errors ${errs.join("|")}`);
  await ctx.close();
}
await br.close(); srv.close();
console.log(fails ? `${fails} FAILED` : "all ok"); process.exit(fails ? 1 : 0);
