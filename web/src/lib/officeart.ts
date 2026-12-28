// All the pictures of the Office (ADR 0030), drawn by this code: original, no image files, nobody real. World pixels, one cell = 16.
// Its colours are the drawing's own, not the interface's: they don't come from tokens.css.
// `sprite` paints on a small grid, adds the outline by itself and gives a canvas. Everything is cached by key.
import { shapeOf } from "./botshape.ts";
export type Paint = (x: number, y: number, w: number, h: number, c: string) => void;
export type Look = { id: string; color: string; shape: string; /** What the user chose, `gem.3`: a haircut and the place of a pair in TONES. */ look?: string | null };
export type Face = "front" | "back" | "left" | "right";
export type Arms = "rest" | "type" | "up" | "hold" | "mug" | "slump" | "pet";
export type Eyes = "" | "sleep" | "up" | "scan" | "joy" | "happy" | "err" | "wait";
export interface Pose { arms?: Arms; beat?: number; step?: number; face?: Face; eyes?: Eyes; gear?: string; lead?: boolean; off?: boolean }
export type Pic = HTMLCanvasElement;
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
export const mix = (a: string, b: string, t: number) => { const [x, y] = [hex(a), hex(b)]; return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join(""); };
export const canvas = (w: number, h: number): Pic => Object.assign(document.createElement("canvas"), { width: w, height: h });
export const INK = "#1b1824";
const CACHE = new Map<string, Pic>();
export const cached = (key: string, make: () => Pic): Pic => { let s = CACHE.get(key); if (!s) CACHE.set(key, (s = make())); return s; };

const SOLID = new WeakMap<Pic, Uint8Array>();
/** Is a sprite painted there? Its own pixels, outline included, not its box. */
export const solid = (p: Pic, x: number, y: number) => x >= 0 && y >= 0 && x < p.width && y < p.height && !!SOLID.get(p)?.[y * p.width + x];
export function sprite(w: number, h: number, paint: (r: Paint) => void, outline = INK): Pic {
  const px: (string | null)[] = new Array(w * h).fill(null), at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? null : px[y * w + x]);
  paint((x, y, rw, rh, c) => { for (let j = y; j < y + rh; j++) for (let i = x; i < x + rw; i++) if (i >= 0 && j >= 0 && i < w && j < h) px[j * w + i] = c; });
  const out = canvas(w, h), g = out.getContext("2d")!, full = new Uint8Array(w * h); SOLID.set(out, full);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = at(x, y) ?? (outline && (at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1)) ? outline : null);
    if (c) { g.fillStyle = c; g.fillRect(x, y, 1, 1); full[y * w + x] = 1; }
  }
  return out;
}
/** Rows of text to pixels: one letter per colour. */
export const grid = (r: Paint, rows: string[], x: number, y: number, pal: Record<string, string>) => rows.forEach((row, j) => [...row].forEach((ch, i) => pal[ch] && r(x + i, y + j, 1, 1, pal[ch])));

// ---------- People. Invented: nobody real, and nothing about a person is read from the role ----------
// The avatar's shape picks the haircut and the clothes, the Bot's colour is on the clothes, the id picks skin and hair colour. Same Bot, same person, until the user picks another look.
// Hair is drawn in rows from `y`, 18 px wide from x = 7: h hair, l light, d dark. back: boxes behind the body. cap: the row where a hat or headphones sit.
interface Cut { /** In words, for who doesn't see it. */ says: string; top: string; y: number; rows: string[]; long?: number; cap?: number; back?: [number, number, number, number][]; bald?: boolean; beard?: boolean; glasses?: boolean }
export const CUTS: Record<string, Cut> = {
  waddle: { says: "long hair", top: "sweater", y: 9, long: 24, rows: [".....hhhhhhhh.....", "...hhllllhhhhhh...", "..hhlllhhhhhhhhh..", "..hllhhhhhhhhhhh..", ".hhhhhhhhhhhhhhhd.", ".hhhhhhhhhhhhhhhd.", ".hhhhhhhhhhhhhhhd.", ".hhdhhdhhdhhdhhhd.", ".hhd..........hhd.", ".hh............hd.", ".hh............hd.", ".hh............hd.", ".hh............hd.", ".hh............hd.", ".hhh..........hhd.", "..hh..........hd.."] },
  drop: { says: "short side parting", top: "jacket", y: 8, rows: ["......hhhhhhh.....", "....hhlllhhhhhh...", "...hhlllhhhhhhhh..", "..hhllhhhhhhhhhh..", "..hhhhhhhhhhhhhhh.", "..hhhhhhhhhhhhhhd.", "..hhhhhhhhhhd.hhd.", "..hhhhhhhd.....hd.", "..hhhd.........hd.", "..hd...........d.."] },
  cloud: { says: "big curls", top: "shirt", y: 5, cap: 7, long: 21, rows: [".....hhhhhhhh.....", "...hhhlhhhhhhhh...", "..hhllhhhlhhhhhh..", ".hhlhhhhhhhhlhhhh.", ".hhhhhlhhhhhhhhhd.", "hhlhhhhhhhlhhhhhhd", "hhhhhhhhhhhhhhhhhd", "hhhhlhhhhhhhhlhhhd", "hhhhhhhhhhhhhhhhhd", "hhhhhhhhhhhhhhhhdd", "hhhhdhhdhhdhhdhhhd", "hhhd..........dhhd", "hhh............hhd", "hhh............hhd", ".hh............hd.", ".hh............hd.", "..h............d.."] },
  bean: { says: "bald, beard", top: "sweater", y: 9, cap: 10, bald: true, beard: true, rows: [] },
  onigiri: { says: "hair in a bun", top: "shirt", y: 4, rows: ["......hhhhhh......", ".....hhllhhhh.....", ".....hlhhhhhd.....", "......hhhhhd......", ".......dddd.......", ".....hhhhhhhh.....", "...hhhllhhhhhhh...", "..hhhllhhhhhhhhh..", "..hhhhhhhhhhhhhh..", "..hhhhhhhhhhhhhh..", "..hhhhhd..dhhhhh..", "..hhhd......dhhh..", "..hhd........dhd..", "..hd..........hd..", "..h............d.."] },
  peanut: { says: "flat top, glasses", top: "jacket", y: 7, cap: 6, glasses: true, rows: ["...hhhhhhhhhhhh...", "..hhllllhhhhhhhh..", "..hllhhhhhhhhhhd..", "..hhhhhhhhhhhhhd..", "..hhhhhhhhhhhhhd..", "..hhhhhhhhhhhhhd..", "..hhhhhhhhhhhhhd..", "..dhhhhhhhhhhhdd..", "..dd..........dd..", "..d............d.."] },
  pebble: { says: "ponytail", top: "hoodie", y: 8, back: [[23, 9, 4, 4], [24, 11, 5, 10], [25, 20, 3, 5]], rows: [".....hhhhhhhh.....", "...hhhllhhhhhhh...", "..hhhllhhhhhhhhh..", "..hhllhhhhhhhhhh..", "..hhhhhhhhhhhhhh..", "..hhhhhhhhhhhhhh..", "..hhhhhhhhhhdhhh..", "..hhhhhhhd...dhh..", "..hhhhd.......hd..", "..hhd.........hd..", "..hd...........d..", "..h..............."] },
  square: { says: "short hair, beard", top: "hoodie", y: 9, beard: true, rows: [".....hhhhhhhh.....", "...hhllhhhhhhhh...", "..hhllhhhhhhhhhh..", "..hhhhhhhhhhhhhd..", "..hhhhhhhhhhhhhd..", "..hhdhhdhhdhhdhd..", "..hd..........hd..", "..h............d.."] },
  jelly: { says: "very long hair", top: "jacket", y: 8, long: 26, back: [[8, 15, 16, 16], [9, 31, 14, 1]], rows: [".....hhhhhhhh.....", "...hhhhhddhhhhh...", "..hhllhhdhhhlhhh..", ".hhllhhhdhhhhlhhh.", ".hhlhhhhdhhhhhhhd.", ".hhhhhhd..dhhhhhd.", ".hhhhhd....dhhhhd.", ".hhhhd......dhhhd.", ".hhhd........dhhd.", ".hhd..........dhd.", ".hh............hd.", ".hh............hd.", ".hh............hd.", ".hh............hd.", ".hh............hd.", ".hhh..........hhd.", ".hhh..........hhd.", ".hhh..........hhd.", ".hh............hd."] },
  gem: { says: "side fringe, glasses", top: "shirt", y: 7, glasses: true, rows: [".......hhhhhhh....", "....hhhhllhhhhh...", "...hhhllhhhhhhhh..", "..hhhllhhhhhhhhhh.", "..hhllhhhhhhhhhhh.", "..hhhhhhhhhhhhhhd.", "..hhhdhhhhhdhhhhd.", "..hhd.dhhd..dhhhd.", "..hd...........hd.", "..hd...........hd.", "..h............d.."] },
  gear: { says: "messy hair", top: "hoodie", y: 7, rows: ["....hh.hhh.hh.....", "...hhhhhlhhhhhh...", "..hhlhhhhhlhhhhh..", ".hhhhhhhhhhhhhhhh.", ".hhlhhhlhhhhlhhhd.", ".hhhhhhhhhhhhhhhd.", "..hhhhhdhhhhdhhh..", ".hhhdhh.dhh.hhhhd.", ".hhd..........hhd.", "..hh..........hd..", "..hh..........hd..", "..h............d.."] },
  heart: { says: "two bunches", top: "sweater", y: 9, back: [[4, 9, 5, 9], [3, 11, 7, 5], [23, 9, 5, 9], [22, 11, 7, 5]], rows: [".....hhhhhhhh.....", "...hhllhdhhhlhh...", "..hhllhhdhhhhlhh..", "..hhlhhhdhhhhhhh..", "..hhhhhhdhhhhhhd..", "..hhhhhhhhhhhhhd..", "..hhhhhhhhhhhhhd..", "..hhdhhd..dhhdhd..", "..hd..........hd..", "..h............d.."] },
};
const BEARD = ["..h............d..", "..hh..........hd..", "..hhh........hhd..", "..hhhhhhhhhhhhhd..", "..hhhhh....hhhhd..", "..hhhhhh..hhhhhd..", "...hhhhhhhhhhhd...", "....hhhhhhhhhd...."]; // from y 18, the mouth shows through
// [skin, hair, in words], chosen as pairs so the hair always stands out from the face. A look keeps the place of its pair: new ones go at the end, and in TONES of the server's main.rs.
export const TONES = [["#f6cfae", "#7a4526", "light skin, brown hair"], ["#8f5a3a", "#2a2028", "brown skin, black hair"], ["#eab68c", "#33262c", "tan skin, black hair"], ["#f8d9c0", "#c9612f", "pale skin, red hair"], ["#b57b50", "#4a2c22", "light brown skin, dark brown hair"], ["#7a4e36", "#221a22", "dark skin, black hair"],
  ["#f3c7a0", "#e0b055", "light skin, blond hair"], ["#d79f70", "#5a3524", "tan skin, brown hair"], ["#f0c0a0", "#a9a6b4", "light skin, grey hair"], ["#a56c45", "#1f1a24", "light brown skin, black hair"], ["#fadcc6", "#4a3a5a", "pale skin, violet hair"], ["#c98f62", "#8a3f2a", "tan skin, auburn hair"]];
/** Its haircut and its pair: the user's choice, else as the avatar and the id have it. A choice this page doesn't know is none. */
export function wears({ id, shape, look }: Look): [cut: string, tone: number] {
  const [cut, tone] = (look ?? "").split(".");
  return Object.hasOwn(CUTS, cut) && tone && TONES[+tone] ? [cut, +tone] : [Object.hasOwn(CUTS, shape) ? shape : "waddle", [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % TONES.length];
}
const W = 32, H = 42;
export const FEET = 40; // a person's sprite; the feet are at (16, FEET)
/** pose: arms (rest, type, up, hold, mug, slump), step 0-3 for walking, face (front, back, left, right), eyes. gear: what the room gives them. */
export function person(look: Look, { arms = "rest", beat = 0, step = -1, face = "front", eyes = "", gear = "", lead = false, off = false }: Pose): Pic {
  return cached(["bot", look.id, look.color, look.shape, look.look, arms, beat, step, face, eyes, gear, lead, off].join(), () => {
    const grey = (c: string) => (off ? mix(mix(c, "#808080", 0.85), INK, 0.25) : c), [style, tone] = wears(look), [skin, hair] = TONES[tone].slice(0, 2).map(grey), cut = CUTS[style];
    const base = grey(look.color), hi = mix(base, "#ffffff", 0.34), sh = mix(base, "#2a1f4a", 0.26), dk = mix(base, "#1b1230", 0.55), skin2 = mix(skin, "#7a2f3a", 0.24), white = grey("#f7f2ea"), eye = off ? "#2f2c38" : "#231a26";
    const hairs = { h: hair, l: mix(hair, "#ffffff", 0.26), d: mix(hair, "#140d1c", 0.38) };
    return sprite(W, H, (r) => {
      const slump = arms === "slump" ? 2 : 0, bob = step >= 0 && step % 2 ? -1 : 0, o = slump + bob, s = face === "left" ? -2 : face === "right" ? 2 : 0, rear = face === "back", R: Paint = (x, y, w, h, c) => r(x, y + o, w, h, c);
      if (!rear) (cut.back ?? []).forEach(([x, y, w, h]) => { R(x, y, w, h, hair); R(x + w - 1, y, 1, h, hairs.d); });
      // legs and shoes
      const l = step === 0 ? -1 : 0, q = step === 2 ? -1 : 0;
      r(12, 34 + bob, 4, 5 + l - bob, dk); r(17, 34 + bob, 3, 5 + q - bob, dk); r(11, 38 + l, 4, 2, white); r(17, 38 + q, 4, 2, white);
      // clothes
      r(11, 26 + o, 10, 9 - slump, base); r(12, 27 + o, 1, 5, hi); r(19, 27 + o, 2, 8 - slump, sh); r(11, 34 + bob, 10, 1, sh); R(14, 25, 4, 2, skin2);
      if (!rear) {
        if (cut.top === "hoodie") { R(12, 26, 2, 2, sh); R(18, 26, 2, 2, sh); R(13, 27, 6, 1, sh); R(14, 28, 1, 3, white); R(17, 28, 1, 2, white); }
        else if (cut.top === "shirt") { R(13, 26, 2, 2, hi); R(17, 26, 2, 2, hi); R(15, 28, 1, 6 - slump, sh); }
        else if (cut.top === "jacket") { R(14, 26, 4, 8 - slump, white); R(13, 26, 1, 8 - slump, sh); R(18, 26, 1, 8 - slump, sh); }
        else { R(13, 26, 6, 1, hi); R(11, 30, 10, 1, hi); R(11, 32, 10, 1, hi); }
      }
      // head
      [4, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 4].forEach((n, j) => { const y = 11 + j, c = rear && !cut.bald && y <= (cut.long ?? 22) ? hair : skin; R(9 + n, y, 14 - 2 * n, 1, c); R(21 - n, y, 2, 1, c === hair ? hairs.d : skin2); });
      if (!s) { R(8, 19, 1, 3, skin); R(23, 19, 1, 3, skin2); }
      if (cut.bald) R(12, 12, 4, 1, mix(skin, "#ffffff", 0.45));
      if (!rear) {
        const two = (f: (x: number) => void) => { f(12 + s); f(18 + s); }, brow = (y: number) => two((x) => R(x - (x > 16 + s ? 0 : 1), y, 3, 1, mix(hairs.d, skin, 0.25))), lid = (y: number) => two((x) => { R(x - 1, y, 1, 1, eye); R(x, y + 1, 2, 1, eye); R(x + 2, y, 1, 1, eye); });
        const open = (dx: number, dy: number) => two((x) => { R(x - 1, 18, 4, 3, "#fffaf2"); R(x + dx, 18 + dy, 2, 3, eye); R(x + dx, 18 + dy, 1, 1, "#ffffff"); }), mouth = (x: number, y: number, w: number, h: number, c = mix(skin, "#6a1f2c", 0.62)) => R(x + s, y, w, h, c);
        if (!off) two((x) => R(x < 16 + s ? x - 1 : x + 1, 22, 2, 1, mix(skin, "#e8505a", 0.3)));
        if (off || eyes === "sleep") { lid(19); mouth(15, 23, 2, 1); }
        else if (eyes === "err") { brow(16); two((x) => { for (const [a, b] of [[-1, 18], [1, 18], [0, 19], [-1, 20], [1, 20]]) R(x + a, b, 1, 1, eye); }); mouth(14, 23, 4, 1); mouth(13, 24, 1, 1); mouth(18, 24, 1, 1); }
        else if (eyes === "wait") { brow(15); two((x) => { R(x - 1, 17, 3, 4, "#ffffff"); R(x, 18, 2, 2, eye); }); mouth(15, 23, 2, 2); }
        else if (eyes === "joy" || eyes === "happy") { two((x) => { R(x, 18, 2, 1, eye); R(x - 1, 19, 1, 1, eye); R(x + 2, 19, 1, 1, eye); }); mouth(14, 23, 4, 1); mouth(13, 22, 1, 1); mouth(18, 22, 1, 1); if (eyes === "joy") mouth(15, 24, 2, 1, "#c8485a"); }
        else if (eyes === "up") { brow(15); open(1, -1); mouth(16, 23, 2, 1); }
        else if (eyes === "scan") { brow(16); open(beat * 2 - 1, 0); mouth(15, 23, 2, 1); }
        else { brow(16); open(0, 0); mouth(14, 23, 4, 1); mouth(13, 22, 1, 1); mouth(18, 22, 1, 1); }
        if (cut.beard) grid(R, BEARD, 7 + s / 2, 18, hairs);
        if (cut.glasses) { const g = grey("#3a3346"); two((x) => { R(x - 2, 17, 5, 1, g); R(x - 2, 21, 5, 1, g); R(x - 2, 17, 1, 5, g); R(x + 2, 17, 1, 5, g); }); R(15 + s, 18, 1, 1, g); }
      }
      grid(R, cut.rows, 7, cut.y, hairs);
      // turned to one side: the hair closes over the far cheek
      if (s && !cut.bald) { R(s > 0 ? 9 : 19, 14, 4, 7, hair); R(s > 0 ? 12 : 19, 16, 1, 5, hairs.d); }
      if (s) R(s > 0 ? 11 : 20, 19, 2, 3, skin2);
      if (rear) (cut.back ?? []).forEach(([x, y, w, h]) => R(x, y, w, h, hair));
      wear(R, gear, { top: cut.cap ?? 8, face, lead, off });
      // arms last: they pass in front of the body
      const arm = (x: number, y: number, h: number) => { r(x, y, 2, h, sh); r(x, y + h, 2, 2, skin); }, ay = 27 + o;
      if (arms === "type") { arm(9, ay + 1, 3 - beat); arm(21, ay + 1, 2 + beat); r(beat ? 11 : 12, 32, 2, 2, skin); r(beat ? 18 : 19, 32, 2, 2, skin); }
      else if (arms === "up") { arm(9, ay, 4); r(21, ay, 2, 3, sh); r(23, ay - 5 - beat, 2, 7, sh); r(23, ay - 7 - beat, 2, 2, skin); }
      else if (arms === "hold" || arms === "mug") { arm(9, ay, 4); r(21, ay, 2, 2, sh); r(20, ay + 1 - beat, 3, 2, skin); }
      else if (arms === "pet") { arm(9, ay, 4); r(21, ay, 3, 2, sh); r(24, ay + 1 + beat, 3, 2, sh); r(27, ay + 1 + beat, 3, 2, skin); }
      else { const w = step === 0 ? 1 : step === 2 ? -1 : 0; arm(9, ay, 4 + w); arm(21, ay, 4 - w); }
      if (arms === "mug") { r(17, ay - beat * 2, 4, 4, "#f4efe6"); r(17, ay - beat * 2, 4, 1, "#7a4a35"); r(21, ay + 1 - beat * 2, 1, 2, "#f4efe6"); }
    }, mix(base, "#120e1a", 0.8));
  });
}
/** The Bot's robot, on the same grid as a person: no arms, no closed eyes, no mood. `lit`: at work. */
const HEADS: Record<string, [x: number, y: number, w: number, h: number, cut: number]> = { round: [8, 11, 16, 15, 3], box: [8, 11, 16, 14, 1], wide: [6, 13, 20, 12, 3], tv: [8, 11, 16, 14, 0], dome: [8, 11, 16, 15, 4] };
export function robot({ color, shape }: Pick<Look, "color" | "shape">, lit: boolean, off = false): Pic {
  const [head, eyes] = shapeOf(shape), [x, y, w, h, n] = HEADS[head];
  return cached(["robot", color, head, eyes, lit, off].join(), () => {
    const hi = mix(color, "#ffffff", 0.34), sh = mix(color, "#2a1f4a", 0.26), dk = mix(color, "#1b1230", 0.55), eye = off ? "#3b3747" : lit ? "#f7f2ea" : "#a9a4b6";
    return sprite(W, H, (r) => {
      r(15, y - 4, 2, 4, sh); r(14, y - 7, 4, 3, lit ? color : "#8d8899");
      for (let j = 0; j < h; j++) { const c = Math.max(0, n - j, head === "dome" ? 0 : n - (h - 1 - j)); r(x + c, y + j, w - 2 * c, 1, color); r(x + w - 2 - c, y + j, 2, 1, sh); }
      r(x + n + 1, y + 1, 4, 1, hi);
      r(10, y + 4, 12, 7, INK);
      if (eyes === "bar") r(12, y + 7, 8, 1, eye); else for (const e of [12, 18]) r(e, y + (eyes === "pill" ? 5 : 6), 2, eyes === "pill" ? 4 : eyes === "big" ? 3 : 2, eye);
      r(11, 27, 10, 8, sh); r(12, 28, 7, 5, color); r(9, 35, 14, 4, dk); r(11, 36, 2, 2, hi); r(19, 36, 2, 2, hi);
    }, mix(color, "#120e1a", 0.8));
  });
}
/** What tells the department: one thing to wear per room. Hair, face and colour tell who. */
function wear(r: Paint, gear: string, { top, face, lead, off }: { top: number; face: Face; lead: boolean; off: boolean }) {
  const c = (v: string) => (off ? "#6a6772" : v), front = face !== "back";
  if (gear === "development") { r(11, top - 1, 10, 2, c("#dcd7e4")); r(9, top, 2, 2, c("#dcd7e4")); r(21, top, 2, 2, c("#dcd7e4")); r(7, top + 2, 2, 16 - top, c("#dcd7e4")); r(23, top + 2, 2, 16 - top, c("#f7f4fa")); r(6, 17, 3, 6, c("#f7f4fa")); r(23, 17, 3, 6, c("#f7f4fa")); r(6, 18, 1, 4, c("#3fa9c4")); r(25, 18, 1, 4, c("#3fa9c4")); }
  if (gear === "creative") { r(8, top, 15, 4, c("#26222f")); r(10, top - 2, 11, 2, c("#3a3447")); r(8, top, 4, 1, c("#51495f")); r(9, top + 4, 13, 1, c("#e9b44c")); }
  if (gear === "server") { r(8, top + 1, 16, 4, c("#f0b93a")); r(10, top - 1, 12, 2, c("#f0b93a")); r(12, top - 1, 4, 1, c("#ffe08a")); r(7, top + 5, 18, 1, c("#b57d1c")); }
  if (gear === "homelab") { r(8, top + 4, 16, 1, c("#4b3a2d")); r(10, top + 2, 5, 4, c("#4b3a2d")); r(17, top + 2, 5, 4, c("#4b3a2d")); r(11, top + 3, 3, 2, c("#8fe0d0")); r(18, top + 3, 3, 2, c("#8fe0d0")); }
  if (gear === "business" && front) { r(15, 26, 2, 2, c("#fff3dc")); r(15, 27, 2, 6, c("#2c3a66")); }
  if (gear === "direction" && !lead && front) { r(12, 26, 3, 3, c("#c8385a")); r(17, 26, 3, 3, c("#c8385a")); r(15, 27, 2, 1, c("#8c1f3c")); }
  if (lead) { r(10, 26, 12, 2, c("#c8385a")); r(9, 27, 2, 7, c("#c8385a")); r(21, 27, 2, 7, c("#c8385a")); if (front) { r(15, 27, 2, 3, c("#ffd35c")); r(14, 28, 4, 1, c("#ffd35c")); } }
}

// ---------- The glass screen of a desk: what is on it says what the Bot does. Dark = nobody works ----------
export function screen(kind: string, f: number): Pic {
  const s = f % 8;
  return cached(`scr-${kind}-${kind === "off" ? 0 : s}`, () => { const c = canvas(20, 14), g = c.getContext("2d")!, r: Paint = (x, y, w, h, v) => { g.fillStyle = v; g.fillRect(x, y, w, h); };
    const bg = ({ off: "#262430", error: "#4a1620", waiting_user: "#4a3210", limited: "#2a2734", terminal: "#0d0c12", reading: "#e9eef2", writing: "#f6f0df", designing: "#f4eefb", completed: "#12364a" } as Record<string, string>)[kind] ?? "#10283a";
    r(1, 0, 18, 14, bg); r(0, 1, 20, 12, bg);
    const cy = "#7fe3f2", wh = "#f3fbff", am = "#ffc55c", pk = "#ff8fb4", gr = "#5f7f95";
    if (kind === "coding") { const L: [number, number, string][] = [[2, 7, pk], [4, 9, cy], [4, 5, wh], [6, 8, am], [4, 10, cy]]; L.forEach(([x, w, c2], i) => { const n = i === s >> 1 || (s >> 1 > 4 && i === 4) ? (s % 2 ? w : w >> 1) : i < s >> 1 || s === 7 ? w : 0; r(x, 2 + i * 2, n, 1, c2); if (n > 6) r(x + 2, 2 + i * 2, 1, 1, bg); }); if (s % 2) r(15, 11, 2, 1, wh); }
    else if (kind === "reading") for (let i = 0; i < 6; i++) { const k = (i + (s >> 1)) % 5; r(3, 1 + i * 2, k === 0 ? 7 : 11 + (k % 3), 1, k === 0 ? "#2f4a66" : "#9db0c0"); }
    else if (kind === "writing") { r(3, 1, 6, 1, "#8c6a52"); for (let i = 0; i < 4; i++) { const full = 13 - (i % 3) * 2, n = i < s >> 1 ? full : i === s >> 1 ? (s % 2 ? full : full >> 1) : 0; r(3, 4 + i * 2, n, 1, "#6a6577"); if (i === s >> 1) r(3 + n, 3 + i * 2, 1, 2, "#d9745c"); } }
    else if (kind === "configuring") for (let i = 0; i < 3; i++) { r(3, 3 + i * 4, 14, 1, gr); r(4 + Math.abs(((s + i * 3) % 8) - 4) * 2, 2 + i * 4, 3, 3, [cy, am, pk][i]); }
    else if (kind === "automating") { r(2, 5, 4, 4, am); r(6, 7, 3, 1, gr); r(9, 3, 1, 9, gr); for (let i = 0; i < 3; i++) { r(10, 3 + i * 4, 3, 1, gr); r(13, 2 + i * 4, 4, 3, s >> 1 > i ? cy : "#2c4a5e"); } }
    else if (kind === "designing") { const x = 8 + (s >> 1); r(3, 2, 6, 6, "#e0709a"); r(x, 5, 7, 6, "#5b8def"); for (const [a, b] of [[-1, 4], [7, 4], [-1, 11], [7, 11]]) r(x + a, b, 1, 1, "#2b2838"); r(3, 10, 3, 2, "#e9a23b"); }
    else if (kind === "testing") for (let i = 0; i < 12; i++) { const x = 3 + (i % 4) * 4, y = 2 + ((i / 4) | 0) * 4, on = i <= s * 1.6; r(x, y, 2, 2, on ? cy : "#2c4a5e"); }
    else if (kind === "reviewing") { for (let i = 0; i < 5; i++) { r(2, 2 + i * 2, 6 - (i % 3), 1, i === 1 || i === 2 ? pk : gr); r(11, 2 + i * 2, 5 + (i % 3), 1, i === 1 || i === 3 ? cy : gr); } r(9, 1, 1, 12, "#2c4a5e"); r(1, 1 + ((s >> 1) + 1) * 2, 18, 1, "#ffffff"); }
    else if (kind === "planning") { for (let i = 0; i < 3; i++) r(2 + i * 6, 1, 4, 1, gr); r(2, 3, 4, 3, am); r(2, 7, 4, 3, pk); r(s < 4 ? 8 : 14, 3, 4, 3, cy); r(8, 7, 4, 3, s < 4 ? "#1d4257" : am); }
    else if (kind === "thinking") for (let i = 0; i < 3; i++) r(4 + i * 5, 6, 2, 2, (s >> 1) % 4 === i ? wh : "#38586c");
    else if (kind === "terminal") { r(2, 2, 9, 1, "#6b6878"); r(2, 4, 6, 1, "#6b6878"); r(2, 7, 1, 1, wh); r(3, 8, 1, 1, wh); r(2, 9, 1, 1, wh); if (s < 4) r(6, 9, 4, 1, wh); }
    else if (kind === "waiting_user") { if (s < 5) { r(9, 2, 2, 6, am); r(9, 10, 2, 2, am); } }
    else if (kind === "limited") { r(4, 4, 11, 6, "#8d88a0"); r(5, 5, 9, 4, bg); r(15, 6, 1, 2, "#8d88a0"); r(5, 5, 1 + (s >> 2) * 2, 4, am); }
    else if (kind === "error") { for (let i = 0; i < 6; i++) { r(6 + i, 4 + i, 2, 1, "#ff9a8a"); r(12 - i, 4 + i, 2, 1, "#ff9a8a"); } }
    else if (kind === "completed") { for (const [x, y] of [[5, 7], [6, 8], [7, 9], [8, 10], [9, 9], [10, 8], [11, 7], [12, 6], [13, 5], [14, 4]]) r(x, y - 1, 2, 2, wh); }
    else if (kind === "delegating") { r(3 + (s >> 1), 6, 8, 2, wh); r(9 + (s >> 1), 4, 2, 6, wh); r(11 + (s >> 1), 5, 1, 4, wh); r(12 + (s >> 1), 6, 1, 2, wh); }
    else if (kind === "waiting_agent") { r(6, 2, 8, 1, wh); r(6, 11, 8, 1, wh); r(7, 3, 6, 2, am); r(9, 5, 2, 4, am); r(7, 9, 6, 2, s < 4 ? am : gr); }
    else if (kind === "off") { r(3, 2, 1, 3, "#3b3848"); r(4, 2, 1, 1, "#3b3848"); }
    return c; });
}
// 9 x 9 signs of the bubbles, shown as SVG so they stay sharp next to the text.
const SIGNS: Record<string, string[]> = {
  planning: ["XXXXXXXXX", "X...X...X", "X.X.X.X.X", "X.X.X...X", "X...X...X", "X.X.X...X", "X.X.X...X", "X...X...X", "XXXXXXXXX"],
  thinking: [".........", ".........", ".........", "XX.XX.XX.", "XX.XX.XX.", ".........", ".........", ".........", "........."],
  reading: [".........", "XXX...XXX", "X..X.X..X", "X...X...X", "X...X...X", "X...X...X", "XXX.X.XXX", "...XXX...", "........."],
  coding: [".........", "..X...X..", ".X.....X.", "X...X...X", "X...X...X", ".X.X...X.", "..XX..X..", ".........", "........."],
  writing: ["......XX.", ".....XXXX", "....XXXXX", "...XXXXX.", "..XXXXX..", ".XXXXX...", ".XXXX....", "XXXX.....", "XX......."],
  configuring: [".XXX.....", "XXXXXXXXX", ".XXX.....", ".....XXX.", "XXXXXXXXX", ".....XXX.", "..XXX....", "XXXXXXXXX", "..XXX...."],
  automating: ["....XXX..", "...XXX...", "..XXX....", ".XXXXXX..", "...XXX...", "..XXX....", "..XX.....", ".XX......", ".X......."],
  designing: ["XXX...XXX", "X.XXXXX.X", "XXX...XXX", ".X.....X.", ".X.....X.", ".X.....X.", "XXX...XXX", "X.XXXXX.X", "XXX...XXX"],
  testing: ["..XXXXX..", "...X.X...", "...X.X...", "...X.X...", "..X...X..", ".X.....X.", "X.XXXXX.X", "X.XXXXX.X", ".XXXXXXX."],
  reviewing: [".XXXX....", "X....X...", "X....X...", "X....X...", "X....X...", ".XXXXX...", ".....XX..", "......XX.", ".......XX"],
  delegating: ["XX.......", "XXXX.....", ".XXXXX...", ".X..XXXX.", ".XXXXXXXX", ".X..XXXX.", ".XXXXX...", "XXXX.....", "XX......."],
  waiting_agent: ["XXXXXXXXX", ".X.....X.", ".XXXXXXX.", "..XXXXX..", "...XXX...", "..X.X.X..", ".X..X..X.", ".X.XXX.X.", "XXXXXXXXX"],
  waiting_user: ["...XXX...", "...XXX...", "...XXX...", "...XXX...", "...XXX...", "....X....", ".........", "...XXX...", "...XXX..."],
  speaking: [".XXXXXXX.", "XXXXXXXXX", "XX.X.X.XX", "XXXXXXXXX", "XXXXXXXXX", ".XXXXXXX.", ".XXX.....", ".XX......", ".X......."],
  meeting: ["...XXX...", "...XXX...", ".........", "XXXXXXXXX", "XXXXXXXXX", ".........", "XXX...XXX", "XXX...XXX", "........."],
  limited: [".........", "XXXXXXXX.", "X......X.", "X.X....XX", "X.X....XX", "X.X....XX", "X......X.", "XXXXXXXX.", "........."],
  error: ["XX.....XX", "XXX...XXX", ".XXX.XXX.", "..XXXXX..", "...XXX...", "..XXXXX..", ".XXX.XXX.", "XXX...XXX", "XX.....XX"],
  completed: [".........", "........X", ".......XX", "X.....XX.", "XX...XX..", ".XX.XX...", "..XXX....", "...X.....", "........."],
  working: ["..XXXXX..", "..X...X..", "XXXXXXXXX", "X.......X", "X.......X", "XXXX.XXXX", "X..XXX..X", "X.......X", "XXXXXXXXX"],
  terminal: ["X........", "XX.......", ".XX......", "..XX.....", ".XX......", "XX.......", "X........", "....XXXXX", "....XXXXX"],
  tool: ["..XX.XX..", "..X...X..", "..X...X..", "..XXXXX..", "...XXX...", "...XXX...", "...XXX...", "...XXX...", "...XXX..."],
  offline: ["..XXX..X.", ".X....X..", "X....X..X", "X...X...X", "X..X....X", ".XX....X.", ".X....X..", "X..XXX...", "........."],
};
/** The path of a sign, for a 9 x 9 view box. */
export const sign = (k: string) => (SIGNS[k] ?? []).flatMap((row, y) => [...row].map((c, x) => (c === "X" ? `M${x} ${y}h1v1h-1z` : ""))).join("");

// ---------- Things that are not Bots: courier drone, folder, small effects ----------
export const folder = (color: string, ghost: boolean) => cached(`folder-${color}-${ghost}`, () => sprite(13, 10, (r) => { if (ghost) { r(1, 2, 11, 7, "#cfcad6"); r(2, 3, 9, 5, "#8d8899"); } else { r(2, 1, 5, 2, mix(color, INK, 0.2)); r(1, 3, 11, 6, color); r(2, 2, 9, 2, "#ffffff"); r(1, 3, 11, 1, mix(color, "#ffffff", 0.4)); r(1, 8, 11, 1, mix(color, INK, 0.25)); } }, mix(color, INK, 0.75)));
/** A letter for you. */
export const envelope = () => cached("envelope", () => sprite(15, 11, (r) => { r(1, 1, 13, 9, "#fffdf8"); for (let i = 0; i < 5; i++) { r(2 + i, 2 + i, 1, 1, "#8d8899"); r(12 - i, 2 + i, 1, 1, "#8d8899"); } r(6, 5, 3, 3, "#e5484d"); }));
export const drone = (beat: number) => cached(`drone-${beat}`, () => sprite(24, 12, (r) => { r(7, 5, 10, 5, "#efece6"); r(7, 9, 10, 1, "#b9b4c2"); r(9, 6, 6, 3, "#14121c"); r(10, 7, 1, 1, "#7fe3f2"); r(13, 7, 1, 1, "#7fe3f2"); r(4, 5, 3, 1, "#6a6577"); r(17, 5, 3, 1, "#6a6577"); r(4, 3, 1, 2, "#6a6577"); r(19, 3, 1, 2, "#6a6577"); r(beat ? 1 : 3, 2, beat ? 7 : 3, 1, "#c9c4d4"); r(beat ? 16 : 18, 2, beat ? 7 : 3, 1, "#c9c4d4"); }));

// ---------- The cats, facing left, and their toys. They eat only when a real feeder gave a meal ----------
const COATS = [["#e8954a", "#b9652a"], ["#8d8899", "#5d586b"]];
const CAT = {
  sleep: [".......bbbbbbb....", ".....bbdbbdbbdbb..", "b...bbbdbbdbbdbbb.", "bb.bbdbbbbbbbbbbbb", "bbbbbbdbbbbbbbbbbb", "beebeebdbbbbbbbbbb", "bbbpbbbdbbbbbbbbdb", ".wwwwwddddddddddd."],
  sleepIn: ["........bbbbb.....", "......bbbbbbbbb...", ".....bbdbbdbbdbb..", "b...bbbdbbdbbdbbb.", "bb.bbdbbbbbbbbbbbb", "bbbbbbdbbbbbbbbbbb", "beebeebdbbbbbbbbbb", "bbbpbbbdbbbbbbbbdb", ".wwwwwddddddddddd."],
  tail: ["................b.", "...............bb.", "................b.", "................b.", "....bbbbbbbbbbbbb.", "....bbdbbdbbdbbb..", "....bbdbbdbbdbbb..", "....bbbbbbbbbbbb..", "....bbbbbbbbbbbb.."],
  stand: ["....bb.bb..bb.bb..", "....bb.bb..bb.bb..", "....ww.ww..ww.ww.."], step: [".....bbb....bbb...", ".....bbb....bbb...", ".....www....www..."],
  head: ["b..b..", "bbbbb.", "bebbbb", "bbbbbb", "pwwbb."],
  loaf: ["b..b..............", "bbbbb.............", "bebbbbbbbbbbbb....", "bbbbbbdbbdbbdbbb..", "pwwbbbdbbdbbdbbbb.", ".wwbbbbbbbbbbbbbb.", ".wwwwbbbbbbbbdddd."],
  loafIn: ["b..b...bbbbbbb....", "bbbbb.bbbbbbbbb...", "beebbbbbbbbbbbbb..", "bbbbbbdbbdbbdbbbb.", "pwwbbbdbbdbbdbbbb.", ".wwbbbbbbbbbbbbbb.", ".wwwwbbbbbbbbdddd."],
  sit: [".b..b.......", ".bbbbb......", ".bebbbb.....", ".pwwbbb.....", "..wwbbbb....", "..wwbbbdb...", "..wwbbbbdb..", "..bbbbbbbb.b", "..bb.bbbbbbb", "..ww.wwbbbb."],
  wash: ["............", ".b..b.......", ".bbbbb......", "wbebbbb.....", "wbwwbbb.....", ".bbwbbbb....", "..wwbbbdb...", "..bbbbbbbb.b", "..bb.bbbbbbb", "..ww.wwbbbb."],
  purr: [".b..b.......", ".bbbbb......", ".beebbb.....", ".pwwbbb.....", "..wwbbbb....", "..wwbbbdb..b", "..wwbbbbdb.b", "..bbbbbbbbbb", "..bb.bbbbbb.", "..ww.wwbbb.."],
  scratch: ["wb.b..b.....", "wb.bbbbb....", ".bbbebbbb...", ".bbpwwbbb...", "..bbwwbbb...", "....wwbbdb..", "....wwbbbb..", "....bbbbdb..", "....bbbbbb.b", "....bbbbbbbb", "....bb.bbbb.", "....ww.www.."],
  claw: ["...b..b.....", "...bbbbb....", "...bebbbb...", ".bbpwwbbb...", "wbbbwwbbb...", "wbbbwwbbdb..", "....wwbbbb..", "....bbbbdb.b", "....bbbbbb.b", "....bbbbbbbb", "....bb.bbbb.", "....ww.www.."],
  run: ["..................b.", "b..b.............bb.", "bbbbbbbbbbbbbbbbbb..", "bebbbbbdbbdbbdbbb...", "pwwbbbbdbbdbbdbbbb..", ".bbbbbb......bbbbbb.", "wwb..............bww", "...................."],
  bound: ["......bbbbbb...bb...", "b..bbbbbbbbbbbbb....", "bbbbbbbdbbdbbdbb....", "bebbbbbdbbdbbdbb....", "pwwbbbbbbbbbbbbb....", ".bbbbbb..bbbbb......", "....bbb..bbb........", ".....wwwww.........."],
  crouch: ["...............b..", "................b.", "b..b...........b..", "bbbbb.bbbbbbbbbb..", "bebbbbbdbbdbbdbb..", "pwwbbbbdbbdbbdbbb.", ".bbbb.bbb..bbbbb..", "www...ww....www..."],
  paw: ["................b.", "b..b...........b..", "bbbbb.bbbbbbbbbb..", "bebbbbbdbbdbbdbb..", "pwwbbbbdbbdbbdbbb.", "bbbbbbbbb..bbbbb..", "ww....bb....bbb...", "......ww....www..."],
};
/** How a cat rests: curled up, on its paws, or sitting and washing. It breathes and blinks: flat on the floor it looked dead. */
export const NAPS = ["sleep", "loaf", "sit"] as const;
/** `swat`: at what stands on a desk. */
export type Nap = (typeof NAPS)[number] | "walk" | "run" | "eat" | "play" | "scratch" | "swat" | "pet";
/** The two pictures of what it does; the other things have legs, a tail and a head of their own. */
const DOES: Partial<Record<Nap, [keyof typeof CAT, keyof typeof CAT]>> = { sleep: ["sleep", "sleepIn"], loaf: ["loaf", "loafIn"], sit: ["sit", "wash"], play: ["crouch", "paw"], swat: ["crouch", "paw"], scratch: ["scratch", "claw"], pet: ["purr", "purr"], run: ["run", "bound"] };
export const cat = (i: number, does: Nap, beat: number, flip: boolean) => cached(`cat-${i}-${does}-${beat}-${flip}`, () => {
  const [b, d] = COATS[i % COATS.length], pal = { b, d, w: "#fbf6ec", p: "#ff9a9a", e: INK }, w = 22;
  return sprite(w, 15, (p) => { const r: Paint = (x, y, rw, h, c) => p(flip ? w - x - rw : x, y, rw, h, c);
    const own = DOES[does]; if (own) { const rows = CAT[own[beat]]; return grid(r, rows, rows[0].length < 18 ? 5 : 1, 14 - rows.length, pal); }
    grid(r, CAT.tail, 3, 2, pal); grid(r, does === "walk" && beat ? CAT.step : CAT.stand, 3, 11, pal); grid(r, CAT.head, 2, does === "eat" ? 8 + beat : 2, pal); });
});

export const heart = (r: Paint, x: number, y: number) => grid(r, ["XX.XX", "XXXXX", ".XXX.", "..X.."], x, y, { X: "#ff6b8f" });
/** What a cat pushes off a desk. */
export const cup = (down: boolean) => cached(`cup-${down}`, () => sprite(9, 8, (r) => { if (down) { r(1, 2, 5, 4, "#4f8fb0"); r(1, 2, 5, 1, "#8cc3dc"); r(6, 2, 1, 4, "#6e4a35"); r(2, 6, 7, 1, "#6e4a35"); } else { r(1, 1, 4, 6, "#4f8fb0"); r(1, 1, 4, 1, "#6e4a35"); r(1, 2, 1, 5, "#8cc3dc"); r(5, 3, 1, 2, "#4f8fb0"); } }));
export const TOYS = ["yarn", "mouse", "ball"] as const;
export const toy = (name: (typeof TOYS)[number], turn: number) => cached(`toy-${name}-${turn}`, () => sprite(12, 9, (r) => {
  if (name === "yarn") { r(3, 1, 5, 7, "#d9577e"); r(2, 2, 7, 5, "#d9577e"); for (let i = 0; i < 3; i++) r(turn ? 3 + i * 2 : 3, turn ? 2 : 2 + i * 2, turn ? 1 : 5, turn ? 5 : 1, "#ffa3bd"); r(8, 7, 3, 1, "#d9577e"); }
  else if (name === "mouse") { r(3, 4, 6, 4, "#b9b4c2"); r(2, 5, 1, 3, "#b9b4c2"); r(4, 3, 2, 2, "#ff9a9a"); r(3, 5, 1, 1, INK); r(9, turn ? 5 : 7, 2, 1, "#ff9a9a"); }
  else { r(3, 2, 5, 5, "#3fa9c4"); r(turn ? 5 : 3, turn ? 2 : 4, turn ? 1 : 5, turn ? 5 : 1, "#ffdc86"); r(4, 3, 1, 1, "#dff6fb"); }
}));

/** "Firefly", our own game on the arcade: a firefly flies through the night from spark to spark, and each one it gets lights a star. Nothing happens in its lowest rows, behind the head of who plays. */
const SPARKS = [6, 3, 5, 2, 6, 4, 2, 5], GAP = 8; // how high each spark is, and how far from the next: at the end it starts again
export const game = (step: number) => { const n = step % (SPARKS.length * GAP); return cached(`game-${n}`, () => sprite(16, 12, (r) => {
  const got = Math.floor(n / GAP), k = (n % GAP) / GAP, [from, to] = [SPARKS[(got + 7) % 8], SPARKS[got]], y = Math.round(from + (to - from) * Math.min(1, k * 1.5));
  r(0, 0, 16, 12, "#1d2a63"); for (let i = 0; i < 16; i++) { const h = [2, 3, 4, 3, 2, 1, 2, 3][((n >> 1) + i) % 8]; r(i, 12 - h, 1, h, "#2f7d5b"); } // the hills go by slower
  for (let i = 0; i < 8; i++) r(i * 2, 0, 1, 1, i < (got || 8) ? "#ffe9a8" : "#40508f"); // all lit for a moment, then again from the first
  for (let i = 0; i < 3; i++) r(5 + GAP * (i + 1) - (n % GAP), SPARKS[(got + i) % 8], 2, 2, i + got & 1 ? "#ff8fb4" : "#7fe3f2");
  r(2, y, 3, 2, "#ffc55c"); r(5, y, 1, 1, "#fffaf0"); r(3, y - (n % 2 ? 1 : 0), 1, 1, "#dff6fb");
}, "")); };

// ---------- The company: the symbol on its sign, the bell, and what it got as it grew ----------
/** 12 x 12, ours. The robot is the first one: SuperBot's own face. The server has the same list (EMBLEMS in main.rs): new ones go in both. */
export const EMBLEMS: Record<string, { says: string; pal: Record<string, string>; rows: string[] }> = {
  robot: { says: "Robot", pal: { b: "#3f7ff0", l: "#8fb6ff", k: "#14121c", w: "#eaf3ff" }, rows: [".....ll.....", ".....bb.....", ".bbbbbbbbbb.", "bllbbbbbbbbb", "bbkkkkkkkkbb", "bkkwwkkwwkkb", "bkkwwkkwwkkb", "bbkkkkkkkkbb", "bbbbbbbbbbbb", ".bbbbbbbbbb.", "...bb..bb...", "..bbb..bbb.."] },
  rocket: { says: "Rocket", pal: { w: "#f4f1f7", g: "#b9b4c2", r: "#e5604d", c: "#5fd4e6", o: "#ffc55c" }, rows: [".....rr.....", "....rrrr....", "....wwwg....", "...wwwwgg...", "...wccwgg...", "...wccwgg...", "...wwwwgg...", "..rwwwwggr..", ".rrwwwwggrr.", ".rr.wwgg.rr.", "....oooo....", ".....oo....."] },
  leaf: { says: "Leaf", pal: { g: "#5a9b72", l: "#8fd09a", d: "#3f7a5c" }, rows: ["..........gg", "......ggggg.", "....ggglggg.", "...gglgglgg.", "..gglgglggg.", "..glggllgg..", ".ggggllggg..", ".gglllgggg..", ".gdllgggg...", ".dgggggg....", ".d..........", "d..........."] },
  star: { says: "Star", pal: { y: "#ffc55c", l: "#fff1c9", d: "#d9943a" }, rows: [".....yy.....", ".....ly.....", "....llyy....", "....lyyy....", "llllyyyyyyyy", ".lyyyyyyyyd.", "..yyyyyyyd..", "...yyyyyy...", "...yyyyyd...", "..yyyddyyd..", "..yyd..dyd..", ".yd......dy."] },
  mug: { says: "Mug", pal: { w: "#fffaf0", g: "#d3c9ba", b: "#8c5a3c", s: "#cfc6d6" }, rows: ["...s...s....", "....s...s...", "...s...s....", "............", ".wwwwwwww...", ".wbbbbbbwww.", ".wwwwwwwg.w.", ".wwwwwwwg.w.", ".wwwwwwwgww.", ".wwwwwwwg...", "..wwwwwg....", ".gggggggg..."] },
  peak: { says: "Mountain", pal: { w: "#fffaf0", b: "#6f8fc4", d: "#4d6796", y: "#ffc55c" }, rows: [".........yy.", "....w....yy.", "....ww......", "...wwwd.....", "...wbwdd....", "..bbbbdd.w..", "..bbbbddwwd.", ".bbbbbdbbwdd", ".bbbbbdbbbdd", "bbbbbdbbbbdd", "bbbbbdbbbbdd", "bbbbdbbbbbdd"] },
};
/** One the page doesn't know is the first one. */
export const emblem = (symbol: string) => cached(`emblem-${symbol}`, () => { const { rows, pal } = EMBLEMS[symbol] ?? EMBLEMS.robot; return sprite(14, 14, (r) => grid(r, rows, 1, 1, pal)); });
/** `way`: it swings to the left (-1) or to the right (1). */
export const bell = (way: number) => cached(`bell-${way}`, () => sprite(14, 15, (r) => { r(3, 1, 8, 1, "#8c6a52"); r(6, 2, 2, 2, "#8c6a52"); [[5, 4], [4, 6], [4, 6], [3, 8], [3, 8], [2, 10]].forEach(([x, w], i) => { const dx = Math.round((way * i) / 3); r(x + dx, 4 + i, w, 1, i === 5 ? "#c98f1f" : "#f0b93a"); r(x + dx + 1, 4 + i, 1, 1, "#ffe9a8"); }); r(6 + way * 3, 10, 2, 2, "#8c5a1c"); }));

// ---------- Furniture ----------
export const LEAF = ["#3f7a5c", "#5a9b72", "#82bd8a"];
/** The leaves of a plant: the seasons put flowers on them. */
export const bush = (r: Paint) => { [[8, 1, 4, 9], [3, 5, 5, 6], [12, 4, 5, 7], [1, 11, 7, 5], [12, 11, 7, 5], [6, 8, 8, 13]].forEach(([x, y, w, h], i) => { r(x, y, w, h, LEAF[i % 2]); r(x, y, Math.max(1, w >> 1), 2, LEAF[2]); }); r(9, 9, 1, 12, LEAF[0]); };
const books = (r: Paint) => { r(1, 1, 34, 38, "#6d5a60"); r(1, 1, 34, 2, "#8c757b"); const c = ["#d9745c", "#e8c26a", "#6f9ec4", "#efe8dc", "#8f7ab8", "#5f9d8f"]; for (let j = 0; j < 3; j++) { r(3, 4 + j * 12, 30, 9, "#41343c"); let x = 4; for (let i = 0; x < 30; i++) { const w = 2 + ((i * 7 + j * 3) % 3), h = 6 + ((i * 5 + j) % 3); if ((i + j) % 6 === 5) { x += 3; continue; } r(x, 13 + j * 12 - h, w, h, c[(i + j * 2) % 6]); x += w; } } };
const FURN: Record<string, () => Pic> = {
  desk: () => sprite(44, 24, (r) => { r(1, 1, 42, 9, "#efe8dc"); r(1, 1, 42, 1, "#fffaf0"); r(1, 9, 42, 1, "#d3c9ba"); r(1, 10, 42, 5, "#b9ad9c"); r(3, 15, 3, 7, "#8d8274"); r(38, 15, 3, 7, "#8d8274"); r(6, 15, 32, 2, "#9a8e7f"); r(4, 3, 14, 4, "#d8d0c4"); for (let i = 0; i < 6; i++) r(5 + i * 2, 4, 1, 2, "#a79e92"); }, "#3b3540"),
  chair: () => sprite(18, 20, (r) => { r(3, 1, 12, 11, "#4a4658"); r(4, 2, 10, 2, "#5f5a70"); r(8, 12, 2, 4, "#35323f"); r(4, 16, 10, 2, "#35323f"); }),
  plant: () => sprite(20, 32, (r) => { bush(r); r(5, 21, 10, 9, "#e9e2d6"); r(5, 21, 10, 2, "#fffaf0"); r(12, 23, 3, 7, "#c5bbab"); }, "#25332e"),
  cactus: () => sprite(14, 20, (r) => { r(5, 1, 4, 12, LEAF[1]); r(5, 1, 1, 12, LEAF[2]); r(1, 4, 3, 2, LEAF[1]); r(1, 3, 2, 4, LEAF[1]); r(9, 7, 4, 2, LEAF[0]); r(11, 4, 2, 4, LEAF[0]); r(3, 13, 8, 6, "#e0785a"); r(3, 13, 8, 1, "#f5a083"); }, "#25332e"),
  rack: () => sprite(22, 44, (r) => { r(1, 1, 20, 42, "#343846"); r(1, 1, 20, 2, "#565c70"); for (let i = 0; i < 6; i++) { r(3, 5 + i * 6, 16, 4, "#1c1f2a"); r(4, 6 + i * 6, 7, 1, "#474d61"); r(4, 8 + i * 6, 7, 1, "#2b3040"); r(14, 6 + i * 6, 2, 1, i % 3 ? "#5fd4e6" : "#ffc55c"); r(17, 6 + i * 6, 1, 1, "#8e95ad"); } }),
  shelf: () => sprite(36, 40, books),
  won: () => sprite(36, 51, (r) => { books((x, y, w, h, c) => r(x, y + 11, w, h, c)); r(14, 1, 8, 5, "#f0b93a"); r(14, 1, 8, 1, "#ffdc86"); r(15, 2, 2, 3, "#ffdc86"); r(12, 2, 2, 1, "#f0b93a"); r(12, 3, 1, 1, "#f0b93a"); r(22, 2, 2, 1, "#f0b93a"); r(23, 3, 1, 1, "#f0b93a"); r(15, 6, 6, 1, "#c98f1f"); r(17, 7, 2, 2, "#c98f1f"); r(14, 9, 8, 3, "#8c5a1c"); }), // the same, with a trophy on it
  cabinet: () => sprite(20, 28, (r) => { r(1, 1, 18, 26, "#8f98a8"); r(1, 1, 18, 2, "#b9c1cd"); for (let i = 0; i < 3; i++) { r(3, 5 + i * 7, 14, 5, "#78818f"); r(8, 7 + i * 7, 4, 1, "#d6dce4"); } }),
  sofa: () => sprite(66, 26, (r) => { r(3, 1, 60, 12, "#33646e"); r(3, 1, 60, 2, "#4f8a94"); r(1, 7, 6, 16, "#3f7680"); r(59, 7, 6, 16, "#2c5660"); r(1, 7, 6, 2, "#5b9aa4"); r(59, 7, 6, 2, "#4f8a94"); for (let i = 0; i < 3; i++) { r(8 + i * 17, 12, 16, 7, "#4a838d"); r(8 + i * 17, 12, 16, 1, "#69a6b0"); } r(7, 19, 52, 4, "#2c5660"); r(10, 8, 8, 7, "#f0b93a"); r(10, 8, 8, 1, "#ffdc86"); }),
  beanbag: () => sprite(26, 18, (r) => { r(6, 1, 14, 4, "#d86a55"); r(3, 4, 20, 6, "#d86a55"); r(1, 9, 24, 7, "#c25642"); r(6, 2, 7, 2, "#f0927d"); r(5, 8, 16, 3, "#a94533"); }),
  bar: () => sprite(72, 40, (r) => { r(1, 14, 70, 8, "#efe8dc"); r(1, 14, 70, 1, "#fffaf0"); r(1, 22, 70, 16, "#4d5a70"); r(1, 22, 70, 2, "#35404f"); for (let i = 0; i < 5; i++) r(4 + i * 14, 26, 10, 9, "#5d6c85"); r(6, 2, 16, 14, "#2b2838"); r(7, 3, 14, 3, "#565069"); r(9, 9, 4, 1, "#d86a55"); r(11, 10, 1, 3, "#8d8899"); r(10, 13, 4, 3, "#f7f2ea"); r(28, 11, 4, 5, "#f7f2ea"); r(34, 11, 4, 5, "#e8c26a"); r(40, 11, 4, 5, "#7fb0c4"); r(52, 6, 12, 10, "#c9d3da"); r(54, 8, 8, 5, "#7c8c98"); }),
  stool: () => sprite(12, 14, (r) => { r(1, 1, 10, 4, "#f0b93a"); r(1, 1, 10, 1, "#ffdc86"); r(3, 5, 1, 8, "#4a4658"); r(8, 5, 1, 8, "#4a4658"); }),
  arcade: () => sprite(24, 42, (r) => { r(2, 1, 20, 40, "#5a4b8c"); r(2, 1, 20, 6, "#f0b93a"); r(5, 3, 14, 2, "#8c5a1c"); r(4, 9, 16, 12, "#14121c"); r(6, 11, 3, 2, "#3a3850"); r(12, 14, 5, 2, "#3a3850"); r(2, 22, 20, 5, "#7a69b0"); r(6, 23, 2, 2, "#ff8fb4"); r(13, 23, 2, 2, "#ffc55c"); r(17, 23, 2, 2, "#7fe3f2"); r(5, 30, 14, 9, "#463a70"); r(10, 33, 4, 3, "#2b2445"); }),
  table: () => sprite(64, 36, (r) => { r(8, 1, 48, 24, "#e6ddd0"); r(3, 5, 58, 16, "#e6ddd0"); r(1, 9, 62, 9, "#e6ddd0"); r(10, 2, 44, 1, "#fffaf0"); r(1, 18, 62, 3, "#a4998a"); r(3, 21, 58, 3, "#a4998a"); r(8, 24, 48, 3, "#8b8073"); r(27, 27, 10, 7, "#5f5768"); r(24, 33, 16, 2, "#4a4454"); r(28, 9, 8, 6, "#3b3850"); r(29, 10, 6, 4, "#565069"); }),
  seat: () => sprite(18, 18, (r) => { r(3, 1, 12, 8, "#5f6f9c"); r(3, 1, 12, 1, "#8494bf"); r(2, 9, 14, 4, "#4d5b85"); r(4, 13, 2, 4, "#35323f"); r(12, 13, 2, 4, "#35323f"); }),
  easel: () => sprite(26, 40, (r) => { r(12, 1, 2, 36, "#8c6a52"); r(5, 28, 2, 11, "#8c6a52"); r(19, 28, 2, 11, "#8c6a52"); r(2, 5, 22, 22, "#fbf6ec"); r(4, 7, 18, 10, "#f3b69c"); r(4, 14, 18, 6, "#5f8fa8"); r(13, 9, 5, 5, "#fff1c9"); r(4, 19, 18, 5, "#33505f"); r(2, 27, 22, 2, "#6e503c"); }),
  plotter: () => sprite(40, 26, (r) => { r(2, 1, 36, 11, "#d8d3dd"); r(2, 1, 36, 2, "#f4f1f7"); r(6, 6, 28, 3, "#5d586b"); r(9, 9, 22, 12, "#fffdf7"); r(11, 11, 8, 6, "#8b5cf6"); r(20, 13, 9, 2, "#f0b93a"); r(20, 16, 6, 2, "#5f8fa8"); r(4, 12, 3, 13, "#8d8899"); r(33, 12, 3, 13, "#8d8899"); }),
  house: () => sprite(44, 40, (r) => { r(1, 24, 42, 5, "#efe8dc"); r(1, 28, 42, 3, "#a4998a"); r(4, 31, 3, 8, "#8d8274"); r(37, 31, 3, 8, "#8d8274"); r(9, 10, 26, 14, "#fff7e8"); for (let i = 0; i < 9; i++) r(8 + i, 9 - i, 28 - 2 * i, 1, "#d86a55"); r(13, 13, 5, 5, "#7fb0c4"); r(26, 13, 5, 5, "#7fb0c4"); r(19, 15, 6, 9, "#8c6a52"); r(28, 2, 3, 5, "#a94533"); }),
  battery: () => sprite(20, 34, (r) => { r(1, 1, 18, 32, "#f4f1f7"); r(1, 1, 18, 2, "#ffffff"); r(16, 3, 3, 30, "#cbc5d4"); r(5, 7, 8, 12, "#dcd6e4"); r(9, 8, 3, 5, "#f0b93a"); r(7, 12, 3, 5, "#f0b93a"); r(4, 21, 10, 10, "#2b2838"); }), // its window is dark: the stage fills it with what is left
  lockers: () => sprite(48, 38, (r) => { r(1, 1, 46, 36, "#8d97a8"); r(1, 1, 46, 2, "#b9c1cd"); const c = ["#d9745c", "#e8c26a", "#6f9ec4", "#8f7ab8"]; c.forEach((v, i) => { r(3 + i * 11, 5, 9, 14, v); r(3 + i * 11, 21, 9, 14, mix(v, "#ffffff", 0.25)); r(10 + i * 11, 11, 1, 3, INK); r(10 + i * 11, 27, 1, 3, INK); }); }),
  globe: () => sprite(20, 28, (r) => { r(5, 1, 10, 14, "#6f9ec4"); r(3, 4, 14, 8, "#6f9ec4"); r(6, 3, 5, 4, "#cfe0b0"); r(9, 8, 6, 4, "#cfe0b0"); r(9, 16, 2, 6, "#8c6a52"); r(4, 22, 12, 4, "#6e503c"); }),
  lamp: () => sprite(18, 42, (r) => { r(3, 1, 12, 9, "#fff1c9"); r(3, 1, 12, 2, "#fffaf0"); r(2, 7, 14, 3, "#f3d99a"); r(8, 10, 2, 27, "#4a4658"); r(4, 37, 10, 3, "#4a4658"); }),
  cushion: () => sprite(24, 9, (r) => { r(4, 1, 16, 7, "#5f7fb8"); r(1, 3, 22, 4, "#5f7fb8"); r(4, 1, 16, 1, "#8fabd9"); r(3, 5, 18, 2, "#46639a"); }),
  tree: () => sprite(28, 36, (r) => { r(1, 5, 26, 7, "#8f7ab8"); r(1, 5, 26, 1, "#b7a5d8"); r(4, 6, 20, 2, "#6b5894"); r(1, 11, 26, 1, "#6b5894"); r(11, 12, 6, 20, "#e0c08e"); for (let y = 13; y < 32; y += 2) r(11, y, 6, 1, "#b58c56"); r(16, 12, 1, 20, "#a37a48"); r(4, 12, 1, 8, "#4a4658"); r(3, 19, 3, 3, "#ffc55c"); r(3, 31, 22, 4, "#8c6a52"); r(3, 31, 22, 1, "#b08a6c"); }), // to scratch, with a bed on top
  feeder: () => sprite(34, 24, (r) => { r(10, 1, 14, 21, "#f4f1f7"); r(10, 1, 14, 2, "#ffffff"); r(21, 3, 3, 19, "#cbc5d4"); r(12, 5, 8, 8, "#3b3540"); r(12, 8, 8, 5, "#b9773f"); r(16, 16, 2, 2, "#7fe3f2"); r(1, 18, 32, 5, "#8d97a8"); r(1, 18, 32, 1, "#b9c1cd"); r(2, 19, 8, 2, "#3b3540"); r(24, 19, 8, 2, "#3b3540"); }), // its two bowls are empty: the stage fills them
  parcel: () => sprite(22, 20, (r) => { r(1, 5, 20, 14, "#d9a978"); r(1, 5, 20, 3, "#efcb9d"); r(1, 17, 20, 2, "#b98657"); r(9, 5, 4, 14, "#3fa9c4"); r(9, 5, 4, 3, "#7fe3f2"); r(6, 1, 4, 4, "#3fa9c4"); r(12, 1, 4, 4, "#3fa9c4"); r(7, 2, 2, 2, "#7fe3f2"); r(13, 2, 2, 2, "#7fe3f2"); r(10, 3, 2, 2, "#2c7f96"); r(15, 11, 4, 4, "#fffdf8"); r(16, 12, 2, 1, "#8d8899"); }), // an update that isn't installed: with a ribbon, the box of the open space has none
  // The company's sign, on the wall of the open space or on a phone by the way in: the stage puts its symbol on the board. In gold from the last milestone.
  plaque: () => sprite(20, 18, (r) => { r(1, 1, 18, 16, "#d9d5df"); r(2, 2, 16, 14, "#2b3350"); }),
  "plaque-gold": () => sprite(20, 18, (r) => { r(1, 1, 18, 16, "#f0b93a"); r(1, 1, 18, 1, "#ffe9a8"); r(2, 2, 16, 14, "#2b3350"); }),
  sign: () => sprite(24, 26, (r) => { r(5, 18, 2, 7, "#6a6577"); r(17, 18, 2, 7, "#6a6577"); r(2, 1, 20, 18, "#d9d5df"); r(3, 2, 18, 16, "#2b3350"); }),
  "sign-gold": () => sprite(24, 26, (r) => { r(5, 18, 2, 7, "#c98f1f"); r(17, 18, 2, 7, "#c98f1f"); r(2, 1, 20, 18, "#f0b93a"); r(2, 1, 20, 1, "#ffe9a8"); r(3, 2, 18, 16, "#2b3350"); }),
  // What the company got as it grew (GROWTH in officethings.ts), all low: they stand in front, under the names.
  bonsai: () => sprite(24, 22, (r) => { r(4, 4, 9, 4, LEAF[1]); r(6, 2, 6, 2, LEAF[2]); r(12, 1, 8, 4, LEAF[0]); r(13, 1, 5, 1, LEAF[2]); r(14, 8, 8, 3, LEAF[1]); r(10, 8, 2, 4, "#8c6a52"); r(12, 6, 2, 9, "#8c6a52"); r(11, 13, 3, 3, "#6e503c"); r(4, 16, 17, 4, "#3f5d8a"); r(4, 16, 17, 1, "#7b9bd0"); r(6, 20, 3, 1, "#2c4163"); r(16, 20, 3, 1, "#2c4163"); }, "#25332e"),
  aquarium: () => sprite(38, 22, (r) => { r(1, 1, 36, 2, "#4a4658"); r(1, 3, 36, 13, "#3f8fb0"); r(1, 3, 36, 2, "#8fd3e6"); r(1, 14, 36, 2, "#e0c08e"); r(5, 8, 1, 6, LEAF[1]); r(7, 6, 1, 8, LEAF[2]); r(30, 7, 1, 7, LEAF[1]); r(32, 10, 1, 4, LEAF[2]); r(12, 7, 5, 3, "#ff9a4d"); r(17, 6, 1, 5, "#ff9a4d"); r(13, 8, 1, 1, INK); r(22, 10, 4, 2, "#ffdc86"); r(21, 9, 1, 4, "#ffdc86"); r(25, 10, 1, 1, INK); r(20, 5, 1, 1, "#dff6fb"); r(1, 16, 36, 5, "#6d5a60"); r(1, 16, 36, 1, "#8c757b"); }),
  jukebox: () => sprite(18, 24, (r) => { r(3, 1, 12, 2, "#ffc55c"); r(1, 3, 16, 20, "#a8433f"); r(1, 3, 2, 20, "#ffc55c"); r(15, 3, 2, 20, "#e0785a"); r(4, 4, 10, 7, "#2b2445"); r(6, 5, 6, 5, "#14121c"); r(8, 7, 2, 1, "#ff8fb4"); r(4, 12, 10, 2, "#fff1c9"); for (let i = 0; i < 4; i++) r(5 + i * 2, 16, 1, 5, "#5c1c22"); }),
  telescope: () => sprite(26, 24, (r) => { for (let i = 0; i < 5; i++) r(3 + i * 4, 8 - i, 5, 4, i > 3 ? "#e9e2d6" : "#5b7fb8"); for (let i = 0; i < 4; i++) r(4 + i * 4, 8 - i, 4, 1, "#9dbce8"); r(1, 9, 3, 3, "#2c3a56"); r(12, 10, 3, 3, "#f0b93a"); r(12, 13, 2, 10, "#8c6a52"); for (let i = 0; i < 9; i++) { r(11 - (i >> 1), 14 + i, 2, 1, "#8c6a52"); r(14 + (i >> 1), 14 + i, 2, 1, "#6e503c"); } }),
  fountain: () => sprite(36, 22, (r) => { r(17, 1, 2, 7, "#bfe6f0"); r(13, 2, 4, 1, "#bfe6f0"); r(19, 2, 4, 1, "#bfe6f0"); r(12, 3, 1, 5, "#8fd3e6"); r(23, 3, 1, 5, "#8fd3e6"); r(10, 8, 16, 2, "#d3cddb"); r(10, 8, 16, 1, "#5fb8d4"); r(16, 10, 4, 4, "#a9a3b5"); r(9, 9, 1, 5, "#8fd3e6"); r(26, 9, 1, 5, "#8fd3e6"); r(2, 13, 32, 3, "#5fb8d4"); r(6, 14, 5, 1, "#dff6fb"); r(24, 14, 5, 1, "#dff6fb"); r(1, 15, 34, 5, "#d3cddb"); r(1, 15, 34, 1, "#f4f1f7"); r(3, 20, 30, 1, "#8d8899"); }),
  box: () => sprite(20, 18, (r) => { r(1, 3, 18, 14, "#c99d6c"); r(1, 3, 18, 3, "#e2bb8c"); r(8, 3, 4, 14, "#efe0c4"); }),
};
/** The car of who comes from outside, in the colour of its Bot. `flip`: it goes to the right. */
export const car = (color: string, flip: boolean) => cached(`car-${color}-${flip}`, () => sprite(40, 20, (p) => { const r: Paint = (x, y, w, h, c) => p(flip ? 40 - x - w : x, y, w, h, c), lo = mix(color, INK, 0.28), hi = mix(color, "#ffffff", 0.4);
  r(12, 1, 17, 2, hi); r(10, 3, 21, 5, color); r(8, 6, 25, 2, color); r(12, 3, 8, 5, "#bfe6f0"); r(22, 3, 7, 5, "#a7d3e0"); r(13, 3, 2, 3, "#ffffff"); r(1, 8, 38, 7, color); r(1, 8, 38, 1, hi); r(1, 12, 38, 3, lo); r(20, 8, 1, 6, lo); r(23, 10, 3, 1, lo); r(1, 9, 2, 2, "#fff1c9"); r(37, 9, 2, 2, "#e5484d");
  for (const x of [6, 27]) { r(x, 13, 7, 5, "#26222f"); r(x + 1, 12, 5, 7, "#26222f"); r(x + 2, 14, 3, 3, "#b9b4c2"); } }));
export const furn = (name: string) => cached(`f-${name}`, FURN[name]);
