import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Message } from "./types.ts";
import { aboutPage, bringBack, attachments, branchContext, canRunHtml, codeBlocks, fileUrl, hasScripts, importNews, isLive, joinDraft, oldProjects, parseAttachments, plainText, splitDraft, staticHtml, viewKind, withoutFiles, type Imported } from "./workspace.ts";

test("branches end at the selected message and include at most twenty turns", () => {
  const history = Array.from({length: 30}, (_, id) => ({id, role:"user", text:"turn "+id} as Message));
  const result = branchContext(history, 23);
  assert.ok(result.startsWith("user: turn 4\n"));
  assert.ok(result.endsWith("turn 23"));
  assert.equal(branchContext(history, 400), "");
});

test("artifact extraction separates fenced code and attachment paths", () => {
  const blocks = codeBlocks({id:42,text:"Intro\n```html\n<h1>Hi</h1>\n```\n\n```rs\nfn main() {}\n```"} as Message);
  assert.deepEqual(blocks.map(b=>b.name),["message-42-1.html","message-42-2.rs"]);
  assert.equal(blocks[0].text,"<h1>Hi</h1>\n");
  const path = "a".repeat(32)+"/note.md";
  const files = attachments("File path: /attachments/"+path+"\nFile path: /attachments/../bad","bot");
  assert.deepEqual(files,[{bot:"bot",area:"attachments",path}]);
  assert.ok(fileUrl(files[0]).endsWith(encodeURIComponent(path)));
});

test("a Bot's page named in an answer opens as a file does", () => {
  const line = "File path: /pages/12/Prezzi più bassi.html", res = { bot: "lead", area: "pages", path: "12/Prezzi più bassi.html" };
  assert.deepEqual(attachments(`Ecco\n${line}`, "lead"), [res]);
  assert.equal(withoutFiles(`Ecco\n${line}`), "Ecco\n");
  assert.equal(fileUrl(res), "/api/pages/12");
  assert.equal(viewKind(res.path), "html");
  for (const no of ["/srv/pages/12/a.html", "/pages/x/a.html", "/pages/12/a/b.html", "/pages/12", "/pages/../12/a.html"]) assert.deepEqual(attachments(`File path: ${no}`, "lead"), [], no);
  assert.deepEqual(attachments(`\`\`\`\n${line}\n\`\`\``, "lead"), []);
});

test("a file is looked for where its path says it is, whoever's chat names it", () => {
  const id = "a".repeat(32), dev = { bot: "dev", area: "attachments", path: `${id}/r 1.md` }, line = `File path: /d/bots/dev/attachments/${id}/r 1.md`;
  assert.deepEqual(attachments(`Done\r\n${line}\r\n  ${line} `, "lead"), [dev, dev]);
  assert.deepEqual(parseAttachments(`Attachment: r 1.md\n${line}\nlook`, "lead").items, [{ name: "r 1.md", res: dev }]);
  // an example is not a file; after it, one is
  assert.deepEqual(attachments(`\`\`\`\n${line}\n\`\`\`\n> ${line}\n    ${line}\nSee ${line}`, "lead"), []);
  assert.equal(attachments(`~~~md\n${line}\n~~~\n${line}`, "lead").length, 1);
});

test("parseAttachments: items, odd formats, text kept", () => {
  const id = "a".repeat(32), d = "b".repeat(32);
  const one = parseAttachments(`Attachment: my photo.png\nFile path: /data/bots/x/attachments/${id}/my_photo.png\n\nlook`, "bot");
  assert.equal(one.text, "look");
  assert.deepEqual(one.items, [{ name: "my photo.png", res: { bot: "x", area: "attachments", path: `${id}/my_photo.png` } }]);
  // several, CRLF, trailing spaces, spaces in the stored name
  const many = parseAttachments(`Attachment: a.txt \r\nFile path: /p/attachments/${id}/a.txt  \r\n\r\nAttachment: b c.pdf\r\nFile path: /p/attachments/${d}/b c.pdf\r\nok`, "bot");
  assert.deepEqual(many.items.map((i) => [i.name, i.res?.path]), [["a.txt", `${id}/a.txt`], ["b c.pdf", `${d}/b c.pdf`]]);
  assert.equal(many.text, "ok");
  // outside /attachments/: hidden, but no download (the endpoint can't serve it)
  assert.deepEqual(parseAttachments("Attachment: x.log\nFile path: /var/log/x.log").items, [{ name: "x.log" }]);
  // a lone path of ours, without the Attachment line (the name comes from the path)
  assert.deepEqual(parseAttachments(`hi\nFile path: /p/attachments/${id}/k.pub`, "b").items.map((i) => i.name), ["k.pub"]);
  // plain text is never touched
  assert.deepEqual(parseAttachments("File path: /etc/hosts is odd\nFile path: /etc/hosts"), { text: "File path: /etc/hosts is odd\nFile path: /etc/hosts", items: [] });
});

test("old projects: read as they are with their workflow, and what can't be read is told", () => {
  const kept: Record<string, string> = {
    "projects.v1": JSON.stringify([{ name: "A", bots: ["b1"], files: [], tasks: [3], memory: "n" }, { name: "B", odd: 1 }, null, { bots: [] }]),
    "plan:A": '[{"instruction":"go","bot":"","after":-1}]', "plan:B": "{broken",
  };
  const get = (k: string) => kept[k] ?? null;
  assert.deepEqual(oldProjects(get), {
    projects: [{ name: "A", bots: ["b1"], files: [], tasks: [3], memory: "n", plan: [{ instruction: "go", bot: "", after: -1 }] }, { name: "B", odd: 1, plan: null }, { bots: [], plan: null }],
    unread: ["the workflow of “B”", "project 3"],
  });
  assert.deepEqual(oldProjects(() => null), { projects: [], unread: [] });
  const denied = (name: string) => (k: string) => { if (k === name) throw new Error("denied"); return get(k); };
  assert.deepEqual(oldProjects(denied("projects.v1")), { projects: [], unread: ["the projects"] });
  assert.ok(oldProjects(denied("plan:A")).unread.includes("the workflow of “A”"));
  for (const bad of ["{oops", "{}", "3", "null"]) assert.deepEqual(oldProjects((k) => (k === "projects.v1" ? bad : null)), { projects: [], unread: ["the projects"] });
});

test("import news: the name on the server when it is another, and what was left out", () => {
  const r = (outcome: Imported["outcome"], skipped = {}) => ({ outcome, project: { name: "A (2)" }, skipped: { files: 0, tasks: 0, steps: 0, ...skipped } }) as Imported;
  assert.deepEqual(importNews("A", r("merged")), []);
  assert.match(importNews("A", r("separate"))[0], /“A” was already .* “A \(2\)”/);
  assert.match(importNews("A", r("created", { files: 1, steps: 2 }))[0], /1 file, 2 steps/);
});

test("viewKind: what opens over the chat; svg and the rest only download", () => {
  assert.deepEqual(["a.PNG", "b.jpeg", "n.md", "n.markdown", "p.html", "p.HTM", "x.svg", "x.pdf", "md", "a.html.zip"].map(viewKind),
    ["image", "image", "markdown", "markdown", "html", "html", null, null, null, null]);
});

/** The file as the inner frame of `staticHtml` reads it. */
const inFrame = (content: string) => /srcdoc="([^"]*)"><\/iframe>$/.exec(staticHtml(content))![1].replaceAll("&quot;", '"').replaceAll("&amp;", "&");

test("hasScripts: a script or an inline handler, not a page of words", () => {
  for (const yes of ["<script>x()</script>", "<SCRIPT src=a>", '<button onclick="x()">', "<svg/onload=x>", "<p\nonmouseover = x>"]) assert.ok(hasScripts(yes), yes);
  for (const no of ["<h1>Prices</h1>", "<p>scripts on = off, no one=1</p>", "<scripted>", "&lt;script&gt;"]) assert.ok(!hasScripts(no), no);
});

test("staticHtml: the policy is on a page around the file, and no script can run", () => {
  const doc = staticHtml("<script>x()</script>");
  assert.ok(doc.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\';'));
  assert.ok(!doc.includes("script-src") && doc.includes('<iframe sandbox="" '));
});

test("staticHtml: the file stays in its frame, character for character", () => {
  for (const text of ["", `<p title="a&quot;b">"x" & 'y' &amp;amp; $& $1</p></iframe><p>after`, "<!doctype html>\n<li>links <linker> <iframes> </iframe> &lt;link>"]) assert.equal(inFrame(text), text);
});

test("staticHtml: what the policy doesn't stop is made harmless: links, and frames in the file", () => {
  assert.equal(inFrame("<link rel=prerender href=x><LINK\nrel=a><link/rel=b><li<link>nk rel=c><link>"), "<basefont rel=prerender href=x><basefont\nrel=a><basefont/rel=b><li<basefont>nk rel=c><basefont>");
  // The first of two attributes with one name wins. The slash: without it, `<iframe ="…">` would give the new srcdoc a value.
  assert.equal(inFrame('<iframe src=x></iframe><IFRAME/srcdoc="&lt;link rel=prerender>"><iframe ="y"><frame src=x>'), '<iframe srcdoc/ src=x></iframe><iframe srcdoc//srcdoc="&lt;link rel=prerender>"><iframe srcdoc/ ="y"><frame src/ src=x>');
});

const ID = "0123456789abcdef0123456789abcdef";
const att = (name: string) => `Attachment: ${name}\nFile path: /data/bots/b/attachments/${ID}/${name}\n`;

test("a draft splits into its text and file blocks and joins back without changing a character", () => {
  for (const text of ["", "hello", "hello ", "hello\n", "hello\n\n", "\n\n", "  a\n\nb  ", "/compact"]) {
    for (const atts of [[att("a.png")], [att("a.png"), att("b_long.pdf")]]) {
      const draft = joinDraft(text, atts), got = splitDraft(draft, "b");
      assert.deepEqual([got.text, got.atts], [text, atts], JSON.stringify(draft));
    }
    assert.equal(splitDraft(text, "b").text, text);
  }
  assert.equal(joinDraft("hi", [att("a.png")]), "hi\n\n" + att("a.png")); // as the composer always wrote it
  assert.equal(splitDraft("hi\n\n" + att("a.png").trimEnd(), "b").text, "hi"); // trimmed, as send() does
  const old = splitDraft(att("a.png") + "typed after", "b");
  assert.deepEqual([old.text, old.atts, old.items[0].name, old.items[0].res?.path], ["typed after", [att("a.png")], "a.png", `${ID}/a.png`]);
  for (const own of ["File path: /etc/hosts", att("a.png").replace(/^(?=.)/gm, "> "), "```\n" + att("a.png") + "```"]) assert.deepEqual(splitDraft(own, "b").atts, [], own);
});

test("an answer loses only the lines of saved files; previews fall back to the name", () => {
  const code = "```\n" + att("c.txt") + "```", quoted = `> File path: /data/bots/b/attachments/${ID}/q.txt`;
  const text = `Done.\n\n${code}\n${quoted}\nFile path: /etc/hosts\nFile path: /data/bots/b/attachments/${ID}/r.pdf`;
  assert.equal(withoutFiles(text), `Done.\n\n${code}\n${quoted}\nFile path: /etc/hosts\n`);
  assert.deepEqual(attachments(text, "b").map((f) => f.path), [`${ID}/r.pdf`]);
  assert.equal(plainText(att("a.png") + "\n\n" + att("b.pdf")), "a.png, b.pdf");
  assert.equal(plainText("look\n\n" + att("a.png")), "look");
  assert.equal(plainText("[da Telegram]\n" + att("v.ogg")), "v.ogg");
});

test("a fence opened while typing leaves the files as files: typing, reload, send", () => {
  const atts = [att("a.png"), att("b.pdf")];
  let draft = joinDraft("", atts);
  for (const ch of "see ```js\nx\n``` and ~~~\nmore") {
    const now = splitDraft(draft, "b"); // what the field shows, also after a reload
    draft = joinDraft(now.text + ch, now.atts);
    const next = splitDraft(draft, "b");
    assert.deepEqual([next.text, next.atts], [now.text + ch, atts], JSON.stringify(draft));
  }
  const sent = draft.trim(); // as send() does
  assert.deepEqual(splitDraft(sent, "b").atts, atts);
  assert.equal(parseAttachments(sent, "b").items.length, 2);
  assert.equal(plainText(sent), "see ```js\nx\n``` and ~~~\nmore");
  assert.equal(plainText("~~~\n\n" + atts[0]), "~~~");
});

test("scripts are offered only by Chromium 160 or later, never in the desktop app", () => {
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator")!, g = globalThis as { __TAURI__?: object };
  const can = (...brands: [string, string][]) => { Object.defineProperty(globalThis, "navigator", { configurable: true, value: brands.length ? { userAgentData: { brands: brands.map(([brand, version]) => ({ brand, version })) } } : {} }); return canRunHtml(); };
  try {
    assert.deepEqual([can(["Not;A=Brand", "999"], ["Chromium", "160"]), can(["Chromium", "1000"])], [true, true]);
    assert.deepEqual([can(["Not;A=Brand", "999"], ["Chromium", "159"]), can(["Chromium", ""]), can()], [false, false, false]); // the last: Safari, Firefox, plain HTTP
    g.__TAURI__ = {};
    assert.equal(can(["Chromium", "160"]), false);
  } finally { delete g.__TAURI__; Object.defineProperty(globalThis, "navigator", nav); }
});

test("a draft about a page: one line for it, once, with the files; the words of an earlier press go", () => {
  const page = { id: 4, name: "energy / today" }, line = "Attachment: energy / today\nFile path: /pages/4/energy - today.html\n", other = { id: 5, name: "Prices" };
  assert.equal(aboutPage("", page), line);
  assert.equal(aboutPage(aboutPage("Sort it", page), page), `Sort it\n\n${line}`, "pressed twice");
  const got = splitDraft(aboutPage(joinDraft("```\nopen", [att("a.png")]), page), "b");
  assert.deepEqual([got.text, got.atts, got.items.at(-1)], ["```\nopen", [att("a.png"), line], { name: "energy / today", res: { bot: "b", area: "pages", path: "4/energy - today.html" } }], "also after a fence nobody closed");
  assert.deepEqual(splitDraft(aboutPage(aboutPage("x", page), other)).items.map((i) => i.name), ["Prices"], "another page takes its place");
  const back = aboutPage("and make it blue", page, bringBack(12));
  assert.equal(back, `Bring back version 12 of this page.\n\nand make it blue\n\n${line}`);
  assert.equal(splitDraft(aboutPage(back, page, bringBack(3))).text, "Bring back version 3 of this page.\n\nand make it blue");
  assert.equal(splitDraft(aboutPage(back, other)).text, "and make it blue", "not a version of another page");
  assert.equal(plainText(line), "energy / today");
});

test("a live page has something of our own format, and no other script", () => {
  const logic = `<script type="text/logic">let online = 1; page.on = (e) => page.html("a", "<b onclick=x>")</script>`;
  for (const yes of [logic, `<script type='text/logic'>for(;;);`, `<input data-filter="t">`, `<input placeholder="a > b" data-filter=t>`, `<select class=x data-filter="t">`, `<table><th scope=col data-sort>Price`]) assert.equal(isLive(yes), true, yes);
  // A page of before stays as it was: also one whose own scripts use the same names.
  for (const no of ["<h1>Hi</h1>", `<th data-sort>A<script>sort()</script>`, `<input data-filter=t oninput="go()">`, `${logic}<script>x</script>`, `<script src=a.js></script>${logic}`, "<p>use data-sort</p>", "<th>A</th> data-sort", `<script type="text/logical">x</script>`]) assert.equal(isLive(no), false, no);
  const t = performance.now(); for (const s of ['<script type="text/logic">', "<input", "<input data-filter ", "<th ", " on", " onaaaa"]) isLive(s.repeat(5e5 / s.length)); assert.ok(performance.now() - t < 1500, "a hostile one doesn't hold up the app");
});

test("the policy in live.html allows its one script, by its hash; server/src/main.rs has the same", () => {
  const html = readFileSync(new URL("../../public/live.html", import.meta.url), "utf8"), scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  const policy = `default-src 'none'; script-src 'sha256-${createHash("sha256").update(scripts[0][1]).digest("base64")}'; worker-src blob:; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`;
  assert.ok(html.includes(`<meta http-equiv="Content-Security-Policy" content="${policy}">`), `in live.html: ${policy}`);
  assert.ok(readFileSync(new URL("../../../server/src/main.rs", import.meta.url), "utf8").includes(`"${policy}; frame-ancestors 'self'; sandbox allow-scripts"`), "in main.rs");
});
