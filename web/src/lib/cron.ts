// A routine's schedule and last run in plain words.
import type { Routine } from "./types.ts";
import { duration, when } from "./format.ts";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const clock = (h: number, m: number) => new Date(2026, 0, 1, h, m).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const and = (xs: string[]) => new Intl.ListFormat("en").format(xs);
/** "1,3" or "1-5" as numbers, in order; null for anything else. */
function numbers(field: string): number[] | null {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const [, a, b = a] = /^(\d+)(?:-(\d+))?$/.exec(part) ?? [];
    if (a === undefined) return null;
    for (let n = +a; n <= +b; n++) out.add(n);
  }
  return [...out].sort((x, y) => x - y);
}
/** "Every day", "Weekdays", "Every Monday and Friday", "On day 1 of the month"; null when it takes more words than it saves. */
function days(dom: string, mon: string, dow: string): string | null {
  if (mon !== "*") return null;
  if (dow === "*") return dom === "*" ? "Every day" : /^\d+$/.test(dom) ? `On day ${+dom} of the month` : null;
  const list = dom === "*" ? numbers(dow) : null;
  if (!list) return null;
  const set = [...new Set(list.map((d) => d % 7))].sort((x, y) => x - y), key = set.join();
  if (set.length === 7) return "Every day";
  return key === "1,2,3,4,5" ? "Weekdays" : key === "0,6" ? "Weekends" : `Every ${and(set.map((d) => DAYS[d]))}`;
}

/** The common schedules in words, in the server's time; null for the others: the cron itself says it better. */
export function cronWords(cron: string): string | null {
  const [min, hour, dom, mon, dow, more] = cron.trim().split(/\s+/);
  if (!dow || more) return null;
  const day = days(dom, mon, dow);
  if (!day) return null;
  const on = (every: string) => (day === "Every day" ? every : `${day}, ${every.toLowerCase()}`);
  // A step that doesn't divide the hour or the day starts over: it isn't "every n".
  const step = (field: string, of: number) => { const n = field === "*" ? 1 : Number(/^\*\/(\d+)$/.exec(field)?.[1]); return n >= 1 && of % n === 0 ? n : null; };
  const m = /^\d+$/.test(min) ? +min : null, everyMin = step(min, 60), everyHour = step(hour, 24), hours = numbers(hour);
  if (everyMin && hour === "*") return on(everyMin === 1 ? "Every minute" : everyMin === 60 ? "Every hour" : `Every ${everyMin} minutes`);
  if (m === null) return null;
  if (everyHour && everyHour < 24) return on(`${everyHour === 1 ? "Every hour" : `Every ${everyHour} hours`}${m ? ` at :${String(m).padStart(2, "0")}` : ""}`);
  return hours && hours.length <= 4 ? `${day} at ${and(hours.map((h) => clock(h, m)))}` : null;
}

/** When a routine runs, in words: its only time, on the clock here, or its schedule on the server's. null: only the cron says it. */
export function scheduleWords(r: Routine): string | null {
  if (r.once_at == null) {
    const words = cronWords(r.cron);
    return words && words + (otherZone(r) ? " (server time)" : "");
  }
  const d = new Date(r.once_at), year = d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" } as const;
  return `Once, ${d.toLocaleDateString([], { day: "numeric", month: "short", ...year })} at ${clock(d.getHours(), d.getMinutes())}`;
}

/** The only time of a routine as the server's clock shows it, for a datetime-local field: day and hour are in its cron, the year isn't. */
export function serverAt(r: Routine): string {
  const [m, h, day, month] = r.cron.split(" ").map(Number), near = new Date(r.once_at!).getFullYear();
  const off = (y: number) => Math.abs(+new Date(y, month - 1, day, h, m) - r.once_at!);
  const year = [near - 1, near, near + 1].reduce((a, b) => (off(b) < off(a) ? b : a));
  const two = (n: number) => String(n).padStart(2, "0");
  return `${year}-${two(month)}-${two(day)}T${two(h)}:${two(m)}`;
}

/** The routine editor's own choice for a cron it could have written; null: only the cron says it. */
export function simpleCron(cron: string): { frequency: "daily" | "weekdays" | "weekly" | "hourly"; time: string; weekday?: string } | null {
  const [, min, hour, dow] = /^(\d{1,2}) (\d{1,2}|\*) \* \* (\*|1-5|[0-7])$/.exec(cron.trim().replace(/\s+/g, " ")) ?? [];
  if (!min || +min > 59 || (hour === "*" ? dow !== "*" : +hour > 23)) return null;
  const time = `${hour === "*" ? "00" : hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
  if (hour === "*") return { frequency: "hourly", time };
  return dow === "*" ? { frequency: "daily", time } : dow === "1-5" ? { frequency: "weekdays", time } : { frequency: "weekly", time, weekday: String(+dow % 7) };
}

/** The next run is at another hour here than the schedule says: the server is in another time zone. */
export function otherZone(r: Routine): boolean {
  const [m, h] = r.cron.trim().split(/\s+/);
  const d = r.next_run_at == null ? null : new Date(r.next_run_at);
  return !!d && /^\d+$/.test(m) && !!numbers(h) && !(d.getMinutes() === +m && numbers(h)!.includes(d.getHours()));
}

/** How the last run went, in a word; "" when nothing recorded tells. */
const ENDED: Record<string, string> = { queued: "waiting", running: "running now", done: "done", failed: "failed", stopped: "stopped", interrupted: "interrupted", silent: "nothing to say" };
/** What a routine's condition waits for, after its schedule. */
export const CONDITIONS = { always: "Every run", idle: "When idle", clear: "No pending questions", check: "When a command's output changes" };
/** The last run. Without one on record: when the schedule last came, which starts nothing if the routine has a condition. */
export function lastRun(r: Routine): { text: string; failed: boolean } | null {
  if (r.last_run?.status === "skipped") return { text: `skipped ${when(r.last_run.at)}`, failed: true };
  if (r.last_run) {
    const how = ENDED[r.last_run.status];
    return { text: `last ${when(r.last_run.at)}${how ? `: ${how}` : ""}`, failed: r.last_run.status === "failed" };
  }
  return r.last_run_at && (r.condition ?? "always") === "always" ? { text: `last ${when(r.last_run_at)}`, failed: false } : null;
}
export const nextRun = (r: Routine) => (r.once_at != null && (r.enabled || r.once_at < Date.now()) ? null : !r.enabled ? "paused" : r.next_run_at ? `next ${when(r.next_run_at)}` : r.next_run_at === null ? "no run in the next year" : null);

/** What follows "Retry 2 of 10" while the harness waits to try again: " in 8s". */
export const retryIn = (at: number | null | undefined, now: number) => (at && at > now ? ` in ${duration(Math.ceil((at - now) / 1000) * 1000)}` : "");
