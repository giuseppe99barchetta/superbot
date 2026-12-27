import { test } from "node:test";
import assert from "node:assert/strict";
import type { Body } from "./office.ts";

// A canvas that keeps its pixels, with only what a frame by day draws with. A file of its own: the pictures are cached.
class Ink {
  fillStyle = ""; globalCompositeOperation = "source-over"; ox = 0; oy = 0; px: (string | undefined)[]; el: { width: number; height: number };
  constructor(el: { width: number; height: number }) { this.el = el; this.px = new Array(el.width * el.height); }
  setTransform() { this.ox = this.oy = 0; } translate(x: number, y: number) { this.ox += x; this.oy += y; }
  dot(x: number, y: number, c?: string) { x += this.ox; y += this.oy; if (x >= 0 && y >= 0 && x < this.el.width && y < this.el.height) this.px[y * this.el.width + x] = c; }
  clearRect(x: number, y: number, w: number, h: number) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.dot(x + i, y + j); }
  fillRect(x: number, y: number, w: number, h: number) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.dot(x + i, y + j, this.fillStyle); }
  drawImage(img: any, x: number, y: number) { const { px } = img.getContext("2d") as Ink; for (let j = 0; j < img.height; j++) for (let i = 0; i < img.width; i++) { const c = px[j * img.width + i]; if (c) this.dot(x + i, y + j, this.globalCompositeOperation === "destination-out" ? undefined : c); } }
}
(globalThis as any).document = { hidden: false, addEventListener() {}, removeEventListener() {}, createElement: () => { let g: Ink | undefined; const el = { width: 0, height: 0, getContext: () => (g ??= new Ink(el)) }; return el; } };
(globalThis as any).cancelAnimationFrame = () => {};
const { Stage } = await import("./officestage.ts"), { solid, FEET } = await import("./officeart.ts");

test("a cat that crosses who walks never covers them", (t) => {
  t.mock.method(performance, "now", () => 1000); t.mock.timers.enable({ apis: ["setTimeout"] });
  const el = document.createElement("canvas"), stage = new Stage(el, () => {}); stage.layout("tall", true);
  const b = { id: "b", name: "Developer", color: "#e8702e", shape: "bean", harness: "claude", primary: false } as Body;
  stage.set({ people: [b], st: { b: { st: "idle", since: 0, job: null, others: [] } }, wires: [], night: null, light: "day", t: 1000, quota: null, queue: [], mail: [], season: null, cats: "rest" }, false);
  const w = stage.who.get("b")!, { cats } = stage, y = stage.map.aisles[3], paint = () => { stage.kick(); return [...(el.getContext("2d") as unknown as Ink).px]; };
  Object.assign(w, { x: 100, y, path: [[200, y]], face: "right" }); let seen = 0;
  for (const [dx, dy] of [[0, 0], [-5, 7], [8, 25], [-9.6, 3.4], [6, -4]]) {
    cats.forEach((c, i) => Object.assign(c, { x: 100 + dx + i * 3, y: y + dy, path: [[0, y]] })); stage.cats = cats; const been = paint(); stage.cats = []; const bare = paint();
    let covered = 0; for (let j = 0; j < w.spr!.height; j++) for (let i = 0; i < w.spr!.width; i++) { const k = (j + 10 + Math.round(w.top - FEET)) * el.width + i + 10 + Math.round(w.x - 16); if (solid(w.spr!, i, j) && been[k] !== bare[k]) covered++; }
    assert.equal(covered, 0, `the cats at ${dx}, ${dy}`); seen += been.filter((c, i) => c !== bare[i]).length;
  }
  assert.ok(seen > 300, "and what sticks out is there");
});
test("a cat on a desk hides nothing of who works there: not the person, not the screen, not what lies on it", (t) => {
  t.mock.method(performance, "now", () => 1000); t.mock.timers.enable({ apis: ["setTimeout"] });
  const el = document.createElement("canvas"), stage = new Stage(el, () => {}); stage.layout("wide");
  const bots = ["a", "b"].map((id) => ({ id, name: "Developer", color: "#e8702e", shape: "bean", harness: "claude", primary: false }) as Body), st = Object.fromEntries(bots.map((b) => [b.id, { st: "coding" as const, since: 0, job: null, others: [] }]));
  stage.set({ people: bots, st, wires: ["", "", ""].map(() => ({ from: "a", to: "b", next: false })), night: null, light: "day", t: 1000, quota: null, queue: [], mail: [], season: null, cats: "rest" }, false);
  const at = stage.who.get("b")!.at as Required<typeof stage.map.seats[number]>, { cats } = stage, paint = () => { stage.kick(); return [...(el.getContext("2d") as unknown as Ink).px]; };
  cats.length = 1;
  for (const does of ["swat", "sleep", "loaf"] as const) for (const beat of [0, 250, 2000]) {
    t.mock.method(performance, "now", () => 1000 + beat); stage.cats = []; const was = paint(); stage.cats = cats; const x = at.desk + 14, y = at.top + 7; Object.assign(cats[0], { to: { ...at, x, y, z: 15, at }, x, y, path: null, does, till: Infinity }); const now = paint(); let seen = 0;
    now.forEach((c, i) => { if (c === was[i]) return; seen++; const px = i % el.width - 10 - at.desk, py = Math.floor(i / el.width) - 10 - at.top; assert.ok(px >= 1 && px <= 22 && py >= -3 && py <= 8, `${does}: ${px}, ${py}`); }); assert.ok(seen > 80, `${does}: it is there`);
  }
});
