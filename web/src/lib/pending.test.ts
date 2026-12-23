import { test } from "node:test";
import assert from "node:assert/strict";
import { dayAfter, groups, nextMonday } from "./pending.ts";
import type { PendingItem } from "./types.ts";

const item = (id: number, o: Partial<PendingItem> = {}): PendingItem => ({ id, botId: "a", title: "x", state: "open", until: null, day: null, thread: null, about: null, chat: null, createdAt: id, updatedAt: id, ...o });
const ids = (g: ReturnType<typeof groups>) => Object.fromEntries(Object.entries(g).map(([k, l]) => [k, l.map((p) => p.id)]));

test("put off goes by its day and comes back by itself, among the oldest", () => {
  const all = [item(3), item(1, { until: 200 }), item(2, { until: 100 }), item(4, { state: "doing", updatedAt: 9 }), item(5, { state: "doing", updatedAt: 8 }), item(6, { state: "done" }), item(7, { state: "dropped", until: 900 })];
  assert.deepEqual(ids(groups(all, 99)), { todo: [3], off: [2, 1], doing: [5, 4], closed: [7, 6] });
  assert.deepEqual(ids(groups(all, 100)), { todo: [2, 3], off: [1], doing: [5, 4], closed: [7, 6] });
  assert.deepEqual(ids(groups(all, 200)), { todo: [1, 2, 3], off: [], doing: [5, 4], closed: [7, 6] });
});

test("tomorrow and next Monday, over a month, a year and a clock change", () => {
  const at = (s: string) => +new Date(s);
  assert.equal(dayAfter(at("2026-12-31T23:59"), 1), "2027-01-01");
  assert.equal(dayAfter(at("2026-10-24T23:30"), 1), "2026-10-25");
  assert.equal(dayAfter(at("2026-10-25T00:10"), 1), "2026-10-26");
  assert.deepEqual(["2026-12-23T09:00", "2026-12-27T09:00", "2026-12-28T00:00"].map((d) => nextMonday(at(d))), ["2026-12-28", "2026-12-28", "2027-01-04"]);
});
