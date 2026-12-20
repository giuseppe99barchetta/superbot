// The model router's policy is TOML text; the UI edits that text and the server is the only judge of it.
import { ago } from "./format.ts";
import type { QuotaWindow, Task } from "./types.ts";

/** A yes/no line at the top of the policy (before the first table), set; added when it's missing. */
function setTop(text: string, key: string, on: boolean): string {
  const lines = text.split("\n");
  const end = lines.findIndex((l) => /^\s*\[/.test(l));
  const top = end < 0 ? lines.length : end;
  const is = new RegExp(`^\\s*${key}\\s*=`);
  for (let i = 0; i < top; i++) if (is.test(lines[i])) { lines[i] = `${key} = ${on}`; return lines.join("\n"); }
  return `${key} = ${on}\n${text}`;
}
export const setEnabled = (text: string, on: boolean) => setTop(text, "enabled", on);
export const setShadow = (text: string, on: boolean) => setTop(text, "shadow_mode", on);

const WINDOW = { five_hour: "5h", seven_day: "week" } as const;

/** "Claude 5h 51% · 3 minutes ago", or what no reading means: the router never takes it as zero. */
export function quotaText(harness: string, win: keyof typeof WINDOW, q: QuotaWindow | null, now = Date.now()): string {
  const name = `${harness[0].toUpperCase()}${harness.slice(1)} ${WINDOW[win]}`;
  if (!q) return `${name}: no data, counted as unknown`;
  return `${name} ${Math.round(q.used * 100)}%${q.rejected ? " (limit reached)" : ""} · ${ago(q.seenAt, now)}${q.stale ? ", too old: counted as unknown" : ""}`;
}

/** "sonnet · security", "opus · escalated", "manual"; null when the router didn't decide (older tasks, router off). */
export function routeBadge(t: Pick<Task, "route" | "kind">): string | null {
  const r = t.route;
  if (!r) return null;
  if (r.source === "manual") return "manual";
  if (r.source === "shadow") return "shadow"; // only logged: the Bot's own model ran
  if (r.source === "fallback_switch") return `${r.model} · switched`;
  const up = r.step > 0 || r.source === "escalate" || r.source === "ask" || r.source === "rounds";
  return `${r.model} · ${up ? "escalated" : t.kind ?? r.level ?? r.source}`;
}
