// Dates, durations and numbers, as the old app.js wrote them.
export const HARNESS_NAMES: Record<string, string> = { claude: "Claude Code", codex: "Codex", pi: "Pi" };
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Today, Yesterday, Tomorrow, or the date. */
export function dayOf(ts: number) {
  const d = new Date(ts);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = new Date(d); day.setHours(0, 0, 0, 0);
  const diff = Math.round((+today - +day) / 86400000); // a day of a clock change has 23 or 25 hours
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff === -1) return "Tomorrow";
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}
export const when = (ts: number) => `${dayOf(ts)} ${new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
export const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export const hhmm = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
/** "Sat 26 Dec, 09:47". */
export const dayTime = (ts: number) => new Date(ts).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const durations = "DurationFormat" in Intl ? new (Intl as any).DurationFormat("en", { style: "narrow", secondsDisplay: "always" }) : null;
export function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const parts = { hours: Math.floor(s / 3600), minutes: Math.floor(s / 60) % 60, seconds: s % 60 };
  return durations ? durations.format(parts) : `${Math.floor(s / 60)}m`;
}
/** The same without seconds, unless there is nothing else: "1h 32m", "40s". */
export const shortly = (ms: number) => duration(ms).replace(/ \d+s$/, "");
export const tokens = (n: number) => new Intl.NumberFormat("en", { notation: "compact" }).format(n);
/** API-equivalent cost: "$0.42". */
const usdFormat = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
export const money = (usd: number) => usdFormat.format(usd);
/** A cost for people: what the API would charge, not money spent (a subscription is flat). Runs from before the cost was
 *  verified counted a session's earlier runs again: they show apart, as the most they could be. "" when there is none. */
export function costText(verified?: number | null, unverified?: number | null) {
  const old = unverified != null && unverified > 0 ? `up to ${money(unverified)} unverified` : "";
  return verified != null ? `≈ ${money(verified)}${old ? ` + ${old}` : ""}` : old;
}
/** Sum of costs; null when none is known (a harness that reports no cost). */
export const sumCost = (xs: (number | null | undefined)[]) => xs.reduce<number | null>((s, c) => (c == null ? s : (s ?? 0) + c), null);
/** What a budget field accepts: 0.01 to 10 000, two decimals at most. null: not valid. */
export const parseBudget = (v: string) => { const n = Number(v.trim().replace(",", ".")); return /^\d+([.,]\d{1,2})?$/.test(v.trim()) && n >= 0.01 && n <= 10000 ? n : null; };
/** "1 min ago", "2 days ago", "just now". */
export function ago(ts: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ts) / 1000)), r = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (s < 45) return "just now";
  return s < 3600 ? r.format(-Math.round(s / 60), "minute") : s < 86400 ? r.format(-Math.round(s / 3600), "hour") : r.format(-Math.round(s / 86400), "day");
}
/** Bytes as GB with one decimal: "70.0 GB". */
export const gb = (b: number) => `${(b / 1e9).toFixed(1)} GB`;

/** A saved model as shown: an alias is always the latest version of its family; anything else is that exact name. */
export const modelName = (m: string) => (["opus", "sonnet", "haiku", "fable"].includes(m) ? `${m[0].toUpperCase()}${m.slice(1)} (latest)` : m);

/** Why a queued task waits: for room on the machine, or for the meeting about it (ADR 0036). */
export const WAITS_WHY = {
  meeting: "Waiting for its meeting",
  memory: "Waiting for free memory",
  cpu: "Waiting for the CPU to be less busy",
  turn: "Waiting for its turn: another SuperBot here has fewer tasks running",
} as const;
