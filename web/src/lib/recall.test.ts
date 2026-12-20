import test from "node:test";
import assert from "node:assert/strict";
import { isRef, linkRefs, target, visibleText, savedTokens } from "./recall.ts";

test("only refs of the server's grammar are refs", () => {
  for (const r of ["chat:ab12:34", "mem:ab12#L3-9", "user#L1-2", "task:12#L1-4", "att:ab/folder/a.md#L1-1", "file:progetto/incarichi/x.md#L10-20"]) assert.ok(isRef(r), r);
  for (const r of ["file:p/../../etc/passwd#L1-2", "file:p#L1-2", "https://x.y/z", "javascript:alert(1)", "file:p/a b#L1-2", "chat:ab:x", "mem:ab", "task:1", "file:p/<b>#L1-2", "chat:a/b:1"]) assert.ok(!isRef(r), r);
});
test("linkRefs makes buttons for real refs, in plain text and inline code, not elsewhere", () => {
  const out = linkRefs("<p>see file:p/a.md#L1-5. and <code>chat:b1:7</code> or file:p/../x#L1-2 and https://e.com/file:p/a.md#L1-5</p>");
  assert.equal((out.match(/<button/g) ?? []).length, 2, out);
  assert.match(out, /data-ref="file:p\/a\.md#L1-5"/);
  assert.match(out, /<code><button[^>]*data-ref="chat:b1:7"/);
  assert.equal(linkRefs('<a href="https://e/file:p/a.md#L1-5">file:p/a.md#L1-5</a><pre><code>file:p/a.md#L1-5</code></pre>'), '<a href="https://e/file:p/a.md#L1-5">file:p/a.md#L1-5</a><pre><code>file:p/a.md#L1-5</code></pre>');
});
test("a ref can't carry markup into the button", () => {
  assert.ok(!linkRefs('<p>file:p/a"onclick="x#L1-2</p>').includes("<button"));
});
test("target, visibility, saving", () => {
  assert.deepEqual(target("chat:b1:7"), { chat: { bot: "b1", id: 7 } });
  assert.deepEqual(target("task:12#L1-3"), { task: 12 });
  assert.equal(target("file:p/a.md#L1-2"), null);
  const n = (id: string) => (id === "b1" ? "Ada" : id);
  assert.equal(visibleText(["*"], n), "Every Bot");
  assert.equal(visibleText(["user"], n), "Only you");
  assert.equal(visibleText(["b1", "user"], n), "Only Ada, you");
  assert.equal(savedTokens({ bytesOut: 100, bytesSrc: 4100 }), 1000);
  assert.equal(savedTokens({ bytesOut: 5, bytesSrc: 1 }), 0);
});
