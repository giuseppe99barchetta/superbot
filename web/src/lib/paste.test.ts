import { test } from "node:test";
import assert from "node:assert/strict";
import { pastedFiles } from "./paste.ts";

const at = new Date(2026, 11, 19, 9, 5, 7);
test("a pasted screenshot is named with the time; other files keep their name", () => {
  const shot = new File(["x"], "image.png", { type: "image/png" }), doc = new File(["y"], "report.pdf", { type: "application/pdf" });
  const out = pastedFiles({ types: ["Files"], files: [shot, doc, shot] }, at);
  assert.deepEqual(out.map((f) => f.name), ["screenshot-20261219-090507.png", "report.pdf", "screenshot-20261219-090507-3.png"]);
  assert.equal(out[0].type, "image/png");
  assert.equal(pastedFiles({ types: ["Files"], files: [new File(["j"], "image.jpeg", { type: "image/jpeg" })] }, at)[0].name, "screenshot-20261219-090507.jpg");
});

test("text on the clipboard, or nothing, is not touched", () => {
  const shot = new File(["x"], "image.png", { type: "image/png" });
  assert.deepEqual(pastedFiles({ types: ["text/plain", "Files"], files: [shot] }, at), []);
  assert.deepEqual(pastedFiles({ types: ["text/plain"], files: [] }, at), []);
  assert.deepEqual(pastedFiles(null), []);
});
