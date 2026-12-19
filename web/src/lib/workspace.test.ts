import { test } from "node:test";
import assert from "node:assert/strict";
import type { Message } from "./types.ts";
import { attachments, branchContext, codeBlocks, deliver, fileUrl } from "./workspace.ts";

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
