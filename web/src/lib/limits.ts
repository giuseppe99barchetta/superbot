import type { LimitWindow } from "./types.ts";

const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Claude writes its own text: "6:50pm", "Dec 19, 10pm", "Dec 18, 6:50pm (Europe/Rome)". Local time; the zone is dropped
 *  (shortcut: assumes the browser is in Claude's zone, upgrade when the server sends resets_at for Claude). null if unreadable. */
export function parseReset(text: string, now = Date.now()): number | null {
  const m = text.replace(/\s*\([^)]*\)\s*$/, "").trim().toLowerCase().match(/^(?:([a-z]{3})[a-z]*\.? (\d{1,2}),? )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[3]); const min = Number(m[4] ?? 0);
  if (m[5]) { if (h < 1 || h > 12) return null; h = (h % 12) + (m[5] === "pm" ? 12 : 0); } else if (h > 23) return null;
  if (min > 59) return null;
  const n = new Date(now), mon = m[1] ? MON.indexOf(m[1]) : n.getMonth();
  if (mon < 0) return null;
  const d = new Date(n.getFullYear(), mon, m[2] ? Number(m[2]) : n.getDate(), h, min);
  if (!m[2] && +d <= now) d.setDate(d.getDate() + 1); // a bare time is the next one
  else if (m[2] && +d < now - 86_400_000) d.setFullYear(d.getFullYear() + 1);
  return +d;
}

export const resetAt = (w: LimitWindow, now = Date.now()) => w.resets_at ?? (w.resets ? parseReset(w.resets, now) : null);

/** "in 3h 20m" under 24 h, else "Fri 01:16". Same words for Claude and Codex. null if the time is unknown. */
export function relReset(at: number | null, now = Date.now()): string | null {
  if (at == null) return null;
  const min = Math.ceil((at - now) / 60_000);
  if (min <= 0) return "now";
  if (min < 1440) return min < 60 ? `in ${min}m` : `in ${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ""}`;
  return new Date(at).toLocaleString("en", { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
}

export const level = (p: number) => (p >= 90 ? "full" : p >= 75 ? "high" : "ok");
export const STALE_MS = 3_600_000;
