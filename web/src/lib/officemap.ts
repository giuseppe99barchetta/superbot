// The building of the Office (ADR 0030). Rooms are listed by rows ("bands"); two layouts share the same rooms: wide, and tall for a phone.
// Each band has one aisle along its bottom; `doors` are the x (in cells) where you go down to the next band. That is all the path finding there is.
import { canvas, furn, INK, mix, type Face, type Paint, type Pic } from "./officeart.ts";

export type RoomId = "direction" | "development" | "server" | "meeting" | "lounge" | "homelab" | "creative" | "business" | "open";
export type Kind = "wide" | "tall";
export type Light = "day" | "dusk" | "night";
/** A place to be: a desk's chair (`desk`, `top`), or a spot of the meeting room or the lounge. `via`: the x where you leave it for the aisle. */
export interface Place { room: RoomId; band: number; x: number; y: number; via: number; desk?: number; top?: number; spot?: boolean; face?: Face; sit?: boolean; up?: boolean; mug?: boolean; z?: number; low?: number; /** In front of your desk: who asks you something. */ ask?: boolean; /** Its name this much higher, clear of what it looks at. */ lift?: number }
export type Seat = Place & { desk: number; top: number };
interface Room { id: RoomId; band: number; X: number; Y: number; W: number; H: number; /** Where its floor begins. */ F: number; name: string; floor: string; paint: string }
interface Thing { name: string; x: number; y: number; w: number; h: number; seat?: Seat; is?: ThingId; /** The big piece of the season stands here. */ corner?: boolean; /** There only from this many jobs finished on (GROWTH in officethings.ts). */ since?: number }
/** The things that tell something (lib/officethings.ts). As a card's id they can't be taken for a Bot. */
export type ThingId = "#queue" | "#quota" | "#system" | "#next" | "#jobs" | "#backup" | "#done" | "#meeting" | "#update" | "#cats" | "#you" | "#company";
export interface Spot { id: ThingId; x: number; y: number; w: number; h: number }
/** The parking place: beside the building, or under it on a phone. Each stall is where its driver stands; `at`: where the car does, [x, the ground under it], and `way`: from the street to there. */
export interface Lot { x: number; y: number; w: number; h: number; gate: [x: number, y: number]; stalls: (Place & { way: [number, number][] })[] }
export interface Building { kind: Kind; /** For the full staff: with places to rest in the open space too. */ staffed: boolean; w: number; h: number; rooms: Room[]; seats: Seat[]; spots: Place[]; things: Thing[]; tells: Spot[]; aisles: number[]; doors: number[][]; lot: Lot }

const CELL = 16, WALL = 32;
export const EDGE = 10;
export const ROOMS: Record<RoomId, { name: string; floor: string; paint: string }> = {
  direction: { name: "Direction", floor: "#b3a4b8", paint: "carpet" }, development: { name: "Development", floor: "#9db0c0", paint: "tiles" }, server: { name: "Server room", floor: "#7d8594", paint: "plates" },
  meeting: { name: "Meeting room", floor: "#a9a6c4", paint: "carpet" }, lounge: { name: "Lounge", floor: "#d8ba98", paint: "planks" }, homelab: { name: "Home lab", floor: "#a3bfb6", paint: "check" },
  creative: { name: "Creative", floor: "#e2bfae", paint: "terrazzo" }, business: { name: "Business", floor: "#cdbf98", paint: "stripes" }, open: { name: "Open space", floor: "#c3beb6", paint: "slabs" },
};
// [room, cells wide, free on the left, free on the right]: the free side is where the door comes down
const LAYOUTS: Record<Kind | "staffed", { cols: number; bands: [number, ...[RoomId, number, number?, number?][]][]; doors: number[][] }> = {
  wide: { cols: 31, bands: [[8, ["direction", 9], ["development", 13], ["server", 9]], [7, ["meeting", 10], ["lounge", 12], ["homelab", 9]], [7, ["creative", 10], ["business", 11, 28], ["open", 10, 0, 28]]], doors: [[11, 21], [11.1, 29.9]] },
  staffed: { cols: 31, bands: [[8, ["direction", 9], ["development", 13], ["server", 9]], [7, ["meeting", 10], ["lounge", 12], ["homelab", 9]], [7, ["creative", 15], ["business", 16, 28, 28]], [7, ["open", 31, 0, 344]]], doors: [[11, 21], [16.1, 29.9], [10.2]] }, // the usual rooms, and the open space has a floor of its own: desks, the door, places to rest
  tall: { cols: 18, bands: [[8, ["direction", 9], ["server", 9]], [8, ["development", 18, 28]], [8, ["lounge", 18]], [8, ["meeting", 9], ["homelab", 9]], [8, ["creative", 9, 0, 28], ["business", 9]], [8, ["open", 18, 28]]], doors: [[1.1], [1, 17], [0.9], [7.9], [1.1]] },
};
/** `staffed`: for the full staff. On a phone only the open space changes, and is a little deeper. */
export function build(kind: Kind, staffed = false): Building {
  const phone = staffed && kind === "tall", L = LAYOUTS[staffed && !phone ? "staffed" : kind], rooms: Room[] = [], seats: Seat[] = [], spots: Place[] = [], things: Thing[] = [], tells: Spot[] = [], aisles: number[] = [];
  let y = 0;
  L.bands.forEach(([h, ...list], band) => { let x = 0;
    const rests = staffed && list[0][0] === "open", tall = h + (rests && phone ? 3 : 0);
    aisles.push((y + tall) * CELL - 13);
    for (const [id, w, left = 0, right = 0] of list) {
      const r = { id, band, X: x * CELL, Y: y * CELL, W: w * CELL, H: tall * CELL, F: y * CELL + WALL, ...ROOMS[id] }; rooms.push(r); x += w;
      const put = (name: string, dx: number, dy: number, is?: ThingId) => things.push({ name, x: Math.round(dx < 0 ? r.X + r.W + dx : r.X + dx), y: r.F + dy, w: 0, h: 0, is }); // on a whole pixel: `solid` knows no others
      const grew = (since: number, name: string, dx: number) => { put(name, dx, h === 8 ? 92 : 77); things.at(-1)!.since = since; };
      const spot = (dx: number, dy: number, o: Partial<Place>) => spots.push({ room: id, spot: true, band, x: r.X + dx, y: r.F + dy, ...o, via: r.X + (o.via ?? dx) });
      if (id === "lounge") { const m = r.W / 2 - 4;
        put("bar", m - 64, 10); put("arcade", m + 12, 14); put("plant", m + 40, 12); things.at(-1)!.corner = true; put("sofa", m - 62, 57); put("beanbag", m + 14, 58); put("beanbag", m + 46, 56);
        if (r.W > 200) { put("shelf", 34, 8); put("lamp", -56, 12); put("cactus", -34, 12); put("tree", 34, 60); }
        spot(m - 46, 53, { sit: true, z: 1 }); spot(m - 14, 53, { sit: true, z: 1, low: 16 }); spot(m + 27, 53, { sit: true, z: 1 }); spot(m + 59, 53, { sit: true, z: 1, low: 16 }); spot(m - 41, 24, { mug: true, up: true, via: m - 72 }); if (r.W > 200) spot(-46 + r.W, 26, { mug: true, up: true }); else if (!staffed) /* too close for two names where the whole office is small */ spot(m - 9, 24, { mug: true, up: true, via: m + 8 }); spot(m + 24, 27, { face: "back", up: true, lift: 13, via: m + 8 });
      } else if (id === "meeting") { const m = r.W / 2 + 4, d = h === 8 ? 12 : 0;
        const b = boardOf(r); tells.push({ id: "#queue", x: b.x - 1, y: b.y - 1, w: b.w + 2, h: b.h + 2 });
        put("seat", m - 26, 24 + d); put("seat", m + 8, 24 + d); put("table", m - 32, 54 + d, "#meeting"); put("seat", m - 54, 48 + d); put("seat", m + 36, 48 + d); put("plant", -24, 12); if (kind === "wide") put("tree", 2, 38); // on a phone it is in the lounge: here is a door
        grew(500, "aquarium", m - 20);
        spot(m - 17, 27 + d, { via: m - 44 }); spot(m + 17, 27 + d, { via: m + 44 }); spot(m - 45, 48 + d, { face: "right", z: 1 }); spot(m + 45, 48 + d, { face: "left", z: 1 }); spot(m, 27 + d, { via: m - 44 }); // the last one only for a meeting: see places()
      } else {
        const room = r.W - 12 - left - (rests && phone ? 154 : right), n = Math.floor(room / 46), pitch = room / n, top = r.F + (h === 8 ? 37 : 28), x0 = r.X + 6 + left, gap = (i: number) => 6 + left + pitch * i;
        for (let i = 0; i < n; i++) { const cx = Math.round(x0 + pitch * (i + 0.5));
          if (id === "direction" && i === n - 1) { things.push({ name: "desk", x: cx - 22, y: top + 21, w: 0, h: 0, is: "#you" }); for (const [dx, low] of [[0, 0], [-32, 9], [30, 9]]) spot(cx - r.X + dx, 89, { face: "back", low, ask: true }); continue; } // yours, and three places in front of it
          seats.push({ room: id, band, x: cx - 9, y: top + 7, via: Math.round(Math.max(r.X + 10, x0 + pitch * i)), top, desk: cx - 22 }); things.push({ name: "desk", x: cx - 22, y: top + 21, w: 0, h: 0, seat: seats.at(-1) }); }
        const low = h === 8 ? 92 : 77, mid = r.W / 2, pane = r.W / Math.floor(r.W / 66);
        if (id === "direction") { put("shelf", mid - 18, 14, "#done"); }
        if (id === "development" && !band) { put("plant", Math.round(pane - 16), 10); put("cabinet", Math.round(2 * pane - 3.6), 10); } // between its windows
        else if (id === "development") { for (let i = 1; i < n; i++) if (i % 2) put("plant", gap(i) - 9, 10); else put("cabinet", gap(i) - 9, 10); }
        if (id === "development") { grew(100, "bonsai", mid - 44); grew(5000, "fountain", mid + 12); }
        if (id === "server") { put("rack", 2, 17); put("rack", mid - 23, 17, "#system"); put("rack", mid - 1, 17, "#system"); put("rack", r.W - 25, 17); put("battery", -26, low, "#quota"); put("parcel", 6, low, "#update"); }
        if (id === "homelab") { put("house", mid - 21, 12, "#backup"); put("lamp", 4, 12); put("cactus", -20, low); put("cushion", 6, low); put("cushion", 32, low); put("feeder", mid - 17, low, "#cats"); }
        if (id === "creative") { put("plotter", gap(1) - 20, 10); put("easel", 6, 10); if (r.W > 150) put("plant", -28, 11); if (n > 2) put("tree", Math.round(gap(2)) - 23, 10); grew(1000, "jukebox", -24); }
        if (id === "business") { tells.push({ id: "#next", x: r.X + r.W / 2 + 25, y: r.Y + 8, w: 22, h: 16 }); { const b = chartOf(r); tells.push({ id: "#jobs", x: b.x - 1, y: b.y - 1, w: b.w + 2, h: b.h + 2 }); } put("globe", r.W > 150 ? gap(1) - 9 : 6, 10); if (n > 2) put("cabinet", gap(n - 1) - 9, 10); grew(2500, "telescope", -34); }
        if (rests) { // places to rest, far enough from each other for a name: a row that sits, one that stands behind it, and on a phone one more in front
          const X = phone ? 134 : 180, m = phone ? 2 : 5, at = (i: number) => Math.round(X + ((r.W - X) / m) * (i + 0.5)), sit = (cx: number, dy: number, low = 0) => { put("beanbag", cx - 13, dy + 5); spot(cx, dy, { sit: true, z: 1, low }); };
          for (const i of phone ? [0, 1] : [1, 3, 0, 4, 2]) { sit(at(i), 65); spot(at(m - 1 - i), 25, { mug: true, up: true }); } // few people are not all in one corner
          for (let i = 1; i < m; i++) put(["plant", "shelf", "plant", "lamp"][i - 1], Math.round((at(i - 1) + at(i)) / 2) - 9, 10);
          if (phone) for (const i of [2, 0, 4, 1, 3]) sit(Math.round(34 + 50 * (i + 0.5)), 113, (i % 2) * 16);
        }
        if (id === "open") { for (let i = 1; i < n; i++) put(i % 2 ? "lockers" : "shelf", gap(i) - (i % 2 ? 23 : 17), 9); put("box", 6, low); }
      }
    }
    y += tall;
  });
  if (staffed) { const part = new Map(["lounge", "open"].flatMap((id) => { const l = spots.filter((s) => s.room === id); return l.map((s, i) => [s, (i + 0.5) / l.length] as const); })); spots.sort((a, b) => (part.get(a) ?? 0) - (part.get(b) ?? 0)); } // both places to rest fill up together
  { const q = rooms.find((q) => q.id === "open")!; things.push({ ...(kind === "wide" ? { name: "plaque", x: q.X + (staffed ? 180 : 105), y: q.Y + 27 } /* on the wall: outside is cut in a small window */ : { name: "sign", x: q.W / 2 - 40, y: y * CELL + 21 } /* outside, by the way in */), w: 0, h: 0, is: "#company" }); }
  for (const t of things) { const f = furn(t.name); t.w = f.width; t.h = f.height; const on = tells.find((o) => o.id === t.is); if (on) on.w = t.x + t.w - on.x; /* two racks are one thing */ else if (t.is) { const h = t.is === "#you" ? 47 : t.h; tells.push({ id: t.is, x: t.x, y: t.y - h, w: t.w, h }); } /* you are part of your desk */ }
  const w = L.cols * CELL, h = y * CELL, wide = kind === "wide", band = wide ? 1 : L.bands.length - 1, gate = (wide ? [w, aisles[1]] : [w / 2, h]) as [number, number]; // on wide screens there is room to spare at the sides, on a phone below
  const lot: Lot = wide ? { x: w + 8, y: -6, w: 58, h: h + 16, gate, stalls: Array.from({ length: 10 }, (_, i) => { const y = 44 + i * 32; return { room: "open" as const, band, x: w + 12, y, via: w + 12, way: [[w + 90, y], [w + 37, y]] as [number, number][] }; }).sort((a, b) => Math.abs(a.y - gate[1]) - Math.abs(b.y - gate[1])) }
    : { x: -8, y: h + 10, w: w + 16, h: 56, gate, stalls: [2, 3, 1, 4, 0].map((i) => { const x = 32 + i * 56; return { room: "open" as const, band, x, y: h + 20, via: gate[0], way: [[w + 34, h + 62], [x + 10, h + 62], [x, h + 44]] as [number, number][] }; }) };
  return { kind, staffed, lot, w, h, rooms, seats, spots, things, tells, aisles, doors: L.doors.map((l) => l.map((c) => c * CELL)) };
}
/** The board of the meeting room: empty here, the stage pins the queue on it. */
export const boardOf = ({ X, Y, W }: Pick<Room, "X" | "Y" | "W">) => ({ x: X + W / 2 - 32, y: Y + 9, w: 72, h: 17 });
/** The screen in Business: off here, the stage draws the last days on it. Clear of the door and of the globe; on a phone right of the room's sign, or it covers what failed. */
export const chartOf = ({ X, Y, W }: Pick<Room, "X" | "Y" | "W">) => ({ x: X + (W > 200 ? 96 : W > 150 ? 42 : 46), y: Y + 9, w: 48, h: 17 });
/** The bell in Business, on the wall right of the calendar and clear of the cabinet. */
export const bellOf = ({ X, Y, W }: Pick<Room, "X" | "Y" | "W">) => ({ x: X + W / 2 + (W > 200 ? 62 : 50), y: Y + 8 });
/** Where a cat can lie, sit or play: the floor along the front of the rooms, clear of furniture, people and their names, and of the ways through. */
export function nooks(map: Building): Place[] {
  const { gate } = map.lot, list: Place[] = [];
  for (const q of map.rooms) {
    const y = map.aisles[q.band] + 7, top = y - 15, ways = [...(map.doors[q.band] ?? []), ...(map.kind === "tall" && q.band === map.aisles.length - 1 ? [gate[0]] : [])];
    const taken = [...map.things.map((t) => ({ x: t.x, w: t.w, y: t.y - t.h, h: t.h })), ...[...map.seats, ...map.spots].map((s) => ({ x: s.x - 18, w: 36, y: s.y - 34, h: 34 + (s.desk ? 24 : 12 + (s.low ?? 0)) }))];
    for (let x = q.X + 30; x <= q.X + q.W - 20; x += 12) if (!ways.some((d) => Math.abs(d - x) < 38) && !taken.some((t) => t.x < x + 14 && t.x + t.w > x - 26 && t.y < y + 2 && t.y + t.h > top)) list.push({ room: q.id, band: q.band, x, y, via: x });
  }
  return list;
}
/** The cats' furniture: where each tree is scratched, and the bed on it. `z`: it is drawn in front of the tree also up there. */
export const trees = (map: Building): { post: Place; bed: Place }[] => map.things.filter((t) => t.name === "tree").map((t) => {
  const { id: room, band } = map.rooms.find((q) => t.x >= q.X && t.x < q.X + q.W && t.y >= q.Y && t.y < q.Y + q.H)!, at = (x: number, y: number, z: number): Place => ({ room, band, x: t.x + x, y: t.y + y, via: t.x + x, z });
  return { post: at(22, 1, 4), bed: at(14, -27, 28) };
});
/** On the sofa a cat fits between the two who can sit there. */
export function sofaBed(map: Building): Place { const [a, b] = map.spots.filter((s) => s.room === "lounge" && s.sit).sort((p, q) => p.x - q.x), x = (a.x + b.x) / 2; return { room: a.room, band: a.band, x, y: a.y - 4, via: x, z: 10 }; }
/** From one place to another: out to the aisle, through the doors, in again. */
export function route(map: Building, a: Pick<Place, "x" | "y" | "band"> & { via?: number }, b: Place): [number, number][] {
  const p: [number, number][] = [], go = (x: number, y: number) => p.push([x, y]); let x = a.via ?? a.x, i = a.band;
  if (i === b.band && x === b.via) return [[b.x, b.y]]; // at the same desk
  go(x, a.y); go(x, map.aisles[i]);
  while (i !== b.band) { const up = b.band < i, d = map.doors[up ? i - 1 : i].reduce((m, v) => (Math.abs(v - x) + Math.abs(v - b.x) < Math.abs(m - x) + Math.abs(m - b.x) ? v : m)); go(d, map.aisles[i]); i += up ? -1 : 1; go(d, map.aisles[i]); x = d; }
  go(b.via ?? b.x, map.aisles[i]); go(b.via ?? b.x, b.y); go(b.x, b.y);
  return p;
}

// ---------- The empty building: floors, walls, what hangs on them. Painted once per layout and light ----------
const CAP = "#383444";
export const noise = (x: number, y: number) => { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n); };
export const sizeOf = ({ kind, w, h, lot }: Building): [number, number] => [w + 2 * EDGE + (kind === "wide" ? lot.w : 0), h + EDGE + 22 + (kind === "tall" ? lot.h - 8 : 0)];
/** Outside: the asphalt, a stall for each car, a pavement along the wall and the way in. */
function paintLot(r: Paint, { kind, w, h, rooms, lot }: Building) {
  const wide = kind === "wide", [gx, gy] = lot.gate, floor = rooms.find((q) => (wide ? q.band === 1 && q.X + q.W === w : q.Y + q.H === h))!.floor, line = "#d9d5df";
  r(lot.x, lot.y, lot.w, lot.h, "#585566");
  for (let i = 0; i < (lot.w * lot.h) / 90; i++) r(lot.x + noise(i, 4) * (lot.w - 2), lot.y + noise(i, 5) * (lot.h - 1), 2, 1, i % 2 ? "#504d5e" : "#615e70");
  if (wide) { r(lot.x, lot.y, 8, lot.h, "#a9a5b2"); r(lot.x + 8, lot.y, 1, lot.h, "#77738a"); for (let y = lot.y + 12; y < lot.y + lot.h; y += 14) r(lot.x, y, 8, 1, "#94909f"); for (const y of new Set(lot.stalls.flatMap((s) => [s.y - 24, s.y + 8]))) r(lot.x + 11, y, 45, 1, line); r(gx, gy - 14, 8, 20, floor); r(gx, gy - 14, 8, 2, mix(floor, INK, 0.3)); r(gx, gy + 6, 8, 2, CAP); }
  else { r(lot.x, lot.y, lot.w, 13, "#a9a5b2"); r(lot.x, lot.y + 13, lot.w, 1, "#77738a"); for (let x = lot.x + 12; x < lot.x + lot.w; x += 14) r(x, lot.y, 1, 13, "#94909f"); for (const x of new Set(lot.stalls.flatMap((s) => [s.x - 28, s.x + 28]))) r(x, lot.y + 17, 1, 20, line); r(gx - 14, gy, 28, 10, floor); r(gx - 16, gy, 2, 10, "#5d576c"); r(gx + 14, gy, 2, 10, "#5d576c"); }
}
/** `dressed`: the string of the season is up, in place of the one of the lounge. */
export function paintBuilding(map: Building, light: Light, dressed = false): Pic {
  const c = canvas(...sizeOf(map)), g = c.getContext("2d")!, r: Paint = (x, y, w, h, v) => { g.fillStyle = v; g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };
  g.translate(EDGE, EDGE);
  r(-EDGE + 2, map.h + 4, map.w + 2 * EDGE - 4, 14, "#262330"); r(-8, -6, map.w + 16, map.h + 16, CAP); r(-8, map.h + 10, map.w + 16, 5, "#4d4859"); r(-8, -6, map.w + 16, 1, "#5d576c"); paintLot(r, map);
  for (const q of map.rooms) {
    const { X, Y, W, H, F, floor } = q, a = floor, b = mix(floor, INK, 0.07), hi = mix(floor, "#ffffff", 0.22), end = Y + H;
    r(X, F, W, H - WALL, a);
    if (q.paint === "tiles") for (let y = F, j = 0; y < end; y += 16, j++) for (let x = X, i = 0; x < X + W; x += 16, i++) { if ((i + j) % 2) r(x, y, 16, 16, b); r(x, y, 16, 1, mix(floor, INK, 0.11)); }
    if (q.paint === "check") for (let y = F, j = 0; y < end; y += 8, j++) for (let x = X, i = 0; x < X + W; x += 8, i++) if ((i + j) % 2) r(x, y, 8, 8, b);
    if (q.paint === "plates") for (let y = F, j = 0; y < end; y += 16, j++) for (let x = X, i = 0; x < X + W; x += 16, i++) { r(x, y, 16, 1, hi); r(x, y, 1, 16, hi); r(x + 15, y, 1, 16, b); r(x, y + 15, 16, 1, b); if ((i * 3 + j) % 4 === 0) for (let k = 0; k < 9; k++) r(x + 4 + (k % 3) * 4, y + 4 + ((k / 3) | 0) * 4, 1, 1, "#4b515f"); }
    if (q.paint === "planks") for (let y = F, j = 0; y < end; y += 8, j++) { r(X, y, W, 1, mix(floor, "#7a4a35", 0.22)); for (let x = X + ((j * 23) % 48); x < X + W; x += 48) { r(x, y, 1, 8, mix(floor, "#7a4a35", 0.3)); if (noise(x, y) > 0.5) r(x + 1, y + 1, Math.min(47, X + W - x - 1), 7, mix(floor, "#7a4a35", 0.07)); } }
    if (q.paint === "stripes") for (let x = X; x < X + W; x += 12) r(x, F, 6, H - WALL, b);
    if (q.paint === "slabs") { for (let y = F; y < end; y += 32) r(X, y, W, 1, b); for (let x = X; x < X + W; x += 32) r(x, F, 1, H - WALL, b); }
    if (q.paint === "terrazzo") for (let i = 0; i < (W * H) / 150; i++) { const x = X + noise(i, 1) * W, y = F + noise(i, 2) * (H - WALL - 3); r(x, y, 2 + (i % 2), 1 + (i % 2), ["#c98a76", "#f7e6da", "#8aa5b0", "#e9b44c"][i % 4]); }
    if (q.paint === "carpet") { r(X + 10, F + 12, W - 20, H - WALL - 24, b); r(X + 12, F + 14, W - 24, H - WALL - 28, mix(floor, "#6d5a8c", 0.18)); for (let x = X + 16; x < X + W - 16; x += 6) { r(x, F + 16, 3, 1, hi); r(x, end - 17, 3, 1, hi); } }
    if (q.id === "open" && map.staffed) for (const [x, y, w] of map.kind === "tall" ? [[X + 134, F + 41, W - 142], [X + 34, F + 89, W - 42]] : [[X + 186, F + 41, W - 198]]) { r(x, y, w, 30, "#5f7f86"); r(x + 2, y + 2, w - 4, 26, "#7b9ba0"); for (let i = x + 6; i < x + w - 6; i += 8) { r(i, y + 3, 4, 1, "#cfe0dc"); r(i, y + 26, 4, 1, "#cfe0dc"); } }
    if (q.id === "lounge") { const m = X + W / 2 - 4; r(m - 74, F + 26, 158, 36, "#a65a52"); r(m - 76, F + 29, 162, 30, "#a65a52"); r(m - 72, F + 29, 154, 30, "#bb6d62"); for (let x = m - 68; x < m + 78; x += 8) { r(x, F + 31, 4, 1, "#f0c9a8"); r(x, F + 57, 4, 1, "#f0c9a8"); } }
    // wall: face, skirting, shadow on the floor
    const face = mix(floor, "#fdf8ef", 0.66); r(X, Y, W, WALL, face); r(X, Y + 5, W, 2, mix(face, INK, 0.22)); r(X, Y + 7, W, 1, mix(face, INK, 0.1)); r(X, F - 4, W, 4, mix(face, INK, 0.32)); r(X, F - 4, W, 1, mix(face, "#ffffff", 0.4)); r(X, F, W, 3, mix(floor, INK, 0.24)); r(X, Y, W, 5, CAP); r(X, Y, W, 1, "#5d576c");
    if (!dressed || q.id !== "lounge") hang(r, q);
    if (dressed && STRUNG.has(q.id)) for (let i = 0; i < W - 8; i++) r(X + 4 + i, Y + (q.id === "lounge" ? 5 : 8) + sag(i), 1, 1, "#5d576c");
  }
  // walls between the rooms of a band, open at the aisle
  for (const q of map.rooms) if (q.X) { const y1 = q.Y + q.H - 44; r(q.X - 3, q.Y, 6, y1 - q.Y, CAP); r(q.X - 3, q.Y, 1, y1 - q.Y, "#5d576c"); r(q.X - 3, y1, 6, 13, "#b8afa8"); r(q.X - 3, y1 + 11, 6, 2, "#7b7480"); r(q.X + 3, q.Y + WALL, 2, y1 - q.Y - WALL + 10, "#1b182433"); }
  // doors down to the next band
  map.doors.forEach((l, i) => l.forEach((dx) => { const q = map.rooms.find((v) => v.band === i + 1 && dx >= v.X && dx < v.X + v.W); if (!q) return; r(dx - 14, q.Y - 1, 28, WALL + 4, q.floor); r(dx - 14, q.Y - 1, 28, 3, mix(q.floor, INK, 0.12)); r(dx - 16, q.Y, 3, WALL, CAP); r(dx + 13, q.Y, 3, WALL, CAP); r(dx - 13, q.Y, 3, WALL + 3, mix(q.floor, INK, 0.22)); for (let y = q.Y + 8; y < q.F + 4; y += 6) r(dx - 10, y, 23, 1, mix(q.floor, INK, 0.1)); }));
  if (light === "day") for (const w of windowsOf(map)) for (let i = 0; i < 44; i++) r(w.x + 2 + i * 0.55, w.floor + i, w.w - 4, 1, "#fff3cf38");
  for (const w of windowsOf(map)) paintWindow(r, w, light);
  return c;
}
export interface Pane { x: number; y: number; w: number; h: number; floor: number; i: number }
export const windowsOf = (map: Building): Pane[] => map.rooms.filter((q) => q.band === 0 && q.id !== "server").flatMap((q) => { const n = Math.floor(q.W / 66); return Array.from({ length: n }, (_, i) => ({ x: Math.round(q.X + (q.W / n) * (i + 0.5) - 17), y: q.Y + 8, w: 34, h: 18, floor: q.F, i })); });
const SKY: Record<Light, string[]> = { day: ["#a9d8ea", "#c4e5ee", "#e2f1ee", "#8fb4c4", "#a7c6d1"], dusk: ["#3a3468", "#7a4f86", "#e58a6c", "#2b2547", "#3a3160"], night: ["#0e1330", "#141b42", "#1d2756", "#090c20", "#0c112b"] };
/** `out`: what the season puts outside. */
export function paintWindow(r: Paint, w: Pane, light: Light, glass = false, out?: () => void) {
  const [a, b, c, d, e] = SKY[light]; if (!glass) r(w.x - 1, w.y - 1, w.w + 2, w.h + 2, "#46414f"); r(w.x, w.y, w.w, 7, a); r(w.x, w.y + 7, w.w, 5, b); r(w.x, w.y + 12, w.w, 6, c);
  for (let i = 0; i < 6; i++) { const h = 3 + Math.round(noise(i, w.i) * 7), x = w.x + i * 6 - 1; r(Math.max(w.x, x), w.y + w.h - h, 5, h, i % 2 ? d : e); if (light !== "day" && noise(i, w.i + 9) > 0.4) r(Math.max(w.x, x) + 2, w.y + w.h - h + 2, 1, 1, "#ffd58a"); }
  if (light === "night") { for (let i = 0; i < 5; i++) r(w.x + 2 + noise(i, w.i + 3) * 30, w.y + 1 + noise(i, w.i + 5) * 8, 1, 1, "#dfe6ff"); if (w.i === 1) { r(w.x + 21, w.y + 2, 5, 5, "#f4f0d8"); r(w.x + 20, w.y + 3, 7, 3, "#f4f0d8"); r(w.x + 20, w.y + 2, 4, 3, a); } }
  out?.(); r(w.x + 16, w.y, 2, w.h, "#46414f"); if (!glass) r(w.x - 2, w.y + w.h, w.w + 4, 2, "#fdf8ef");
}
// The string of a season: along the walls of the rooms with windows and of the lounge, hanging a little every 16 px.
const STRUNG = new Set<RoomId>(["direction", "development", "lounge"]);
export const sag = (i: number) => [0, 1, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 2, 2, 1, 0][i % 16];
/** Where its pieces hang, one every 8 px but in a doorway. `z`: the foot of their wall, behind all that is in the room. */
export const strung = (map: Building): { x: number; y: number; z: number }[] => map.rooms.filter((q) => STRUNG.has(q.id)).flatMap((q) => Array.from({ length: Math.floor((q.W - 12) / 8) }, (_, i) => ({ x: q.X + 7 + i * 8, y: q.Y + (q.id === "lounge" ? 6 : 9) + sag(3 + i * 8), z: q.F })).filter((s) => !map.doors[q.band - 1]?.some((d) => Math.abs(d - s.x - 1) < 19)));
/** What hangs on the wall of each room. */
function hang(r: Paint, { id, X, Y, W }: Room) {
  const y = Y + 9, m = X + W / 2, frame = (x: number, w: number, h: number, v: string) => { r(x - 1, y - 1, w + 2, h + 2, "#46414f"); r(x, y, w, h, v); };
  if (id === "server") { frame(m - 60, 28, 14, "#14121c"); [3, 6, 4, 8, 5].forEach((h, i) => r(m - 57 + i * 5, y + 12 - h, 3, h, "#5fd4e6")); frame(m + 32, 28, 14, "#14121c"); r(m + 35, y + 4, 22, 1, "#ffc55c"); r(m + 35, y + 8, 14, 1, "#8e95ad"); }
  if (id === "meeting") { frame(m - 32, 72, 17, "#fbf8f2"); }
  if (id === "lounge") { for (let i = 0; i < Math.floor((W - 24) / 16); i++) { const x = X + 14 + i * 16, d = [0, 2, 3, 2][i % 4]; r(x, Y + 8 + d, 16, 1, "#5d576c"); r(x + 7, Y + 9 + d, 3, 3, ["#ffc55c", "#ff9a8a", "#7fe3f2"][i % 3]); } }
  if (id === "homelab") { frame(X + 26, 16, 14, "#f7f2ea"); r(X + 30, y + 3, 8, 8, "#e0785a"); r(X + 33, y + 5, 2, 4, "#fff3dc"); frame(X + W - 48, 34, 14, "#22354a"); r(X + W - 45, y + 3, 7, 4, "#7fe3f2"); r(X + W - 36, y + 3, 7, 4, "#5b8296"); r(X + W - 27, y + 3, 9, 4, "#ffc55c"); r(X + W - 45, y + 9, 18, 2, "#5b8296"); }
  if (id === "creative") { ["#8b5cf6", "#e9b44c", "#5f8fa8", "#d9745c", "#f7f2ea"].forEach((v, i) => { r(X + 40 + i * 13, y + (i % 2) * 3, 10, 12, "#46414f"); r(X + 41 + i * 13, y + 1 + (i % 2) * 3, 8, 10, v); r(X + 43 + i * 13, y + 4 + (i % 2) * 3, 4, 3, mix(v, "#ffffff", 0.45)); }); }
  if (id === "business") { const b = chartOf({ X, Y, W }); frame(b.x, b.w, b.h, "#14121c"); frame(m + 26, 20, 14, "#fbf8f2"); r(m + 26, y, 20, 4, "#d9745c"); for (let i = 0; i < 8; i++) r(m + 28 + (i % 4) * 4, y + 6 + (i >> 2) * 4, 2, 2, "#8d97a8"); }
  if (id === "open") { frame(X + 44, 26, 14, "#e8c26a"); r(X + 49, y + 4, 16, 2, "#46414f"); r(X + 49, y + 8, 10, 2, "#46414f"); }
}
