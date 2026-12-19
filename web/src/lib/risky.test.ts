import { test } from "node:test";
import assert from "node:assert/strict";
import { risky } from "./risky.ts";

test("risky titles", () => {
  for (const t of ["Delete old logs", "Elimina il branch", "Deploy", "git push", "Update to v1.2", "RIAVVIA il server", "Run rm -rf /tmp/x", "Sovrascrivi il file"]) assert.equal(risky(t), true, t);
});
test("harmless titles", () => {
  for (const t of ["Read the docs", "Summarize", "Open the page", ""]) assert.equal(risky(t), false, t);
});
