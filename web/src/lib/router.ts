// The model router's policy is TOML text; the UI edits that text and the server is the only judge of it.
import type { Task } from "./types.ts";

/** The `enabled` line at the top of the policy (before the first table), flipped; added when it's missing. */
export function setEnabled(text: string, on: boolean): string {
  const lines = text.split("\n");
  const end = lines.findIndex((l) => /^\s*\[/.test(l));
  const top = end < 0 ? lines.length : end;
  for (let i = 0; i < top; i++) if (/^\s*enabled\s*=/.test(lines[i])) { lines[i] = `enabled = ${on}`; return lines.join("\n"); }
  return `enabled = ${on}\n${text}`;
}

/** "sonnet · security", "opus · escalated", "manual"; null when the router didn't decide (older tasks, router off). */
export function routeBadge(t: Pick<Task, "route" | "kind">): string | null {
  const r = t.route;
  if (!r) return null;
  if (r.source === "manual") return "manual";
  const up = r.step > 0 || r.source === "escalate" || r.source === "ask" || r.source === "rounds";
  return `${r.model} · ${up ? "escalated" : t.kind ?? r.level ?? r.source}`;
}
