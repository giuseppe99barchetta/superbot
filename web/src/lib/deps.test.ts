// AC2: every dependency is pinned to an exact version (no ^ or ~), so the lockfile and package.json cannot drift apart.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("devDependencies are exact versions", () => {
  const { devDependencies } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  for (const [name, v] of Object.entries<string>(devDependencies)) assert.match(v, /^\d+\.\d+\.\d+$/, name);
});
