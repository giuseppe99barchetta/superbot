import { test } from "node:test";
import assert from "node:assert/strict";
import { about, DECOR, easter, outside, season, type Look } from "./officeseason.ts";
import { build, route, strung, windowsOf, type Light } from "./officemap.ts";

// Only the sizes of the drawings count here.
(globalThis as any).document = { createElement: () => ({ getContext: () => ({ fillRect() {} }) }) };
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime(), look = (...a: Parameters<typeof at>) => season(at(...a))?.look ?? null;

test("Easter", () => assert.deepEqual([2026, 2027, 2028, 2029, 2030, 2038].map(easter), [[4, 5], [3, 28], [4, 16], [4, 1], [4, 21], [4, 25]]));

test("Christmas goes over the end of the year, to the minute", () => {
  assert.deepEqual([look(2026, 12, 7, 23, 59), look(2026, 12, 8, 0), look(2026, 12, 30, 23, 59), look(2026, 12, 31, 0), look(2027, 1, 1, 23, 59), look(2027, 1, 2, 0), look(2027, 1, 4), look(2027, 1, 5, 0), look(2027, 1, 6, 23, 59), look(2027, 1, 7, 0)],
    [null, "christmas", "christmas", "newyear", "newyear", "christmas", "christmas", "epiphany", "epiphany", null]);
});

test("the first and last day of the others", () => {
  for (const [name, y, a, b] of [["carnival", 2027, [2, 4], [2, 9]], ["valentine", 2027, [2, 10], [2, 14]], ["easter", 2027, [3, 21], [3, 29]], ["easter", 2028, [4, 9], [4, 17]], ["summer", 2027, [6, 21], [8, 31]], ["halloween", 2027, [10, 24], [10, 31]], ["mimosa", 2027, [3, 8], [3, 8]], ["republic", 2027, [6, 2], [6, 2]], ["stars", 2027, [8, 10], [8, 10]], ["ferragosto", 2027, [8, 15], [8, 15]]] as const)
    assert.deepEqual([look(y, a[0], a[1] - 1, 23, 59) === name, look(y, a[0], a[1], 0), look(y, b[0], b[1], 23, 59), look(y, b[0], b[1] + 1, 0) === name], [false, name, name, false], `${name} ${y}`);
  assert.deepEqual([look(2026, 9, 15), look(2026, 11, 20), look(2027, 5, 10)], [null, null, null]);
});

test("a single day comes before the period around it", () => {
  for (const y of [2037, 2040, 2042]) assert.deepEqual([look(y, 2, 13), look(y, 2, 14), look(y, 2, 15) !== "valentine"], ["carnival", "valentine", true], String(y));
  assert.deepEqual([look(2038, 3, 7), look(2038, 3, 8), look(2038, 3, 9)], ["carnival", "mimosa", "carnival"]);
});

test("every day of 25 years, by the clock and across the changes of the hour", () => {
  const days: Record<string, number> = {}; let twice = 0;
  for (const d = new Date(2026, 0, 1, 0, 0); d.getFullYear() < 2051; d.setDate(d.getDate() + 1)) {
    const a = season(d.getTime()), late = season(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59).getTime());
    if (a?.look !== late?.look) twice++;
    if (a?.look === "easter") days[d.getFullYear()] = (days[d.getFullYear()] ?? 0) + 1;
  }
  assert.equal(twice, 0); assert.deepEqual([...new Set(Object.values(days))], [9]);
});

test("the note says the end of this period, or what comes next", () => {
  assert.deepEqual([[2026, 12, 26], [2026, 12, 31], [2027, 1, 5], [2027, 1, 7], [2027, 2, 9], [2027, 2, 10], [2037, 2, 13], [2037, 2, 14], [2027, 2, 15], [2027, 8, 15], [2027, 9, 1], [2027, 11, 1]].map(([y, m, d]) => about(at(y, m, d))),
    ["Christmas, until 6 January", "Christmas, until 6 January", "Christmas, until 6 January", "Next: Carnival, 4 February", "Carnival, until 9 February", "Valentine's Day, until 14 February", "Carnival, until 17 February", "Valentine's Day, until 14 February", "Next: Women's Day, 8 March", "Summer, until 31 August", "Next: Halloween, 24 October", "Next: Christmas, 8 December"]);
});

test("after dark on New Year's Eve no snow falls in front of the fireworks", () => {
  const falls = (look: Look, light: Light) => { let n = 0; outside((_x, _y, _w, _h, c) => { if (c === "#f2f7ff") n++; }, windowsOf(build("wide"))[0], light, look, 3); return n > 0; }; // the second white of a falling flake
  assert.deepEqual([falls("newyear", "dusk"), falls("newyear", "night"), falls("newyear", "day"), falls("christmas", "dusk")], [false, false, true, true]);
});

test("in the lounge the string hangs higher, so the bar hides less of it", () => {
  const map = build("wide"), top = (id: string) => { const q = map.rooms.find((v) => v.id === id)!; return Math.min(...strung(map).filter((s) => s.x > q.X && s.x < q.X + q.W && s.y > q.Y && s.y < q.F).map((s) => s.y - q.Y)); };
  assert.equal(top("development") - top("lounge"), 3);
});

for (const [name, map] of [["wide", build("wide")], ["tall", build("tall")], ["full staff", build("wide", { development: 9 })], ["full staff, tall", build("tall", { development: 9 })]] as const) test(`${name}: nobody walks through the big piece, and the string is clear of the doorways`, () => {
  const [t, ...more] = map.things.filter((x) => x.corner), big = { l: t.x - 2, r: t.x + 34, y: t.y + 14 }, all = [...map.seats, ...map.spots], room = map.rooms.find((q) => q.id === "lounge")!;
  assert.deepEqual([t.name, more.length], ["plant", 0]); assert.ok(Object.values(DECOR).every((d) => !d.corner || (d.corner.w === 36 && d.corner.h <= big.y - room.Y)), "it stands inside its room");
  for (const a of all) for (const b of all) {
    let [x, y] = [a.x, a.y];
    for (const [nx, ny] of route(map, a, b)) { // its foot, 8 px deep, and a body 14 px wide
      assert.ok(Math.max(x, nx) + 7 <= big.l || Math.min(x, nx) - 7 >= big.r || Math.max(y, ny) <= big.y - 8 || Math.min(y, ny) >= big.y, `${a.room} ${a.x} to ${b.room} ${b.x}`);
      [x, y] = [nx, ny];
    }
  }
  assert.deepEqual(map.things.filter((x) => !Number.isInteger(x.x)).map((x) => x.name), [], "between two pixels a thing doesn't hide the lights behind it");
  const s = strung(map); assert.ok(s.length > 30 && windowsOf(map).length > 1);
  map.doors.forEach((l, i) => l.forEach((d) => assert.ok(s.every((p) => p.y < map.rooms.find((q) => q.band === i + 1)!.Y || p.y > map.rooms.find((q) => q.band === i + 1)!.F || Math.abs(p.x + 1 - d) >= 17), `door at ${d}`)));
});
