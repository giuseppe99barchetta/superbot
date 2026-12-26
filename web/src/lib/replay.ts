// Looking back in the Office (ADR 0034): the office at a past time, as plain functions of (what the server keeps, time). No timer, no LLM.
// It goes through the same code as the live one (`at`, `staff`): a past Bot is a Bot whose data stop at that time. What isn't kept
// (limits, a harness that was missing) isn't shown, and a run whose words aren't known is only "at work".
import { at, events, jobs, type Event, type Job } from "./bridge.ts";
import { links, staff, whose, type Crew, type Data, type Doing, type Moved, type View } from "./office.ts";
import type { Bot, Day, DayCard, Task } from "./types.ts";

const HOUR = 3_600_000, DAYS = 6; // /api/day gives 7 days at most in one go
export interface Period { id: string; name: string; from: number; to: number }
/** What can be looked at: since you left (`away`), today, the last night (22 to 8: night work's default hours are in it), and the days before. */
export function periods(now: number, away: number | null): Period[] {
  const day = (back: number, h = 0) => { const d = new Date(now); d.setDate(d.getDate() - back); return d.setHours(h, 0, 0, 0); };
  const name = (t: number) => new Date(t).toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" });
  return [
    ...(away === null ? [] : [{ id: "away", name: "While you were away", from: Math.max(away, now - DAYS * 24 * HOUR), to: now }]),
    { id: "today", name: "Today", from: day(0), to: now }, { id: "night", name: "Last night", from: day(1, 22), to: Math.min(now, day(0, 8)) },
    ...Array.from({ length: DAYS }, (_, i) => ({ id: `d${i + 1}`, name: i ? name(day(i + 1)) : "Yesterday", from: day(i + 1), to: day(i) })),
  ];
}

export interface Past { of: Period; tasks: Task[]; jobs: Job[]; cards: DayCard[]; words: Map<number, [does: string, at: number][]>; log: Event[]; beats: number[] }
/** `tasks`: those made before its end and open or over after its start. */
export function past(of: Period, tasks: Task[], day: Day): Past {
  const words: Past["words"] = new Map(), all = jobs(tasks.map((t) => ({ ...t, text: null })), day.runs.map((r, i) => ({ ...r, run: r.run ?? -1 - i }))); // a task with no title is a number here: its text is the prompt; an old chat run has no number, and is still "at work"
  for (const [run, does, t] of day.activity ?? []) { const l = words.get(run); if (l) l.push([does, t]); else words.set(run, [[does, t]]); }
  const gone = (e: Event) => e.kind === "fail" && all.some((j) => j.dismissed && j.bot === e.bot && j.end === e.t); // the work shows, its failure was dismissed
  const log = events(all.map((j) => ({ ...j, error: null })), day.cards, of.from).filter((e) => e.t <= of.to && !gone(e)); // the reason of a failure is in the card
  const changes = [...words.values()].flat().map(([, t]) => t).filter((t) => t > of.from && t <= of.to);
  return { of, tasks, jobs: all, cards: day.cards, words, log, beats: beats(log, changes) };
}

export const PACE = 500, MOST = 180; // ms on a beat; so a full day is a minute and a half
/** Where the replay stops: what happened gives the pace, not the clock, so empty hours take no time. What is close together shares a beat, but
 *  a question and a failure end theirs: at that moment they are what the office shows. With more than MOST, "close" gets wider. */
export function beats(log: Pick<Event, "t" | "kind">[], changes: number[]): number[] {
  const all = [...log.map((e) => ({ t: e.t, ends: e.kind === "ask" || e.kind === "fail" })), ...changes.map((t) => ({ t, ends: false }))].sort((a, b) => a.t - b.t);
  for (let near = 60_000; ; near *= 1.25) {
    const out: number[] = [];
    let first = 0, open = false;
    for (const x of all) {
      if (x.t === out.at(-1)) { open &&= !x.ends; continue; }
      if (open && x.t - first <= near) out[out.length - 1] = x.t; else { out.push(x.t); first = x.t; }
      open = !x.ends;
    }
    if (out.length <= MOST || near > 24 * HOUR) return out; // more only if you were asked, or it failed, that often
  }
}

/** The last beat before `t`; the start of the period without one. */
export const before = (p: Past, t: number) => p.beats.filter((b) => b < t).at(-1) ?? p.of.from;

/** The tasks as they were at `t`. */
const asOf = (tasks: Task[], t: number): Task[] => tasks.filter((k) => k.createdAt <= t).map((k) => {
  const over = k.finishedAt !== null && k.finishedAt <= t;
  return { ...k, status: over ? k.status : k.startedAt !== null && k.startedAt <= t ? "running" : "queued", finishedAt: over ? k.finishedAt : null, waitsFor: undefined, waitsWhy: null }; // why it waits is only known of now: `after` says the rest
});

/** The office at `t`. `bots`: every Bot, `shown`: those with a place in it. `walk`: it goes on from the beat before, so people walk and work is handed over. `was`: who had which job there. `full`: the full staff, as it is now. */
export function office(p: Past, bots: Bot[], shown: Bot[], t: number, walk: boolean, was?: Crew, full = 0, atWork = false): View {
  const now = at({ bots, jobs: p.jobs, cards: p.cards }, t, p.of.from, undefined, true), prev = before(p, t), tasks = asOf(p.tasks, t), doing: Record<number, Doing> = {};
  for (const j of now.running) if (j.run !== null) {
    const w = p.words.get(j.run)?.filter(([, at]) => at <= t).at(-1), known = w && w[0] !== "end";
    doing[j.run] = { does: known ? w[0] : "working", since: known ? w[1] : j.start!, seen: 0 };
  }
  const then = (b: Bot): Bot => ({ ...b, attention: now.bots[b.id].ask ? "wait" : undefined, working: false, active: now.bots[b.id].jobs.length, run: undefined, pending: [], failed: undefined });
  const d: Data = { bots: bots.map(then), tasks, now, doing, harnesses: bots.map((b) => b.harness), paused: {}, t, staff: full, atWork, doneFor: Math.max(60_000, t - prev) };
  const show = d.bots.filter((b) => shown.some((x) => x.id === b.id)), night = tasks.find((k) => k.night != null && k.status === "running");
  const moves: Moved[] = !walk ? [] : tasks.filter((k) => (k.finishedAt ?? k.startedAt ?? 0) > prev).map((k) => ({ id: k.id, status: k.status }));
  const on = shown.map((b) => show.find((x) => x.id === b.id)!), team = staff(on, d, was), who = whose(team);
  return { d, bots: on, ...team, wires: links(now, tasks, show, who), night: night ? { bot: who(night.bot, night.id), title: night.title || `Task #${night.id}` } : null, past: { name: p.of.name, walk, moves } };
}
