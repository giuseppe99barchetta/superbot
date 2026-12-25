// What each Bot does in the Office (ADR 0030), as plain functions of (data, time): no DOM, no timer, no LLM. Nothing is guessed: no data, no state.
// Who works, and what came before, is the Bridge's own answer (bridge.ts); here it only gets a place and a pose.
import type { Job, Now } from "./bridge.ts";
import type { Bot, Day, Task, TaskStatus } from "./types.ts";
import type { Place, RoomId, Seat } from "./officemap.ts";
import { hhmm, shortly } from "./format.ts";

/** [on the bubble, in the card] */
export const STATES = {
  idle: ["", "Idle"], planning: ["Planning", "Planning"], thinking: ["Thinking", "Thinking"], reading: ["Reading", "Reading"], coding: ["Coding", "Coding"], writing: ["Writing", "Writing"], configuring: ["Configuring", "Configuring"], automating: ["Automating", "Automating"], designing: ["Designing", "Designing"], testing: ["Testing", "Testing"],
  reviewing: ["Reviewing", "Reviewing"], delegating: ["Delegating", "Handing over work"], waiting_agent: ["Waiting", "Waiting for a Bot"], waiting_user: ["Needs you", "Needs you"],
  speaking: ["Speaking", "Speaking in a meeting"], meeting: ["", "In a meeting"],
  limited: ["Limit", "Out of usage"], error: ["Failed", "Last job failed"], completed: ["Done", "Just finished"], offline: ["Offline", "Offline"], working: ["At work", "At work"], terminal: ["Terminal", "At the terminal"], tool: ["Using a tool", "Using a tool"],
} as const;
export type State = keyof typeof STATES;
/** At rest: no lamp, no bubble but "Offline". Who sits in a meeting has no bubble either, so it shows who speaks. */
export const resting = (st: State) => st === "idle" || st === "offline";

/** What a run does, as the server last told. `was`: the word before, if it came and went too fast to be read. */
export interface Doing { does: string; since: number; seen: number; was?: { does: string; since: number; until: number } }
/** The meeting at work (ADR 0035): who is in it and who speaks, never what they say. `speaking` is null while the minutes are written. */
export interface Talk { id: number; bots: { id: string; name: string }[]; speaking: string | null; turn: number; turns: number; since: number }
export interface Data { bots: Bot[]; tasks: Task[]; now: Now; doing: Record<number, Doing>; harnesses: string[]; paused: Record<string, number>; t: number; talk?: Talk | null; /** How long "Just finished" stays, if not DONE_FOR: looking back, a minute may be no beat. */ doneFor?: number }
export interface View { d: Data; /** On show, the primary first. */ bots: Bot[]; st: Record<string, Status>; wires: Link[]; night: { bot: string | null; title: string } | null; /** Looking back (replay.ts). */ past?: { name: string; walk: boolean; moves: Moved[] } }
export interface Status { st: State; since: number | null; /** What it works on; null: nothing, or not read yet. */ job: Job | null; last?: Job; /** What its other runs do at the same time, one each. */ others: State[]; until?: number; on?: string; error?: string }

export const HOLD = 900, DONE_FOR = 60_000, SEND_FOR = 2600, FAILED_FOR = 3_600_000, LOUNGE_AFTER = 600_000, LONG = 900_000;

/** The next word of a run. Most tools last less than a blink: such a word stays HOLD, or it would only flicker. */
export function heard(old: Doing | undefined, e: { does: string; since: number }, t: number): Doing {
  const blink = e.does === "thinking" && old && old.does !== "thinking" && t - old.seen < HOLD;
  return { does: e.does, since: e.since, seen: t, was: blink ? { does: old.does, since: old.since, until: old.seen + HOLD } : undefined };
}

/** One word of the server and the kind of the task. The kind never hides coding or testing. */
export function word(does: string, kind?: string | null): State {
  if (kind === "review" && ["thinking", "reading", "browsing", "terminal"].includes(does)) return "reviewing";
  if ((kind === "planning" || kind === "architecture") && does === "thinking") return "planning";
  return does === "browsing" ? "reading" : Object.hasOwn(STATES, does) ? (does as State) : "terminal";
}

/** Only developers code. Who changes files elsewhere, code or documents, does the work of its room. */
const CRAFT: Partial<Record<RoomId, State>> = { server: "configuring", homelab: "automating", creative: "designing" };
export const craft = (st: State, room: RoomId): State => (room === "development" || (st !== "coding" && st !== "writing") ? st : CRAFT[room] ?? "writing");

/** What one run does, and since when. */
function says(doing: Doing | undefined, job: Job | null, b: Bot, d: Data): [State, number | null] {
  if (d.talk && job?.run === -d.talk.id) return [d.talk.speaking === b.id ? "speaking" : "meeting", job.start];
  const now = doing?.was && d.t < doing.was.until ? doing.was : doing;
  return [craft(word(now?.does ?? "thinking", d.tasks.find((k) => k.id === job?.task)?.kind), deptOf(b)), now?.since ?? job?.start ?? null];
}
export const jobState = (j: Job, b: Bot, d: Data): State => says(d.doing[j.run ?? b.run ?? 0], j, b, d)[0];

/** First match wins: offline, you, a meeting, work, limit, error, done, idle. The same order as botState, but a failure is told for an hour, not until the next answer. */
export function statusOf(b: Bot, d: Data): Status {
  const mine = d.now.bots[b.id], { t } = d, last = mine?.last;
  // Its turn in a meeting is no work of its own: with nothing else to do it sits there also between its turns.
  const turn = d.talk ? mine?.jobs.find((j) => j.run === -d.talk!.id) : undefined, speaks = d.talk?.speaking === b.id;
  const runs = (mine?.jobs ?? []).filter((j) => j !== turn).map((job) => ({ job, doing: d.doing[job.run ?? b.run ?? 0] })).sort((x, y) => (y.doing?.since ?? y.job.start ?? 0) - (x.doing?.since ?? x.job.start ?? 0));
  // The bubble's first word is about the newest run; if you are asked, about the run that asks, or about none when that one is over. The others are told next to it.
  const run = runs[0], job = run?.job ?? null, asks = runs.findIndex((r) => r.doing?.does === "waiting_user"), top = b.attention === "wait" ? asks : 0;
  const rest = runs.filter((_, i) => i !== top).map((r) => jobState(r.job, b, d)), active = Math.max(0, b.active - (turn || speaks ? 1 : 0));
  const more = (n: number, l: State[]) => Array.from({ length: Math.max(0, n) }, (_, i) => l[i] ?? "working"), others = more(active - (top < 0 ? 0 : 1), rest); // counted, but not read yet: only at work
  const is = (st: State, since: number | null, o: Partial<Status> = {}): Status => ({ st, since, job, last, others, ...o });
  if (!d.harnesses.includes(b.harness)) return is("offline", null);
  if (b.attention === "wait") return is("waiting_user", d.now.open.find((c) => c.bot === b.id)?.at ?? null, speaks ? { others: ["speaking", ...others] } : {});
  if (speaks) return is("speaking", turn?.start ?? null, { job: turn ?? null, others: more(active, runs.map((r) => jobState(r.job, b, d))) });
  if (d.talk?.bots.some((x) => x.id === b.id) && !runs.length && !b.working) return is("meeting", d.talk.since, { others: [] });
  if (b.working || active > 0) {
    if (d.tasks.some((k) => k.asker === b.id && k.bot !== b.id && k.createdAt > t - SEND_FOR)) return is("delegating", null);
    const [st, since] = says(run?.doing ?? (b.working ? d.doing[b.run ?? 0] : undefined), job, b, d);
    if (st !== "waiting_agent") return is(st, since);
    const asked = d.tasks.filter((k) => k.asker === b.id && k.bot !== b.id && (k.status === "running" || k.status === "queued")), of = asked.filter((k) => k.nested && k.origin === job?.task), one = of.length ? of : asked;
    return is(st, since, one.length === 1 ? { on: one[0].bot } : {}); // more than one: which one isn't known
  }
  if ((d.paused[b.harness] ?? 0) > t) return is("limited", null, { until: d.paused[b.harness] });
  const fresh = (ms: number) => !!last && last.end! > t - ms, failed = last?.st === "fail";
  if (failed && fresh(FAILED_FOR)) return is("error", last.end, { error: last.error?.split("\n")[0] || undefined });
  if (last?.st === "done" && fresh(d.doneFor ?? DONE_FOR)) return is("completed", last.end);
  return is("idle", job ? t : last?.end ?? null); // a job still there: it just ended, and the list is being read again
}

/** The chat runs of the day, and the last failure of a chat when it isn't one of them: it never started, or the day is still being read. */
export const chatRuns = (runs: Day["runs"], bots: Bot[]): Day["runs"] =>
  [...runs, ...bots.flatMap(({ id, failed: f }) => (f && !runs.some((r) => r.bot === id && r.run === f.run && r.failed) ? [{ bot: id, run: f.run, from: f.at, to: f.at, costUsd: null, thread: null, failed: true }] : []))];

/** The tasks that failed, of who is on show, the last one first. By the Bridge's count: an answer in the chat isn't one. */
export const failures = (now: Pick<Now, "ended">, bots: Bot[]) => now.ended.filter((j) => j.st === "fail" && j.task !== null && bots.some((b) => b.id === j.bot));
/** Who needs you first. A Bot that `st` doesn't know yet goes last. */
export function urgent(bots: Bot[], st: Record<string, Status>): Bot[] {
  const rank = (b: Bot) => { const s = st[b.id]?.st, last = ["limited", "completed", "idle", "offline", undefined].indexOf(s); return s === "waiting_user" ? 0 : s === "error" ? 1 : last + 3; }; // 2: at work
  return [...bots].sort((x, y) => rank(x) - rank(y));
}

/** What the view of a wall goes to: a Bot that starts, waits, stops or ends. Not each word of its work, and not a Bot that goes to rest. */
const turn = (st: State): State => (resting(st) || ["waiting_user", "waiting_agent", "limited", "error", "completed"].includes(st) ? st : "working");
export const turned = (was: Status | undefined, s: Status) => !resting(s.st) && turn(was?.st ?? "idle") !== turn(s.st);

/** When time alone changes something next, in ms from now: a short word ends, "Just finished" too, or a minute passes. */
export function wake(d: Data, st: Record<string, Status>): number {
  const ends = [...Object.values(d.doing).map((x) => x.was?.until ?? 0), ...d.tasks.map((k) => k.createdAt + SEND_FOR), ...Object.values(st).map((s) => (s.st === "completed" ? s.since! + DONE_FOR : s.until ?? 0))];
  return Math.min(15_000, ...ends.map((e) => e - d.t).filter((ms) => ms > 0));
}

const name = (d: Pick<Data, "bots">, id: string) => d.bots.find((b) => b.id === id)?.name ?? "a Bot";
/** Its person's name, if it has one, and always what it is. */
export const called = (b: Pick<Bot, "name" | "person">) => (b.person ? `${b.person} · ${b.name}` : b.name);
export const bubble = (s: Status, d: Pick<Data, "bots">) => (s.st === "limited" ? `Until ${hhmm(s.until!)}` : s.on ? `Waits for ${name(d, s.on)}` : STATES[s.st][0]);
export const inFull = (s: Status, d: Pick<Data, "bots">) => (s.st === "limited" ? `Out of usage until ${hhmm(s.until!)}` : s.on ? `Waiting for ${name(d, s.on)}` : STATES[s.st][1]);

/** The draft that hands a finished job on to another Bot, which reads the rest by its number. No title: only the number, as its text is a prompt. No full stop after the command: with it, it fails. */
export const handOn = (id: number, title: string | null | undefined, failed: boolean, by: string) =>
  `Go on from task #${id}${title ? `, "${title}"` : ""}, ${failed ? `which failed for ${by}. Read why first` : `done by ${by}. Read its result first`}: botctl task ${id}`;

/** How long it has been at the same word, or waiting, once that is long: who may be stuck shows without opening ten cards. Only the time, no judgement. */
export const lasting = (s: Status, t: number) => (s.since === null || t - s.since < LONG || resting(s.st) || s.st === "error" || s.st === "completed" ? "" : shortly(t - s.since));

/** The run of a job at work that a note can go to; null: this Bot can't take one now, so what you write is a message. */
export function noteRun(b: Pick<Bot, "run" | "steers">, j: Job, tasks: Task[]): number | null {
  if ((j.run ?? 0) < 0) return null; // a turn in a meeting hears nobody else
  const k = tasks.find((x) => x.id === j.task);
  return (j.task === null ? b.steers : k?.steers) || !k?.nested ? j.run ?? b.run ?? null : null;
}

// ---------- Rooms ----------
// The department comes from the Bot's own name and the primary flag: no id, no private name. First match wins, no match is the open space.
const DEPT: [RoomId, RegExp][] = [["development", /architect|develop|engineer|review|test|\bqa\b|code/i], ["creative", /design|creativ|brand|video|writer|copy/i], ["server", /admin|devops|infra|network|server/i],
  ["homelab", /home|domo|casa|iot/i], ["business", /business|sales|research|market|financ|growth|analy/i], ["direction", /personal|assistant|secretar|chief/i]];
export const deptOf = (b: Pick<Bot, "name" | "primary">): RoomId => (b.primary ? "direction" : DEPT.find(([, re]) => re.test(b.name))?.[0] ?? "open");
const LINE = [/architect/i, /develop|engineer|code/i, /review|test/i]; // desks in the order work goes through them

/** Whose desk is which. The room of its department, then the open space, then any free desk. */
export function seating(bots: Bot[], seats: Seat[]): Record<string, Seat> {
  const free = [...seats], out: Record<string, Seat> = {}, rank = (b: Bot) => (b.primary ? -1 : (LINE.findIndex((re) => re.test(b.name)) + 4) % 4);
  const take = (b: Bot, ok: (s: Seat) => boolean) => { const i = free.findIndex(ok); if (i >= 0) out[b.id] = free.splice(i, 1)[0]; return i >= 0; };
  const rest = [...bots].sort((a, b) => rank(a) - rank(b)).filter((b) => !take(b, (s) => s.room === deptOf(b)));
  rest.filter((b) => !take(b, (s) => s.room === "open")).forEach((b) => take(b, () => true));
  return out; // shortcut: over 17 Bots (20 on a phone) the last ones have no desk and stay in the lounge; more desks come with an editor
}

/** Where each Bot is. `was`: the place it had, kept while it is still right, so nobody changes chair for no reason. */
export function places(bots: Bot[], st: Record<string, Status>, seat: Record<string, Seat>, spots: Place[], was: Record<string, Place>, t: number): Record<string, Place> {
  const taken = new Set<Place>(), out: Record<string, Place> = {};
  const missed = (b: Bot) => was[b.id] === seat[b.id] && (st[b.id].since ?? 0) < t - LOUNGE_AFTER - 60_000; // the lounge was full when its time came: it doesn't get up because somebody else left
  // The four chairs are for who waits for another Bot. A meeting has the table for itself: its two ends and the middle, so no name covers a face.
  const chairs = spots.filter((x) => x.room === "meeting"), lounge = spots.filter((x) => x.room === "lounge"), sits = (b: Bot) => st[b.id].st === "speaking" || st[b.id].st === "meeting", met = bots.some(sits);
  const wants = (b: Bot): Place[] => (sits(b) ? chairs.slice(2) : st[b.id].st === "waiting_agent" ? (met ? [] : chairs.slice(0, 4)) : !seat[b.id] || (st[b.id].st === "idle" && (st[b.id].since ?? 0) < t - LOUNGE_AFTER && !missed(b)) ? lounge : []);
  for (const b of bots) if (wants(b).includes(was[b.id])) { out[b.id] = was[b.id]; taken.add(was[b.id]); }
  for (const b of bots) if (!out[b.id]) { const s = wants(b).find((x) => !taken.has(x)); if (s) taken.add(s); out[b.id] = s ?? seat[b.id] ?? lounge.at(-1) ?? spots.at(-1)!; }
  return out;
}

// ---------- Work that passes from one Bot to another ----------
export interface Link { from: string; to: string; next: boolean }
/** Who works for whom, and who is up next, among the Bots on show. */
export function links(now: Now, tasks: Task[], bots: Bot[]): Link[] {
  const by = new Map(tasks.map((k) => [k.id, k.bot])), shown = new Set(bots.map((b) => b.id));
  return [...now.running.map((j) => ({ from: j.from, to: j.bot, next: false })), ...now.queued.map((j) => ({ from: by.get(j.after ?? 0), to: j.bot, next: true }))]
    .filter((l): l is Link => !!l.from && l.from !== l.to && shown.has(l.from) && shown.has(l.to));
}

export interface Moved { id: number; status: TaskStatus }
/** What a task's new status hands over, seen live: from whom to whom, in the colour of who sends it. null: nothing. */
export function passage({ id, status }: Moved, tasks: Task[]): [from: string, to: string] | null {
  const k = tasks.find((x) => x.id === id), of = (after: number | null) => (after === null ? undefined : tasks.filter((x) => x.id === after).at(-1)?.bot);
  if (!k) return null;
  // A correction comes back from who read the work it goes on from.
  const back = k.continues === null || k.after !== null ? undefined : tasks.filter((x) => x.after === k.continues && x.finishedAt && x.bot !== k.bot).sort((a, b) => b.finishedAt! - a.finishedAt!)[0]?.bot;
  const way: [string | undefined, string | undefined] = status === "running" ? [of(k.after) ?? back ?? k.asker, k.bot]
    : status === "done" && !tasks.some((x) => x.after === id && x.status !== "cancelled") ? [k.bot, k.asker] : [undefined, undefined];
  return way[0] && way[1] && way[0] !== way[1] ? [way[0], way[1]] : null;
}
