/** Black or white on a colour `#rrggbb`, whichever reads better: one of the two is always 4.5:1 or more (WCAG). */
export function inkOn(c: string): "#000" | "#fff" {
  const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(c.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
  return l / 0.05 >= 1.05 / l ? "#000" : "#fff";
}
