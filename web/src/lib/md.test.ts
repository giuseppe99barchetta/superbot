import test from "node:test";
import assert from "node:assert/strict";
import { md } from "./md.ts";
import { parseAttachments } from "./workspace.ts";

test("single newlines stay line breaks", () => assert.equal(md("a\nb"), "<p>a<br>b</p>"));

test("numbered item keeps its command line and following text, next item starts a new li", () => {
  const h = md("Ora tocca a te:\n1. Ferma:\n`docker down`\nI file restano.\n2. Crea lo stack.");
  assert.match(h, /^<p>Ora tocca a te:<\/p><ol start="1">/);
  assert.match(h, /<li><span>Ferma:<br><code>docker down<\/code><br>I file restano\.<\/span><\/li><li><span>Crea lo stack\.<\/span><\/li><\/ol>$/);
});

test("fenced code inside a list item becomes a pre inside the li; numbering continues", () => {
  const h = md("1. Run:\n```sh\nls <dir>\n```\n\n3. Done");
  assert.match(h, /<li><span>Run:<\/span><pre><code>ls &lt;dir&gt;\n<\/code><\/pre><\/li>/);
  assert.match(h, /<ol start="3"><li><span>Done/);
});

test("code fence right after text is not wrapped in a p", () => assert.equal(md("Try:\n```\nx\n```"), "<p>Try:</p><pre><code>x\n</code></pre>"));

test("headings, also with text around them; the page keeps h1 and h2 for itself", () => {
  assert.equal(md("Hi\n# One\ntext\n### *Three* ###\n###### Six"), "<p>Hi</p><h3>One</h3><p>text</p><h5><em>Three</em></h5><h6>Six</h6>");
  assert.equal(md("#7065 is done\n#"), "<p>#7065 is done<br>#</p>", "a task's number is no heading");
  assert.equal(md("a\n\n---\n\nb\n* * *"), "<p>a</p><hr><p>b</p><hr>");
});

test("quotes: lines, paragraphs, a list and code inside, one in another", () => {
  assert.equal(md("He said:\n> a\n> b\n>\n> c\nend"), "<p>He said:</p><blockquote><p>a<br>b</p><p>c</p></blockquote><p>end</p>");
  assert.equal(md("> - x\n>   - y"), "<blockquote><ul><li><span>x</span><ul><li><span>y</span></li></ul></li></ul></blockquote>");
  assert.equal(md("> > in\n> out"), "<blockquote><blockquote><p>in</p></blockquote><p>out</p></blockquote>");
  assert.equal(md("> ```sh\n> ls > a\n> > b\n> ```"), "<blockquote><pre><code>ls &gt; a\n&gt; b\n</code></pre></blockquote>");
  assert.equal(md("a > b"), "<p>a &gt; b</p>");
});

test("nested lists: two or more spaces, mixed kinds, back out again", () => {
  assert.equal(md("- a\n  - b\n    - c\n  - d\n- e"),
    "<ul><li><span>a</span><ul><li><span>b</span><ul><li><span>c</span></li></ul></li><li><span>d</span></li></ul></li><li><span>e</span></li></ul>");
  assert.equal(md("1. a\n  - b\n2. c"), '<ol start="1"><li><span>a</span><ul><li><span>b</span></li></ul></li><li><span>c</span></li></ol>');
  assert.equal(md("- a\n\t1. b"), '<ul><li><span>a</span><ol start="1"><li><span>b</span></li></ol></li></ul>');
  assert.equal(md("- a\n1. b"), '<ul><li><span>a</span></li></ul><ol start="1"><li><span>b</span></li></ol>');
});

test("an empty line stays in an item only before something indented", () => {
  assert.equal(md("1. a\n\n   more\n\n   - x\n\n2. b\n\nend"),
    '<ol start="1"><li><span>a</span><p>more</p><ul><li><span>x</span></li></ul></li></ol><ol start="2"><li><span>b</span></li></ol><p>end</p>');
  assert.equal(md("- a\n## T\n- b\n> q"), "<ul><li><span>a</span></li></ul><h4>T</h4><ul><li><span>b</span></li></ul><blockquote><p>q</p></blockquote>");
  assert.match(md("- a\n| x | y |\n|---|---|\n| 1 | 2 |"), /^<ul><li><span>a<\/span><\/li><\/ul><div class="table-wrap">/);
});

test("hostile text stays text in every new block", () => {
  const bad = "<img src=x onerror=alert(1)>";
  for (const s of [`# ${bad}`, `> ${bad}`, `- a\n  - ${bad}`, `> \`\`\`\n> ${bad}\n> \`\`\``, `# [x](javascript:alert(1))`, `> [a](https://a"onmouseover="x)`]) {
    const tags = md(s).match(/<[^>]*>/g)!.filter((t) => !/^<\/?(h3|blockquote|p|ul|li|span|pre|code)>$/.test(t));
    assert.ok(tags.every((t) => /^<a href="https:\/\/[^"<>]*" target="_blank" rel="noopener">$|^<\/a>$/.test(t)), `${s} → ${tags}`);
  }
});

test("thousands of levels or lines neither fail nor take long", () => {
  const t = performance.now();
  for (const s of [">".repeat(50_000), "> ".repeat(20_000) + "x", "- ".repeat(20_000) + "x", Array.from({ length: 1000 }, (_, i) => " ".repeat(i) + "- x").join("\n"), "- a\n\n".repeat(5000), "- a\n" + "\n".repeat(20_000) + "  b",  "- ".repeat(40_000) + "\n---", " ".repeat(50_000) + "x", "#" + " ".repeat(20_000) + "x"]) assert.ok(md(s).length);
  assert.ok(performance.now() - t < 3000, `${performance.now() - t} ms`);
});

test("html and javascript links are escaped / not linked", () => {
  const h = md("<img src=x onerror=alert(1)>\n- <script>x</script>\n[a](javascript:alert(1))");
  assert.doesNotMatch(h, /<img|<script|href="javascript/);
});

test("a URL inside a link's URL or text never makes a second link", () => {
  const h = md("[x](https://a/(https://b/onmouseover=location='javascript:alert\\x281\\x29'//)");
  assert.equal(h.match(/<a /g)?.length, 1);
  assert.doesNotMatch(h, /href="[^"]*</);
  assert.equal(md("[see https://x.com](https://a.com)"), '<p><a href="https://a.com" target="_blank" rel="noopener">see https://x.com</a></p>');
  assert.equal(md("go https://x.com/a now"), '<p>go <a href="https://x.com/a" target="_blank" rel="noopener">https://x.com/a</a> now</p>');
});

const userText = (t: string) => parseAttachments(t).text;
test("parseAttachments drops the attachment lines and keeps what was typed", () => {
  const t = "Attachment: k.pub\nFile path: /x/attachments/" + "a".repeat(32) + "/k.pub\n\nfatto";
  assert.equal(userText(t), "fatto");
  assert.equal(userText("Attachment: k.pub\nFile path: /x/y\n"), "");
  assert.equal(userText("ciao\nAttachment: a\nFile path: /p\nancora"), "ciao\nancora");
  assert.equal(userText("Attachment: solo testo"), "Attachment: solo testo");
});
