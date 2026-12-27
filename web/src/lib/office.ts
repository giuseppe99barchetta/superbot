// What each Bot does in the Office (ADR 0030), as plain functions of (data, time): no DOM, no timer, no LLM. Nothing is guessed: no data, no state.
// Who works, and what came before, is the Bridge's own answer (bridge.ts); here it only gets a place and a pose.
import { pack, type Job, type Now } from "./bridge.ts";
import type { Bot, Day, Task, TaskStatus } from "./types.ts";
import type { Place, RoomId, Seat } from "./officemap.ts";
import { hhmm, shortly } from "./format.ts";
import { nameFor } from "./names.ts";
import { CUTS, wears } from "./officeart.ts";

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
export interface Data { bots: Bot[]; tasks: Task[]; now: Now; doing: Record<number, Doing>; harnesses: string[]; paused: Record<string, number>; t: number; talk?: Talk | null; /** Full staff: so many people of each Bot can be seen. Who has no job rests in here, or is out. 0, or left out: only who works. */ staff?: number; /** No people: one more of a Bot is there only while it has a job, and how it ended is told by the Bot itself. */ atWork?: boolean; /** How long "Just finished" stays, if not DONE_FOR: looking back, a minute may be no beat. */ doneFor?: number }
export interface View { d: Data; /** On show, the primary first. */ bots: Bot[]; /** Them, and one more of a Bot for each other job it has: see `staff`. */ people: Body[]; st: Record<string, Status>; crew: Crew; wires: Link[]; night: { bot: string | null; title: string } | null; /** Looking back (replay.ts). */ past?: { name: string; walk: boolean; moves: Moved[] } }
export interface Status { st: State; since: number | null; /** What it works on; null: nothing, or not read yet. */ job: Job | null; last?: Job; /** What else it has: a job with no desk, or not read yet; its own, while it asks you something else. */ others: State[]; /** The questions that are its own. */ cards?: number[]; until?: number; on?: string; error?: string }

export const HOLD = 900, DONE_FOR = 60_000, UP_AFTER = 120_000, HOME_AFTER = 300_000, SEND_FOR = 2600, FAILED_FOR = 3_600_000, LOUNGE_AFTER = 600_000, LONG = 900_000;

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

const runOf = (j: Job, b: Bot) => j.run ?? b.run ?? 0;

// ---------- One person for each job ----------
/** Who is in the office: a Bot, or one more of it (`of`) for each job it has at the same time. Not another Bot: nothing outside the Office knows of it. */
export type Body = Bot & { of?: string; /** Which one more it is, from 2. It has a name and a look of its own, the same every time. */ place?: number; /** Of the full staff, with no job: it rests in here, and has no desk. */ stays?: boolean; /** It comes from outside, by car. */ car?: boolean };
/** The job (its key) of each person of a Bot, the Bot itself first. */
export type Crew = Record<string, (string | null)[]>;
/** In the smaller of the two layouts, so a phone and a wide window show the same people: desks, and with the full staff places to rest. */
export const DESKS = 16, RESTS = 16;

/** The order in which jobs began. Two of the same millisecond always in the same order, whatever list they come from. */
const begun = (x: Job, y: Job) => (x.start ?? 0) - (y.start ?? 0) || x.key.localeCompare(y.key, "en", { numeric: true });

/** A job stays with who has it until it ends: nobody takes over the job of another. The next one is of the first who is free.
 *  `was`: before this. With no desk left a job has no person: the Bot's bubble tells it. */
export function crew(bots: Pick<Bot, "id">[], work: Record<string, Job[]>, was: Crew = {}, desks = DESKS): Crew {
  const out: Crew = {}, left: Record<string, string[]> = {};
  for (const { id } of bots) {
    const keys = [...work[id]].sort(begun).map((j) => j.key), l = (out[id] = (was[id] ?? []).map((k) => (k && keys.includes(k) ? k : null)));
    left[id] = keys.filter((k) => !l.includes(k));
  }
  let free = desks - bots.length - Object.values(out).reduce((n, l) => n + l.slice(1).filter(Boolean).length, 0);
  for (const { id } of [...bots].reverse()) for (let i = out[id].length - 1; i > 0 && free < 0; i--) if (out[id][i]) { out[id][i] = null; free++; } // after a reload
  for (const { id } of bots) for (const k of left[id]) { const l = out[id], i = l.includes(null) ? l.indexOf(null) : l.length; if (!i || free-- > 0) l[i] = k; }
  return out;
}

/** The names and looks of the other people of the Bots, up to place `last`: each its own, the same every time, whoever of them is there. What the user named comes first, and the Bots themselves keep what they have. */
function cast(shown: Bot[], bots: Bot[], last: number): Map<string, Pick<Body, "shape" | "person">> {
  const names = bots.flatMap((b) => [b.name, ...(b.person ? [b.person] : []), ...Object.values(b.people ?? {})]), looks = new Set(bots.map((b) => b.color.toLowerCase() + b.shape)), cuts = Object.keys(CUTS), out: ReturnType<typeof cast> = new Map();
  const worn = new Set(bots.map((b) => b.color.toLowerCase() + wears(b)[0])); // what the Bots really wear: a look the user chose doesn't change who else has which, but for who had that one
  for (let place = 2; place <= last; place++) for (const b of shown) { // by place: a place more changes nobody else's
    const id = `${b.id}#${place}`, at = cuts.indexOf(b.shape) + place - 1, color = b.color.toLowerCase(); // the colour stays the Bot's: whose they are
    let shape = cuts.map((_, i) => cuts[(at + i) % cuts.length]).find((c) => !looks.has(color + c)) ?? cuts[at % cuts.length]; looks.add(color + shape);
    if (worn.has(color + shape)) shape = [...bots.filter((b) => b.color.toLowerCase() === color).map((b) => b.shape), ...cuts].find((c) => !worn.has(color + c)) ?? shape; // it takes the one that Bot left
    worn.add(color + shape);
    let person = b.people?.[place]; if (!person) names.push((person = nameFor(id, deptOf(b), names)));
    out.set(id, { shape, person });
  }
  return out;
}

/** Who of the more people of a Bot comes by car from outside, and not on foot from the lounge. With the full staff also who finds no place to rest in here: see `staff`. By who it is, so always the same, on every device. */
export const drives = (id: string) => ([...id].reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261) >>> 7) % 2 > 0;

/** Everybody in the office and what each one does. `held`: the place of who did each job, as you saw it; below 0 once who did it had to leave its desk. A job read later than it began would count otherwise. */
export function staff(bots: Bot[], d: Data, was?: Crew, held: Record<string, number> = {}): Pick<View, "people" | "st" | "crew"> & { held: Record<string, number> } {
  const work = Object.fromEntries(bots.map((b) => {
    const l = d.now.bots[b.id]?.jobs ?? []; let over = l.length - Math.max(1, b.active); // one just ended and the list is being read again: it is the one with no word any more
    return [b.id, over > 0 ? l.filter((j) => d.doing[runOf(j, b)] || over-- <= 0) : l];
  })), full = d.staff ?? 0, people: Body[] = [], st: Record<string, Status> = {};
  // Who did what is counted from the day's jobs, so after a reload, and on every device, each has its own again. A dismissed failure counts too: without it the jobs after it would change hands.
  const did = Object.fromEntries(bots.map((b) => [b.id, pack([...[...d.now.ended, ...d.now.gone].filter((j) => j.bot === b.id), ...work[b.id]].sort(begun), d.t)]));
  const had: Crew = Object.fromEntries(bots.map((b) => [b.id, was?.[b.id] ?? did[b.id].reduce<(string | null)[]>((l, { job, row }) => { while (l.length <= row) l.push(null); if (work[b.id].includes(job)) l[row] = job.key; return l; }, [])]));
  const team = crew(bots, work, had), seen = Object.fromEntries(Object.entries(held).slice(-500)); // the latest are enough: a page can stay open for weeks
  for (const b of bots) {
    for (const o of did[b.id]) if (!work[b.id].includes(o.job) && held[o.job.key]) o.row = Math.abs(held[o.job.key]) - 1;
    team[b.id].forEach((k, i) => { if (k) seen[k] = i + 1; });
  }
  const extras = cast(bots, d.bots, Math.max(full, ...Object.values(team).map((l) => l.length), ...Object.values(did).flat().map((o) => o.row + 1)));
  let room = DESKS - bots.length - Object.values(team).reduce((n, l) => n + l.slice(1).filter(Boolean).length, 0); // who has a job comes first
  // Of the full staff who drives is out until it is called, the others rest in here: as many as there are places with every Bot at rest too, so nobody has to go when a Bot comes. Second places first.
  const home = new Set(Array.from({ length: Math.max(0, full - 1) }, (_, i) => bots.filter((b) => d.harnesses.includes(b.harness)).map((b) => `${b.id}#${i + 2}`)).flat().filter((id) => !drives(id)).slice(0, Math.max(0, RESTS - bots.length)));
  for (const b of bots) {
    const all = work[b.id], row = new Map(did[b.id].map((o) => [o.job, o.row + 1])), lastOf = (n: number) => d.now.ended.find((j) => j.bot === b.id && (row.get(j) ?? 1) === n); // one that ended before it began is the Bot's own
    /** At work only: the newest end of each place with no job now, and no older one. */
    const latest = () => { const seen = new Set<number>(); return d.now.ended.filter((j) => { const n = row.get(j) ?? 1; return j.bot === b.id && !seen.has(n) && !!seen.add(n) && (n === 1 || !team[b.id][n - 1]); }); };
    const free = d.atWork ? latest() : [], ownLast = free.find((j) => fell(j, d.t)) ?? free[0];
    // With no desk left for it, the failure of one more stays told by the Bot, also while it does something else.
    let lost = free.find((j) => (row.get(j) ?? 1) > 1 && fell(j, d.t));
    const l = Array.from({ length: Math.max(1, full, team[b.id].length, ...row.values()) }, (_, i) => ({ n: i + 1, job: all.find((j) => j.key === team[b.id][i]) ?? null, last: d.atWork && !i ? ownLast : lastOf(i + 1), cards: [] as number[], at: null as number | null, stays: false, car: false })).filter((x) => { const id = `${b.id}#${x.n}`, rests = home.has(id), failed = fell(x.last, d.t); x.car = full ? !rests : drives(id);
      if (x.n === 1 || x.job) return true;
      const ended = !d.atWork && !!x.last && (failed || x.last.end! > d.t - (rests || x.car ? UP_AFTER : HOME_AFTER)); // who failed stays while it is told, and who is done for a while
      if (ended && !(full && held[x.last!.key] < 0) && ((failed && !full) || room > 0)) { if (full || !failed) room--; return true; }
      if (ended && full) { seen[x.last!.key] = -x.n; if (failed) { lost ??= x.last; x.last = undefined; } } // the Bot tells it from now on: a desk that gets free brings nobody back without a job
      return !d.atWork && (x.stays = rests); });
    if (!d.atWork && lost && !fell(l[0].last, d.t)) l[0].last = lost;
    // A question is of who waits with it, the newest first; with nobody waiting, the run that asked is over, and the Bot itself has it.
    const open = d.now.open.filter((c) => c.bot === b.id).sort((x, y) => y.at - x.at), waits = l.filter((x) => x.job && d.doing[runOf(x.job, b)]?.does === "waiting_user"), nobody = !open.length && !waits.length && b.attention === "wait";
    for (const c of open) { const i = waits.findIndex((x) => x.job!.thread === c.thread), x = i < 0 ? l[0] : waits.splice(i, 1)[0]; x.cards.push(c.id); x.at = c.at; }
    const more = all.filter((j) => !l.some((x) => x.job === j)).map((j) => jobState(j, b, d));
    for (const x of l) {
      const first = x.n === 1, asks = x.cards.length > 0 || (first && nobody), unread = first ? Math.max(0, b.active - Math.max(all.length + (all.length && !x.job ? 1 : 0), asks ? 0 : 1)) : 0; // counted, but not read yet: only at work
      const id = first ? b.id : `${b.id}#${x.n}`;
      people.push({ ...b, ...(first ? {} : { id, of: b.id, place: x.n, look: null, ...extras.get(id), ...(x.car && { car: true }) }), ...(x.stays && { stays: true }) });
      st[id] = { ...statusOf(b, d, { job: x.job, last: x.last, first, busy: !!x.job || (first && (all.length ? b.active > all.length : b.working || b.active > 0)), alone: !l.some((y) => y !== x && y.job) && !more.length, asks, at: x.at, others: first ? [...more, ...Array<State>(unread).fill("working")] : [], own: (run) => (l.find((y) => y.job && runOf(y.job, b) === run) ?? l[0]) === x }), cards: x.cards };
      if (first && lost && st[id].st !== "error") st[id].others = ["error", ...st[id].others]; // first: a bubble has room for few
    }
  }
  return { people, st, crew: team, held: seen };
}
/** The person of a Bot that has this run, or had it last; the Bot itself when nobody has it. */
export type Whose = (bot: string, run?: number | null) => string;
export const whose = (v: Pick<View, "people" | "st">): Whose => (bot, run) => (run == null ? undefined : v.people.find((x) => x.of === bot && (v.st[x.id].job ?? v.st[x.id].last)?.run === run)?.id) ?? bot;

export interface AtWork { /** Two projects can have the same name, if one is archived. */ id: string; name: string; who: Set<string> }
/** The people at work on each project, in the order of the names. `of`: the project of a job. */
export function byProject(v: View, of: (j: Job) => Omit<AtWork, "who"> | null): AtWork[] {
  const out = new Map<string, AtWork>(), who = whose(v);
  for (const j of v.d.now.running) { const p = of(j), id = who(j.bot, j.run); if (p && v.st[id]) { if (!out.has(p.id)) out.set(p.id, { ...p, who: new Set() }); out.get(p.id)!.who.add(id); } }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const fell = (last: Job | undefined, t: number) => last?.st === "fail" && last.end! > t - FAILED_FOR;
interface Part { job: Job | null; /** The last one it ended. */ last?: Job; /** At work, or counted but not read yet. */ busy: boolean; /** The Bot itself. */ first: boolean; /** It has no other job. */ alone: boolean; asks: boolean; at: number | null; others: State[]; /** Did it hand over what this run handed over? */ own: (run: number | null) => boolean }
/** First match wins: offline, you, a meeting, work, limit, error, done, idle. The same order as botState, but a failure is told for an hour, not until the next answer. */
function statusOf(b: Bot, d: Data, { job, last, first, busy, alone, asks, at, others, own }: Part): Status {
  const { t } = d, run = job ? runOf(job, b) : busy && b.working ? b.run ?? 0 : 0, doing = d.doing[run];
  // Who speaks is known before its run is read. With nothing else to do it sits at the table also between its turns.
  const turn = !!d.talk && job?.run === -d.talk.id, speaks = d.talk?.speaking === b.id && (turn || (first && !job));
  const is = (st: State, since: number | null, o: Partial<Status> = {}): Status => ({ st, since, job, last, others, ...o });
  if (!d.harnesses.includes(b.harness)) return is("offline", null);
  if (asks) return is("waiting_user", at, { others: [...(speaks ? ["speaking" as const] : job && doing?.does !== "waiting_user" ? [jobState(job, b, d)] : []), ...others] });
  if (speaks) return is("speaking", turn ? job!.start : null);
  if (turn || (first && !job && !(busy && b.working) && d.talk?.bots.some((x) => x.id === b.id))) return is("meeting", d.talk!.since, { others: [] });
  if (busy) {
    const asked = d.tasks.filter((k) => k.asker === b.id && k.bot !== b.id);
    if (asked.some((k) => k.createdAt > t - SEND_FOR && own(k.origin))) return is("delegating", null);
    const [st, since] = says(doing, job, b, d);
    if (st !== "waiting_agent") return is(st, since);
    const open = asked.filter((k) => k.status === "running" || k.status === "queued"), of = open.filter((k) => k.nested && k.origin === run), one = of.length || !alone ? of : open;
    return is(st, since, one.length === 1 ? { on: one[0].bot } : {}); // more than one: which one isn't known
  }
  if (first && (d.paused[b.harness] ?? 0) > t) return is("limited", null, { until: d.paused[b.harness] });
  if (last && fell(last, t)) return is("error", last.end, { error: last.error?.split("\n")[0] || undefined });
  if (last?.st === "done" && last.end! > t - (d.doneFor ?? DONE_FOR)) return is("completed", last.end);
  return is("idle", job ? t : last?.end ?? null); // a job still there: it just ended, and the list is being read again
}

/** The chat runs of the day, and the last failure of a chat when it isn't one of them: it never started, or the day is still being read. */
export const chatRuns = (runs: Day["runs"], bots: Bot[]): Day["runs"] =>
  [...runs, ...bots.flatMap(({ id, failed: f }) => (f && !runs.some((r) => r.bot === id && r.run === f.run && r.failed) ? [{ bot: id, run: f.run, from: f.at, to: f.at, costUsd: null, thread: null, failed: true }] : []))];

/** All that failed, answers in a chat too, of who is on show, the last one first: the one count of the head and the card. */
export const failures = (now: Pick<Now, "ended">, bots: Bot[]) => now.ended.filter((j) => j.st === "fail" && bots.some((b) => b.id === j.bot));
/** Who needs you first. A Bot that `st` doesn't know yet goes last. */
export function urgent(bots: Bot[], st: Record<string, Status>): Bot[] {
  const rank = (b: Bot) => { const s = st[b.id]?.st, last = ["limited", "completed", "idle", "offline", undefined].indexOf(s); return s === "waiting_user" ? 0 : s === "error" ? 1 : last + 3; }; // 2: at work
  return [...bots].sort((x, y) => rank(x) - rank(y));
}

/** What the view of a wall goes to: a Bot that starts, waits, stops or ends. Not each word of its work, and not a Bot that goes to rest. */
const turn = (st: State): State => (resting(st) || ["waiting_user", "waiting_agent", "limited", "error", "completed"].includes(st) ? st : "working");
export const turned = (was: Status | undefined, s: Status) => !resting(s.st) && turn(was?.st ?? "idle") !== turn(s.st);

/** The newest question and the newest end so far. Both only grow, so a list read again, or a Bot no longer hidden, is no news. */
export interface Marks { ask: number; end: number }
/** What is worth a sound since `was`: a question to you, before a job that is done. A job is a task, as on the bookcase; one that failed is only seen. */
export function news({ people, st, bots, d }: Pick<View, "people" | "st" | "bots" | "d">, was?: Marks): { marks: Marks; ring: "need" | "done" | null } {
  const ends = d.now.ended.filter((j) => j.task !== null), marks = { ask: Math.max(was?.ask ?? 0, ...people.flatMap((b) => st[b.id].cards ?? [])), end: Math.max(was?.end ?? 0, ...ends.map((j) => j.end!)) };
  return { marks, ring: !was ? null : marks.ask > was.ask ? "need" : ends.some((j) => j.st === "done" && j.end! > was.end && bots.some((b) => b.id === j.bot)) ? "done" : null };
}

/** When time alone changes something next, in ms from now: a short word ends, "Just finished" too, or a minute passes. */
export function wake(d: Data, st: Record<string, Status>): number {
  const ends = [...Object.values(d.doing).map((x) => x.was?.until ?? 0), ...d.tasks.map((k) => k.createdAt + SEND_FOR), ...Object.values(st).map((s) => (s.st === "completed" ? s.since! + DONE_FOR : s.until ?? 0))];
  return Math.min(15_000, ...ends.map((e) => e - d.t).filter((ms) => ms > 0));
}

const name = (d: Pick<Data, "bots">, id: string) => d.bots.find((b) => b.id === id)?.name ?? "a Bot";
/** Its own name if it is one more of a Bot, else the Bot's. */
export const named = (b: Pick<Body, "name" | "person" | "place">) => (b.place && b.person) || b.name;
/** Without people there are no people's names, anywhere: a view with them taken out. */
export function unnamed<V extends Pick<View, "d" | "bots" | "people">>(v: V): V {
  const off = <B extends Bot>(l: B[]): B[] => l.map((b) => ({ ...b, person: null, people: {} }));
  return { ...v, bots: off(v.bots), people: off(v.people), d: { ...v.d, bots: off(v.d.bots) } };
}
/** Its person's name, if it has one, and always what it is. */
export const called = (b: Pick<Body, "name" | "person">) => (b.person ? `${b.person} · ${b.name}` : b.name);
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
const DEPT: [RoomId, RegExp][] = [["development", /develop|engineer|review|test|\bqa\b|code/i], ["creative", /architect|design|creativ|brand|video|writer|copy/i], ["server", /admin|devops|infra|network|server/i],
  ["homelab", /home|domo|casa|iot/i], ["business", /business|sales|research|market|financ|growth|analy/i], ["direction", /personal|assistant|secretar|chief/i]];
export const deptOf = (b: Pick<Bot, "name" | "primary">): RoomId => (b.primary ? "direction" : DEPT.find(([, re]) => re.test(b.name))?.[0] ?? "open");
const LINE = [/architect/i, /develop|engineer|code/i, /review|test/i]; // desks in the order work goes through them

/** Whose desk is which. The room of its department, then the open space, then any free desk. The Bots first: one more person never takes a Bot's desk, and keeps its own (`was`) while it works. Who only rests has none. */
export function seating(people: Body[], seats: Seat[], was: Record<string, Seat> = {}): Record<string, Seat> {
  const free = [...seats], out: Record<string, Seat> = {}, rank = (b: Bot) => (b.primary ? -1 : (LINE.findIndex((re) => re.test(b.name)) + 4) % 4);
  const take = (b: Bot, ok: (s: Seat) => boolean) => { const i = free.findIndex(ok); if (i >= 0) out[b.id] = free.splice(i, 1)[0]; return i >= 0; };
  const sit = (l: Body[]) => l.filter((b) => !take(b, (s) => s.room === deptOf(b))).filter((b) => !take(b, (s) => s.room === "open")).forEach((b) => take(b, () => true));
  sit(people.filter((b) => !b.of).sort((a, b) => rank(a) - rank(b)));
  sit(people.filter((b) => b.of && !b.stays && !take(b, (s) => s === was[b.id])));
  return out; // shortcut: over DESKS Bots (20 on a phone) the last ones have no desk and stay in the lounge; more desks come with an editor
}

/** Where each Bot is. `was`: the place it had, kept while it is still right, so nobody changes chair for no reason. */
export function places(bots: Body[], st: Record<string, Status>, seat: Record<string, Seat>, spots: Place[], was: Record<string, Place>, t: number): Record<string, Place> {
  const taken = new Set<Place>(), out: Record<string, Place> = {};
  const after = (b: Body) => (b.of ? UP_AFTER : LOUNGE_AFTER), missed = (b: Body) => was[b.id] === seat[b.id] && (st[b.id].since ?? 0) < t - after(b) - 60_000; // the lounge was full when its time came: it doesn't get up because somebody else left
  // The four chairs are for who waits for another Bot. A meeting has the table for itself: its two ends and the middle, so no name covers a face.
  const chairs = spots.filter((x) => x.room === "meeting"), lounge = spots.filter((x) => x.room === "lounge" || x.room === "open"), sits = (b: Bot) => st[b.id].st === "speaking" || st[b.id].st === "meeting", met = bots.some(sits);
  // In front of your desk: who has waited for your answer the longest, by the number of the question: its time isn't known at once. The others wait at their own.
  const front = spots.filter((x) => x.ask), oldest = (b: Body) => Math.min(...(st[b.id].cards ?? [])), asks = bots.filter((b) => st[b.id].st === "waiting_user").sort((x, y) => oldest(x) - oldest(y) || 0 /* both without a number */).slice(0, front.length);
  const wants = (b: Body): Place[] => (asks.includes(b) ? front : sits(b) ? chairs.slice(2) : st[b.id].st === "waiting_agent" ? (met ? [] : chairs.slice(0, 4)) : !seat[b.id] || (st[b.id].st === "idle" && (st[b.id].since ?? 0) < t - after(b) && !missed(b)) ? lounge : []);
  for (const b of bots) if (wants(b).includes(was[b.id])) { out[b.id] = was[b.id]; taken.add(was[b.id]); }
  for (const b of bots) if (!out[b.id]) { const s = wants(b).find((x) => !taken.has(x)); if (s) taken.add(s); out[b.id] = s ?? seat[b.id] ?? lounge.at(-1) ?? spots.at(-1)!; }
  return out;
}

// ---------- Work that passes from one Bot to another ----------
export interface Link { from: string; to: string; next: boolean }
/** Who works for whom, and who is up next, among the Bots on show. `who`: which of a Bot's people. */
export function links(now: Now, tasks: Task[], bots: Bot[], who: Whose = (bot) => bot): Link[] {
  const by = new Map(tasks.map((k) => [k.id, k.bot])), shown = new Set(bots.map((b) => b.id)), origin = new Map(tasks.map((k) => [k.id, k.origin]));
  return [...now.running.map((j) => ({ from: j.from, to: j.bot, next: false, by: origin.get(j.task ?? 0), run: j.run })), ...now.queued.map((j) => ({ from: by.get(j.after ?? 0), to: j.bot, next: true, by: j.after, run: null }))]
    .flatMap(({ from, to, next, by, run }) => (from && from !== to && shown.has(from) && shown.has(to) ? [{ from: who(from, by), to: who(to, run), next }] : []));
}

export interface Moved { id: number; status: TaskStatus }
/** What a task's new status hands over, seen live: from whom to whom, in the colour of who sends it. null: nothing. `who`: as in `links`. */
export function passage({ id, status }: Moved, tasks: Task[], who: Whose = (bot) => bot): [from: string, to: string] | null {
  const k = tasks.find((x) => x.id === id), of = (after: number | null) => (after === null ? undefined : tasks.filter((x) => x.id === after).at(-1)?.bot);
  if (!k) return null;
  // A correction comes back from who read the work it goes on from.
  const back = k.continues === null || k.after !== null ? undefined : tasks.filter((x) => x.after === k.continues && x.finishedAt && x.bot !== k.bot).sort((a, b) => b.finishedAt! - a.finishedAt!)[0]?.bot;
  const way: [string | undefined, string | undefined] = status === "running" ? [of(k.after) ?? back ?? k.asker, k.bot]
    : status === "done" && !tasks.some((x) => x.after === id && x.status !== "cancelled") ? [k.bot, k.asker] : [undefined, undefined];
  if (!way[0] || !way[1] || way[0] === way[1]) return null;
  return status === "running" ? [who(way[0], way[0] === k.asker ? k.origin : k.after), who(way[1], id)] : [who(way[0], id), who(way[1], k.origin)];
}
