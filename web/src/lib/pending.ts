// The pending list (ADR 0026), as plain functions of (items, time). Put off is not a state: when its day comes, it is to do again.
import type { PendingItem } from "./types.ts";

/** What a dragged thing to do carries: its id, and nothing another app could read as text. */
export const TODO = "application/x-superbot-todo";

export function groups(items: PendingItem[], now: number) {
  const off = (p: PendingItem) => p.until !== null && p.until > now;
  const open = items.filter((p) => p.state === "open"), old = (a: PendingItem, b: PendingItem) => a.createdAt - b.createdAt || a.id - b.id;
  return {
    todo: open.filter((p) => !off(p)).sort(old),
    off: open.filter(off).sort((a, b) => a.until! - b.until! || old(a, b)),
    doing: items.filter((p) => p.state === "doing").sort((a, b) => a.updatedAt - b.updatedAt || a.id - b.id),
    closed: items.filter((p) => p.state === "done" || p.state === "dropped").sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id),
  };
}

/** YYYY-MM-DD, `add` days after `now`. */
export function dayAfter(now: number, add: number) {
  const d = new Date(now);
  d.setHours(12, 0, 0, 0); // no clock change is near noon
  d.setDate(d.getDate() + add);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** The next Monday, never today. */
export const nextMonday = (now: number) => dayAfter(now, (8 - new Date(now).getDay()) % 7 || 7);
/** "Mon 28 Dec". */
export const dayName = (day: string) => new Date(`${day}T12:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
