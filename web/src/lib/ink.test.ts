import { test } from "node:test";
import assert from "node:assert/strict";
import { inkOn } from "./ink.ts";

test("the initial on a Bot's colour reads at 4.5:1 or more, whatever the colour", () => {
  const lum = (c: string) => [1, 3, 5].map((i) => { const v = parseInt(c.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
  const two = (n: number) => n.toString(16).padStart(2, "0");
  for (let r = 0; r < 256; r += 15) for (let g = 0; g < 256; g += 15) for (let b = 0; b < 256; b += 15) {
    const c = `#${two(r)}${two(g)}${two(b)}`, [a, z] = [lum(c), lum(inkOn(c) === "#000" ? "#000000" : "#ffffff")].sort((x, y) => y - x);
    assert.ok((a + 0.05) / (z + 0.05) >= 4.5, c);
  }
});
