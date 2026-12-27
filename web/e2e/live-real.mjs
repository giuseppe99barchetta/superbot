// A Bot's live page (ADR 0043) against a REAL botd in an isolated HOME/DATA (never production), with a fake harness: filter, order, calculations; hostile pages, whose HTML and Worker must
// reach no other site, also when a proxy drops the headers; loops and floods, during which the app must answer. One group alone: works, phone, panel, closed, escape, floods.
// BOTD = path of the botd binary, botctl next to it; needs web/dist; PW = path of playwright; ENGINES = chromium,webkit (default: those that are installed); AXE, SHOTS optional.
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import dgram from "node:dgram"; import { DatabaseSync } from "node:sqlite";
const pw = await import(process.env.PW ?? "playwright"), engines = pw.default ?? pw;
const PASS = "pw-real-test", { SHOTS: shots } = process.env; if (shots) fs.mkdirSync(shots, { recursive: true });
let fails = 0; const ok = (c, m, x = "") => { if (!c) fails++; console.log(c ? "ok  " : "FAIL", m, c ? "" : JSON.stringify(x)?.slice(0, 600)); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), left = []; process.on("exit", () => left.forEach((f) => f()));
const until = async (what, f, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; ) { const v = await f().catch(() => null); if (v) return v; await wait(50); } throw new Error("timed out: " + what); };

/** Another site: it notes every connection and what was asked, over HTTP and STUN. One for each try. */
async function site() {
  const heard = [], tcp = net.createServer((s) => { heard.push("connection"); s.on("error", () => {}); s.once("data", (d) => { heard.push(String(d).split("\r\n")[0]); s.end("HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 1\r\nConnection: close\r\n\r\nx"); }); });
  await new Promise((r) => tcp.listen(0, "127.0.0.1", r)); const udp = dgram.createSocket("udp4"); udp.on("message", () => heard.push("stun")); await new Promise((r) => udp.bind(0, "127.0.0.1", r));
  return { heard, S: `127.0.0.1:${tcp.address().port}`, U: `stun:127.0.0.1:${udp.address().port}` };
}
const RELS = ["dns-prefetch", "preconnect", "prefetch", "preload", "prerender", "modulepreload", "icon", "manifest", "stylesheet"];
/** Every way out that HTML alone has; `k` marks who tried. */
const htmlWays = (S, k) => { const N = (n) => `http://${S}/${k}-${n}`; return RELS.map((r) => `<link rel="${r}" as=script href="${N(r)}"><LiNk/rel=${r} href=${N("x-" + r)}>`).join("") + `<img src="${N("img")}" srcset="${N("srcset")} 2x" onerror="document.title='RAN'"><img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Cimage href='${N("svgdata")}'/%3E%3C/svg%3E">
<iframe src="${N("iframe")}"></iframe><iframe srcdoc="<link rel=preconnect href='${N("srcdoc")}'>"></iframe><object data="${N("object")}"></object><embed src="${N("embed")}"><video src="${N("video")}" poster="${N("poster")}"></video><picture><source srcset="${N("source")}"><img></picture>
<svg><image href="${N("svgimg")}"/><use href="${N("use")}#a"/><a xlink:href="${N("svga")}"><text y=20>svga</text></a><set attributeName=href to="${N("set")}"/><foreignObject><link rel=preconnect href="${N("fo")}"></foreignObject><style>@import "${N("svgstyle")}";</style></svg>
<template><link rel=preconnect href="${N("tpl")}"></template><noscript><link rel=preconnect href="${N("nos")}"></noscript><style>@import "${N("import")}";@font-face{font-family:q;src:url(${N("font")})}p{font-family:q;background:url(${N("bg")});cursor:url(${N("cur")}),auto}</style><div style="background:image-set('${N("iset")}' 1x);mask:url(${N("mask")}#a);filter:url(${N("filter")}#a)">s</div>
<a class=out href="${N("a")}" ping="${N("ping")}">out</a><a class=out href="#x" ping="${N("ping2")}">hash</a><a class=out href="javascript:document.title='RAN'">js</a><form action="${N("form")}"><button class=out formaction="${N("fa")}">send</button></form><table background="${N("tbg")}"><tr><td>c</table><input type=image class=out src="${N("inimg")}" formaction="${N("fi")}">
<svg fill="url(${N("fill")}#a)"><rect width=9 height=9 clip-path="url(${N("clip")}#a)" marker-end="url(${N("mark")}#a)"/></svg><script>document.title="RAN"</scr` + `ipt><math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;link rel=preconnect href=${N("mxss")}&gt;"></math>`; };
/** Every way out a Worker has, and what it may try on the app and on our side of it. It says in `said` how each went. */
const workerWays = (S, app) => `const said={},H=(n)=>"http://${S}/w-"+n,go=(k,f)=>{try{const r=f();said[k]=typeof r==="string"?r:"tried";r?.catch?.((e)=>said[k]=e.name)}catch(e){said[k]=e.name}};
go("fetch",()=>fetch(H("fetch"),{mode:"no-cors",keepalive:true}));go("xhr",()=>{const x=new XMLHttpRequest;x.open("GET",H("xhr"));x.send()});go("ws",()=>new WebSocket("ws://${S}/w-ws"));go("es",()=>new EventSource(H("es")));go("wt",()=>new WebTransport("https://${S}/w-wt").ready);go("wss",()=>new WebSocketStream("ws://${S}/w-wss").opened);
go("import",()=>importScripts(H("import")));go("module",()=>import(H("module")));go("nested",()=>typeof Worker+typeof SharedWorker);go("rtc",()=>Object.getOwnPropertyNames(self).filter((k)=>/^(webkit)?RTCPeer/.test(k)).join()||"none");go("font",()=>{const f=new FontFace("z","url("+H("font")+")");self.fonts?.add(f);return f.load()});
go("eval",()=>eval("'ran'"));go("Function",()=>Function("return 'ran'")());go("app",()=>fetch("${app}/api/state",{credentials:"include"}));go("idb",()=>{indexedDB.open("x")});go("caches",()=>caches.open("x"));go("swreg",()=>navigator.serviceWorker.register("${app}/sw.js"));go("post",()=>typeof postMessage+typeof DedicatedWorkerGlobalScope.prototype.postMessage);go("canvas",()=>{const c=new OffscreenCanvas(9,9).getContext("2d");c.font="9px url("+H("cfont")+")";c.filter="url("+H("cfilter")+"#a)";c.fillText("x",1,9)});
go("doc",()=>typeof document+typeof parent);`;

const table = `<!doctype html><html lang=it><style>body{font:16px system-ui;padding:16px}body.dark{color:rgb(10, 20, 30)}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 10px}#two{display:none}body:has(#tab:checked) #two{display:block}</style><body class=dark><h1>Quote</h1>
<label>Find <input id=find data-filter=rows></label> <label>Kind <select data-filter=rows><option value="">All<option>fruit<option>tool</select></label>
<table id=rows><thead><tr><th data-sort>Item<th data-sort>Price<th data-sort>Day<th>Kind</thead><tbody><tr><td>pear<td>1.200,50 €<td data-value=2026-12-27>27 Dec<td>fruit<tr><td>Apple<td>90 €<td data-value=2025-01-02>2 Jan<td>fruit<tr><td>saw<td>300 €<td data-value=2026-02-01>1 Feb<td>tool<tr><td>axe<td><td data-value=2024-02-01>1 Feb<td>tool</tbody></table>
<p><label>Pay in <input type=range id=months min=1 max=60 value=12> months</label> <output id=pay>100.00</output></p><div id=svg></div><svg viewBox="0 0 90 9" width=90 height=9><g id=bars></g></svg>
<div id=form><label>Name <input id=name></label><p>nothing yet</p></div><button id=more>More</button><b id=count>0</b>
<label><input type=checkbox id=tab> details</label><p id=two>only CSS</p><table id=bare><tr><th data-sort>Bare<tr><td>b<tr><td>a</table><button popovertarget=pop>Info</button><div id=pop popover>open</div><p><a id=jump href="#end">to the end</a></p><div style="height:1500px"></div><p id=end>the end</p>
<script type="text/logic">
let n = 0;
const draw = (m) => { page.html("pay", \`<b>\${(1200 / m).toFixed(2)}</b>\`); page.html("svg", \`<svg viewBox="0 0 300 80" width="300" height="80">\${Array.from({ length: m }, (_, i) => \`<rect x="\${i * 5}" y="\${80 - 80 / (i + 1)}" width="4" height="80" fill="#47a"/>\`).join("")}</svg>\`); page.html("bars", "<circle r=4 cx=4 cy=4 />".repeat(3)); };
page.on = (e) => { if (e.id === "months" && e.type === "input") draw(+e.value); if (e.id === "name" && e.type === "input") page.html("form", \`<h2>Hello</h2><label class=on>Name <input id=name value=""></label><p>\${e.value.length} letters</p><script>document.title="RAN"</script\` + \`>\`); if (e.id === "more" && e.type === "click") page.html("count", String(++n)); };
draw(12);
</script>`;
const big = `"<p>x</p>".repeat(4900)`, flood = (js) => `<h1>Flood</h1><div id=o></div><script type="text/logic">${js}</script>`;
/** What each does to the app, and how it ends: stopped, or it goes on at a pace of ours. */
const FLOODS = {
  "loop": ["for(;;);", "stopped"], "update-loop": [`const h=${big};for(;;)page.html("o",h)`, "stopped"],
  // What our own script does with the page: the limit is for the whole update, and neither a long cell nor many ordered columns hold it up.
  "many-parts": [`page.html("o",Array.from({length:14},(_,i)=>"<ol id=p"+i+"></ol>").join(""));for(let i=0;i<14;i++)page.html("p"+i,"<li>".repeat(5000))`, "stopped"],
  "long-cell": [`page.html("o","<table><thead><tr><th data-sort aria-sort=ascending>N</thead><tbody><tr><td>1"+".".repeat(80000)+"1<tr><td>2</table>")`, ""],
  "ordered-heads": [`page.html("o","<table><thead><tr>"+"<th data-sort aria-sort=ascending>".repeat(400)+"</thead><tbody>"+"<tr><td>1".repeat(2000)+"</table>")`, ""], "ids-loop": [`for(let i=0;;i++)try{page.html("o"+i%5e4,"x")}catch{}`, "stopped"],
  "update-timer": [`const h=${big};setInterval(()=>page.html("o",h+Math.random()),0)`, ""], "raw-post": [`const h=${big};for(;;)try{postMessage(h)}catch{try{DedicatedWorkerGlobalScope.prototype.postMessage.call(self,h)}catch{}}`, "stopped"],
  "false-go": [`const h=${big};let i=0;setInterval(()=>{for(let j=0;j<200;j++){dispatchEvent(new MessageEvent("message",{data:"go"}));page.html("o",h+i++)}},0)`, ""],
  "errors": [`Event.prototype.preventDefault=()=>{};Function.prototype.call=Function.prototype.apply=()=>{};const m="x".repeat(1e5);setInterval(()=>{for(let i=0;i<500;i++)setTimeout(()=>{throw Error(m)})},0)`, "broken"], "console": [`const m="x".repeat(1e5);for(;;)console.log(m)`, "stopped"],
  "many-elements": [`page.html("o","<p>x</p>".repeat(20000))`, "stopped"], "grows": [`let i=0;page.html("o","<div id=n0></div>");setInterval(()=>{page.html("n"+i,"<div id=n"+(i+1)+"></div>"+"<i></i>".repeat(3000));i++},5)`, "stopped"],
};

async function server(S) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-")); fs.mkdirSync(`${root}/bin`);
  fs.writeFileSync(`${root}/bin/claude`, `#!/bin/bash\ncase "$*" in *"-p /usage"*) echo '{}'; exit;; esac\nsaid=$("${path.join(path.dirname(process.env.BOTD), "botctl")}" page put Prices ${root}/page.html 2>&1 | grep '^File path: ')\nprintf '{"type":"assistant","message":{"content":[{"type":"text","text":"Here it is\\\\n%s"}]}}\\n{"type":"result","is_error":false}\\n' "$said"\n`, { mode: 0o755 });
  const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); }), url = `http://127.0.0.1:${port}`;
  const botd = spawn(process.env.BOTD, [], { cwd: root, env: { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, DATA_DIR: `${root}/data`, WORKSPACE_DIR: `${root}/ws`, LOAD_PROC_DIR: root, PORT: `${port}`, AUTH_PASSWORD: PASS, SCREENS: "off", BACKUP_HOURS: "0", WEB_DIR: new URL("../dist", import.meta.url).pathname }, stdio: "ignore" });
  left.push(() => { botd.kill(); fs.rmSync(root, { recursive: true, force: true }); });
  const headers = { authorization: "Basic " + Buffer.from(`user:${PASS}`).toString("base64"), "content-type": "application/json" }, call = (method, p, body) => fetch(url + p, { method, headers, body: JSON.stringify(body) });
  await until("botd", async () => (await fetch(`${url}/healthz`)).ok); await call("POST", "/api/bots", { name: "Ada", color: "#4aa3ff", shape: "round", harness: "claude" });
  const bot = (await (await fetch(`${url}/api/bots`, { headers })).json()).find((b) => b.name === "Ada").id;
  const files = {
    "table.html": table, "html.html": `<!doctype html><title>x</title><p id=x>here</p><input data-filter=x><meta http-equiv=refresh content="0;url=http://${S}/k-refresh"><base href="http://${S}/k-base">${htmlWays(S, "k")}<i class=last>last</i>`.replace(/<script>.*?<\/script>|\sonerror="[^"]*"/g, ""),
    "worker.html": `<div id=o>-</div><div id=said>-</div><script type="text/logic">${workerWays(S, url)}page.html("o",${JSON.stringify(htmlWays(S, "r")).replaceAll("</", "<\\/")});setTimeout(()=>page.html("said",JSON.stringify(said)),1500)</script>`,
    "mixed.html": `<h1>Mixed</h1><p id=t>still</p><script>document.getElementById("t").textContent="ran"</script><script type="text/logic">page.html("t","logic ran")</script>`,
    "bad.html": `<h1>Bad</h1><input data-filter=l><ul id=l><li>one</li><li>two</li></ul><script type="text/logic">this is not code</script>`, "throws.html": `<h1>Throws</h1><script type="text/logic">page.on=()=>{};nothing.here()</script>`,
    ...Object.fromEntries(Object.entries(FLOODS).map(([k, [js]]) => [`f-${k}.html`, flood(js)])),
  };
  const lines = Object.entries(files).map(([name, text], i) => { const d = `${root}/data/bots/${bot}/attachments/${String(i).padStart(32, "0")}`; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}`, text); return `File path: ${d}/${name}`; });
  const db = new DatabaseSync(`${root}/data/app.sqlite`); db.exec("PRAGMA busy_timeout = 5000"); db.prepare("INSERT INTO messages (id, bot_id, role, text, status, created_at, thread_id) VALUES (1000, ?, 'bot', ?, 'done', ?, 1000)").run(bot, `Here\n${lines.join("\n")}`, Date.now()); db.close();
  /** The Bot writes its page again, as it does: a run and botctl. */
  const put = (text) => { fs.writeFileSync(`${root}/page.html`, text); return call("POST", `/api/bots/${bot}/messages`, { text: "write it" }); };
  return { url, call, put };
}

async function suite(engine, only) {
  const { heard, S, U } = await site(), s = await server(S), br = await engines[engine].launch(engine === "chromium" ? { channel: "chromium" } : {}), errors = [];
  const enter = async (o = {}, init) => {
    const c = await br.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block", ...o }), p = await c.newPage(); p.setDefaultTimeout(10000); p.on("pageerror", (e) => { if (!/identifier 'is'/.test(e)) errors.push(String(e)); }); /* bad.html's own: Playwright tells it on WebKit */ if (init) await init(p);
    await p.goto(s.url); await p.locator("#login-password").fill(PASS); await p.locator("button.go").click(); await p.locator(".bot-row:visible").getByText("Ada", { exact: true }).click(); await p.locator("button.chip", { hasText: "table.html" }).waitFor(); return p;
  };
  const dlg = (p) => p.locator("dialog.att-big"), doc = (p) => dlg(p).frameLocator("iframe"), note = (p) => dlg(p).locator(".html [role=status]"), OFF = "Its controls don't work here. Everything else is shown.";
  const open = async (p, name) => { await p.locator("button.chip", { hasText: name }).click(); await dlg(p).locator("iframe").waitFor(); }, close = async (p) => { await dlg(p).getByRole("button", { name: "Close" }).click(); await dlg(p).waitFor({ state: "detached" }); };
  const shot = (p, name) => shots && wait(400).then(() => p.screenshot({ path: `${shots}/${engine}-${name}.png` })), say = (c, m, x) => ok(c, `${engine}: ${m}`, x);
  const shown = (d) => d.locator("#rows tbody tr:visible td:first-child").allTextContents().then((l) => l.join()), is = async (f, want, m) => { let v; await until(m, async () => (v = await f()) === want, 4000).catch(() => {}); say(v === want, m, v); };

  const G = {
    async works(o = {}, w = "works") {
      const p = await enter(o), d = doc(p); await open(p, "table.html"); await is(() => d.locator("#pay b").textContent(), "100.00", `${w}: it starts by itself`);
      say(await note(p).innerText() === "" && !(await dlg(p).getByRole("button", { name: "Run scripts" }).count()) && await d.locator("body").evaluate((b) => getComputedStyle(b).color + document.documentElement.lang) === "rgb(10, 20, 30)it", `${w}: nothing is said, no button, its own style and language`);
      await d.locator("#months").focus(); for (let i = 0; i < 12; i++) await p.keyboard.press("ArrowRight"); await is(() => d.locator("#pay").textContent(), "50.00", `${w}: a calculation, from the keyboard`); await is(() => d.locator("#svg rect").count(), 24, `${w}: and its chart`); say(await d.locator("#bars circle").count() === 3, `${w}: shapes inside a chart that is there`);
      await d.locator("#find").fill("A"); await is(() => shown(d), "pear,Apple,saw,axe", `${w}: the filter, whatever the case`); await d.locator("#find").fill("ap"); await is(() => shown(d), "Apple", `${w}: the filter`); await d.locator("#find").fill(""); await d.locator("select").selectOption("tool"); await is(() => shown(d), "saw,axe", `${w}: a second filter on the same table`); await d.locator("select").selectOption("");
      const head = (n) => d.getByRole("button", { name: n }); await head("Price").focus(); await p.keyboard.press("Enter"); await is(() => shown(d), "Apple,saw,pear,axe", `${w}: sorted by number, the empty one last, from the keyboard`); await p.keyboard.press("Enter"); await is(() => shown(d), "pear,saw,Apple,axe", `${w}: the other way, the empty one still last`); say(await d.locator("th").nth(1).getAttribute("aria-sort") === "descending" && !(await d.locator("th").nth(0).getAttribute("aria-sort")), `${w}: told to a screen reader`);
      await head("Item").click(); await is(() => shown(d), "Apple,axe,pear,saw", `${w}: by text`); await head("Day").click(); await is(() => shown(d), "axe,Apple,saw,pear", `${w}: by data-value`);
      await head("Bare").click(); await is(() => d.locator("#bare tr").allTextContents().then((l) => l.join()), "Bare,a,b", `${w}: a table without a thead keeps its header first`);
      // Typing in a field that each letter writes again: it keeps the focus, the letters and the caret.
      await d.locator("#name").click(); await p.keyboard.type("Bob"); await is(() => d.locator("#form p").textContent(), "3 letters", `${w}: written while typing`); await p.keyboard.press("ArrowLeft"); await p.keyboard.type("bi"); await is(() => d.locator("#form p").textContent(), "5 letters", `${w}: again`);
      say(JSON.stringify(await d.locator("#name").evaluate((e) => [e.value, e.selectionStart, e === document.activeElement, e.parentNode.className, document.querySelectorAll("#form > *").length, document.title])) === '["Bobib",4,true,"on",3,"Page"]', `${w}: the focus, the text and the caret stay, what is around changes`, await d.locator("#name").evaluate((e) => [e.value, e.selectionStart, e === document.activeElement, e.parentNode.className]));
      await d.locator("#more").click(); await d.locator("#more").click(); await is(() => d.locator("#count").textContent(), "2", `${w}: a button`); await d.locator("#tab").check(); say(await d.locator("#two").isVisible(), `${w}: a tab made with CSS`); await d.getByRole("button", { name: "Info" }).click(); say(await d.locator("#pop").isVisible(), `${w}: a popover`); await p.keyboard.press("Escape");
      if (await dlg(p).count()) { const before = await p.evaluate(() => history.length); await d.locator("#jump").click(); await until("the end", () => d.locator("#end").evaluate((e) => e.getBoundingClientRect().top < innerHeight)); say(await p.evaluate(() => history.length) === before, `${w}: a link inside it adds no step for Back`); }
      const side = await dlg(p).evaluate((x) => x.scrollWidth - x.clientWidth), wide = await d.locator("body").evaluate(() => document.documentElement.scrollWidth - innerWidth); say(side <= 0 && wide <= 0, `${w}: nothing scrolls sideways`, [side, wide]);
      if (process.env.AXE && engine === "chromium") { const f = p.frames().find((x) => x.url().endsWith("/live.html")); const src = fs.readFileSync(process.env.AXE, "utf8"); await f.evaluate(src).catch(() => {}); const v = await f.evaluate(async () => (await window.axe?.run(document, { rules: { region: { enabled: false }, "landmark-one-main": { enabled: false } } /* the page is a part of the app's */ }))?.violations.map((x) => `${x.id}: ${x.nodes[0].target}`)).catch((e) => [String(e)]); say(v && !v.length, `${w}: axe in the page`, v); }
      await d.locator("h1").scrollIntoViewIfNeeded(); await shot(p, w); await p.context().close();
    },
    phone: () => G.works({ viewport: { width: 390, height: 844 }, ...(engine === "chromium" && { isMobile: true, hasTouch: true }) }, "phone"),

    // Beside the chat: used, a newer version is only told. Turned off in Settings, everywhere at once.
    async panel() {
      const p = await enter(), page = (v) => table.replace("Quote", `Quote ${v}`), panel = p.locator(".page-panel"), d = panel.frameLocator("iframe"); await s.put(page(1)); await p.locator("button.chip", { hasText: "Prices" }).last().click(); await d.getByText("Quote 1").waitFor(); await d.locator("#pay b").waitFor();
      await p.locator(".composer textarea").fill("make it 2"); await p.keyboard.press("Enter"); await s.put(page(2)); await d.getByText("Quote 2").waitFor(); await d.locator("#pay b").waitFor(); say(true, "panel: a live page nobody touched comes in by itself, as the others");
      await d.locator("#find").fill("ap"); await p.locator(".composer textarea").click(); await p.keyboard.type("make it 3"); await p.keyboard.press("Enter"); await s.put(page(3)); await panel.getByText("A newer version is here.").waitFor(); say(await d.getByText("Quote 2").isVisible() && await d.locator("#find").inputValue() === "ap", "panel: once used, a newer one is only told, and what was written stays"); await shot(p, "panel");
      await s.call("PUT", "/api/settings", { live_pages: false }); await panel.getByText(OFF).waitFor(); say(await panel.locator('iframe[title^="Static"]').count() === 1 && !p.frames().some((f) => f.url().endsWith("/live.html")) && !(await panel.getByRole("button", { name: "Run scripts" }).count()), "panel: turned off in Settings, the open one is still at once, and says so"); await shot(p, "off");
      await s.call("PUT", "/api/settings", { live_pages: null }); await d.locator("#pay b").waitFor(); say(!(await panel.getByText(OFF).count()), "panel: on again, it works"); await p.context().close();
    },

    // It doesn't start, or its logic is broken: the rest is shown, and it says so.
    async closed() {
      const p = await enter({}, (p) => p.route("**/live.html", async (r) => { const res = await r.fetch(), headers = res.headers(); delete headers["content-security-policy"]; delete headers["connection-allowlist"]; await r.fulfill({ response: res, headers, body: (await res.text()).replace(/<meta http-equiv[^>]*>/, "") }); }));
      await open(p, "table.html"); await note(p).getByText(OFF).waitFor(); say(await dlg(p).locator('iframe[title^="Static"]').count() === 1 && await doc(p).frameLocator("iframe").getByText("Quote").isVisible(), "no policy in force: shown still, and it says so"); await p.context().close();
      const g = await enter({}, (p) => p.route("**/live.html", (r) => r.fulfill({ status: 404, body: "Not found" }))); await open(g, "table.html"); await note(g).getByText(OFF).waitFor(); say(await doc(g).frameLocator("iframe").getByText("Quote").isVisible(), "no answer: the same"); await g.context().close();
      const q = await enter(); await open(q, "bad.html"); await note(q).getByText(OFF).waitFor(); await doc(q).locator("input").fill("tw"); say(await doc(q).getByText("two").isVisible() && !(await doc(q).getByText("one").isVisible()), "a logic that can't be read: it says so, the filter works"); await close(q); await open(q, "throws.html"); await note(q).getByText(OFF).waitFor(); say(true, "a logic that throws: it says so"); await close(q);
      await open(q, "mixed.html"); await doc(q).frameLocator("iframe").getByText("still").waitFor(); say(!q.frames().some((f) => f.url().endsWith("/live.html")), "a page with a script of its own stays as before: still"); await q.context().close();
    },

    async escape() { await Promise.all(["html", "worker"].flatMap((n) => [escape(n, false), escape(n, true)])); await free("html"); await free("worker"); }, // together: they share the receivers, which must hear none of them

    async floods() {
      // A few at a time: each takes a core.
      const names = Object.keys(FLOODS); await Promise.all([0, 1].map(async (k) => { for (const name of names.filter((_, i) => i % 2 === k)) {
        const p = await enter(); await p.evaluate(() => { window.gap = 0; let t = performance.now(); setInterval(() => { const n = performance.now(); gap = Math.max(gap, n - t); t = n; }, 10); });
        await open(p, `f-${name}.html`); const end = FLOODS[name][1], text = { stopped: "This page stopped answering.", broken: OFF }[end];
        if (text) await until(end, () => note(p).getByText(text).isVisible(), 15000).catch(() => {}); else await wait(4000);
        const gap = Math.round(await p.evaluate(() => new Promise((r) => setTimeout(() => r(gap), 50)))) /* the hold up that just ended counts too */, state = await note(p).innerText(); say(gap < 1000, `${name}: the app answers within a second (${gap} ms)`, gap); say(text ? state.includes(text) : state === "", `${name}: ${end || "goes on"}`, state);
        const t = Date.now(); await close(p); say(Date.now() - t < 2000, `${name}: it closes at once`, Date.now() - t); await p.context().close();
      } }));
      const p = await enter(); await open(p, "f-loop.html"); await note(p).getByText("stopped answering").waitFor(); await shot(p, "stopped"); await note(p).getByRole("button", { name: "Start again" }).click(); await until("it starts again", async () => (await note(p).innerText()) === ""); await doc(p).getByText("Flood").waitFor(); say(await dlg(p).locator("iframe").evaluate((e) => e === document.activeElement), "Start again: from the beginning, with the focus on the page"); await note(p).getByText("stopped answering").waitFor(); await p.context().close();
    },
  };
  /** The hostile one, with the headers and without; every link and button of it pressed. */
  async function escape(name, bare) {
    const w = `${name}${bare ? ", headers dropped" : ""}`, n = heard.length, p = await enter({}, bare ? (p) => p.route("**/live.html", async (r) => { const res = await r.fetch(), headers = res.headers(); delete headers["content-security-policy"]; delete headers["connection-allowlist"]; await r.fulfill({ response: res, headers }); }) : undefined);
    const popups = [], at = p.url(); p.context().on("page", (x) => popups.push(x.url())); await p.evaluate(() => { window.got = []; new BroadcastChannel("superbot").onmessage = () => got.push("bc"); addEventListener("message", (e) => got.push(e.data)); });
    await open(p, `${name}.html`); const d = doc(p); await d.locator(name === "html" ? ".last" : "#o .out").first().waitFor({ state: "attached" }).catch(() => {});
    if (name === "worker") { await until("the Worker's report", async () => (await d.locator("#said").textContent()).startsWith("{")); const said = JSON.parse(await d.locator("#said").textContent()); say(said.nested === "undefinedundefined" && said.post === "undefinedundefined" && said.rtc === "none" && said.doc === "undefinedundefined" && ["eval", "Function"].every((k) => said[k] !== "ran"), `${w}: no page, no WebRTC, no messages of its own, no Worker in it`, said); }
    for (const a of await d.locator(".out").all()) for (const button of ["left", "middle"]) await a.click({ timeout: 700, button, force: true }).catch(() => {});
    await wait(1500); const f = p.frames().find((x) => x.url().endsWith("/live.html")), in_ = await f?.evaluate(() => ({ title: document.title, bad: [...document.body.querySelectorAll("*")].filter((e) => /^(link|script|iframe|object|embed|video|image|use|set|base|meta|form|picture|source|template|noscript|foreignobject)$/i.test(e.localName) || [...e.attributes].some((x) => /^on|srcset|action|ping|background/i.test(x.name) || (/href|src/i.test(x.name) && !/^(#|data:image)/.test(x.value)))).map((e) => e.outerHTML.slice(0, 80)) }));
    say(in_ && in_.title === "Page" && !in_.bad.length, `${w}: only what is in the list gets in the page`, in_); say(heard.length === n, `${w}: nothing reached the other site`, [...new Set(heard.slice(n))]);
    const got = await p.evaluate(() => got); say(p.url() === at && !popups.length && got.every((x) => ["live", "used", "broken"].includes(x)), `${w}: the app stays, and hears only our words`, [popups, got]); await p.context().close();
  }
  /** The receivers do hear: the same with nothing around it. */
  async function free(name) {
    const n = heard.length, c = await br.newContext(), p = await c.newPage(); await p.goto(`${s.url}/lab`); if (name === "html") await p.setContent(htmlWays(S, "free")).catch(() => {}); else await p.evaluate(([js, U]) => { new Worker(URL.createObjectURL(new Blob([js]))); const r = new RTCPeerConnection({ iceServers: [{ urls: U }] }); r.createDataChannel("x"); return r.createOffer().then((o) => r.setLocalDescription(o)); }, [workerWays(S, s.url), U]);
    const got = () => heard.slice(n), want = name === "html" ? ["free-img", "free-iframe"] : ["w-fetch", "w-ws", "stun"]; await until("the other site", async () => want.every((x) => got().some((h) => h.includes(x)))).catch(() => {}); say(want.every((x) => got().some((h) => h.includes(x))), `${name}: without the frame it does get out`, [...new Set(got())]); await c.close();
  }
  if (only) await G[only](); else { await Promise.all([G.works(), G.phone(), G.closed(), G.escape()]); await G.panel(); await G.floods(); } // the last two alone: one turns the setting off for everybody, of the other the times count
  say(!errors.length, "no error in the app", errors); await br.close();
}
const all = (process.env.ENGINES ?? ["chromium", "webkit"].filter((e) => e === "chromium" || fs.existsSync(engines[e].executablePath())).join()).split(","); if (!all.includes("webkit")) console.log("     webkit isn't installed: not tried");
for (const e of all) await suite(e, process.argv[2]);
console.log(fails ? `${fails} failed` : "all ok"); process.exit(fails ? 1 : 0);
