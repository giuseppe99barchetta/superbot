// The model router's policy is TOML text; the UI edits that text and the server is the only judge of it.
import { ago } from "./format.ts";
import type { QuotaWindow, RouterProposal, Task } from "./types.ts";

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

const cap1 = (s: string) => s && s[0].toUpperCase() + s.slice(1);
const CAPS: Record<string, string> = {
  budget: "the Bot's daily budget", "task soft": "the chain's soft budget", "max steps": "no more steps up in this chain", "max level": "the Bot's highest level",
  "escalation off": "escalation is off", "auto_escalate off": "escalation is off for this Bot", "cap below min": "a limit under the Bot's lowest level",
};
/** A limit as the server stores it ("claude 5h 0.83", "unknown codex week", "budget"), in words. */
export function capText(cap: string): string {
  if (CAPS[cap]) return CAPS[cap];
  const unknown = /^unknown (\S+) (.+)$/.exec(cap);
  if (unknown) return unknown[2] === "usage" ? `${cap1(unknown[1])}: usage can't be read` : `${cap1(unknown[1])} ${unknown[2]}: no recent reading`;
  const used = /^(?:(claude|codex) )?(5h|week) ([\d.]+)$/.exec(cap); // v1 stores Claude's week without its name
  if (used) return `${cap1(used[1] ?? "claude")} ${used[2]} at ${Math.round(Number(used[3]) * 100)}%`;
  return cap.startsWith("group ") ? `${cap}'s daily limit` : cap;
}

/** What a tuning proposal changes, without its TOML key: "Docs tasks: mid → low". */
export function proposalText(p: Pick<RouterProposal, "target" | "from" | "to">): string {
  const usd = p.target.endsWith("_usd"), v = (x: string | null) => (x === null ? "unset" : usd ? `$${x}` : x);
  const bot = /^bot_policy\.(.+)\.start$/.exec(p.target)?.[1], group = /^caps\.groups\.(.+)\.day_usd$/.exec(p.target)?.[1];
  const what = p.target.startsWith("kind.") ? `${cap1(p.target.slice(5))} tasks`
    : bot ? `${bot}, tasks without a kind` : group ? `Group ${group}, daily limit`
    : p.target === "task_budget.soft_limit_usd" ? "Budget per chain, soft" : p.target === "task_budget.hard_limit_usd" ? "Budget per chain, hard" : p.target;
  return `${what}: ${v(p.from)} → ${v(p.to)}`;
}
