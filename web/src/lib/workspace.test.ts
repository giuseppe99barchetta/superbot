import { test } from "node:test";
import assert from "node:assert/strict";
import type { Message } from "./types.ts";
import { attachments, branchContext, codeBlocks, deliver, fileUrl, parseAttachments } from "./workspace.ts";

test("team retries keep client IDs and skip confirmed recipients", async () => {
  const targets = ["a","b","c"].map(bot=>({bot,clientId:"key-"+bot}));
  const failed = await deliver("hello", targets, async bot => {
    if (bot==="b") throw Error("offline");
    return bot==="a" ? {botId:bot,id:4} : {};
  });
  assert.deepEqual(failed, targets.slice(1));
  const keys:string[] = [];
  const remaining = await deliver("hello", failed, async (bot,_,__,key) => {
    keys.push(key);
    return {botId:bot,id:5};
  });
  assert.deepEqual(keys,["key-b","key-c"]);
  assert.deepEqual(remaining,[]);
});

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

test("parseAttachments: items, odd formats, text kept", () => {
  const id = "a".repeat(32), d = "b".repeat(32);
  const one = parseAttachments(`Attachment: my photo.png\nFile path: /data/bots/x/attachments/${id}/my_photo.png\n\nlook`, "bot");
  assert.equal(one.text, "look");
  assert.deepEqual(one.items, [{ name: "my photo.png", res: { bot: "bot", area: "attachments", path: `${id}/my_photo.png` } }]);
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
