import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { drives, type Body, type Status } from "./office.ts";
import type { Scene } from "./officestage.ts";

// A page with a canvas that draws nothing, and a clock moved by hand.
const pen = new Proxy({}, { get: () => () => {}, set: () => true });
(globalThis as any).document = { hidden: false, addEventListener() {}, removeEventListener() {}, createElement: () => ({ width: 0, height: 0, getContext: () => pen }) };
const { Stage } = await import("./officestage.ts");
const ids = Array.from({ length: 40 }, (_, i) => `b${i}#2`), CAR = ids.find(drives)!, FOOT = ids.find((x) => !drives(x))!;
const bot = (id: string) => ({ id, name: "Developer", color: "#e8702e", shape: "bean", harness: "claude", primary: false, ...(id.includes("#") && { of: id.slice(0, -2), place: 2, car: drives(id) }) }) as Body;
function office(t: TestContext, kind: "wide" | "tall" = "wide", staffed = false) {
  let now = 0, next: (() => void) | undefined; const st: Record<string, Status> = {};
  t.mock.method(performance, "now", () => now); t.mock.timers.enable({ apis: ["setTimeout"] });
  (globalThis as any).requestAnimationFrame = (f: () => void) => { next = f; return 1; }; (globalThis as any).cancelAnimationFrame = () => { next = undefined; }; (document as any).hidden = false;
  const stage = new Stage(document.createElement("canvas"), () => {}); stage.layout(kind, staffed);
  /** `on`: who is there, at work. */
  const show = (on: string[], live = true, o: Partial<Scene> = {}, rest: string[] = []) => { const people = [...["b", ...on].map(bot), ...rest.map((id) => ({ ...bot(id), stays: true }))]; for (const b of people) st[b.id] = { st: b.of && !b.stays ? "coding" : "idle", since: 0, job: null, others: [] }; stage.set({ people, st: Object.fromEntries(people.map((b) => [b.id, st[b.id]])), wires: [], night: null, light: "day", t: 1000, quota: null, queue: [], mail: [], season: null, ...o }, live); };
  const run = (s: number) => { for (const end = now + s * 1000; now < end; ) { now += 34; t.mock.timers.tick(34); const f = next; next = undefined; f?.(); } };
  return { stage, show, run, at: (id: string) => stage.who.get(id), car: (id: string) => stage.cars.get(id) };
}

for (const kind of ["wide", "tall"] as const) test(`${kind}: by car it comes in, parks, gets out and walks to its desk; done, it goes the way it came`, (t) => {
  const { stage, show, run, at, car } = office(t, kind); show([], false); show([CAR]);
  const stall = car(CAR)!.stall, w = at(CAR)!; assert.ok(w.rides && car(CAR)!.path && stage.fps === 30); run(0.2); assert.deepEqual([w.x, w.y], [car(CAR)!.x, car(CAR)!.y], "in its car");
  for (let i = 0; i < 100 && w.rides; i++) run(0.1); assert.ok(!car(CAR)!.path && w.path, "parked, and on foot"); assert.ok(Math.hypot(w.x - stall.x, w.y - stall.y) < 12, "from beside the car");
  run(20); assert.ok(!w.path && w.at.desk && w.x === w.at.x); assert.ok(car(CAR), "the car waits"); assert.ok(stage.fps < 30);
  show([]); assert.ok(at(CAR)!.gone); run(2); show([]); assert.ok(at(CAR)!.path, "other news don't stop it"); for (let i = 0; i < 300 && at(CAR); i++) run(0.1); assert.ok(!at(CAR) && car(CAR)!.out, "it drives off"); run(8); assert.equal(stage.cars.size, 0); assert.ok(stage.fps < 30);
});
test("on foot it comes from the lounge and goes back there, and there is no car", (t) => {
  const { stage, show, run, at } = office(t); show([], false); show([FOOT]); const w = at(FOOT)!, sofa = stage.map.spots.filter((x) => x.room === "lounge"); assert.ok(!w.rides && w.path && sofa.some((x) => x.x === w.x && x.y === w.y)); assert.equal(stage.cars.size, 0);
  run(20); assert.ok(w.at.desk && !w.path); show([]); assert.equal(at(FOOT)!.at.room, "lounge"); run(20); assert.equal(at(FOOT), undefined);
});
for (const kind of ["wide", "tall"] as const) test(`${kind}, the full staff: called from the lounge it walks to a desk and back; who was out comes by car, and through the door with no stall left`, (t) => {
  const { stage, show, run, at, car } = office(t, kind, true), riders = ids.filter(drives).slice(1, stage.map.lot.stalls.length + 1), away = riders.at(-1)!, gate = [...stage.map.lot.gate]; show([], false, {}, [FOOT]); const w = at(FOOT)!, sofa = w.at; assert.ok(sofa.spot && !w.path && !sofa.desk);
  show([FOOT, CAR, ...riders]); assert.ok(at(FOOT) === w && w.path && w.x === sofa.x, "from where it was"); assert.ok(at(CAR)!.rides && car(CAR)); assert.equal(stage.cars.size, stage.map.lot.stalls.length); assert.deepEqual([car(away), at(away)!.x, at(away)!.y], [undefined, ...gate]); run(25); for (const id of [FOOT, CAR, ...riders]) assert.ok(at(id)!.at.desk && !at(id)!.path, id);
  show([], true, {}, [FOOT]); run(0.3); assert.ok(at(away)!.gone && at(CAR)!.gone); run(38); assert.ok(at(FOOT)!.at.spot && !at(FOOT)!.path); assert.deepEqual([at(away), at(CAR), stage.cars.size], [undefined, undefined, 0]);
});
test("at first load, with less motion, hidden or looking back nobody comes or goes: who works sits, its car is parked", (t) => {
  const { stage, show, run, at, car } = office(t), sits = () => { const w = at(CAR)!, c = car(CAR)!; assert.ok(!w.rides && !w.path && w.at.desk && w.x === w.at.x && !c.path); assert.deepEqual([c.x, c.y], c.stall.way.at(-1)); };
  show([CAR], false); sits(); show([], false); assert.equal(stage.who.size + stage.cars.size, 1);
  stage.calm = true; show([CAR]); sits(); show([]); assert.equal(stage.who.size + stage.cars.size, 1); stage.calm = false;
  show([CAR], true, { past: true }); sits(); show([], true, { past: true }); assert.equal(stage.who.size + stage.cars.size, 1);
  show([CAR]); run(0.3); assert.ok(at(CAR)!.rides); (document as any).hidden = true; show([CAR]); sits(); (document as any).hidden = false;
  show([]); run(1); show([], false); assert.equal(stage.who.size + stage.cars.size, 1, "on its way out when the page went: gone");
});
test("called again on its way out it turns back; done while still in the car, it drives off; with the stalls all taken the others walk", (t) => {
  const { stage, show, run, at, car } = office(t); show([CAR], false); show([]); run(1.5); const w = at(CAR)!, x = [w.x, w.y]; show([CAR]); assert.deepEqual([w.gone, w.x, w.y, !!w.path], [false, ...x, true]); run(20); assert.ok(w.at.desk && !w.path && car(CAR) && !car(CAR)!.out);
  show([], false); show([CAR]); run(0.2); show([]); assert.ok(!at(CAR) && car(CAR)!.out); show([CAR]); assert.ok(at(CAR)!.rides && !car(CAR)!.out); show([]); run(9); assert.equal(stage.cars.size, 0);
  const many = Array.from({ length: 60 }, (_, i) => `c${i}#2`).filter(drives).slice(0, 14); show(many); assert.equal(stage.cars.size, 10); assert.equal(new Set([...stage.cars.values()].map((c) => c.stall)).size, 10); assert.equal([...stage.who.values()].filter((w) => w.rides).length, 10);
});
for (const cast of ["robots", "none"] as const) test(`${cast}: nobody walks or drives, everybody is at its desk at once`, (t) => {
  const { stage, show, at } = office(t); show([CAR], false); stage.cast = cast; show([CAR, FOOT]);
  assert.equal(stage.cars.size, 0); for (const id of ["b", CAR, FOOT]) { const w = at(id)!; assert.ok(!w.path && !w.rides && w.at.desk && w.x === w.at.x && w.y === w.at.y, id); }
  assert.ok(stage.fps < 30); show([]); assert.equal(stage.who.size, 1, "done, it is just gone");
});
for (const [kind, staffed] of [["wide", false], ["tall", true]] as const) test(`${kind}${staffed ? ", the full staff" : ""}: each cat goes its own way, never doing what the other does, and only a meal brings them to the bowls`, (t) => {
  let seed = 7; t.mock.method(Math, "random", () => (seed = (seed * 16807) % 2147483647) / 2147483647);
  const { stage, show, run } = office(t, kind, staffed); show([], false, { cats: "rest" }); const { cats } = stage, did = cats.map(() => new Set<string>()), where = cats.map(() => new Set<string>()); let both = 0, moves = 0, n = 0; assert.equal(cats.length, 2);
  for (let i = 0; i < 2400; i++) { run(0.5); n++; assert.notEqual(cats[0].does, cats[1].does); assert.ok(cats[0].to !== cats[1].to && (cats[0].to.band !== cats[1].to.band || Math.abs(cats[0].to.x - cats[1].to.x) > 20)); assert.ok(cats.every((c) => c.does !== "eat"), "no meal, nobody eats"); both += +cats.every((c) => c.path); moves += +(stage.fps > 2);
    cats.forEach((c, k) => { if (c.path) return; did[k].add(c.does); where[k].add(`${c.x},${c.y}`); assert.deepEqual([c.x, c.y], [c.to.x, c.to.y]); }); }
  for (const k of [0, 1]) { assert.deepEqual([...did[k]].sort(), ["back", "loaf", "play", "side", "sit", "sleep"]); assert.ok(where[k].size > 5, `${where[k].size} places`); }
  assert.ok(both / n < 0.05 && moves / n < 0.4, `together ${both / n}, moving ${moves / n}`);
  show([], true, { cats: "eat" }); run(60); assert.ok(cats.every((c) => c.does === "eat" && !c.path && c.to === c.bowl)); run(300); assert.ok(cats.every((c) => c.does === "eat"), "as long as the meal lasts");
  show([], true, { cats: "rest" }); run(8); assert.ok(cats.every((c) => c.to === c.home && !c.path) && cats[0].does !== cats[1].does);
  stage.calm = true; show([], true, { cats: "rest" }); const was = JSON.stringify(cats); run(600); stage.kick(); assert.equal(stage.fps, 0); assert.equal(JSON.stringify(cats), was, "with less motion they stay as they are");
  show([], true, { cats: "eat" }); assert.ok(cats.every((c) => !c.path && c.x === c.bowl.x && c.y === c.bowl.y), "and a meal finds them at the bowls"); show([], true, { cats: null }); assert.equal(stage.cats.length, 0);
});
