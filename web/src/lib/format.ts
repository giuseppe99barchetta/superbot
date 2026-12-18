// Dates, durations and numbers, as the old app.js wrote them.
export const HARNESS_NAMES: Record<string, string> = { claude: "Claude Code", codex: "Codex", pi: "Pi" };
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function when(ts: number) {
  const d = new Date(ts);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = new Date(d); day.setHours(0, 0, 0, 0);
  const diff = (+today - +day) / 86400000;
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

const durations = "DurationFormat" in Intl ? new (Intl as any).DurationFormat("en", { style: "narrow", secondsDisplay: "always" }) : null;
export function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const parts = { hours: Math.floor(s / 3600), minutes: Math.floor(s / 60) % 60, seconds: s % 60 };
  return durations ? durations.format(parts) : `${Math.floor(s / 60)}m`;
}
export const tokens = (n: number) => new Intl.NumberFormat("en", { notation: "compact" }).format(n);
/** API-equivalent cost: "$0.42". */
export const money = (usd: number) => new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(usd);
/** Sum of costs; null when none is known (a harness that reports no cost). */
export const sumCost = (xs: (number | null | undefined)[]) => xs.reduce<number | null>((s, c) => (c == null ? s : (s ?? 0) + c), null);
/** What a budget field accepts: 0.01 to 10 000, two decimals at most. null: not valid. */
export const parseBudget = (v: string) => { const n = Number(v.trim().replace(",", ".")); return /^\d+([.,]\d{1,2})?$/.test(v.trim()) && n >= 0.01 && n <= 10000 ? n : null; };
