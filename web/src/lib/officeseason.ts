// The seasons of the Office (ADR 0030), by the Italian calendar: which one it is, and what it puts in five fixed places. One more is a row in `rows`, one in DECOR and its drawings.
import { bush, grid, INK, LEAF, mix, type Paint } from "./officeart.ts";
import { noise, type Light, type Pane } from "./officemap.ts";

export type Look = "christmas" | "newyear" | "epiphany" | "carnival" | "valentine" | "mimosa" | "easter" | "republic" | "summer" | "stars" | "ferragosto" | "halloween";
export interface Season { look: Look; /** Of the whole period, also on a day with a look of its own. */ name: string; /** Its first and last day, as whole days: no summer time in them. */ from: number; to: number }
/** Easter Sunday (Meeus): month and day. */
export function easter(y: number): [number, number] {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, h = (19 * a + b - (b >> 2) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30, l = (32 + 2 * (b % 4) + 2 * (c >> 2) - h - (c % 4)) % 7, n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return [Math.floor(n / 31), (n % 31) + 1];
}
/** Those that begin in a year. The first that fits wins: a single day comes before the period around it. */
function rows(y: number): Season[] {
  const d = (m: number, day: number) => Date.UTC(y, m - 1, day) / 864e5 /* month 13 is the next January */, E = d(...easter(y)), row = (look: Look, name: string, from: number, to = from): Season => ({ look, name, from, to });
  return [row("newyear", "Christmas", d(12, 31), d(13, 1)), row("epiphany", "Christmas", d(13, 5), d(13, 6)), row("valentine", "Valentine's Day", d(2, 14)), row("mimosa", "Women's Day", d(3, 8)), row("republic", "Republic Day", d(6, 2)), row("stars", "Summer", d(8, 10)), row("ferragosto", "Summer", d(8, 15)),
    row("carnival", "Carnival", E - 52, E - 47), row("valentine", "Valentine's Day", d(2, 10), d(2, 14)), row("easter", "Easter", E - 7, E + 1), row("summer", "Summer", d(6, 21), d(8, 31)), row("halloween", "Halloween", d(10, 24), d(10, 31)), row("christmas", "Christmas", d(12, 8), d(13, 6))];
}
const near = (t: number) => { const d = new Date(t), y = d.getFullYear(); return { today: Date.UTC(y, d.getMonth(), d.getDate()) / 864e5, all: [y - 1, y, y + 1].flatMap(rows) }; };
/** By the clock of who looks. */
export function season(t: number): Season | null { const { today, all } = near(t); return all.find((s) => today >= s.from && today <= s.to) ?? null; }
/** The note of the switch: what is up and until when, or what comes next. */
export function about(t: number): string {
  const { today, all } = near(t), now = season(t), say = (day: number) => new Date(day * 864e5).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  if (now) return `${now.name}, until ${say(Math.max(...all.filter((s) => s.name === now.name && today >= s.from && today <= s.to).map((s) => s.to)))}`;
  const next = all.filter((s) => s.from > today).reduce((a, b) => (b.from < a.from ? b : a));
  return `Next: ${next.name}, ${say(next.from)}`;
}

// ---------- The drawings ----------
/** What shines on a piece, drawn after the dark. `turn`: it rests for half a second now and then. */
export type Shine = [x: number, y: number, w: number, h: number, color: string, turn?: boolean];
export interface Piece { w: number; h: number; paint: (r: Paint) => void; on?: Shine[]; line?: string }
type Outside = "snow" | "confetti" | "hearts" | "petals" | "sea" | "bats" | "trails" | "fireworks" | "shooting";
interface Decor { /** The big one, in the lounge. */ corner?: Piece; plant?: Piece; box?: Piece; /** What hangs along the walls, and its colours. */ string: [shape: string[], colors: string[]]; out: Outside[]; /** The light around what shines. */ pool?: string }

// The red of a letter for you (envelope) is its own: nothing here has it.
const RED = "#e8464f", GOLD = "#ffc55c", CYAN = "#7fe3f2", PINK = "#ff8fb4", GREEN = "#6fd08c", CREAM = "#fff3dc", WHITE = "#fffaf0", VIOLET = "#8b5cf6", TEAL = "#2fae8f", LILAC = "#c3a4f5", BLUE = "#3f9fd0", HOLLOW = "#7a2f10";
export const BULB = ["XXX", "XXX", "XXX"];
const HEART = ["X.X", "XXX", ".X."], FLAG = ["XXXXX", ".XXX.", "..X.."], EGG = [".X.", "XXX", "XXX"], SOCK = ["WWW.", "XXX.", "XXX.", "XXXX", ".XXX"];
const mark = (r: Paint, rows: string[], x: number, y: number, c: string) => grid(r, rows, x, y, { X: c });
const present = (r: Paint, x: number, y: number, w: number, h: number, c: string, bow: string) => { const m = x + (w >> 1); r(x - 1, y - 1, w + 2, h + 1, "#25332e"); r(x, y, w, h, c); r(x, y, w, 1, mix(c, "#ffffff", 0.35)); r(x, y + h - 1, w, 1, mix(c, INK, 0.25)); r(m - 1, y, 2, h, bow); r(m - 3, y - 2, 2, 2, bow); r(m + 1, y - 2, 2, 2, bow); };
const pumpkin = (r: Paint, x: number, y: number, w: number, h: number) => { const o = "#e8762c"; r(x + 2, y, w - 4, h, o); r(x + 1, y + 1, w - 2, h - 2, o); r(x, y + 3, w, h - 6, o); for (let i = 1; i < 4; i++) r(x + Math.round((w * i) / 4), y + 1, 1, h - 2, "#b9531c"); r(x + 2, y + 1, Math.max(2, w >> 3), h >> 1, "#ffa257"); r(x + 1, y + h - 2, w - 2, 1, "#b9531c"); r(x + (w >> 1) - 1, y - 3, 3, 3, "#4f7a48"); };
const pot = (r: Paint, c: string) => { r(5, 21, 10, 9, c); r(5, 21, 10, 2, mix(c, "#ffffff", 0.5)); r(12, 23, 3, 7, mix(c, INK, 0.2)); };
const SPOTS = [[7, 1], [3, 5], [12, 4], [8, 9], [1, 11], [14, 11], [5, 15], [11, 15]];
/** The plant of every room, in flower. */
const flower = (rows: string[], colors: string[], heart: string, base = "#e9e2d6", at = SPOTS): Piece => ({ w: 20, h: 32, line: "#25332e", paint: (r) => { bush(r); at.forEach(([x, y], i) => { mark(r, rows, x, y, colors[i % colors.length]); r(x + (rows[0].length >> 1), y + (rows.length >> 1), 1, 1, heart); }); pot(r, base); } });

const TREE: Piece = { w: 36, h: 58, line: "#1c2c27",
  on: [...[[16, 13], [21, 16], [13, 20], [18, 22], [23, 24], [10, 28], [15, 30], [21, 31], [26, 32], [7, 38], [12, 40], [17, 42], [23, 41], [28, 40]].map(([x, y], i): Shine => [x, y, 2, 2, [RED, GOLD, CYAN, PINK, GOLD][i % 5], true]), [17, 1, 2, 2, "#fff6cf"], [15, 3, 6, 2, "#ffe07a"], [16, 5, 4, 1, "#ffe07a"], [15, 6, 2, 1, "#ffe07a"], [19, 6, 2, 1, "#ffe07a"]],
  paint: (r) => {
    r(15, 46, 6, 6, "#6e503c"); r(11, 49, 14, 7, "#c25642"); r(11, 49, 14, 2, "#f0927d"); r(21, 51, 4, 5, "#963d2e");
    for (const [top, a, b, h] of [[28, 6, 16, 19], [19, 4, 12, 14], [12, 3, 9, 11], [6, 1, 5, 9]]) for (let j = 0; j < h; j++) { // four skirts, the lowest first
      const k = Math.round(a + ((b - a) * j) / (h - 1)), y = top + j, s = Math.round(k * 0.35);
      if (j < h - 2) { r(18 - k, y, 2 * k, 1, LEAF[1]); r(18 - k, y, Math.max(1, Math.round(k * 0.55)), 1, LEAF[2]); r(18 + s, y, k - s, 1, LEAF[0]); }
      else for (let x = 18 - k; x < 18 + k; x++) if (j < h - 1 || (x >> 1) % 2) r(x, y, 1, 1, j < h - 1 ? LEAF[0] : "#2f6049");
    }
    for (const [y, k, s] of [[17, 6, 1], [25, 9, -1], [35, 12, 1], [43, 14, -1]]) for (let x = -k; x < k; x++) r(18 + x, y + Math.round((s * x) / 7) + (Math.abs(x) < k / 2 ? 1 : 0), 1, 1, x % 3 ? "#e9b44c" : "#ffe9a8"); // a garland
    r(15, 3, 6, 2, "#e9b44c"); r(17, 1, 2, 5, "#e9b44c"); present(r, 2, 49, 9, 7, "#5b8def", "#fffdf8"); present(r, 26, 47, 8, 9, VIOLET, GOLD); present(r, 20, 51, 7, 5, RED, "#fffdf8");
  } };
const JESTER: Piece = { w: 36, h: 56, on: [[2, 18, 3, 3, GOLD], [31, 18, 3, 3, GOLD], [17, 1, 3, 3, GOLD]], paint: (r) => {
  r(17, 42, 2, 11, "#6e503c"); r(10, 52, 16, 3, "#4b3a2d"); r(10, 52, 16, 1, "#8c6a52");
  const point = (dir: number, a: string, b: string) => { for (let i = 0; i < 13; i++) r(18 + dir * i - (dir < 0 ? 1 : 0), 12 + Math.round((i * i) / 26), 1, 11 - (i >> 1), i % 6 < 3 ? a : b); };
  point(-1, VIOLET, "#a988f5"); point(1, TEAL, "#5fd0b2"); for (let i = 0; i < 16; i++) { const k = Math.max(1, i >> 1); r(18 - k, 4 + i, 2 * k, 1, i % 6 < 3 ? RED : "#ff7a6b"); } // its hat
  for (const [x, y] of [[2, 18], [31, 18], [17, 1]]) r(x, y, 3, 3, "#c98f1f");
  r(9, 20, 18, 3, GOLD); r(9, 20, 18, 1, "#ffe9a8"); r(9, 23, 18, 13, WHITE); r(11, 36, 14, 3, WHITE); r(14, 39, 8, 2, WHITE); r(23, 23, 4, 13, "#ddd3c8"); r(21, 36, 4, 3, "#ddd3c8");
  for (const [x, c, d] of [[8, VIOLET, "#6a3fd0"], [18, TEAL, "#1f8a70"]] as const) { r(x, 25, 10, 6, c); r(x, 30, 10, 1, d); r(x + 2, 24, 6, 1, GOLD); r(x + 3, 27, 5, 2, WHITE); r(x + 5, 27, 2, 2, INK); } // the mask
  r(17, 30, 2, 3, "#ddd3c8"); r(7, 24, 2, 3, GOLD); r(27, 24, 2, 3, GOLD); r(12, 32, 2, 3, PINK); r(22, 32, 2, 3, PINK); r(15, 35, 6, 1, RED); r(14, 34, 1, 1, RED); r(21, 34, 1, 1, RED);
  for (let i = 0; i < 7; i++) { const c = [RED, GOLD, VIOLET, TEAL][i % 4]; r(5 + i * 4, 41, 3, 5, c); r(6 + i * 4, 46, 1, 2, c); } r(6, 40, 24, 2, CREAM); // the ruff
} };
const balloon = (r: Paint, x: number, y: number, c: string) => { mark(r, [".XXX...XXX.", "XXXXX.XXXXX", "XXXXXXXXXXX", "XXXXXXXXXXX", "XXXXXXXXXXX", ".XXXXXXXXX.", "..XXXXXXX..", "...XXXXX...", "....XXX....", ".....X....."], x, y, c); r(x + 2, y + 2, 2, 2, mix(c, "#ffffff", 0.7)); r(x + 7, y + 3, 3, 3, mix(c, INK, 0.14)); };
const BALLOONS: Piece = { w: 36, h: 58, line: "#5b1f38", paint: (r) => {
  for (const [x, y] of [[7, 26], [18, 14], [28, 22], [13, 36], [23, 35]]) for (let i = y; i < 47; i++) r(Math.round(x + ((18 - x) * (i - y)) / (47 - y)), i, 1, 1, "#b9849a");
  balloon(r, 1, 15, PINK); balloon(r, 23, 11, "#ff6b8f"); balloon(r, 12, 2, RED); balloon(r, 7, 27, "#c8385a"); balloon(r, 18, 25, "#ffb3c9");
  r(9, 46, 18, 11, "#c8385a"); r(9, 46, 18, 3, PINK); r(17, 46, 3, 11, CREAM); r(23, 49, 4, 8, "#a02a48"); r(14, 44, 4, 3, CREAM); r(19, 44, 4, 3, CREAM);
} };
const CHOCOLATE: Piece = { w: 36, h: 58, line: "#4a2b52", on: [[11, 22], [24, 31], [14, 40]].flatMap(([x, y]): Shine[] => [[x, y, 1, 3, WHITE], [x - 1, y + 1, 3, 1, WHITE]]), paint: (r) => {
  [4, 6, 7, 8, 9, 10, 10, 11, 12, 12, 13, 13, 14, 14, 14, 15, 15, 15, 15, 15, 15, 15, 15, 15, 14, 14, 13, 13, 12, 11, 10, 8, 6].forEach((k, j) => { const y = 15 + j, c = j > 11 && j < 21 ? "#ffd35c" : "#a477e8", s = Math.round(k / 2); r(18 - k, y, 2 * k, 1, c); r(18 - k, y, s, 1, mix(c, "#ffffff", 0.32)); r(18 + s, y, k - s, 1, mix(c, INK, 0.16)); });
  for (let x = 3; x < 33; x += 6) { mark(r, [".X.", "XXX", ".X."], x, 29, RED); r(x + 1, 30, 1, 1, CREAM); } for (let x = 6; x < 30; x++) for (const y of [26, 35]) r(x, y + (x % 4 < 2 ? 0 : 1), 1, 1, CREAM);
  for (const [x, y] of [[13, 19], [21, 21], [9, 40], [19, 43], [25, 39]]) r(x, y, 2, 2, "#d9c2ff");
  for (let j = 0; j < 9; j++) for (let k = 10 - j, x = -k; x < k; x++) { const fold = (x + 20) % 4 < 2; if (j || fold) r(18 + x, 2 + j, 1, 1, fold ? "#e6d6ff" : "#b48df0"); } // the foil, tied on top
  r(14, 11, 8, 4, "#c8385a"); for (const x of [6, 22]) { r(x, 10, 8, 6, PINK); r(x + 1, 9, 6, 8, PINK); r(x + 2, 11, 4, 3, "#c8385a"); } r(16, 11, 4, 4, "#ffb3c9"); r(10, 16, 3, 6, PINK); r(23, 16, 3, 6, PINK);
  r(8, 48, 20, 5, "#c99d6c"); r(6, 52, 24, 4, "#c99d6c"); r(8, 48, 20, 1, "#e2bb8c"); for (let x = 7; x < 29; x += 4) r(x, 53, 2, 2, "#a07848");
  r(1, 47, 9, 9, "#4a2b52"); r(2, 48, 6, 7, "#ffdc5c"); r(2, 48, 6, 2, "#fff0a0"); r(6, 50, 1, 1, INK); r(8, 51, 2, 1, "#e8762c"); r(3, 55, 1, 1, "#e8762c"); r(6, 55, 1, 1, "#e8762c"); // a chick
} };
const BEACH: Piece = { w: 36, h: 58, paint: (r) => {
  r(3, 51, 30, 6, "#ecd29a"); r(1, 53, 34, 4, "#ecd29a"); r(3, 51, 30, 1, "#fbeabf"); for (const [x, y] of [[6, 54], [13, 55], [22, 53], [29, 55]]) r(x, y, 2, 1, "#c9a768");
  r(17, 5, 2, 48, WHITE); r(18, 5, 1, 48, "#b9b4c2"); r(17, 1, 2, 2, GOLD); for (let i = 0; i < 7; i++) r(2 + i * 5, 17, 3, 2, i % 2 ? WHITE : RED);
  for (let j = 0; j < 14; j++) for (let k = Math.round(17 * Math.sqrt(1 - ((13 - j) / 14) ** 2)), x = -k; x < k; x++) r(18 + x, 3 + j, 1, 1, Math.floor((x / k) * 3.5 + 3.5) % 2 ? WHITE : j > 9 || x > k * 0.6 ? "#d0393e" : RED);
  for (let i = 0; i < 16; i++) r(5 + i, 31 + i, 4, 2, i % 6 < 3 ? BLUE : WHITE); for (let i = 0; i < 9; i++) r(20 + i, 46 - (i >> 2), 1, 2, i % 6 < 3 ? BLUE : WHITE); for (let i = 0; i < 13; i++) r(9 + i, 53 - i, 1, 2, "#8c6a52"); r(24, 46, 2, 8, "#8c6a52"); r(8, 53, 18, 1, "#6e503c"); // the deck chair
  r(26, 47, 8, 8, INK); r(27, 47, 6, 8, WHITE); r(26, 48, 8, 6, WHITE); r(27, 48, 2, 6, RED); r(31, 48, 2, 6, BLUE); r(29, 47, 2, 2, GOLD);
} };
/** The cuts of a pumpkin: dark in it, and lit. */
const cut = (r: Paint, on: Shine[]) => on.forEach(([x, y, w, h]) => r(x, y, w, h, HOLLOW));
const GRIN: Shine[] = [...[0, 1, 2, 3, 4].flatMap((i): Shine[] => [10, 25].map((x) => [Math.floor(x - i / 2), 30 + i, 2 + i, 1, GOLD])), [17, 36, 2, 2, GOLD], [6, 39, 4, 2, GOLD], [26, 39, 4, 2, GOLD], [8, 41, 5, 3, GOLD], [16, 41, 5, 3, GOLD], [23, 41, 5, 3, GOLD], [11, 44, 9, 2, "#ff9a3c"], [23, 44, 2, 2, "#ff9a3c"]];
const JACK: Piece = { w: 36, h: 54, on: [...GRIN, [21, 9, 1, 2, "#d8f06a"], [25, 9, 1, 2, "#d8f06a"]], paint: (r) => {
  const cat = "#3a3450"; r(20, 5, 2, 3, cat); r(25, 5, 2, 3, cat); r(20, 7, 7, 6, cat); r(21, 12, 8, 11, cat); r(22, 12, 2, 10, "#4d4668"); r(29, 18, 3, 3, cat); r(31, 12, 2, 8, cat); r(30, 10, 2, 3, cat);
  pumpkin(r, 2, 24, 32, 27); r(12, 20, 4, 5, "#4f7a48"); r(11, 19, 3, 2, "#6b9a5c"); cut(r, GRIN); r(24, 44, 11, 9, INK); pumpkin(r, 25, 45, 10, 8);
} };
const SMILE: Shine[] = [[5, 10, 3, 2, GOLD], [12, 10, 3, 2, GOLD], [5, 14, 10, 2, GOLD], [7, 16, 6, 1, "#ff9a3c"]];
const LITTLE: Piece = { w: 20, h: 21, on: SMILE, paint: (r) => { pumpkin(r, 1, 5, 18, 14); cut(r, SMILE); } };
const GIFTS: Piece = { w: 24, h: 22, paint: (r) => { present(r, 2, 9, 11, 11, "#2f8f6b", GOLD); present(r, 13, 12, 9, 8, RED, "#fffdf8"); present(r, 6, 3, 8, 5, "#5b8def", "#fffdf8"); } };
const BASKET: Piece = { w: 24, h: 22, paint: (r) => { r(4, 2, 16, 1, "#a07848"); r(3, 3, 2, 8, "#a07848"); r(19, 3, 2, 8, "#a07848"); for (const [x, y, c] of [[5, 7, CYAN], [9, 5, PINK], [14, 7, GOLD], [11, 8, "#a477e8"]] as const) { r(x, y, 4, 6, c); r(x + 1, y - 1, 2, 1, c); r(x, y + 2, 4, 1, CREAM); } r(2, 11, 20, 9, "#c99d6c"); r(2, 11, 20, 2, "#e2bb8c"); for (let i = 0; i < 9; i++) r(3 + i * 2, 14 + (i % 2) * 3, 2, 2, "#a07848"); } };
const MELON: Piece = { w: 24, h: 20, paint: (r) => { r(2, 6, 20, 11, "#2f7a4a"); r(4, 4, 16, 14, "#2f7a4a"); for (let i = 0; i < 4; i++) r(5 + i * 5, 4, 1, 14, "#1f5a35"); r(9, 9, 13, 8, WHITE); r(10, 8, 11, 8, RED); r(10, 8, 11, 1, "#ff7a6b"); r(9, 16, 13, 2, GREEN); for (const [x, y] of [[12, 10], [15, 12], [18, 10]]) r(x, y, 1, 2, INK); } };
const STREAMERS: Piece = { w: 20, h: 32, line: "#25332e", paint: (r) => { bush(r); pot(r, GOLD); for (const [x, y, c] of [[4, 5, RED], [10, 2, GOLD], [14, 7, VIOLET], [8, 9, CYAN]] as const) for (let i = 0; i < 11; i++) r(x + [0, 1, 1, 0][i % 4], y + i, 2, 1, i % 4 < 2 ? c : mix(c, "#ffffff", 0.4)); } };

const CHRISTMAS: Decor = { corner: TREE, plant: flower(["X...X", ".XXX.", ".XXX.", "X...X"], [RED], GOLD, "#e9b44c", [[7, 1], [2, 5], [12, 5], [7, 10], [1, 12], [14, 12]]), box: GIFTS, string: [BULB, [RED, GOLD, GREEN, CYAN]], out: ["snow"], pool: "#1f170d" };
const SUMMER: Decor = { corner: BEACH, plant: flower(["..X..", ".XXX.", "XXXXX", ".XXX.", "..X.."], ["#ffcf3c"], "#6e3f20", "#5fa8c4", [[7, 1], [2, 6], [12, 6]]), box: MELON, string: [BULB, [CREAM]], out: ["sea"], pool: "#1b170f" };
export const DECOR: Record<Look, Decor> = {
  christmas: CHRISTMAS, newyear: { ...CHRISTMAS, out: ["snow", "fireworks"] }, epiphany: { ...CHRISTMAS, string: [SOCK, [RED, GOLD, GREEN, "#a477e8"]] },
  carnival: { corner: JESTER, plant: STREAMERS, string: [FLAG, [RED, GOLD, VIOLET, TEAL]], out: ["confetti"], pool: "#1b170f" },
  valentine: { corner: BALLOONS, plant: flower([".XX.", "XXXX", "XXXX", ".XX."], [RED, "#c8385a"], "#7a1a30", PINK), string: [HEART, [RED, PINK]], out: ["hearts"], pool: "#20131a" },
  mimosa: { plant: flower(["XX", "XX"], ["#ffd93c", "#fff08a"], "#e9b400", "#8d97a8", [...SPOTS, [5, 3], [10, 6], [16, 6], [3, 13], [12, 13], [8, 16], [17, 13], [4, 8]]), string: [BULB, ["#ffd93c"]], out: [] },
  easter: { corner: CHOCOLATE, plant: flower(EGG, [PINK, GOLD, CYAN, LILAC], CREAM), box: BASKET, string: [EGG, [PINK, GOLD, CYAN, LILAC]], out: ["petals"], pool: "#1a161a" },
  republic: { string: [BULB, ["#3fc47c", "#fffdf8", RED]], out: ["trails"] },
  summer: SUMMER, stars: { ...SUMMER, out: ["sea", "shooting"] }, ferragosto: { ...SUMMER, out: ["sea", "fireworks"] },
  halloween: { corner: JACK, plant: LITTLE, box: LITTLE, string: [EGG, ["#ff8a2c", "#b07cff"]], out: ["bats"], pool: "#221707" },
};

/** A light that is on: its colour, a white heart, a soft edge. */
export function bulb(r: Paint, [x, y, w, h, c]: Shine, rests: boolean) {
  if (rests) return r(x, y, w, h, mix(c, INK, 0.38));
  if (w < 5) { r(x - 1, y, w + 2, h, c + "66"); r(x, y - 1, w, h + 2, c + "66"); }
  r(x, y, w, h, c); if (w === h) r(x + ((w - 1) >> 1), y + ((w - 1) >> 1), 1, 1, "#ffffff");
}

/** What is outside a window. `f` goes on twice a second. */
const VIEW: Record<Outside, (r: Paint, w: Pane, light: Light, f: number, quiet?: boolean) => void> = {
  snow(r, w, light, f, quiet) {
    if (light === "day") r(w.x, w.y, w.w, 8, "#b4c5d6"); // white doesn't show on a light sky
    for (let i = 0; i < 6; i++) r(w.x + i * 6 - 1, w.y + w.h - 4 - Math.round(noise(i, w.i) * 7), 5, 2, { day: "#ffffff", dusk: "#e6dcf2", night: "#b9c6ea" }[light]); // on the roofs of paintWindow
    if (!quiet) fall(r, w, f, 15, ["#ffffff", "#f2f7ff"]); r(w.x, w.y + w.h - 2, w.w, 2, light === "day" ? "#ffffff" : "#e3e6fa"); r(w.x + 3, w.y + w.h - 3, 9, 1, "#ffffff"); r(w.x + 22, w.y + w.h - 3, 7, 1, "#ffffff");
  },
  confetti: (r, w, _, f) => fall(r, w, f, 16, [RED, GOLD, VIOLET, TEAL, CYAN]),
  petals(r, w, _, f) {
    fall(r, w, f, 7, ["#ff9fc0", "#ffd3e2"]); const x = w.i % 2 ? w.x + w.w - 13 : w.x; r(x, w.y + 1, 13, 1, "#6e503c"); r(x + 5, w.y + 2, 6, 1, "#6e503c");
    [[0, 0], [3, 2], [6, 0], [9, 3], [11, 0]].forEach(([a, b], i) => { r(x + a, w.y + b, 3, 2, i % 2 ? "#ffd3e2" : "#ff9fc0"); r(x + a + 1, w.y + b, 1, 1, WHITE); });
  },
  hearts(r, w, _, f) { for (let i = 0; i < 3; i++) mark(r, HEART, w.x + 3 + i * 11 + (((f >> 2) + i) % 2), w.y + w.h - ((f + i * 9 + w.i * 5) % 26), i % 2 ? PINK : RED); },
  sea(r, w, light, f) {
    const y = w.y + 11, [sky, low, sea, wave, sun] = { day: ["#8fd3f0", "#c4ecf5", BLUE, "#7cc6e4", "#ffe07a"], dusk: ["#5a3f7c", "#e58a6c", "#5a4a86", "#e58a6c", GOLD], night: ["#0e1330", "#1d2756", "#1a2a5c", "#3a4f8c", "#f4f0d8"] }[light];
    r(w.x, w.y, w.w, 7, sky); r(w.x, w.y + 7, w.w, 4, low);
    if (light === "night") for (let i = 0; i < 6; i++) r(w.x + 2 + Math.floor(noise(i, w.i + 3) * 30), w.y + 1 + Math.floor(noise(i, w.i + 5) * 8), 1, 1, "#dfe6ff");
    if ((light === "night") === (w.i === 1)) { const x = w.x + 21, z = w.y + (light === "dusk" ? 7 : 2); r(x, z, 6, 6, sun); r(x - 1, z + 1, 8, 4, sun); } // the moon is in one window only, as without a season
    r(w.x, y, w.w, 7, sea); for (let i = 0; i < 7; i++) r(w.x + ((Math.floor(noise(i, w.i + 8) * 34) + (f >> 1)) % 34), y + 1 + (i % 3) * 2, 3, 1, wave);
    if (w.i % 2 === 0) { const b = w.x + 6 + ((f >> 3) % 4); r(b, y + 1, 7, 1, light === "day" ? "#c25642" : "#2b2547"); r(b + 3, y - 6, 1, 7, "#6e503c"); for (let i = 0; i < 5; i++) r(b + 4, y - 5 + i, 1 + (i >> 1), 1, WHITE); for (let i = 0; i < 4; i++) r(b + 2 - (i >> 1), y - 4 + i, 1 + (i >> 1), 1, WHITE); }
  },
  bats(r, w, light, f) {
    const [sky, low, bat] = { day: ["#f0b27a", "#f7cf9c", "#2b2838"], dusk: ["#3a2458", "#8a3f6c", "#120e1a"], night: ["#1a0f33", "#33184f", "#8a6fc0"] }[light]; r(w.x, w.y, w.w, 7, sky); r(w.x, w.y + 7, w.w, 3, low);
    if (w.i === 1) { r(w.x + 20, w.y + 1, 9, 9, "#ff9a3c"); r(w.x + 19, w.y + 3, 11, 5, "#ff9a3c"); r(w.x + 22, w.y + 3, 2, 2, "#e8762c"); r(w.x + 26, w.y + 6, 2, 1, "#e8762c"); }
    for (let i = 0; i < 2; i++) { const up = (f + i) % 2, x = w.x + ((f + i * 19 + w.i * 11) % 44) - 6, y = w.y + 2 + i * 4 + up; r(x + 3, y, 2, 2, bat); r(x + 1, y - up, 2, 1, bat); r(x + 5, y - up, 2, 1, bat); r(x, y + 1 - 2 * up, 1, 1, bat); r(x + 7, y + 1 - 2 * up, 1, 1, bat); }
  },
  trails(r, w, light, f) { const end = Math.min(w.w, (f * 2 + w.i * 34) % 90); ["#3fc47c", "#ffffff", RED].forEach((c, i) => { r(w.x, w.y + 6 + i * 2, end, 2, c); r(w.x + end, w.y + 6 + i * 2, 3, 1, light === "day" ? "#46414f" : "#e6dcf2"); }); },
  shooting(r, w, light, f) { const s = (f + w.i * 5) % 12; if (light !== "day" && s < 4) ["#ffffff", "#dfe6ffcc", "#dfe6ff99", "#dfe6ff66", "#dfe6ff33"].forEach((c, i) => r(w.x + 28 - s * 5 + i * 2, w.y + 1 + s * 2 - i, 2, 1, c)); },
  fireworks(r, w, light, f) {
    if (light !== "day") for (let i = 0; i < 2; i++) {
      const s = (f + i * 4 + w.i * 3) % 8, x = w.x + 8 + i * 17 + (w.i % 3), y = w.y + 7 + i * 2, [c, hot] = [[GOLD, "#fff6cf"], [PINK, "#ffffff"], [CYAN, "#ffffff"]][(i + w.i) % 3], far = Math.min(7, s + 2);
      if (!s) r(x, y + 4, 1, 4, hot); // it goes up, then opens
      else if (s < 7) for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]]) for (let k = Math.max(1, far - 3); k <= far; k++) r(Math.round(x + a * k), Math.round(y + b * k), k === far ? 2 : 1, k === far ? 2 : 1, k === far ? c : hot);
    }
  },
};
const fall = (r: Paint, w: Pane, f: number, n: number, colors: string[]) => { for (let i = 0; i < n; i++) r(w.x + Math.floor(noise(i, w.i + 20) * w.w) + ((f + i) % 4 < 2 ? 0 : 1), w.y + (Math.floor(noise(i, w.i + 30) * 40 + f * (i % 3 ? 1 : 2)) % (w.h + 1)), i % 4 ? 1 : 2, 1, colors[i % colors.length]); };
export function outside(r: Paint, w: Pane, light: Light, look: Look, f: number) {
  const inside: Paint = (x, y, a, b, c) => { const x0 = Math.max(w.x, x), y0 = Math.max(w.y, y), x1 = Math.min(w.x + w.w, x + a), y1 = Math.min(w.y + w.h, y + b); if (x1 > x0 && y1 > y0) r(x0, y0, x1 - x0, y1 - y0, c); };
  for (const k of DECOR[look].out) VIEW[k](inside, w, light, f, look === "newyear" && light !== "day");
}
