// WCAG contrast check for the colour tokens in src/tokens.css, light and dark.
// Run: npm run contrast   (exit 1 if a pair fails its minimum)
// Reads the oklch() values straight from the file, so a token change is checked on the next run.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("./src/tokens.css", import.meta.url)), "utf8");
// First declaration wins: the forced-colors and contrast blocks later in the file override with system colours.
const raw = {};
for (const m of css.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) raw[m[1]] ??= m[2].trim();

// oklch -> relative luminance (WCAG 2.x), sRGB clipped to gamut.
function luminance(L, C, H) {
  const a = C * Math.cos((H * Math.PI) / 180), b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((v) => Math.min(1, Math.max(0, v)));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

// Resolve a token to oklch numbers for one mode ("light" | "dark"). Alpha and color-mix() give null: they are skipped.
function resolve(name, mode, depth = 0) {
  const v = raw[name];
  if (!v || depth > 5) return null;
  const ld = v.match(/^light-dark\((oklch\([^)]*\)),\s*(oklch\([^)]*\))\)$/);
  if (ld) return parse(ld[mode === "light" ? 1 : 2]);
  const ref = v.match(/^var\(--([a-z0-9-]+)\)$/);
  if (ref) return resolve(ref[1], mode, depth + 1);
  return parse(v);
}
function parse(v) {
  const m = v.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/);
  return m ? { L: +m[1], C: +m[2], H: +m[3] } : null;
}
const lum = (c) => luminance(c.L, c.C, c.H);

// Pairs: [foreground, background, minimum ratio, what it is]
const PAIRS = [
  ["fg", "bg", 4.5, "body text"], ["fg", "bg-side", 4.5, "text on sidebar"], ["fg", "bg-raised", 4.5, "text on cards"],
  ["fg", "bg-sunken", 4.5, "text on wells"], ["fg", "bg-bubble", 4.5, "your message"],
  ["fg-dim", "bg", 4.5, "secondary text"], ["fg-dim", "bg-side", 4.5, "secondary on sidebar"], ["fg-dim", "bg-raised", 4.5, "secondary on cards"],
  ["fg-dim", "bg-sunken", 4.5, "secondary on wells"], ["fg-dim", "bg-bubble", 4.5, "secondary on bubble"],
  ["fg-faint", "bg", 3, "icons, large meta"], ["fg-faint", "bg-raised", 3, "icons on cards"],
  ["on-signal", "signal", 4.5, "primary button text"],
  ["attn-ink", "bg", 4.5, "'needs you' text"], ["attn-ink", "bg-raised", 4.5, "'needs you' on cards"],
  ["fail-ink", "bg", 4.5, "'failed' text"], ["fail-ink", "bg-raised", 4.5, "'failed' on cards"],
  ["on-attn", "attn", 4.5, "badge text on amber"], ["on-fail", "fail", 4.5, "badge text on red"],
  ["line-strong", "bg", 3, "control edge"], ["line-strong", "bg-raised", 3, "control edge on cards"],
  ["signal", "bg", 3, "focus ring"], ["attn", "bg", 3, "amber status dot"], ["fail", "bg", 3, "red status dot"],
  ["bg", "fg", 4.5, "unread badge"],
  ...[1, 2, 3, 4, 5].flatMap((n) => ["bg", "bg-raised"].map((on) => [`th-${n}`, on, 3, "thread line and knot"])),
];

let failed = 0;
for (const mode of ["light", "dark"]) {
  console.log(`\n${mode.toUpperCase()}  (pair | ratio | minimum | result)`);
  for (const [fg, bg, min, what] of PAIRS) {
    const f = resolve(fg, mode), b = resolve(bg, mode);
    if (!f || !b) { failed++; console.log(`  ${fg} on ${bg}: cannot read a solid colour`); continue; }
    const [hi, lo] = [lum(f), lum(b)].sort((x, y) => y - x);
    const ratio = (hi + 0.05) / (lo + 0.05);
    const ok = ratio >= min;
    if (!ok) failed++;
    console.log(`  ${fg} on ${bg}`.padEnd(30) + `${ratio.toFixed(2)}:1`.padEnd(10) + `${min}:1`.padEnd(8) + `${ok ? "pass" : "FAIL"}  (${what})`);
  }
}
console.log(failed ? `\n${failed} pair(s) below minimum.` : "\nAll pairs pass.");
process.exitCode = failed ? 1 : 0;
