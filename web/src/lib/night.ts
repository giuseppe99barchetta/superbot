// Night work (night.rs): the types of /api/night, and its words.
import { dayTime, hhmm } from "./format.ts";

export type NightState = "off" | "observing" | "waiting" | "working" | "testing";
export type JobState = "waiting" | "running" | "testing" | "completed" | "to_check" | "failed" | "stopped";
export interface NightNow { state: NightState; why: { code: string; text: string } | null; until: number | null; jobId: number | null; taskId: number | null }
export interface NightJob { id: number; projectId: string; botId: string; text: string; test: string; state: JobState; reason: string | null; taskId: number | null; branch: string | null; createdAt: number; updatedAt: number }
export interface NightProject { id: string; name: string; allowed: boolean; /** Its folder is a git repository with a commit. */ ok: boolean }
export interface NightLine { night: string; at: number; event: "blocked" | "would" | "started" | "stopped" | "completed" | "to_check" | "failed"; code: string; detail: string | null; jobId: number | null; taskId: number | null; harness: string | null; week: number | null }
export interface NightView {
  now: NightNow;
  quota: Record<string, { fiveHour: number | null; week: number | null; seenAt: number | null }>;
  jobs: NightJob[];
  projects: NightProject[];
  log: NightLine[];
}

export const LIMIT = "All Bots run as one Linux user, so a Bot could get around these checks. Writing code at night safely needs a separate instance. Also turn off extra usage in your AI accounts: SuperBot can't see it.";

const DAY = 24 * 3600_000;
/** What night work does now, in one sentence. */
export function nightLine({ state, why, until, jobId }: NightNow, now = Date.now()): string {
  if (state === "off") return "Off";
  if (state === "working") return `Working on #${jobId}`;
  if (state === "testing") return `Testing #${jobId}`;
  const s = state === "observing" ? "Observing" : "Waiting";
  if (!why) return state === "observing" ? `${s}: a job could start now` : s;
  return `${s}: ${why.text[0].toLowerCase()}${why.text.slice(1)}${until && until > now ? `, until ${until - now < DAY ? hhmm(until) : dayTime(until)}` : ""}`;
}

export const JOB_STATES: Record<JobState, string> = { waiting: "Waiting", running: "Working", testing: "Testing", completed: "Completed, not reviewed", to_check: "To check", failed: "Failed", stopped: "Stopped" };

/** The first line says what happened; the tests' output may follow. */
export function firstLine(text: string | null): [string, string] {
  const t = text ?? "", i = t.indexOf("\n");
  return i < 0 ? [t, ""] : [t.slice(0, i), t.slice(i + 1).trim()];
}

/** The log by night, the newest first: [day, its lines]. */
export function nights(log: NightLine[]): [string, NightLine[]][] {
  const by = new Map<string, NightLine[]>();
  for (const l of log) by.set(l.night, [...(by.get(l.night) ?? []), l]);
  return [...by].sort(([a], [b]) => b.localeCompare(a));
}
/** "20261224" → "24 Dec". */
export const nightDay = (n: string) => new Date(+n.slice(0, 4), +n.slice(4, 6) - 1, +n.slice(6)).toLocaleDateString([], { day: "numeric", month: "short" });

const LOG: Record<Exclude<NightLine["event"], "blocked">, string> = { would: "would have started", started: "started", stopped: "stopped", completed: "completed", to_check: "to check", failed: "failed" };
export function logLine(l: NightLine): string {
  const [what] = firstLine(l.detail);
  if (l.event === "blocked") return what;
  return `#${l.jobId} ${LOG[l.event]}${what ? `: ${what}` : ""}`;
}

/** Minutes since midnight ↔ the value of a time field. */
export const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
export const fromTime = (v: string) => { const m = /^(\d\d):(\d\d)/.exec(v); return m ? +m[1] * 60 + +m[2] : null; };
