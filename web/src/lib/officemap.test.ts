import { test } from "node:test";
import assert from "node:assert/strict";
import { build, windowsOf } from "./officemap.ts";

// Only the sizes of the drawings count here.
(globalThis as any).document = { createElement: () => ({ getContext: () => ({ fillRect() {} }) }) };

for (const kind of ["wide", "tall"] as const) test(`${kind}: no furniture in front of a window, and nothing where the name of who leads is`, () => {
  const map = build(kind), panes = windowsOf(map), lead = map.seats.find((s) => s.room === "direction")!;
  assert.ok(panes.length > 1);
  for (const t of map.things) for (const w of panes) assert.ok(t.x >= w.x + w.w || t.x + t.w <= w.x || t.y - t.h >= w.floor || t.y <= w.y, `${t.name} at ${t.x} covers the window at ${w.x}`);
  const under = map.things.filter((t) => t.y > lead.top + 21 && t.y < lead.top + 80 && Math.abs(t.x + t.w / 2 - lead.x) < 30 + t.w / 2);
  assert.deepEqual(under.map((t) => t.name), []);
});
