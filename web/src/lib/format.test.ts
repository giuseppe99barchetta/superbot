import { test } from "node:test";
import assert from "node:assert/strict";
import { money, parseBudget, sumCost } from "./format.ts";

test("parseBudget: 0.01 to 10000, two decimals at most, comma or dot", () => {
  assert.equal(parseBudget("5"), 5);
  assert.equal(parseBudget("0.01"), 0.01);
  assert.equal(parseBudget(" 3,5 "), 3.5);
  assert.equal(parseBudget("10000"), 10000);
  for (const bad of ["0", "0.001", "10001", "-1", "1.234", "abc", "", "1e3", "$5"]) assert.equal(parseBudget(bad), null, bad);
});
test("sumCost: nothing known is null (shown as —), not 0", () => {
  assert.equal(sumCost([null, undefined]), null);
  assert.equal(sumCost([]), null);
  assert.equal(sumCost([null, 0.1, 0.25]), 0.35);
  assert.equal(money(0.4), "$0.40");
});
