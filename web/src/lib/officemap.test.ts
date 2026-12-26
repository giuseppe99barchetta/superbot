import { test } from "node:test";
import assert from "node:assert/strict";
import { build, nooks, windowsOf } from "./officemap.ts";

// Only the sizes of the drawings count here.
(globalThis as any).document = { createElement: () => ({ getContext: () => ({ fillRect() {} }) }) };

for (const kind of ["wide", "tall"] as const) test(`${kind}: no furniture in front of a window, and nothing where the name of who leads is`, () => {
  const map = build(kind), panes = windowsOf(map), lead = map.seats.find((s) => s.room === "direction")!;
  assert.ok(panes.length > 1);
  for (const t of map.things) for (const w of panes) assert.ok(t.x >= w.x + w.w || t.x + t.w <= w.x || t.y - t.h >= w.floor || t.y <= w.y, `${t.name} at ${t.x} covers the window at ${w.x}`);
  const under = map.things.filter((t) => t.y > lead.top + 21 && t.y < lead.top + 80 && Math.abs(t.x + t.w / 2 - lead.x) < 30 + t.w / 2);
  assert.deepEqual(under.map((t) => t.name), []);
});
for (const [kind, staffed] of [["wide", false], ["tall", false], ["wide", true], ["tall", true]] as const) test(`${kind}${staffed ? ", the full staff" : ""}: the cats have places in several rooms, never on a person, a thing or a door`, () => {
  const map = build(kind, staffed), list = nooks(map); assert.ok(list.length > 9 && new Set(list.map((n) => n.room)).size > 3, `${list.length}`);
  for (const n of list) {
    for (const s of [...map.seats, ...map.spots]) assert.ok(Math.abs(s.x - n.x) > 25 || s.y < n.y - 14 || s.y - 32 > n.y, `${n.room} ${n.x} covers who is at ${s.x}`);
    for (const t of map.things) assert.ok(t.x >= n.x + 14 || t.x + t.w <= n.x - 26 || t.y < n.y - 13 || t.y - t.h > n.y, `${n.room} ${n.x} covers ${t.name}`);
    assert.ok(!map.doors[n.band]?.some((d) => Math.abs(d - n.x) < 30), "a door");
  }
});
