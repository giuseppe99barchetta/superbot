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
  const { stage, show, run } = office(t, kind, staffed); const rest = staffed ? ids.slice(0, 3) : []; show([], false, { cats: "rest" }, rest); const { cats } = stage, did = cats.map(() => new Set<string>()), where = cats.map(() => new Set<string>()); let both = 0, moves = 0, n = 0; assert.equal(cats.length, 2);
  for (let i = 0; i < 4800; i++) { run(0.5); n++; assert.notEqual(cats[0].does, cats[1].does); assert.ok(cats[0].to !== cats[1].to && (cats[0].to.band !== cats[1].to.band || Math.abs(cats[0].to.x - cats[1].to.x) > 20)); assert.ok(cats.every((c) => c.does !== "eat"), "no meal, nobody eats"); both += +cats.every((c) => c.path); moves += +(stage.fps > 2);
    cats.forEach((c, k) => { if (c.path) return; did[k].add(c.does); where[k].add(`${c.x},${c.y}`); assert.deepEqual([c.x, c.y], [c.to.x, c.to.y]); }); }
  for (const k of [0, 1]) { assert.ok(did[k].size > 4, [...did[k]].join()); assert.ok(where[k].size > 5, `${where[k].size} places`); }
  assert.deepEqual([...new Set([...did[0], ...did[1]])].sort(), ["loaf", "pet", "play", "scratch", "sit", "sleep", "swat"].filter((x) => x !== "pet" || staffed)); assert.ok(both / n < 0.05 && moves / n < 0.4, `together ${both / n}, moving ${moves / n}`);
  show([], true, { cats: "eat" }); run(60); assert.ok(cats.every((c) => c.does === "eat" && !c.path && c.to === c.bowl)); run(300); assert.ok(cats.every((c) => c.does === "eat"), "as long as the meal lasts");
  show([], true, { cats: "rest" }); run(5); assert.ok(cats.every((c) => c.to === c.home && !c.path) && cats[0].does !== cats[1].does);
  stage.calm = true; show([], true, { cats: "rest" }); const was = JSON.stringify(cats); run(600); stage.kick(); assert.equal(stage.fps, 0); assert.equal(JSON.stringify(cats), was, "with less motion they stay as they are");
  show([], true, { cats: "eat" }); assert.ok(cats.every((c) => !c.path && c.x === c.bowl.x && c.y === c.bowl.y), "and a meal finds them at the bowls"); show([], true, { cats: null }); assert.equal(stage.cats.length, 0);
});
/** The first cat, from its home or from beside who rests, does `what`, if there is a luck that brings it there; the other one rests. */
function pets(t: TestContext, rest: string[] = [], on: string[] = []) {
  let luck: number | undefined; t.mock.method(Math, "random", () => { const l = luck ?? 0.9; luck = undefined; return l; }); const all = office(t, "wide", rest.length > 0); all.show(on, false, { cats: "rest" }, rest);
  const [c, other] = all.stage.cats, from = all.at(rest[0])?.at ?? c.home, arrive = () => { all.run(0.6); for (let i = 0; i < 400 && c.path; i++) all.run(0.1); };
  const next = (what: string) => [0.02, 0.1, 0.18, 0.26, 0.34].some((l) => { Object.assign(other, { to: other.home, path: null, till: Infinity }); Object.assign(c, { to: from, x: from.x, y: from.y, does: "sit", path: null, till: 0 }); luck = l; arrive(); return c.does === what; });
  return { ...all, c, next, arrive };
}
for (const kind of ["wide", "tall"] as const) test(`${kind}: within 40 seconds a cat runs about from room to room, and then again every minute or two`, (t) => {
  let seed = 11; t.mock.method(Math, "random", () => (seed = (seed * 16807) % 2147483647) / 2147483647);
  const { stage, show, run } = office(t, kind); show([], false, { cats: "rest" }); const runs: number[] = []; let was = false, took = 0; const rooms = new Set<number>();
  for (let s = 0; s < 1200; s += 0.25) { run(0.25); const c = stage.cats.find((c) => c.path && c.pace > 100); if (c) { took += 0.25; rooms.add(stage.map.rooms.findIndex((q) => c.x >= q.X && c.x < q.X + q.W && c.y >= q.Y && c.y < q.Y + q.H)); assert.equal(stage.fps, 16); } if (c && !was) runs.push(s); was = !!c; }
  assert.ok(runs[0] <= 41, `the first after ${runs[0]} s`); for (const [i, s] of runs.entries()) if (i) assert.ok(s - runs[i - 1] < 150, `${s - runs[i - 1]} s between two`); assert.ok(took / runs.length > 4 && took / runs.length < 12 && rooms.size > 3, `${took / runs.length} s each, in ${rooms.size} rooms`);
});
test("a cat pushes the cup off a desk, sleeps there, and later the cup is back; if the desk has something to tell it goes", (t) => {
  const { stage, show, run, c, next, arrive } = pets(t); assert.ok(next("swat")); assert.equal(c.x, c.to.at!.desk + 14); const desk = c.to.at; assert.ok(stage.fps > 2);
  c.till = 0; arrive(); assert.ok(c.to.at === desk && ["loaf", "sleep"].includes(c.does), "it stays on the desk"); show([], true, { cats: "rest", mail: ["b"] }); assert.ok(!c.to.at && c.path, "a letter came: off the desk"); show([], true, { cats: "rest" });
  assert.ok(!next("swat"), "nothing left on the only desk there is"); c.till = Infinity; run(61); assert.ok(next("swat"), "the cup is back");
});
test("only who rests strokes a cat, and stays at rest; called to work it gets up and the cat goes", (t) => {
  const { show, c, at, next } = pets(t, [FOOT]), w = at(FOOT)!; assert.ok(next("pet")); assert.ok(c.to.pal === w && c.x === w.x + 16 && w.at.spot);
  show([FOOT], true, { cats: "rest" }); assert.ok(at(FOOT)!.path && c.does !== "pet" && !c.to.pal);
});
test("who works doesn't stroke the cats", (t) => { const busy = pets(t, [], [FOOT, CAR]); assert.ok(!busy.next("pet"), "all at work"); });
for (const [kind, staffed] of [["wide", false], ["tall", false], ["wide", true], ["tall", true]] as const) test(`${kind}${staffed ? ", the full staff" : ""}: the cats sleep on the trees and on the sofa, also between two who sit there`, (t) => {
  let seed = 3; t.mock.method(Math, "random", () => (seed = (seed * 16807) % 2147483647) / 2147483647); const { stage, show, run } = office(t, kind, staffed), full = staffed ? ids.slice(0, 7) : []; show([], false, { cats: "rest" }, full); let sofa = 0, tree = 0;
  const seats = stage.map.spots.filter((s) => s.room === "lounge" && s.sit).map((s) => s.x).sort((a, b) => a - b); if (staffed) assert.ok([...stage.who.values()].some((w) => w.at.x === seats[0] || w.at.x === seats[1]), "somebody sits there");
  for (let i = 0; i < 2400; i++) { run(1); for (const c of stage.cats) if (!c.path && ["sleep", "loaf"].includes(c.does)) { sofa += +(c.to.room === "lounge" && c.to.z === 10 && c.x > seats[0] && c.x < seats[1]); tree += +(c.to.z === 28); } } assert.ok(sofa > 60 && tree > 60, `${sofa} s on the sofa, ${tree} s on a tree`);
});
for (const [kind, staffed] of [["wide", false], ["tall", false], ["wide", true], ["tall", true]] as const) test(`${kind}${staffed ? ", the full staff" : ""}: the arcade has a player only while who rests stands at it, and draws no faster for it`, (t) => {
  const { stage, show, run } = office(t, kind, staffed), rest = ids.slice(0, stage.map.spots.filter((s) => !s.ask).length), spot = stage.map.spots.find((s) => s.face === "back" && !s.ask)!, cabinet = stage.map.things.find((x) => x.name === "arcade")!; assert.equal(stage.map.spots.filter((s) => s.face === "back" && !s.ask).length, 1); assert.equal(spot.x, cabinet.x + 12, "right in front of it");
  show([], false); assert.equal(stage.player, undefined, "nobody"); show([], false, {}, rest); const w = stage.player!; assert.ok(w && w.at === spot); assert.equal(stage.fps, 2);
  show([w.b.id], true, {}, rest.filter((id) => id !== w.b.id)); assert.ok(w.path && stage.player !== w, "called to work, it leaves"); run(40); assert.notEqual(stage.player, w);
  const plays = () => stage.player; show([], false); show([], true, {}, rest); assert.equal(plays(), undefined, "still on its way there"); run(60); const p = plays()!; assert.ok(p && p.at === spot, "there, it plays");
  show([], false, { st: Object.fromEntries(["b", ...rest].map((id) => [id, { st: "coding", since: 0, job: null, others: [] }])) }, rest); assert.ok(p.at === spot && !plays(), "at work with no desk left, it stands there and doesn't play");
});
test("a question brings its Bot to your desk and the answer sends it back; robots stay where they are", (t) => {
  const { stage, show, run, at } = office(t), asks = { b: { st: "waiting_user" as const, since: 0, job: null, others: [] } }; show([], false); const w = at("b")!, own = w.at; assert.ok(own.desk);
  show([], true, { st: asks }); assert.ok(w.path && w.at.ask); run(20); assert.ok(!w.path && w.x === w.at.x); assert.equal(stage.player, undefined, "it doesn't play");
  show([]); assert.ok(w.path && w.at === own); run(20); assert.ok(!w.path && w.x === own.x);
  stage.calm = true; show([], true, { st: asks }); assert.ok(!w.path && w.at.ask && w.x === w.at.x, "with less motion it is there already"); stage.calm = false;
  for (const cast of ["robots", "none"] as const) { stage.cast = cast; show([], true, { st: asks }); assert.ok(!w.path && w.at === own, cast); }
});
