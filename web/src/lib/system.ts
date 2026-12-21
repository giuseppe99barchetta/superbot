// The System page's words: what the server's numbers (/api/load) say, in sentences. The server decides; nothing here works out the rule again.
import { gb } from "./format.ts";
import type { LoadPerson, LoadTip, LoadView, Uses } from "./types.ts";

export type Measure = "mem" | "cpu";
const DAY = 86_400_000;
export const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
export const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
export const pct = (v: number) => (v > 0 && v < 0.005 ? "<1%" : `${Math.round(v * 100)}%`);
export const amount = (m: Measure, v: number | null) => (v == null ? "–" : m === "mem" ? gb(v) : pct(v));
/** "− 1.4 GB", and "−0.3 GB" for what is missing. */
export const minus = (b: number) => `− ${gb(b)}`;

/** What is left for new tasks, shared out only when one fits. */
export const left = ({ weight }: LoadView["limits"], n: number) =>
  `${n < 0 ? minus(-n) : gb(n)}, ${n < weight ? `a task needs about ${gb(weight)}` : `about ${gb(weight)} each`}`;

export const nameOf = (p: Pick<LoadPerson, "id" | "me" | "name">) => (p.me ? "You" : (p.name ?? `SuperBot on port ${p.id}`));
export const nameIn = (v: LoadView, id: string) => nameOf(v.people.find((p) => p.id === id) ?? { id, me: false, name: null });

/** Is there room? The answer, what to know about it, and whether the cap decides. */
export function answer(v: LoadView): { title: string; sub: string; cap?: boolean } {
  const none = "No room for more tasks right now", kept = "New tasks wait; nothing running is stopped.";
  const { places, why, turn } = v.room;
  if (why === "cap") return { title: `Your cap of ${count(v.caps.all, "task")} is reached`, sub: "", cap: true };
  if (why === "first") return { title: "Room for 1 task", sub: "Your first task can always start." };
  if (why === "memory") return { title: none, sub: `Memory is short. ${kept}` };
  if (why === "cpu") return { title: none, sub: `The CPU is busy. ${kept}` };
  if (why === "turn") {
    const who = nameIn(v, turn ?? "");
    return { title: `The next place goes to ${who}`, sub: `${who} is waiting and has fewer tasks running.` };
  }
  const waits = Object.values(v.waits).reduce((a, b) => a + b, 0);
  return { title: `Room for ${count(places, "more task")}`, sub: `${v.people.find((p) => p.me)?.tasks ?? 0} running, ${waits || "none"} waiting for room.` };
}

export interface Meter { name: string; part: number; text: string; level: "ok" | "high" | "full"; word: string }
export function meters(v: LoadView): Meter[] {
  const out: Meter[] = [], { limits: l } = v;
  if (v.mem) {
    const free = v.mem.available, level = free < l.low ? "full" : free < l.margin ? "high" : "ok";
    out.push({ name: "Memory", part: 1 - free / v.mem.total, text: `${gb(free)} free of ${gb(v.mem.total)}`, level, word: { ok: "", high: "Low", full: "Very low" }[level] });
  }
  if (v.cpu != null) {
    const slow = v.pressure.cpu, busy = slow != null && slow >= l.cpuBusy;
    out.push({ name: "CPU", part: v.cpu, text: slow == null ? "" : `Tasks slowed ${Math.round(slow)}% of the last minute`, level: busy ? "high" : "ok", word: busy ? "Busy" : "" });
  }
  if (v.disk) {
    const low = v.warnings.includes("disk_low");
    out.push({ name: "Disk", part: 1 - v.disk.free / v.disk.total, text: `${gb(v.disk.free)} free of ${gb(v.disk.total)}`, level: low ? "full" : "ok", word: low ? "Low" : "" });
  }
  return out;
}

/** A suggestion: the advice, then the fact with its number and limit. */
export function tip(t: LoadTip, v: LoadView): [string, string] {
  switch (t.rule) {
    case "ram": return [`Consider ${t.from} to ${t.to} GB of memory`, `Memory ran very low on ${t.days} of the last 7 days.`];
    case "memory": return ["Don't run builds and heavy browsing together", `Free memory fell below ${gb(v.limits.margin)} in ${t.times} five-minute periods; lowest ${gb(t.low)} at ${hm(t.lowAt)}.`];
    case "cpu": return [`Check what was building around ${hm(t.at)}`, `The CPU was overloaded for an hour (average ${t.percent}%, limit ${v.limits.cpuBusy}%).`];
    case "waits": return ["Move heavy routines to a quieter hour", `Tasks waited for room for ${t.minutes} minutes in total (limit ${v.limits.waitMinutes}).`];
    case "leftover": return [`Close ${t.bot}'s screen`, `It has held ${gb(t.mem)} for ${t.minutes} minutes with no work running.`];
    case "heavy": return [`Start with ${t.bot}`, `It used ${t.percent}% of the memory all Bots used.`];
  }
}

/** The history doesn't go back a whole day yet: since when. */
export const partial = (v: LoadView) => (v.since != null && v.since > v.at - DAY + 600_000 ? hm(v.since) : null);

/** Highest average first, then by name; without a history, by what is used now. */
export const byUse = <T extends Uses & { name: string | null }>(m: Measure) => (a: T, b: T) =>
  (b[m].avg ?? b[m].now ?? 0) - (a[m].avg ?? a[m].now ?? 0) || (a.name ?? "").localeCompare(b.name ?? "");

/** Points for polylines on a 100 x 40 drawing, `hours` wide and `max` high; a new one after every gap. */
export function lines(pts: [number, number][], at: number, hours: number, step: number, max: number): string[] {
  const from = at - hours * 3_600_000, out: string[][] = [];
  let last = -Infinity;
  for (const [t, n] of pts) {
    const x = Math.min(100, Math.max(0, ((t + step / 2 - from) / (at - from)) * 100)), y = 39 - Math.min(1, n / max) * 38;
    if (t - last > step * 1.5) out.push([]);
    out[out.length - 1].push(`${x.toFixed(2)},${y.toFixed(2)}`);
    last = t;
  }
  // One point alone would draw nothing.
  return out.map((l) => (l.length > 1 ? l : [l[0], `${(+l[0].split(",")[0] + 0.6).toFixed(2)},${l[0].split(",")[1]}`]).join(" "));
}
