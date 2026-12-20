import test from "node:test";
import assert from "node:assert/strict";
import { md } from "./md.ts";
import { userText } from "./workspace.ts";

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

test("code fence right after text is not wrapped in a p", () => assert.doesNotMatch(md("Try:\n```\nx\n```"), /<p>[^]*<pre>/));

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

test("userText drops the attachment lines and keeps what was typed", () => {
  const t = "Attachment: k.pub\nFile path: /x/attachments/" + "a".repeat(32) + "/k.pub\n\nfatto";
  assert.equal(userText(t), "fatto");
  assert.equal(userText("Attachment: k.pub\nFile path: /x/y\n"), "");
  assert.equal(userText("ciao\nAttachment: a\nFile path: /p\nancora"), "ciao\nancora");
  assert.equal(userText("Attachment: solo testo"), "Attachment: solo testo");
});
