export const SHAPES: Record<string, [Head, Eyes]> = {
  waddle: ["round", "big"], drop: ["wide", "pill"], cloud: ["dome", "happy"], bean: ["tv", "dots"], onigiri: ["wide", "big"], peanut: ["tv", "pill"],
  pebble: ["round", "bar"], square: ["box", "pill"], jelly: ["dome", "dots"], gem: ["tv", "bar"], gear: ["box", "bar"], heart: ["round", "happy"],
};
// Shapes from before the robots.
const OLD: Record<string, string> = { round: "waddle", star: "gear", flower: "gear", scallop: "gear", splat: "gear", blob: "pebble", egg: "drop", wide: "bean", triangle: "onigiri", pentagon: "gem", hexagon: "gem" };
export type Head = "round" | "box" | "wide" | "tv" | "dome";
export type Eyes = "dots" | "pill" | "bar" | "happy" | "big";
export const shapeOf = (s: string) => SHAPES[s] ?? SHAPES[OLD[s]] ?? SHAPES.waddle;
