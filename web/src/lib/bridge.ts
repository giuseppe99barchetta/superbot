// The Bridge (map, decisions, day), as plain functions of (data, time): live and looking back go through the same code.
// Nothing is guessed: jobs are tasks and chat runs, a cost shows only once its job is over, no LLM is called.
import type { Bot, Day, DayCard, Task } from "./types.ts";
import type { BotState, Card } from "./store.svelte.ts";
import { WAITS_WHY, duration, money } from "./format.ts";

export interface Job {
  key: string; task: number | null; // null: a run of the Bot's chat
  run: number | null; // what a note or a Stop is for: the task, or the message the chat's run answers
  bot: string; from: string | null; title: string;
  queued: number; start: number | null; end: number | null; st: "queued" | "run" | "done" | "fail" | "stop";
  cost: number | null; after: number | null; thread: number | null; error: string | null; phase: string | null; review: boolean;
  dismissed?: boolean; // it failed, and that was taken out of the Office
}

const ST = { queued: "queued", running: "run", done: "done", failed: "fail", interrupted: "fail", cancelled: "stop" } as const;
export function jobs(tasks: Task[], runs: Day["runs"]): Job[] {
  return [
    ...tasks.map((t): Job => ({
      key: `t${t.id}`, task: t.id, run: t.id, bot: t.bot, from: t.asker === t.bot ? null : t.asker, title: t.title || t.text?.split("\n")[0] || `Task #${t.id}`,
      queued: t.createdAt, start: t.startedAt, end: t.finishedAt, st: ST[t.status], cost: t.costUsd ?? null, after: t.after, thread: t.thread ?? null, error: t.error, phase: t.phase, review: t.kind === "review", dismissed: t.dismissed,
    })),
    ...runs.map((r): Job => ({
      key: `c${r.bot}-${r.from}`, task: null, run: r.run ?? null, bot: r.bot, from: null, title: (r.run ?? 0) < 0 ? "In a meeting" : "In its chat",
      queued: r.from, start: r.from, end: r.to, st: r.to === null ? "run" : r.failed ? "fail" : "done", cost: r.costUsd, after: null, thread: r.thread, error: null, phase: null, review: false, dismissed: r.dismissed,
    })),
  ].sort((a, b) => (a.start ?? a.queued) - (b.start ?? b.queued));
}

/** What ended a card, or null while it waits. */
export const over = (c: DayCard) => c.answeredAt ?? c.expiredAt ?? c.closedAt ?? null;
/** The day's cards, with the open ones as the live list has them: it is newer, and only those can be answered. */
export function merge(day: DayCard[], open: Card[], now: number): DayCard[] {
  const live = new Set(open.map((c) => c.id)), known = new Map(day.map((c) => [c.id, c]));
  return [
    ...day.filter((c) => !live.has(c.id)).map((c) => (over(c) === null ? { ...c, closedAt: now } : c)),
    ...open.map((c): DayCard => ({ id: c.id, bot: c.botId, kind: c.approval ? "approval" : c.handoff ? "handoff" : "question", title: c.title, at: known.get(c.id)?.at ?? now, answer: null, thread: c.thread ?? null })),
  ];
}

/** The Bridge shows one project ("": all; "none": what is in no active one, so archived ones too). The parts always make the total. */
export const inProject = (show: string, project: string | null, active: { id: string }[]) =>
  !show || (show === "none" ? !active.some((p) => p.id === project) : project === show);

export interface Now {
  /** null: live. */
  t: number | null;
  running: Job[]; queued: Job[]; /** Over since `since`, the last one first. */ ended: Job[]; /** And the failures left out of it: dismissed in the Office. */ gone: Job[]; open: DayCard[]; spent: number;
  bots: Record<string, { st: BotState; jobs: Job[]; queued: Job[]; ask?: DayCard; last?: Job; out: number }>;
}
/** The Bridge at time `t`; null is live, where a Bot's state is the one the whole app shows (`state`; without it, what these jobs and
 *  cards say: with one project on show). `since`: from when what is over counts. `office`: without the failures dismissed there, which live are no Bot's state anywhere. */
export function at(data: { bots: Bot[]; jobs: Job[]; cards: DayCard[] }, t: number | null, since: number, state?: (b: Bot) => BotState, office = false): Now {
  const T = t ?? Infinity, past = (x: number | null) => x !== null && x <= T;
  const running = data.jobs.filter((j) => (t === null ? j.st === "run" : past(j.start) && !past(j.end)));
  const queued = data.jobs.filter((j) => (t === null ? j.st === "queued" : j.queued <= t && !past(j.start) && !past(j.end)));
  const open = data.cards.filter((c) => c.at <= T && !past(over(c)));
  const out = (j: Job) => office && j.st === "fail" && !!j.dismissed, closed = data.jobs.filter((j) => past(j.end) && j.end! >= since).sort((a, b) => b.end! - a.end!), ended = closed.filter((j) => !out(j)), gone = closed.filter(out);
  const bots: Now["bots"] = {};
  for (const b of data.bots) {
    const mine = running.filter((j) => j.bot === b.id).sort((x, y) => Number(x.task === null) - Number(y.task === null)); // a task says more than "in its chat"
    const ask = open.find((c) => c.bot === b.id), last = ended.find((j) => j.bot === b.id);
    const st = t === null && state ? state(b) : ask ? "wait" : mine.length ? "work" : last?.st === "fail" && !(t === null && last.dismissed) ? "err" : "";
    bots[b.id] = { st, jobs: mine, queued: queued.filter((j) => j.bot === b.id), ask, last, out: running.filter((j) => j.from === b.id).length };
  }
  return { t, running, queued, ended, gone, open, spent: ended.reduce((n, j) => n + (j.cost ?? 0), 0), bots };
}

/** The job a card comes from, when there is just one it can be: a task says more than the chat. It was running when the card
 *  was made, by the server's own time (`day`): a card outlives a stopped task, and must not pass to the next one. */
export function askedBy(id: number, jobs: Job[], day: DayCard[] = []): Job | undefined {
  const c = day.find((x) => x.id === id);
  if (!c) return undefined;
  const all = jobs.filter((j) => j.bot === c.bot && j.thread === (c.thread ?? null) && j.start !== null && j.start <= c.at && (j.end === null || j.end >= c.at)), tasks = all.filter((j) => j.task !== null), l = tasks.length ? tasks : all;
  return l.length === 1 ? l[0] : undefined;
}

/** Why a job hasn't started at `clock`. `why`: the server's word for it, only known of now. */
export function waitNote(j: Job, all: Job[], clock: number, why?: Task["waitsWhy"]): string {
  const before = j.after === null ? undefined : all.find((x) => x.task === j.after);
  if (before && (before.end === null || before.end > clock)) return `after ${before.title}`;
  return why ? WAITS_WHY[why] : "waits for a free slot";
}

/** Where the day starts: midnight, or an hour ago right after it; then up to the hour of the first thing that happened. */
export function dayStart(now: number, jobs: Job[], cards: DayCard[]): number {
  const from = Math.min(new Date(now).setHours(0, 0, 0, 0), now - 3_600_000);
  const first = Math.min(now - 3_600_000, ...jobs.filter((j) => j.start !== null && (j.end ?? now) > from).map((j) => j.start!), ...cards.filter((c) => (over(c) ?? now) > from).map((c) => c.at));
  return Math.max(from, new Date(first).setMinutes(0, 0, 0));
}

// ---------- Events: the log, and where "next" and "previous" stop ----------
export interface Event { t: number; bot: string; kind: "start" | "review" | "done" | "fail" | "stop" | "ask" | "answer"; text: string; task: number | null; thread: number | null }
export function events(jobs: Job[], cards: DayCard[], since: number): Event[] {
  const e: Event[] = [], took = (j: Job) => duration(j.end! - j.start!).replace(/ \d+s$/, "") + (j.cost ? `, ${money(j.cost)}` : "");
  for (const j of jobs) {
    const of = { bot: j.bot, task: j.task, thread: j.thread }, chat = j.task === null;
    if (j.start !== null && !chat) e.push({ ...of, t: j.start, kind: j.review ? "review" : "start", text: `started “${j.title}”` });
    if (j.end === null) continue;
    if (j.st === "stop") e.push({ ...of, t: j.end, kind: "stop", text: `was stopped: “${j.title}”` });
    else if (j.st === "fail") e.push({ ...of, t: j.end, kind: "fail", text: chat ? "failed in its chat" : `failed “${j.title}”${j.error ? `: ${j.error.split("\n")[0].slice(0, 160)}` : ""}` });
    else e.push({ ...of, t: j.end, kind: "done", text: chat ? `answered in its chat, ${took(j)}` : `finished “${j.title}”, ${took(j)}` });
  }
  for (const c of cards) {
    const of = { bot: c.bot, task: null, thread: c.thread }, end = over(c);
    e.push({ ...of, t: c.at, kind: "ask", text: `asked you: ${c.title}` });
    if (end !== null) e.push({ ...of, t: end, kind: c.answeredAt ? "answer" : "stop", text: outcome(c) });
  }
  return e.filter((x) => x.t >= since).sort((a, b) => a.t - b.t);
}
export const outcome = (c: DayCard) => (c.answeredAt ? `got your answer: ${c.answer ?? "yes"}` : c.expiredAt ? `got no answer: ${c.title}` : `closed its question: ${c.title}`);

/** Jobs of one Bot that overlap go in rows of their own: each job with its row, from the top. */
export function pack(list: Job[], now: number): { job: Job; row: number }[] {
  const ends: number[] = [];
  return list.filter((j) => j.start !== null).map((job) => {
    let row = ends.findIndex((e) => e <= job.start!);
    if (row < 0) row = ends.length;
    ends[row] = job.end ?? now;
    return { job, row };
  });
}

// ---------- The map, in percent of its stage: nothing is measured ----------
export type XY = [number, number];
export const HUB: XY = [50, 49], YOU: XY = [50, 87], MAX_SEATS = 9;
/** Seats on a horseshoe that opens towards you. A tall stage has more down the sides, a wide one more on top. */
export function seats(n: number, wide: boolean): XY[] {
  const most = n < 4 ? n : Math.min(wide ? 5 : 3, Math.max(2, Math.round(n * (wide ? 0.55 : 1 / 3)))), top = (n - most) % 2 ? most - 1 : most, side = (n - top) / 2;
  const x0 = wide ? 10 : 12, y0 = wide ? 41 : 31, tx = wide ? 21 : 27, out: XY[] = [];
  const col = (i: number): XY => [x0 - 2 * Math.sin((Math.PI * (i + 1)) / (side + 1)), side > 1 ? y0 + (i * (77 - y0)) / (side - 1) : 50];
  for (let i = side - 1; i >= 0; i--) out.push(col(i));
  for (let i = 0; i < top; i++) { const x = top === 1 ? 50 : tx + (i * (100 - 2 * tx)) / (top - 1); out.push([x, (wide ? 11 : 9) + (Math.abs(x - 50) / 25) * 3]); }
  for (let i = 0; i < side; i++) { const [x, y] = col(i); out.push([100 - x, y]); }
  return out;
}

const YIELD: BotState[] = ["", "err", "work", "wait"];
/** Who sits where, in the order of the Bot list. Over MAX_SEATS the idle ones give up their seat first, from the end; the last seat says how many. */
export function placed(bots: Bot[], now: Now, wide: boolean): { pos: Record<string, XY>; rest: Bot[]; restAt: XY | null; deck: XY[] } {
  const others = bots.filter((b) => !b.primary);
  let rest: Bot[] = [];
  if (others.length > MAX_SEATS) {
    const byRank = [...others].reverse().sort((a, b) => YIELD.indexOf(now.bots[a.id].st) - YIELD.indexOf(now.bots[b.id].st));
    rest = byRank.slice(0, others.length - MAX_SEATS + 1);
  }
  const shown = others.filter((b) => !rest.includes(b)), deck = seats(shown.length + (rest.length ? 1 : 0), wide), pos: Record<string, XY> = { you: YOU };
  for (const b of bots) if (b.primary) pos[b.id] = HUB;
  shown.forEach((b, i) => (pos[b.id] = deck[i]));
  return { pos, rest, restAt: rest.length ? deck.at(-1)! : null, deck };
}

export interface Wire { key: string; kind: "run" | "next" | "you"; from: string; to: string; thread: number | null; jobs: Job[]; a: XY; b: XY; c: XY; chip: XY | null }
/** A point of the curve a, b with its bend c. */
export const bez = (w: Pick<Wire, "a" | "b" | "c">, t: number): XY => [0, 1].map((k) => (1 - t) ** 2 * w.a[k] + 2 * (1 - t) * t * w.c[k] + t * t * w.b[k]) as XY;
function bend(a: XY, b: XY, you: boolean): XY {
  if (you && a !== HUB && Math.abs(a[0] - 50) < 6) return [86, 55]; // from right above: around the lead, not through it
  if (you) return [a[0] * 0.55 + 22.5, Math.max(a[1], 74)];
  if (a === HUB || b === HUB) { const s = a === HUB ? b : a; return [(a[0] + b[0]) / 2 + Math.sign(s[0] - 50) * Math.abs(b[1] - a[1]) * 0.2, (a[1] + b[1]) / 2 + 3]; } // bows outwards
  return [(a[0] + b[0]) * 0.22 + HUB[0] * 0.56, (a[1] + b[1]) * 0.22 + HUB[1] * 0.56];
}
/** One wire per pair of Bots and kind, whatever the number of jobs on it. `all`: every job, to know who a queued one follows. */
export function wires(now: Now, pos: Record<string, XY>, all: Job[], wide: boolean): Wire[] {
  const list = new Map<string, Wire>(), byTask = new Map(all.map((j) => [j.task, j]));
  const add = (kind: Wire["kind"], from: string | null | undefined, to: string, thread: number | null, job?: Job) => {
    if (!from || from === to || !pos[from] || !pos[to]) return;
    const key = `${kind}-${from}-${to}`, w = list.get(key);
    if (w) { if (job) w.jobs.push(job); return; }
    list.set(key, { key, kind, from, to, thread, jobs: job ? [job] : [], a: pos[from], b: pos[to], c: bend(pos[from], pos[to], kind === "you"), chip: null });
  };
  for (const j of now.running) add("run", j.from, j.bot, j.thread, j);
  for (const j of now.queued) add("next", j.after === null ? null : byTask.get(j.after)?.bot, j.bot, j.thread, j);
  for (const c of now.open) add("you", c.bot, "you", c.thread);
  // Chips go where they cover neither a Bot, nor "You", nor another chip; with no room there is none: the Bot's panel has the job.
  // Half sizes in percent of the smallest stage that shows chips (520 px wide): larger ones have more room.
  const [nw, up, down, cw, ch] = wide ? [9.5, 9, 18, 6.5, 4] : [11, 7, 14, 7.5, 3];
  const taken: XY[] = [], free = ([x, y]: XY) => x > cw && x < 100 - cw && y > ch + 9 &&
    !Object.entries(pos).some(([id, p]) => Math.abs(x - p[0]) < cw + (id === "you" ? 7 : nw) && (id === "you" ? Math.abs(y - p[1]) < ch + 11 : y > p[1] - up - ch && y < p[1] + down + ch)) &&
    !taken.some((p) => Math.abs(x - p[0]) < 2 * cw && Math.abs(y - p[1]) < 2 * ch);
  for (const w of list.values()) if (w.kind !== "you") {
    const t = [0.5, 0.56, 0.44, 0.62, 0.38, 0.68, 0.32, 0.74, 0.26].find((t) => free(bez(w, t)));
    if (t) taken.push((w.chip = bez(w, t)));
  }
  return [...list.values()];
}

// ---------- The pile ----------
/** Soonest to expire first (the live list's order); what was set aside goes last, in the order it was. */
export const pile = <T extends { id: number }>(cards: T[], later: number[]): T[] => [...cards].sort((a, b) => later.indexOf(a.id) - later.indexOf(b.id));

export type Intent = "go" | "later" | "deny" | null;
/** What letting go does, for a card `w` wide dragged by `dx`. */
export function intent(dx: number, w: number, kind: DayCard["kind"]): Intent {
  const r = dx / w;
  if (r > 0.38) return kind === "question" ? null : "go";
  if (r < -0.6 && kind === "approval") return "deny";
  return r < -0.22 ? "later" : null;
}
