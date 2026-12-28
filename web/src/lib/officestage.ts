// The only file of the Office (ADR 0030) that touches the canvas and time. It draws the whole office at 1:1; pan and zoom are CSS, so moving the view draws nothing.
// Frames per second: 30 while somebody walks or a drone flies, 16 while a cat runs, 8 while one only walks or somebody works, 4 while a cat eats, plays or the like, 2 with everybody idle, 0 when hidden, asleep, offline or saving power.
import { bell, cached, canvas, car, cat, cup, drone, emblem, envelope, FEET, folder, furn, game, grid, heart, mix, NAPS, person, robot, screen, solid, sprite, toy, TOYS, type Arms, type Eyes, type Face, type Look as Wears, type Nap, type Paint, type Pic, type Pose } from "./officeart.ts";
import { bellOf, boardOf, build, chartOf, EDGE, nooks, paintBuilding, paintWindow, route, sag, sizeOf, sofaBed, strung, trees, windowsOf, type Building, type Kind, type Light, type Place, type Seat } from "./officemap.ts";
import { bulb, BULB, DECOR, outside, type Look, type Shine } from "./officeseason.ts";
import { GROWTH } from "./officethings.ts";
import { deptOf, places, resting, seating, type Link, type Body, type State, type Status } from "./office.ts";

export const POSE: Record<State, [Arms, Eyes]> = {
  planning: ["up", "up"], thinking: ["rest", "up"], reading: ["rest", "scan"], coding: ["type", ""], writing: ["type", ""], configuring: ["type", ""], automating: ["type", ""], designing: ["type", ""], testing: ["rest", "scan"], reviewing: ["hold", "scan"], delegating: ["up", "joy"], waiting_agent: ["rest", "up"], waiting_user: ["up", "wait"], speaking: ["up", ""], meeting: ["rest", ""],
  limited: ["slump", "sleep"], error: ["slump", "err"], completed: ["up", "joy"], offline: ["slump", ""], working: ["type", ""], terminal: ["type", ""], tool: ["hold", ""], idle: ["rest", "sleep"],
};
const LAMP: Record<Light, string> = { day: "", dusk: "#6d6796", night: "#3a4478" }; // "": no lamp needed
const LAST = GROWTH.at(-1)![0];
const SPEED = 84, DRIVE = 60; // px a second, on foot and by car
type Put = (img: Pic, x: number, y: number) => void;

/** A pool of light in flat steps, so it stays pixel art. */
const pool = (rx: number, ry: number, color: string) => cached(`pool-${rx}-${ry}-${color}`, () => {
  const c = canvas(2 * rx, 2 * ry), g = c.getContext("2d")!;
  g.globalCompositeOperation = "lighter"; g.fillStyle = color;
  for (const k of [1, 0.86, 0.72, 0.58, 0.44, 0.3]) for (let h = Math.round(ry * k) - 1, y = -h; y <= h; y++) { const w = Math.round(Math.round(rx * k) * Math.sqrt(1 - (y * y) / (h * h))); if (w) g.fillRect(rx - w, ry + y, 2 * w, 1); }
  return c;
});
/** In the shade, whatever the light: who works of the full staff stands out from who rests. After dark the lamps do it. */
const tinted = (f: Pic, by: string) => { const c = canvas(f.width, f.height), g = c.getContext("2d")!; g.drawImage(f, 0, 0); g.globalCompositeOperation = "multiply"; g.fillStyle = by; g.fillRect(0, 0, c.width, c.height); g.globalCompositeOperation = "destination-in"; g.drawImage(f, 0, 0); return c; };
/** A dot of a line, with a dark edge: it must show on every floor. */
const dot = (r: Paint, x: number, y: number, n: number, c: string) => { r(x - 1, y, n + 2, n, "#1b182455"); r(x, y - 1, n, n + 2, "#1b182455"); r(x, y, n, n, c); };

export interface Walker { b: Body; at: Place; x: number; y: number; band: number; path: [number, number][] | null; face?: Face; i: number; spr?: Pic; top: number; /** Still in its car. */ rides?: boolean; /** Its job is over and it is no longer in the office: it is on its way out. */ gone?: boolean }
interface Car { stall: NonNullable<Building["lot"]>["stalls"][number]; color: string; x: number; y: number; path: [number, number][] | null; out: boolean }
/** Goes on along its path; true at the end of it. */
function step(o: { x: number; y: number; path: [number, number][] | null; face?: Face }, go: number): boolean {
  while (go > 0 && o.path!.length) {
    const [x, y] = o.path![0], dx = x - o.x, dy = y - o.y, far = Math.hypot(dx, dy);
    if (far > 0.5) o.face = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? "left" : "right") : dy < 0 ? "back" : "front";
    if (far <= go) { o.x = x; o.y = y; go -= far; o.path!.shift(); } else { o.x += (dx / far) * go; o.y += (dy / far) * go; go = 0; }
  }
  if (o.path!.length) return false;
  o.path = null; return true;
}
const length = (from: { x: number; y: number }, path: [number, number][]) => { let far = 0, { x, y } = from; for (const [a, b] of path) { far += Math.hypot(a - x, b - y); [x, y] = [a, b]; } return far; };
/** A thing as it is drawn now: in a season some are another piece, and `on` is what shines on it. */
interface Stand { t: Building["things"][number]; key: string; img: Pic; x: number; y: number; on: Shine[]; dressed: boolean }
/** Where a cat can be, and whose it is: a toy, the desk of a Bot, or beside who strokes it. */
interface Corner extends Place { toy?: Toy; at?: Seat; pal?: Walker }
/** `to`: where it is or goes, `from` where it was, and what it `does` there until `till`; then it finds something else to do. */
interface Cat { home: Place; bowl: Place; to: Corner; from?: Corner; does: Nap; /** px a second */ pace: number; till: number; x: number; y: number; path: [number, number][] | null }
const STROLL = 60, RUN = 190; // px a second
/** What a cat does besides resting, each as likely as the others that can be done now. */
const FUN = ["play", "scratch", "swat", "pet"] as const;
type Fun = (typeof FUN)[number];
const LIES = 60_000; // how long what a cat pushed off a desk stays on the floor
interface Toy { name: (typeof TOYS)[number]; at: Place }
const far = (c: { x: number; y: number }, p: { x: number; y: number }) => Math.hypot(p.x - c.x, p.y - c.y);
const some = <T>(l: readonly T[]): T => l[Math.floor(Math.random() * l.length)];
const PETS = new Set(["cushion", "feeder", "tree"]);
interface Flight { a: Walker; b: Walker; color: string; t: number }
export interface Scene { people: Body[]; st: Record<string, Status>; wires: Link[]; /** Who has the request you follow, or will: the others fade. */ team?: Set<string>; /** The Bot on Night Shift. */ night: string | null; light: Light; t: number; /** What the battery and the board show: the part left (null: not known), and the colour of who each waiting job is for. */ quota: number | null; queue: string[]; /** What the screen in Business shows, see `bars`. null, or left out: not known, and it is off. */ jobs?: [done: number, failed: number][] | null; /** You at your desk: how you look, the colour of who asks each question, how many things are to do. null, or left out: nobody sits there. */ you?: { look: Wears; asks: string[]; todo: number } | null; /** Who wrote to you, and you haven't read it. */ mail: string[]; /** What the office is decorated for. */ season: Look | null; /** One stands on the bookcase. */ trophy?: boolean; /** The highest milestone of jobs that was reached: what came with it is there. */ grown?: number; /** The symbol on the company's sign. Left out: no sign. */ company?: string; /** The cats, if they are on: they eat only while a real feeder's meal is just given. */ cats?: "rest" | "eat" | null; /** An update waits to be installed: its parcel is there. */ parcel?: boolean; /** Looking back: a moment lasts less than the way from the car to a desk, so nobody comes or goes on foot. */ past?: boolean }

export class Stage {
  map!: Building;
  who = new Map<string, Walker>();
  cars = new Map<string, Car>();
  frames = 0;
  #g: CanvasRenderingContext2D; #s: Scene | null = null; #seat: Record<string, Seat> = {}; #at: Record<string, Place> = {}; #flights: Flight[] = []; cats: Cat[] = []; #toys: Toy[] = []; #nooks: Place[] = []; #trees: ReturnType<typeof trees> = []; #sofaBed!: Place; /** Whose cup is on the floor, and since when. */ #spilt = new Map<Seat, number>(); /** When a cat next runs about. */ #wild = 0;
  #shade!: Pic; #shaded = ""; #back = { key: "", img: null as Pic | null }; #t0 = performance.now(); #last = 0; #timer: ReturnType<typeof setTimeout> | undefined; #raf = 0; #key = "";
  /** The bell swings until then. */ #rings = 0;
  /** Only when something changes: no loop, nobody walks. */ calm = false;
  /** Not live: it stays as it is. */ still = false;
  /** Nobody can see it. */ #asleep = false;
  set asleep(v: boolean) { if (v !== this.#asleep) { this.#asleep = v; this.kick(); } }
  /** Who is drawn: people, robots that stay at their desk, or nobody. */ cast: "people" | "robots" | "none" = "people";
  links = false; pick: string | null = null;

  el: HTMLCanvasElement; #onmove: () => void;

  constructor(el: HTMLCanvasElement, onmove: () => void) { this.el = el; this.#onmove = onmove; this.#g = el.getContext("2d")!; document.addEventListener("visibilitychange", this.kick); }
  destroy() { document.removeEventListener("visibilitychange", this.kick); this.#stop(); this.#s = null; }
  /** `staffed`: see `build`. */
  layout(kind: Kind, staffed = false) {
    this.map = build(kind, staffed); [this.el.width, this.el.height] = sizeOf(this.map);
    this.#shade = canvas(this.el.width, this.el.height); this.#shaded = ""; this.who.clear(); this.cars.clear(); this.#flights = []; this.cats = []; this.#nooks = nooks(this.map); this.#trees = trees(this.map); this.#sofaBed = sofaBed(this.map); this.#spilt.clear(); this.#at = {}; this.#key = this.#back.key = ""; // the same kind can have other rooms
  }
  /** New data. `live`: it happened while you watch, so people walk; otherwise they are already there. */
  set(s: Scene, live: boolean) {
    this.#s = s; this.#seat = seating(s.people, this.map.seats, this.#seat); this.#at = places(s.people, s.st, this.#seat, this.map.spots, this.#at, s.t);
    const desks = this.cast !== "people"; // nobody comes or goes: everybody is at its desk, a robot at the table only for a meeting
    if (desks) { this.cars.clear(); for (const b of s.people) if (this.#seat[b.id] && !(this.cast === "robots" && ["speaking", "meeting"].includes(s.st[b.id].st))) this.#at[b.id] = this.#seat[b.id]; }
    const walk = live && !this.calm && !this.#asleep && !document.hidden, feet = walk && !desks;
    if (!walk) this.#flights = []; // nothing stays in mid-air
    const act = feet && !s.past, extra = (b: Body) => !!b.of;
    if (!act) for (const c of this.cars.values()) { const [x, y] = c.stall.way.at(-1)!; Object.assign(c, { x, y, path: null }); }
    for (const [id, w] of this.who) if (!s.people.some((b) => b.id === id) && !(act && w.gone)) { if (act && extra(w.b)) this.#leave(id, w); else this.who.delete(id); }
    for (const [id, c] of this.cars) if (!this.who.has(id) && !c.path) this.cars.delete(id);
    s.people.forEach((b, i) => {
      const to = this.#at[b.id], w = this.who.get(b.id);
      if (!w) {
        const c = !desks && b.car ? this.#park(b, act) : undefined, from = !act || !extra(b) ? undefined : c?.stall ?? this.#door();
        return void this.who.set(b.id, { b, at: to, x: (from ?? to).x, y: (from ?? to).y, band: to.band, path: from ? route(this.map, from, to) : null, rides: !!from && !!c, i, top: 0 });
      }
      w.b = b; w.gone = false;
      if (!feet && w.path) Object.assign(w, { path: null, rides: false, x: to.x, y: to.y });
      if (w.at === to) return;
      if (w.rides) return void Object.assign(w, { path: route(this.map, this.cars.get(b.id)!.stall, to), at: to, band: to.band });
      Object.assign(w, feet ? { path: route(this.map, w.path ? { x: w.x, y: w.y, band: w.band } : w.at, to) } : { x: to.x, y: to.y }, { at: to, band: to.band });
    });
    this.#pets(walk);
    const key = JSON.stringify([this.cast, s.light, s.night, Math.ceil((s.quota ?? 0) * 8), s.queue, s.jobs, s.mail, s.you, s.season, s.trophy, s.grown, s.company, s.parcel, s.cats, s.wires, [...s.team ?? "*"], this.calm, this.links, this.pick, s.people.map((b) => [b.id, b.name, b.color, b.shape, b.look, b.primary, s.st[b.id].st, s.st[b.id].on, this.#at[b.id].x, this.#at[b.id].y])]);
    if (key !== this.#key) { this.#key = key; this.kick(); }
    this.#onmove();
  }
  /** A meal calls the cats to their bowls, and after it each sleeps on its cushion. For the rest see `#roam`. */
  #pets(walk: boolean) {
    const { cats } = this.#s!, first = !this.cats.length;
    if (!cats) { this.cats = []; return; }
    if (first) {
      const { things, rooms } = this.map, band = rooms.find((q) => q.id === "homelab")!.band, feeder = things.find((t) => t.name === "feeder")!, at = (x: number, y: number): Place => ({ room: "homelab", band, x, y, via: x });
      this.#wild = performance.now() + 15_000 + Math.random() * 25_000; this.#toys = []; for (const name of TOYS) { const free = this.#nooks.filter((n) => this.#free(n)); if (free.length) this.#toys.push({ name, at: some(free) }); }
      for (const [i, t] of things.filter((t) => t.name === "cushion").entries()) { const home = at(t.x + 12, t.y - 2), c: Cat = { home, bowl: at(feeder.x + (i ? 42 : -8), feeder.y + 1), to: home, does: "eat", pace: STROLL, till: 0, x: home.x, y: home.y, path: null }; this.cats.push(c); this.#roam(c, false); }
    }
    for (const [i, c] of this.cats.entries()) {
      if (cats === "eat" && c.does !== "eat") this.#send(c, c.bowl, "eat", Infinity, walk && !first);
      else if (cats !== "eat" && c.does === "eat") { this.#send(c, c.home, NAPS[i], 30 + Math.random() * 60, walk); this.#wild = Math.max(this.#wild, performance.now() + 20_000); } // first it digests
      else if (c.does !== "eat" && !this.#mine(c.to)) this.#roam(c, walk); // people come first
      else if (!walk && c.path) Object.assign(c, { x: c.to.x, y: c.to.y, path: null });
    }
  }
  /** Nobody and nothing of the cats there. */
  #free = (n: Place) => ![...this.#toys.map((t) => t.at), ...this.cats.map((c) => c.to)].some((o) => o.band === n.band && Math.abs(o.x - n.x) < 44);
  /** Is it still a cat's? Not a desk that is gone or has something to tell where the cat lies. Only who rests strokes one: nobody looks at rest who isn't, nor at work. */
  #mine({ at, pal, x }: Corner) {
    const s = this.#s!, st = (id: string) => s.st[id].st, whose = at && s.people.find((b) => this.#seat[b.id] === at)?.id;
    return !(at && (!whose || s.mail.includes(whose) || ["waiting_user", "error", "limited"].includes(st(whose))))
      && !(pal && (this.cast !== "people" || this.who.get(pal.b.id) !== pal || pal.path || st(pal.b.id) !== "idle" || !pal.at.spot || pal.at.face === "back" || pal.at.x + 16 !== x));
  }
  /** Where a cat can do something, now. On a desk it lies low beside the screen, and hides nothing of who sits there. */
  #corners(does: Fun | "bed"): Corner[] {
    if (does === "play") return this.#toys.map((toy) => ({ ...toy.at, x: toy.at.x + 4, toy }));
    if (does === "scratch") return this.#trees.map((t) => t.post);
    if (does === "swat") return this.map.seats.filter((s) => !this.#spilt.has(s)).map((at) => ({ room: at.room, band: at.band, x: at.desk + 14, y: at.top + 7, via: at.desk + 14, z: 15, at }));
    if (does === "pet") return [...this.who.values()].map((pal) => ({ room: pal.at.room, band: pal.at.band, x: pal.at.x + 16, y: pal.at.y, via: pal.at.x + 16, z: 7, pal }));
    return [...this.#trees.map((t) => t.bed), this.#sofaBed];
  }
  /** What a cat does next, by itself: never what the other one is doing. It rests in another way and mostly elsewhere, often on a tree or on the sofa, or does one of FUN; a floor away at most: the drawing runs faster only while one moves. */
  #roam(c: Cat, walk = true) {
    const others = this.cats.filter((o) => o !== c), near = (p: Place) => !walk || Math.abs(p.band - c.to.band) < 2, secs = (a: number, b: number) => a + Math.random() * (b - a), other = (d: Nap) => d !== c.does && !others.some((o) => o.does === d);
    const handy = (l: Corner[]) => [some(l), some(l)].sort((a, b) => far(c, a) - far(c, b))[0]; // walking is what makes the drawing run
    const spots = (d: Fun | "bed") => this.#corners(d).filter((p) => near(p) && this.#mine(p) && !others.some((o) => o.to.band === p.band && Math.abs(o.to.x - p.x) < 44)), luck = this.calm ? 1 : Math.random() / 0.35;
    if (luck < 1) { const can = FUN.filter((d) => other(d) && spots(d).length), fun = can[Math.floor(luck * can.length)]; if (fun) return this.#send(c, handy(spots(fun)), fun, fun === "swat" ? secs(4, 7) : secs(8, 16), walk); }
    const beds = Math.random() < 0.6 ? spots("bed") : [], does = some(NAPS.filter(other)), stays = this.#mine(c.to) && (NAPS as readonly Nap[]).includes(c.does) && Math.random() < 0.25;
    this.#send(c, stays ? c.to : handy(beds.length ? beds : [c.home, ...this.#nooks.filter(this.#free)].filter(near)) ?? c.home, does, does === "sit" ? secs(15, 35) : secs(80, 160), walk);
  }
  /** Out of nowhere one runs about, from room to room, and then sits as if nothing had happened. */
  #zoom(c: Cat) {
    const others = this.cats.filter((o) => o !== c), path: [number, number][] = []; let to: Place = { ...c.to, x: c.x, y: c.y, band: this.#band(c) };
    for (let i = 0; i < 30 && (length(c, path) < 1000 || !this.#free(to)); i++) { const from = to; to = some(this.#nooks.filter((n) => Math.abs(n.band - from.band) < 2 && Math.hypot(n.x - from.x, n.y - from.y) > 90)); path.push(...route(this.map, { x: from.x, y: from.y, band: from.band }, to)); }
    this.#go(c, to, some(NAPS.filter((n) => n !== "sleep" && !others.some((o) => o.does === n))), 10 + Math.random() * 10, path, RUN);
  }
  /** Where it is, also half way. */
  #band = (c: Cat) => this.map.rooms.find((q) => c.y >= q.Y && c.y < q.Y + q.H)!.band;
  #send(c: Cat, to: Corner, does: Nap, secs: number, walk: boolean) { this.#go(c, to, does, secs, walk && (c.path || to !== c.to) ? route(this.map, { x: c.x, y: c.y, band: this.#band(c) }, to) : null, STROLL); }
  #go(c: Cat, to: Corner, does: Nap, secs: number, path: Cat["path"], pace: number) {
    Object.assign(c, { from: c.to, to, does, path, pace, till: performance.now() + (secs + length(c, path ?? []) / pace) * 1000 }, !path && { x: to.x, y: to.y });
  }
  /** A free place in the lounge, where who doesn't drive comes from and goes to. */
  #sofa(): Place { const l = this.map.spots.filter((x) => x.room === "lounge"), used = new Set(Object.values(this.#at)); return l.find((x) => !used.has(x)) ?? l[0]; }
  /** Where who has no car comes from and goes to. With the full staff the lounge is of who rests there: the others use the way in. */
  #door(): Place { const { staffed, lot: { gate: [x, y], stalls: [{ band }] } } = this.map; return staffed ? { room: "open", band, x, y, via: x } : this.#sofa(); }
  /** Its car: on its way in, or parked already. With every stall taken it has none, and comes on foot. */
  #park(b: Body, comes: boolean): Car | undefined {
    const stall = this.cars.get(b.id)?.stall ?? this.map.lot.stalls.find((s) => ![...this.cars.values()].some((c) => c.stall === s));
    if (!stall) return undefined;
    const [x, y] = comes ? stall.way[0] : stall.way.at(-1)!, c: Car = { stall, color: b.color, x, y, path: comes ? stall.way.slice(1) : null, out: false };
    this.cars.set(b.id, c); return c;
  }
  /** Its time here is over: back to its car, which then drives off, or to the lounge. */
  #leave(id: string, w: Walker) {
    const c = this.cars.get(id), to = c?.stall ?? this.#door();
    if (w.rides || (!c && !this.map.staffed && w.at.room === "lounge" && !w.path)) { this.who.delete(id); if (c) this.#off(c); return; }
    Object.assign(w, { gone: true, path: route(this.map, w.path ? { x: w.x, y: w.y, band: w.band } : w.at, to), at: to, band: to.band });
  }
  #off(c: Car) { c.out = true; c.path = [...c.stall.way].reverse(); }
  /** The courier takes a folder from one Bot to another, in the colour of who sends it. */
  fly(from: string, to: string) {
    const a = this.who.get(from), b = this.who.get(to);
    if (this.calm || this.still || this.#asleep || document.hidden || !a || !b) return;
    this.#flights.push({ a, b, color: a.b.color, t: 0 }); this.kick();
  }
  /** SuperBot was updated: the bell swings for a moment. Where nothing moves by itself it hangs still. */
  ring() { this.#rings = performance.now() + 5000; this.kick(); }
  get fps() {
    if (document.hidden || this.#asleep || this.still || this.calm || !this.#s) return 0;
    if (this.#flights.length || [...this.who.values(), ...this.cars.values()].some((w) => w.path)) return 30;
    if (this.cats.some((c) => c.path && c.pace === RUN)) return 16;
    return this.cats.some((c) => c.path) /* small and slow */ || [...this.#spilt.values()].some((t) => performance.now() - t < 1000) || performance.now() < this.#rings || this.#s.people.some((b) => !resting(this.#s!.st[b.id].st)) ? 8 : this.cats.some((c) => !(NAPS as readonly Nap[]).includes(c.does)) ? 4 /* as often as its two pictures change */ : 2;
  }
  #stop() { clearTimeout(this.#timer); cancelAnimationFrame(this.#raf); }
  /** Draws now, then goes on only as long as something moves. */
  kick = () => { this.#stop(); if (document.hidden || this.#asleep) return; this.#last = performance.now(); this.#draw(0); this.#next(); };
  #next() {
    const f = this.fps;
    if (f) this.#timer = setTimeout(() => (this.#raf = requestAnimationFrame(() => { const t = performance.now(), dt = Math.min(0.2, (t - this.#last) / 1000) /* longer than a frame at 8 a second */; this.#last = t; this.#draw(dt); this.#next(); })), 1000 / f - 4);
  }

  #move(dt: number) {
    let moved = false;
    for (const [id, c] of this.cars) if (c.path) {
      const w = this.who.get(id), there = step(c, DRIVE * dt);
      moved = true;
      if (there && c.out) this.cars.delete(id); else if (w?.rides) Object.assign(w, there ? { rides: false, x: c.stall.x, y: c.stall.y } : { x: c.x, y: c.y }); // its name comes with the car
    }
    for (const [id, w] of this.who) if (w.path && !w.rides) {
      moved = true;
      if (step(w, SPEED * dt) && w.gone) { const c = this.cars.get(id); this.who.delete(id); if (c) this.#off(c); }
    }
    const now = performance.now(), rest = this.cats.filter((c) => !c.path && c.does !== "eat");
    for (const [seat, t] of this.#spilt) if (now - t > LIES) this.#spilt.delete(seat);
    if (rest.length && this.fps && now > this.#wild) { this.#wild = now + 75_000 + Math.random() * 60_000; this.#zoom(some(rest)); }
    for (const c of this.cats) if (c.path) step(c, c.pace * dt); else if (this.fps && now > c.till) {
      if (c.does !== "swat") this.#roam(c);
      else { this.#spilt.set(c.to.at!, now); this.#go(c, c.to, this.cats.some((o) => o.does === "loaf") ? "sleep" : "loaf", 15 + Math.random() * 25, null, STROLL); } // down it goes, and the desk is a good bed
    }
    this.#flights = this.#flights.filter((f) => (f.t += dt / 2) < 1);
    if (moved) this.#onmove();
  }
  #st = (w: Walker): State => this.#s!.st[w.b.id]?.st ?? "idle";
  /** Who plays at the arcade: at rest, and there already. Who asks you something is turned away too, but not at rest. */
  get player() { return [...this.who.values()].find((w) => w.at.spot && w.at.face === "back" && !w.path && this.#st(w) === "idle"); }
  /** At rest, and a cat beside it. */
  #stroked = (w: Walker) => this.cats.some((c) => c.to.pal === w && c.does === "pet" && !c.path);
  /** What a Bot looks like now. */
  #pose(w: Walker, beat: number) {
    const s = this.#st(w), o: Pose = { gear: deptOf(w.b), lead: w.b.primary, off: s === "offline" };
    w.top = w.y;
    if (w.path) return void (w.spr = person(w.b, { ...o, face: w.face, step: beat % 4 }));
    if (this.cast !== "people") return void (w.spr = robot(w.b, !resting(s) && s !== "error" && s !== "limited", s === "offline"));
    const [arms, eyes] = POSE[s], spot = w.at, slow = (beat + w.i * 3) >> 1;
    Object.assign(o, { face: spot.face, arms, eyes, beat: arms === "up" ? (slow >> 1) % 2 : slow % 2 });
    if (s === "idle") Object.assign(o, { beat: 0, eyes: spot.mug || spot.face === "back" ? "happy" : "sleep" }, spot.mug && { arms: "mug", beat: (slow >> 3) % 4 === 0 ? 1 : 0 });
    if (this.#stroked(w)) Object.assign(o, { arms: "pet", eyes: "happy", beat: (beat >> 2) % 2 });
    if (s === "thinking" || s === "limited" || s === "error") o.beat = 0;
    if (s === "completed" && slow % 4 === 0) w.top -= 1;
    w.spr = person(w.b, o);
  }
  #draw(dt: number) {
    const s = this.#s, g = this.#g, { map } = this;
    if (!s || !map) return;
    this.frames++; this.#move(dt);
    const beat = this.calm ? 3 : Math.floor((performance.now() - this.#t0) / 125), key = `${map.kind}-${s.light}-${!!s.season}`, dark = LAMP[s.light], walkers = this.cast === "none" ? [] : [...this.who.values()].filter((w) => !w.rides), near = (w: Walker) => !s.team || s.team.has(w.b.id);
    if (this.#back.key !== key) this.#back = { key, img: paintBuilding(map, s.light, !!s.season) };
    const r: Paint = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), w, h); }, put: Put = (img, x, y) => g.drawImage(img, Math.round(x), Math.round(y));
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, this.el.width, this.el.height); g.drawImage(this.#back.img!, 0, 0); g.translate(EDGE, EDGE);
    const owner = new Map(Object.entries(this.#seat).map(([id, seat]) => [seat, this.who.get(id)!])), lit: [Seat, Walker, State][] = [], all: { y: number; f: () => void }[] = [];
    const stands = map.things.filter((t) => (t.is !== "#update" || s.parcel) && (t.is !== "#company" || s.company) && (!t.since || (s.grown ?? 0) >= t.since) && (s.cats || !PETS.has(t.name)) && (!t.seat || owner.has(t.seat))).map((t) => this.#stand(t)), step = this.calm ? 12 : beat >> 2; // calm: a moment with something in every window
    const board = boardOf(map.rooms.find((q) => q.id === "meeting")!), left = Math.ceil((s.quota ?? 0) * 8);
    s.queue.slice(0, 10).forEach((c, i) => { const x = board.x + 5 + (i % 5) * 13, y = board.y + (i > 4 ? 2 : 9); r(x, y, 10, 6, "#b9b4c2"); r(x, y, 10, 5, c); }); // the lower row first: on a phone the room's sign covers the other
    { const { x, y } = bellOf(map.rooms.find((q) => q.id === "business")!); put(bell(!this.calm && performance.now() < this.#rings ? [-1, 0, 1, 0][(beat >> 1) % 4] : 0), x, y); }
    for (const { t, img, x, y } of stands) all.push({ y, f: () => { r(x + 2, y - 1, img.width - 4, 2, "#1b182430"); put(img, x, y - img.height); if (t.is === "#quota") r(t.x + 5, t.y - 4 - left, 8, left, left > 2 ? "#7fe3f2" : left > 1 ? "#ffc55c" : "#ff6b6b"); if (t.name === "feeder" && s.cats === "eat") for (const b of [2, 24]) { r(x + b, y - 6, 8, 2, "#b9773f"); r(x + b + 2, y - 6, 2, 1, "#e0a066"); } if (t.is === "#company") put(emblem(s.company!), x + (img.width - 14) / 2, y - img.height + (t.name === "sign" ? 3 : 2)); if (t.is === "#you") this.#yours(t, put, r); if (t.seat) this.#desk(t.seat, owner.get(t.seat)!, lit, beat, put, r); } });
    for (const seat of map.seats) { const w = owner.get(seat); if (w && this.cast !== "none" && (w.at !== seat || w.path)) all.push({ y: seat.y - 1, f: () => put(furn("chair"), seat.x - 9, seat.y - 19) }); }
    if (s.you && this.cast !== "none") { const { x, y } = this.#you, me = this.cast === "people" ? person(s.you.look, { eyes: s.you.asks.length ? "" : "happy" }) : null; all.push({ y: y - 1, f: () => { put(furn("chair"), x - 9, y - 19); if (me) put(me, x - 16, y - FEET); } }); }
    for (const c of this.cars.values()) all.push({ y: c.y, f: () => { r(c.x - 18, c.y - 2, 36, 3, "#1b182455"); put(car(c.color, c.out && !!c.path), c.x - 20, c.y - 19); } });
    if (s.cats) for (const t of this.#toys) { const on = this.cats.some((c) => c.to.toy === t && !c.path), k = on ? (beat >> 1) % 4 : 0; all.push({ y: t.at.y + 5, f: () => put(this.#under(toy(t.name, k % 2), t.at.x - 20 - [0, 1, 3, 1][k], t.at.y - 7, walkers), t.at.x - 20 - [0, 1, 3, 1][k], t.at.y - 7) }); }
    this.cats.forEach((c, i) => { const does = !c.path ? c.does : c.pace === RUN ? "run" : "walk", goes = c.path?.find(([x]) => Math.abs(x - c.x) > 0.5), flip = goes ? goes[0] > c.x : does === "eat" && !i; // the first one eats from the left
      const turn = (beat + i * 3) >> 1, frame = does === "sit" ? +((turn >> 2) % 3 === 0) : does === "sleep" || does === "loaf" ? (turn >> 3) % 2 /* a breath */ : does === "run" ? beat % 2 : turn % 2;
      const up = [c.to, c.from].find((p) => p?.z && Math.abs(c.x - p.x) < 2 && c.y >= p.y && c.y < p.y + p.z), img = cat(i, does, frame, flip), k = (beat >> 1) % 8; // on something, or on its way up or down
      all.push({ y: up ? up.y + up.z! : c.y + 4, f: () => { put(c.to.at && !c.path ? img /* the desk hides that part of who sits there already */ : this.#under(img, c.x - 11, c.y - 14, walkers), c.x - 11, c.y - 14); if (does === "pet" && k < 5) heart(r, Math.round(c.x) + 1, Math.round(c.y) - 15 - k); } }); });
    for (const w of walkers) { this.#pose(w, beat); all.push({ y: w.y + (w.at.z && !w.path ? 6 : 0), f: () => { if (w.path || !w.at.desk) r(w.x - 8, w.y - 1, 16, 3, "#1b182440"); g.globalAlpha = near(w) ? 1 : .35; put(w.spr!, w.x - 16, w.top - FEET); g.globalAlpha = 1; } }); }
    all.sort((a, b) => a.y - b.y).forEach((x) => x.f());
    if (dark) this.#night(owner, dark);
    for (const w of windowsOf(map)) paintWindow(r, w, s.light, true, s.season ? () => outside(r, w, s.light, s.season!, step) : undefined);
    // the glass is painted over the wall, and its string with it: put back, paler after dark
    if (s.season) for (const w of windowsOf(map)) { const q = map.rooms.find((q) => q.band === 0 && w.x >= q.X && w.x < q.X + q.W)!; for (let i = -1; i <= w.w; i++) r(w.x + i, q.Y + 8 + sag(w.x + i - q.X - 4), 1, 1, s.light === "day" ? "#5d576c" : "#8d86a0"); }
    // the windows glow, so what stands in front of them is put back, in the dark unless it shines
    if (dark) for (const { t, key, img, x, y, on } of stands) if (y - img.height < 26 && !t.seat) put(on.length ? img : this.#dim(key, img, dark), x, y - img.height);
    if (dark) for (const c of this.cars.values()) if (c.path) { const k = c.out ? 1 : -1; for (const [d, w, v] of [[18, 3, "#fff1c9"], [26, 13, "#fff1c955"], [36, 9, "#fff1c922"]] as const) r(c.x + k * d - w / 2, c.y - 11 + (w > 3 ? 1 : 0), w, w > 3 ? 4 : 2, v); } // its lights
    if (s.season) this.#shine(stands, walkers, step, r);
    if (s.light === "night") this.#moon(r);
    if (s.jobs) { const { x, y } = chartOf(map.rooms.find((q) => q.id === "business")!); r(x + 3, y + 15, 42, 1, "#8e95ad"); s.jobs.forEach(([done, failed], i) => { r(x + 4 + i * 6, y + 15 - done, 4, done, "#5fd4e6"); r(x + 4 + i * 6, y + 15 - done - failed, 4, failed, "#ff6b6b"); }); } // it shines, and nobody is ever in front of it
    for (const [seat, w, st] of lit) put(screen(st, beat + w.i), seat.desk + 23, seat.top - 13);
    const arcade = this.player && this.cast !== "none" && map.things.find((t) => t.name === "arcade"); // no frame more for it: it moves on when the office is drawn
    if (arcade) { const x = arcade.x + 4, y = arcade.y - arcade.h + 9; put(this.#under(game(beat >> 1), x, y, walkers), x, y); }
    // without faces what a person would tell is on the desk: a red light, a battery
    if (this.cast !== "people") for (const [seat, w] of owner) {
      const st = this.#st(w), x = seat.desk, y = seat.top;
      if (st === "error") { r(x + 1, y - 4, 5, 5, "#5c1c22"); r(x + 2, y - 5, 3, 5, "#ff6b6b"); }
      if (st === "limited") { r(x + 27, y - 9, 12, 7, "#f4f1f7"); r(x + 39, y - 7, 2, 3, "#f4f1f7"); r(x + 28, y - 8, 10, 5, "#1b1824"); r(x + 29, y - 7, 2, 3, "#ffc55c"); }
    }
    for (const [seat, w] of owner) if (s.mail.includes(w.b.id)) put(envelope(), seat.desk + 4, seat.top - 1); // after the dark, like the screens: it must be seen at night too
    // the screen lights the face, and only the face: a larger box would cut headphones and hair in two
    if (dark) for (const w of walkers) if (near(w) && !resting(this.#st(w)) && w.face !== "back") { const y = Math.round(w.top) - FEET; g.drawImage(w.spr!, 10, 16, 12, 9, Math.round(w.x) - 6, y + 16, 12, 9); }
    for (const w of walkers) this.#air(w, beat, r);
    this.#lines(beat, r);
    for (const f of this.#flights) this.#drone(f, beat, put, r);
  }
  /** A cat or a toy without what would cover somebody: people come first. */
  #under(img: Pic, x: number, y: number, people: Walker[]): Pic {
    const X = Math.round(x), Y = Math.round(y), over = people.map((w) => ({ spr: w.spr!, dx: Math.round(w.x - 16) - X, dy: Math.round(w.top - FEET) - Y })).filter(({ spr, dx, dy }) => dx < img.width && dy < img.height && dx + spr.width > 0 && dy + spr.height > 0);
    if (!over.length) return img;
    const cut = canvas(img.width, img.height), g = cut.getContext("2d")!; g.drawImage(img, 0, 0); g.globalCompositeOperation = "destination-out";
    for (const { spr, dx, dy } of over) g.drawImage(spr, dx, dy);
    return cut;
  }
  /** The big piece of a season is wider than the plant it stands for, and comes forward. */
  #stand(t: Building["things"][number]): Stand {
    const { season, trophy, grown } = this.#s!, d = season && DECOR[season], slot = t.corner && d?.corner ? "corner" : t.name === "plant" || t.name === "box" ? t.name : null, p = slot && d?.[slot];
    if (!p) { const name = t.is === "#done" && trophy ? "won" : t.is === "#company" && (grown ?? 0) >= LAST ? `${t.name}-gold` : t.name; return { t, key: name, img: furn(name), x: t.x, y: t.y, on: [], dressed: false }; }
    const key = `${season}-${slot}`, img = cached(key, () => sprite(p.w, p.h, p.paint, p.line));
    return { t, key, img, ...(slot === "corner" ? { x: t.x - 2, y: t.y + 14 } : { x: t.x + ((t.w - p.w) >> 1), y: t.y }), on: p.on ?? [], dressed: true };
  }
  /** The lights of the season: after the dark, like the screens, and not where a person or a thing further forward covers them. */
  #shine(stands: Stand[], walkers: Walker[], step: number, r: Paint) {
    const { string: [shape, colors], out } = DECOR[this.#s!.season!], moon = this.#moonAt();
    const sky = out.includes("fireworks") && this.#s!.light !== "day" ? windowsOf(this.map) : []; // the windows where no light of the string hangs
    const front = [...stands.map(({ img, x, y }) => ({ img, x, y: y - img.height, z: y })), ...walkers.map((w) => ({ img: w.spr!, x: Math.round(w.x) - 16, y: Math.round(w.top) - FEET, z: w.y }))];
    /** With its soft edge. */
    const free = (x: number, y: number, w: number, h: number, z: number) => !front.some((f) => {
      if (f.z <= z || x > f.x + f.img.width || x + w < f.x || y > f.y + f.img.height || y + h < f.y) return false;
      for (let j = y - 1; j <= y + h; j++) for (let i = x - 1; i <= x + w; i++) if (solid(f.img, i - f.x, j - f.y)) return true;
      return false;
    });
    const rests = (i: number) => !this.calm && (step + i) % 4 === 0;
    strung(this.map).forEach(({ x, y, z }, i) => {
      const c = colors[i % colors.length], w = shape[0].length, h = shape.length;
      if ((moon && Math.abs(x + 1 - moon.x - 6) < 13 && Math.abs(y - moon.y) < 24) || !free(x, y, w, h, z) || sky.some((p) => x + w > p.x && x < p.x + p.w && y + h > p.y && y < p.y + p.h)) return; // the sign of Night Shift stays clear, and so does the sky of the fireworks
      if (shape === BULB) bulb(r, [x, y, w, h, c], rests(i)); else grid(r, shape, x, y, { X: c, W: "#fffaf0" });
    });
    for (const { on, img, x, y } of stands) on.forEach(([a, b, w, h, c, turn], i) => { const px = x + a, py = y - img.height + b; if (free(px, py, w, h, y)) bulb(r, [px, py, w, h, c], !!turn && rests(i)); });
  }
  #dim(name: string, f: Pic, dark: string) {
    return cached(`dim-${name}-${dark}`, () => tinted(f, dark));
  }
  /** The desk of a Bot. Without somebody it isn't there: one more job brings its own, and takes it away. Its colour, its screen, the folders on it. A dark screen is a Bot that isn't working here. */
  #desk(s: Seat, w: Walker, lit: [Seat, Walker, State][], beat: number, put: Put, r: Paint) {
    r(s.desk + 22, s.top - 14, 22, 16, "#3b3540"); r(s.desk + 31, s.top + 2, 4, 2, "#3b3540"); put(screen("off", 0), s.desk + 23, s.top - 13);
    if (this.#s!.cats) { const t = this.#spilt.get(s), k = t === undefined ? 0 : Math.min(1, (performance.now() - t) / 500); put(cup(k === 1), s.desk + Math.round(7 * k), s.top - 2 + Math.round(16 * k * k)); }
    const st = this.#st(w), here = w.at === s && !w.path;
    if (here && !resting(st)) lit.push([s, w, st]);
    r(s.desk + 3, s.top + 11, 38, 3, st === "offline" ? "#8d8899" : w.b.color); r(s.desk + 3, s.top + 13, 38, 1, "#1b182433");
    const mine = this.#s!.wires.filter((l) => l.to === w.b.id && !this.#flights.some((f) => f.b === w && f.a.b.id === l.from)); // on the desk only once the drone has landed
    mine.slice(0, 3).forEach((l, i) => put(folder(l.next ? "#cfcad6" : this.who.get(l.from)!.b.color, l.next), s.desk + 29 - i * 3, s.top + 1 - i * 2));
    if (st === "waiting_user" && here) { r(s.desk + 1, s.top - 4, 5, 5, "#8c5a1c"); r(s.desk + 2, s.top - 5, 3, 5, beat % 8 < 5 ? "#ffc55c" : "#c98a2c"); }
  }
  /** Where you sit. */
  get #you() { const t = this.map.things.find((t) => t.is === "#you")!; return { x: t.x + 22, y: t.y - 14 }; }
  /** Your desk: a gold edge, a lamp, the tray of what is to do, and a folder for each question, in the colour of who asks. */
  #yours({ x, y: foot }: { x: number; y: number }, put: Put, r: Paint) {
    const y = foot - 21, { asks = [], todo = 0 } = this.#s!.you ?? {};
    r(x + 3, y + 11, 38, 3, "#d9a441"); r(x + 3, y + 13, 38, 1, "#1b182433");
    r(x + 5, y - 9, 6, 3, "#2f6b52"); r(x + 4, y - 7, 8, 2, "#3f8a69"); r(x + 7, y - 5, 2, 6, "#d9a441"); r(x + 5, y + 1, 6, 1, "#8a6420");
    if (todo) { r(x + 14, y + 2, 13, 6, "#6a5a48"); for (let i = 0; i < Math.min(3, todo); i++) r(x + 15, y + 5 - i * 2, 11, 2, i % 2 ? "#fffdf7" : "#e9e2d4"); }
    asks.slice(0, 3).forEach((c, i) => put(folder(c, false), x + 29 - i, y + 1 - i * 3));
  }
  /** Small things in the air. Idle: grey z, no sign. The others belong to a real state. */
  #air(w: Walker, beat: number, r: Paint) {
    if (w.path || this.cast !== "people" || this.#stroked(w)) return;
    const s = this.#st(w), x = Math.round(w.x), y = Math.round(w.y), b = (beat + w.i * 5) % 24;
    const z = (px: number, py: number, n: number, c: string) => { r(px, py, n, 1, c); for (let i = 1; i < n - 1; i++) r(px + n - 1 - i, py + i, 1, 1, c); r(px, py + n - 1, n, 1, c); };
    if (s === "idle" && !w.at.mug && w.at.face !== "back") { const k = b >> 3; z(x + 9, y - 33 - k, 3, "#8d8899"); if (k) z(x + 13, y - 38 - k, 4, "#aaa5b5"); }
    if (s === "waiting_user" && w.at.ask) this.#g.drawImage(folder(w.b.color, false), x + 6, y - 15);
    if (s === "completed") for (let i = 0; i < 6; i++) { const k = (b + i * 4) % 12; r(x - 14 + i * 5, y - 40 + k, 2, 2, ["#ffc55c", "#7fe3f2", "#ff8fb4"][i % 3]); }
    if (s === "error") for (let i = 0; i < 3; i++) { const k = (b + i * 8) % 24; r(x - 4 + i * 3 + (k >> 3), y - 36 - (k >> 1), 3 + (k >> 3), 3, k > 16 ? "#8d889966" : "#6a6577"); }
    if (s === "limited") { r(x - 18, y - 6, 8, 1, "#2b2838"); r(x - 19, y - 11, 3, 5, "#f4f1f7"); r(x - 18, y - 9, 1, 2, "#ffc55c"); }
    if (s === "testing") { r(x - 14, y - 16, 5, 1, "#dff6fb"); r(x - 13, y - 15, 3, 3, "#dff6fb"); r(x - 15, y - 12, 7, 5, "#dff6fb"); r(x - 14, y - 11 + (beat % 4 > 1 ? 1 : 0), 5, 3, "#7fd0ff"); }
    if (s === "reviewing") { const k = beat % 8 < 4 ? 0 : 1; r(x + 3 + k, y - 20, 7, 1, "#2b2838"); r(x + 2 + k, y - 19, 1, 5, "#2b2838"); r(x + 10 + k, y - 19, 1, 5, "#2b2838"); r(x + 3 + k, y - 14, 7, 1, "#2b2838"); r(x + 3 + k, y - 19, 7, 5, "#bfefff88"); r(x + 9 + k, y - 13, 2, 4, "#8c6a52"); }
    if (s === "planning") { r(x + 6, y - 21, 1, 1, "#2b2838"); r(x + 7, y - 24, 2, 4, "#ffc55c"); }
    if (s === "reading") { r(x - 13, y - 14, 10, 7, "#fffdf7"); r(x - 8, y - 14, 1, 7, "#b9b4c2"); for (let i = 0; i < 2; i++) { r(x - 12, y - 12 + i * 2, 3, 1, "#9db0c0"); r(x - 6, y - 12 + i * 2, 2, 1, "#9db0c0"); } }
  }
  #night(owner: Map<Seat, Walker>, dark: string) {
    const m = this.#g, on = [...owner].filter(([s, w]) => w.at === s && !w.path && !resting(this.#st(w))), busy = new Set([...this.who.values()].filter((w) => !w.path && !resting(this.#st(w))).map((w) => w.at.room)), key = JSON.stringify([dark, this.#s!.season, !!this.#s!.you, [...busy], on.map(([s, w]) => [s.x, s.y, this.#st(w)])]);
    if (key !== this.#shaded) { this.#shaded = key; this.#lamps(on, busy, dark); }
    m.setTransform(1, 0, 0, 1, 0, 0); m.globalCompositeOperation = "multiply"; m.drawImage(this.#shade, 0, 0); m.globalCompositeOperation = "destination-in"; m.drawImage(this.#back.img!, 0, 0); m.globalCompositeOperation = "source-over"; m.translate(EDGE, EDGE);
  }
  /** The dark and the lamps in it: painted again only when one goes on or off, not at each frame. */
  #lamps(on: [Seat, Walker][], busy: Set<string>, dark: string) {
    const g = this.#shade.getContext("2d")!, { map } = this, moon = this.#s!.light === "night";
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = "source-over"; g.fillStyle = dark; g.fillRect(0, 0, this.#shade.width, this.#shade.height); g.translate(EDGE, EDGE); g.globalCompositeOperation = "lighter";
    if (moon) for (const w of windowsOf(map)) { g.fillStyle = "#1c2748"; for (let i = 0; i < 60; i++) g.fillRect(Math.round(w.x + 2 + i * 0.55), w.floor + i, w.w - 4, 1); }
    else for (const q of map.rooms) if (busy.has(q.id)) { g.fillStyle = "#352a1c"; g.fillRect(q.X + 3, q.Y, q.W - 6, q.H); } // its ceiling light is on: somebody works in it
    const glow = this.#s!.season && DECOR[this.#s!.season].pool;
    if (glow) for (const t of map.things) {
      const { img, x, y, on, dressed } = this.#stand(t), big = t.corner, [rx, ry] = big ? [58, 50] : [24, 20], q = map.rooms.find((q) => t.x >= q.X && t.x < q.X + q.W && t.y >= q.Y && t.y < q.Y + q.H)!;
      if (!dressed || (!big && !on.length)) continue;
      g.save(); g.beginPath(); g.rect(q.X, q.Y, q.W, q.H); g.clip(); g.drawImage(pool(rx, ry, glow), x + (img.width >> 1) - rx, y - (big ? 28 : 10) - ry); g.restore(); // not through the walls
    }
    if (this.#s!.you) { const { x, y } = this.#you; g.drawImage(pool(44, 34, moon ? "#221c13" : "#101517"), x - 41, y - 41); }
    for (const [s, w] of on) {
      const st = this.#st(w), special: Partial<Record<State, string>> = { error: "#260d0d", waiting_user: "#241b08", limited: "#0c0c0c" };
      g.drawImage(pool(44, 34, special[st] ?? (moon ? "#221c13" : "#101517")), s.x - 32, s.top - 34);
    }
  }
  #moonAt() { const s = this.#s!.light === "night" && this.#seat[this.#s!.night ?? ""]; return s ? { x: s.x - 6, y: this.map.rooms.find((q) => q.id === s.room)!.Y + 9 } : null; }
  /** Night Shift has its own sign, a neon moon in the room of the Bot on duty: an evening never looks like night work. */
  #moon(r: Paint) {
    const at = this.#moonAt();
    if (!at) return;
    const { x, y } = at;
    for (const [a, b, w] of [[4, 0, 4], [2, 1, 4], [1, 2, 4], [0, 3, 4], [0, 4, 4], [0, 5, 4], [0, 6, 4], [1, 7, 4], [2, 8, 5], [4, 9, 6]]) r(x + a, y + b, w, 1, "#ffe9a8");
    r(x + 10, y + 2, 1, 3, "#7fe3f2"); r(x + 9, y + 3, 3, 1, "#7fe3f2");
  }
  /** Lines between Bots: those of the one you picked, or all when asked, or only of who waits for another. */
  #lines(beat: number, r: Paint) {
    for (const l of this.#s!.wires) {
      const from = this.#s!.st[l.from], a = this.who.get(l.from)!, b = this.who.get(l.to)!;
      if (this.pick ? l.from !== this.pick && l.to !== this.pick : !this.links && !(from.st === "waiting_agent" && from.on === (b.b.of ?? l.to) && !l.next)) continue;
      const ax = a.x, ay = a.y - 9, bx = b.x, by = b.y - 9, far = Math.hypot(bx - ax, by - ay), n = Math.floor(far / 7), run = this.calm || l.next ? 0 : (beat % 7) / 7;
      if (far >= 30) for (let i = 2; i < n - 1; i++) { const k = (i + run) / n; dot(r, ax + (bx - ax) * k, ay + (by - ay) * k - Math.sin(k * Math.PI) * Math.min(26, far / 6), l.next ? 1 : 2, l.next ? "#6a6577" : a.b.color); }
    }
  }
  #drone(f: Flight, beat: number, put: Put, r: Paint) {
    const e = f.t < 0.5 ? 2 * f.t * f.t : 1 - (2 - 2 * f.t) ** 2 / 2, x = f.a.x + (f.b.x - f.a.x) * e, y0 = f.a.y + (f.b.y - f.a.y) * e, y = y0 - 34 - Math.sin(f.t * Math.PI) * 26;
    r(x - 7, y0 - 1, 14, 3, "#1b182455"); put(folder(f.color, false), x - 6, y + 9); r(x - 4, y + 8, 1, 3, "#6a6577"); r(x + 4, y + 8, 1, 3, "#6a6577"); put(drone(beat % 2), x - 12, y - 2);
  }
}

/** The view over the drawing. Zooming goes by whole device pixels per pixel of it; only the whole wide office takes any size, to fill the window. */
export class Camera {
  k = 0; x = 0; y = 0;
  /** Nobody moved it since `fit()`: a window of another size fits it again. */ #whole = false; #small = false;
  /** Past its edge, so that the card doesn't cover the Bot it is about. */
  #cover: { x: number; y: number } | null = null; #film = 0;
  private box: HTMLElement; private world: HTMLElement; private stage: Stage; private onzoom: () => void;
  constructor(box: HTMLElement, world: HTMLElement, stage: Stage, onzoom: () => void) { this.box = box; this.world = world; this.stage = stage; this.onzoom = onzoom; }
  get s() { return this.k / (devicePixelRatio || 1); }
  get range(): [number, number] { const d = devicePixelRatio || 1; return [Math.max(1, Math.round(d)), Math.round(5 * d)]; }
  put(ease = false) {
    cancelAnimationFrame(this.#film);
    const { s, box } = this, W = box.clientWidth, H = box.clientHeight, w = this.stage.el.width * s, h = this.stage.el.height * s, pad = this.stage.map.kind === "tall" ? 72 : 0, d = devicePixelRatio || 1; // pad: the tools
    const one = (v: number, V: number, z: number, end: number) => (z + end <= V ? (V - z - end) / 2 : Math.min(12, Math.max(V - z - end, v)));
    if (this.#cover) { this.x = this.#cover.x; this.y = Math.max(this.#cover.y, H - h - pad - H * 0.6); } else { this.x = one(this.x, W, w, 0); this.y = one(this.y, H, h, pad); }
    this.#show(ease && !this.stage.calm);
  }
  #show(ease: boolean) {
    const { s } = this, d = devicePixelRatio || 1, whole = (v: number) => Math.round(v * d) / d;
    this.world.classList.toggle("is-eased", ease);
    for (const [k, v] of Object.entries({ "--s": s, "--w": this.stage.el.width, "--h": this.stage.el.height })) this.world.style.setProperty(k, String(v));
    this.world.style.transform = `translate(${whole(this.x)}px, ${whole(this.y)}px)`;
  }
  zoom(by: number, cx = this.box.clientWidth / 2, cy = this.box.clientHeight / 2) {
    const [a, b] = this.range, n = Math.min(b, Math.max(a, by > 0 ? Math.floor(this.k + 0.25) + 1 : Math.ceil(this.k - 0.25) - 1)), f = n / this.k; // to a whole size, never by a step too small to see
    if (n === this.k) return;
    this.#whole = false; this.#cover = null; this.x = cx - (cx - this.x) * f; this.y = cy - (cy - this.y) * f; this.k = n; this.put(); this.onzoom();
  }
  pan(dx: number, dy: number, ease = false) { this.#whole = false; this.#cover = null; this.x += dx; this.y += dy; this.put(ease); }
  /** Brings a point of the drawing to the middle. */
  center(x: number, y: number) { this.#whole = false; this.#cover = null; this.x = this.box.clientWidth / 2 - x * this.s; this.y = this.box.clientHeight / 2 - y * this.s; this.put(true); }
  /** At its smallest: on a phone, all the rooms and not only their whole width. */
  get least() { return this.k <= this.range[0]; }
  /** The whole office; on a phone its whole width, or with `small` as many rooms as fit, also in a low window. Too wide for that: from its left side, where the rooms' signs are. */
  fit(small = false) {
    const W = this.box.clientWidth, H = this.box.clientHeight, { width, height } = this.stage.el, d = devicePixelRatio || 1, tall = this.stage.map.kind === "tall", across = (W / (width - 2 * EDGE)) * d, whole = Math.floor(across);
    this.#whole = true; this.#small = small; this.#cover = null; this.k = Math.max(this.range[0], tall ? (small ? 0 : whole / d < 1.3 ? Math.round(across) : whole) : Math.max(small || this.stage.map.staffed ? this.range[0] : Math.ceil(1.5 * d), Math.min(this.range[1], Math.min(W / (width - 2 * EDGE), (H - 12) / (height - 36)) * d)));
    this.x = Math.max((W - width * this.s) / 2, -EDGE * this.s); /* no room for the parking place too: it is what is cut, not a room */ this.y = tall && !small ? 12 : tall ? -EDGE * this.s : Math.max(H - height * this.s, -EDGE * this.s); this.put(); this.onzoom();
  }
  /** For a wall: a Bot from nearer, with what is around it. */
  near(id: string) {
    const at = this.stage.who.get(id)?.at;
    if (!at) return;
    this.fit(true); this.k = Math.round(this.k * 1.6); this.center(at.x + EDGE, at.y + EDGE - 14); this.onzoom();
  }
  /** Goes there slowly, like a film: `to` puts the view where it ends. Anything else that moves the view stops it. */
  glide(to: () => void, ms = 3000) {
    const from = [this.k, this.x, this.y]; to(); const end = [this.k, this.x, this.y], t0 = performance.now();
    let last = 0;
    const step = () => {
      if (performance.now() - last < 30) return void (this.#film = requestAnimationFrame(step)); // 30 a second, like who walks
      last = performance.now();
      const p = Math.min(1, Math.max(0, performance.now() - t0) / ms), e = p * p * (3 - 2 * p);
      [this.k, this.x, this.y] = p < 1 ? from.map((v, i) => v + (end[i] - v) * e) : end; this.#show(false); this.onzoom();
      if (p < 1) this.#film = requestAnimationFrame(step);
    };
    step();
  }
  resize() { if (this.#whole) this.fit(this.#small); else this.put(); }
  uncover() { if (this.#cover) { this.#cover = null; this.put(true); } }
  /** Moves as little as it takes to show a Bot, or a thing, beside the card. */
  look(id: string) {
    const o = this.stage.map?.tells.find((t) => t.id === id), at = this.stage.who.get(id)?.at ?? (o && { x: o.x + o.w / 2, y: o.y + o.h }), W = this.box.clientWidth, H = this.box.clientHeight, phone = W <= 620 && H >= 420;
    if (!at) return;
    const near = (v: number, a: number, b: number) => (v < a ? a - v : v > b ? b - v : 0);
    const mx = near(this.x + (at.x + EDGE) * this.s, o ? 90 : 70, /* a label is wider than a person */ (phone ? W : W - 354) - 90), my = near(this.y + (at.y + EDGE - 14) * this.s, 90, (phone ? H * 0.38 : H) - 60);
    if (!mx && !my) return;
    this.#cover = { x: this.x + mx, y: this.y + my }; this.put(true);
  }
  /** One finger or the mouse moves it, two fingers or the wheel zoom it. True from `moved()`: that was no click. */
  listen(signal: AbortSignal, skip: string) {
    const { box } = this, ptr = new Map<number, PointerEvent>(), at = (e: { clientX: number; clientY: number }): [number, number] => { const o = box.getBoundingClientRect(); return [e.clientX - o.left, e.clientY - o.top]; };
    const apart = () => { const [a, b] = [...ptr.values()]; return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); };
    let gap = 0, moved = 0, wheel = 0;
    box.addEventListener("pointerdown", (e) => { if ((e.target as Element).closest(skip) || (e.pointerType === "mouse" && e.button)) return; if (!ptr.size) moved = 0; ptr.set(e.pointerId, e); if (ptr.size === 2) gap = apart(); }, { signal });
    addEventListener("pointermove", (e) => {
      const p = ptr.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.clientX, dy = e.clientY - p.clientY;
      ptr.set(e.pointerId, e); moved += Math.abs(dx) + Math.abs(dy);
      if (ptr.size === 2) {
        const [a, b] = [...ptr.values()], g = apart(), step = 1 + 1 / this.k;
        if (g > gap * step || g < gap / step) { this.zoom(g > gap ? 1 : -1, ...at({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 })); gap = g; }
      } else if (moved > 5) { box.classList.add("is-drag"); this.pan(dx, dy); }
    }, { signal });
    for (const n of ["pointerup", "pointercancel"] as const) addEventListener(n, (e) => { ptr.delete(e.pointerId); box.classList.remove("is-drag"); }, { signal });
    box.addEventListener("wheel", (e) => { if ((e.target as Element).closest(skip)) return; e.preventDefault(); wheel += e.deltaY; if (Math.abs(wheel) < 60) return; this.zoom(wheel < 0 ? 1 : -1, ...at(e)); wheel = 0; }, { signal, passive: false });
    return { moved: () => moved > 5 };
  }
}
