import { test } from "node:test";
import assert from "node:assert/strict";
import { GROWTH } from "./officethings.ts";
import { bellOf, build, nooks, trees, windowsOf } from "./officemap.ts";

// Only the sizes of the drawings count here.
(globalThis as any).document = { createElement: () => ({ getContext: () => ({ fillRect() {} }) }) };

for (const kind of ["wide", "tall"] as const) test(`${kind}: no furniture in front of a window, and nothing where the name of who leads is`, () => {
  const map = build(kind), panes = windowsOf(map), lead = map.seats.find((s) => s.room === "direction")!;
  assert.ok(panes.length > 1);
  for (const t of map.things) for (const w of panes) assert.ok(t.x >= w.x + w.w || t.x + t.w <= w.x || t.y - t.h >= w.floor || t.y <= w.y, `${t.name} at ${t.x} covers the window at ${w.x}`);
  const mine = map.things.find((t) => t.is === "#you")!, front = map.spots.filter((s) => s.ask); assert.deepEqual([map.things.filter((t) => t.is === "#you").length, front.length], [1, 3]);
  for (const t of map.things) if (t !== mine && !t.seat) for (const p of [{ x: mine.x + 12, w: 20, y: mine.y - 47, h: 47 }, ...front.map((s) => ({ x: s.x - 15, w: 30, y: s.y - 34, h: 34 }))]) assert.ok(t.x >= p.x + p.w || t.x + t.w <= p.x || t.y <= p.y || t.y - t.h >= p.y + p.h, `${t.name} covers your desk or who is in front of it`);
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
for (const [kind, staffed] of [["wide", false], ["tall", false], ["wide", true], ["tall", true]] as const) test(`${kind}${staffed ? ", the full staff" : ""}: at most two trees for the cats, clear of doors, things, names and faces`, () => {
  const map = build(kind, staffed), list = map.things.filter((t) => t.name === "tree"); assert.equal(list.length, kind === "wide" ? 2 : 1); assert.equal(trees(map).length, list.length);
  for (const t of list) {
    const q = map.rooms.find((q) => t.x >= q.X && t.x < q.X + q.W && t.y >= q.Y && t.y < q.Y + q.H)!; assert.ok(t.x + t.w <= q.X + q.W);
    for (const o of map.things) if (o !== t) assert.ok(o.x >= t.x + t.w || o.x + o.w <= t.x || o.y <= t.y - t.h || o.y - o.h >= t.y, `${q.id}: ${o.name}`);
    for (const s of [...map.seats, ...map.spots]) { assert.ok(Math.abs(s.x - t.x - 14) > 20 || s.y - 33 > t.y || s.y - 14 < t.y - t.h, `${q.id}: a face`); const name = s.y + (s.desk ? 16 : 3); assert.ok(Math.abs(s.x - t.x - 14) > 36 || name > t.y || name + 12 < t.y - t.h || s.up, `${q.id}: a name`); }
    assert.ok(![...(map.doors[q.band] ?? []), ...(map.doors[q.band - 1] ?? [])].some((d) => d + 8 > t.x && d - 8 < t.x + t.w), "a door");
  }
});
for (const [kind, staffed] of [["wide", false], ["tall", false], ["wide", true], ["tall", true]] as const) test(`${kind}${staffed ? ", the full staff" : ""}: what came with a milestone, the sign and the bell cover nobody, no door and nothing else`, () => {
  const map = build(kind, staffed), got = map.things.filter((t) => t.since), hits = (t: { x: number; y: number; w: number; h: number }, x: number, y: number, w: number, h: number) => t.x < x + w && t.x + t.w > x && t.y - t.h < y && t.y > y - h;
  assert.deepEqual([...got.map((t) => t.since!), 10_000].sort((a, b) => a - b), GROWTH.map(([n]) => n));
  for (const t of got) {
    const q = map.rooms.find((q) => t.x >= q.X && t.x < q.X + q.W && t.y >= q.Y && t.y < q.Y + q.H)!; assert.ok(t.x + t.w <= q.X + q.W - 3 && t.y <= q.Y + q.H, `${t.name}: in its room`);
    for (const o of map.things) if (o !== t) assert.ok(!hits(t, o.x, o.y, o.w, o.h), `${t.name} and ${o.name}`);
    for (const s of [...map.seats, ...map.spots]) assert.ok(!hits(t, s.x - 9, s.y, 18, 30), `${t.name}: who is at ${s.x}`);
    assert.ok(!(map.doors[q.band] ?? []).some((d) => d + 14 > t.x && d - 14 < t.x + t.w), `${t.name}: a door`);
  }
  const sign = map.things.find((t) => t.is === "#company")!; for (const s of map.lot.stalls) { assert.ok(!hits(sign, s.x - 9, s.y, 18, 30), "who gets out of a car"); const [x, y] = s.way.at(-1)!; assert.ok(!hits(sign, x - 20, y, 40, 19), "a parked car"); }
  if (kind === "wide") { for (const s of [...map.seats, ...map.spots]) assert.ok(!hits(sign, s.x - 9, s.y, 18, 36), `the sign: who is at ${s.x}`); for (const t of map.things) assert.ok(t === sign || !hits(sign, t.x, t.y, t.w, t.h), `the sign and ${t.name}`); assert.ok(!map.doors[map.aisles.length - 2].some((d) => d + 16 > sign.x && d - 16 < sign.x + sign.w), "the sign and a door"); }
  assert.ok(![map.lot.gate[0]].some((x) => kind === "tall" && x + 16 > sign.x && x - 16 < sign.x + sign.w), "the way in");
  const q = map.rooms.find((q) => q.id === "business")!, b = bellOf(q); assert.ok(b.x + 14 <= q.X + q.W - 3); for (const t of map.things) assert.ok(!hits({ ...b, y: b.y + 15, w: 14, h: 15 }, t.x, t.y, t.w, t.h), `the bell and ${t.name}`);
  for (const s of map.tells) assert.ok(s.id === "#company" || !hits({ ...b, y: b.y + 15, w: 14, h: 15 }, s.x, s.y + s.h, s.w, s.h), `the bell and ${s.id}`);
});
