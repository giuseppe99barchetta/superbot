// What the things in the Office say (ADR 0030), as plain functions of (data, time): no DOM, no timer, no request. What isn't known is
// said to be unknown, never guessed. `alert`: something is wrong, so its label shows by itself; a quiet thing is mute.
import type { Job } from "./bridge.ts";
import type { Data, View } from "./office.ts";
import type { ThingId } from "./officemap.ts";
import type { Past } from "./replay.ts";
import type { Ended, Health, HarnessLimits, Limits, LimitWindow, LoadView, MeetingRow, Milestone, Milestones, Routine, Task, UpdateState, VersionView } from "./types.ts";
import { STATE } from "./meeting.ts";
import { gb, HARNESS_NAMES, hhmm, plural, WAITS_WHY } from "./format.ts";
import { clock, level, relReset, resetAt, STALE_MS } from "./limits.ts";
import { lastRun } from "./cron.ts";
import { WARNING_TEXT } from "./health.svelte.ts";
import { meters } from "./system.ts";

export type Alert = "" | "high" | "full";
export interface Thing { id: ThingId; name: string; label: string; alert: Alert; /** In its card. `task`: it opens it. */ rows: { key: string | number; what: string; more: string; task?: number; /** The request it belongs to. */ thread?: number | null; /** Drawn under it: parts of the whole width, in percent. */ bar?: [done: number, failed: number] }[]; /** With no rows. */ none: string }
export interface Around { board: boolean; health: Health | null; limits: Limits; plans: Record<string, Routine[]> | null; /** The last days, today at the end. null: not known. */ jobs?: Ended[] | null; /** The one at work or the last one; null: there was none, undefined: not known. */ meeting?: Pick<MeetingRow, "bots" | "state" | "endedAt"> | null; update?: Update | null; /** Left out: they are off. `feeder` null: none is connected. */ cats?: { feeder: { at: number | null } | null; eat: boolean }; /** Your desk: your first name, and how many questions wait for your answer. */ you?: { name: string; asks: number }; /** Its name, on the sign. */ company?: string }
/** What /api/version and /api/update say of an update. */
export interface Update { fresh: VersionView["update"]; state: UpdateState }

/** On the label: it lies between people. The card has the whole sentence. */
const WRONG = { disk_low: "Disk low", mem_low: "Memory low", telegram_down: "Telegram down", share_down: "SHARE_DIR down", backup_old: "", backup_failed: "" } satisfies Record<Health["warnings"][number], string>;
const DAY = 86_400_000, short = (h: string) => (HARNESS_NAMES[h] ?? h).replace(/ Code$/, "");
const named = (d: Data, id: string) => d.bots.find((b) => b.id === id)?.name ?? "A Bot";
const cut = (why: string) => why.charAt(0).toLowerCase() + why.slice(1).split(":")[0];

/** As `free` in db.rs. */
export const startsFirst = (a: Task, b: Task) => (b.top ?? 0) - (a.top ?? 0) || b.priority - a.priority || a.id - b.id;
/** Waiting jobs in the order the server starts them; nobody comes before what it waits for. */
export function inOrder(queued: Task[]): Task[] {
  const left = [...queued].sort(startsFirst), out: Task[] = [];
  while (left.length) out.push(...left.splice(Math.max(0, left.findIndex((k) => !left.some((x) => x.id === k.after))), 1));
  return out;
}
/** What a job waits for, if that isn't over. */
const ahead = (k: Task, d: Data) => d.tasks.find((x) => x.id === (k.waitsFor === undefined ? k.after : k.waitsFor) && (x.status === "queued" || x.status === "running"));
/** Why a job waits. */
export function waits(k: Task, d: Data): string {
  const bot = d.bots.find((b) => b.id === k.bot), first = ahead(k, d), until = d.paused[k.harness ?? bot?.harness ?? ""] ?? 0;
  return first ? `after ${first.title || `task #${first.id}`}` : k.waitsWhy ? cut(WAITS_WHY[k.waitsWhy]) : until > d.t ? `out of usage until ${hhmm(until)}` : d.now.t === null ? "waiting for a free slot or folder" : "waiting"; // the server doesn't tell which; looking back, not even that is known
}
/** Who comes next and why it waits. */
function queue(d: Data, board: boolean): Thing {
  const rows = inOrder(d.tasks.filter((k) => k.status === "queued")).map((k) => ({ key: k.id, what: k.title || `Task #${k.id}`, more: `${named(d, k.bot)}, ${waits(k, d)}`, task: k.id, thread: k.thread })); // no title: its text is the prompt, and that stays out of here
  return { id: "#queue", name: "Queue", label: !board ? "Queue: unknown" : rows.length ? `Queue: ${plural(rows.length, "job")}` : "Queue: empty", alert: "", rows, none: board ? "Nothing waits." : "The tasks couldn't be read." };
}

/** Finished in the period the view knows: 24 hours when live, the period on show when looking back. */
function done(v: View, board: boolean): Thing {
  const all = v.d.now.ended.filter((j) => j.task !== null && j.st === "done"), said = `${v.past ? "" : " in 24 hours"}`;
  return { id: "#done", name: "Work done", label: board ? `${all.length || "None"} done${said}` : "Finished: unknown", alert: "", none: board ? `Nothing finished${said}.` : "The tasks couldn't be read.",
    rows: all.slice(0, 20).map((j) => ({ key: j.key, what: v.d.tasks.find((k) => k.id === j.task)?.title || `Task #${j.task}`, more: `${named(v.d, j.bot)}, ${clock(j.end!, v.d.t)}`, task: j.task! })) };
}

const num = (n: number) => n.toLocaleString("en");
const dated = (at: number, t: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: new Date(at).getFullYear() === new Date(t).getFullYear() ? undefined : "numeric" });
function reached({ count, marks }: Milestone, what: string, t: number): string {
  const last = marks.filter((m) => m.at !== null).at(-1), next = marks.find((m) => m.at === null);
  return [last && `${num(last.n)} ${what} on ${dated(last.at!, t)}.`, next && `${last ? `Next at ${num(next.n)}` : `First at ${num(next.n)} ${what}`}: ${num(next.n - count)} to go.`].filter(Boolean).join(" ");
}
/** What the bookcase says of all time. A review could only approve since there are lines (ADR 0033). */
export const milestones = ({ jobs, reviews }: Milestones, t: number) => [{ what: "Jobs", more: reached(jobs, "jobs finished", t) }, { what: "Reviews, since lines began", more: reached(reviews, "reviews approved", t) }];
/** Was the first one reached by then? Then there is a trophy on the bookcase. */
export const trophy = (m: Milestones | undefined, t: number) => !!m && [m.jobs, m.reviews].some(({ marks: [first] }) => first.at !== null && first.at <= t);

/** What came with each milestone of the jobs: the drawing has it from that day on (`since` in officemap.ts). */
export const GROWTH: [jobs: number, what: string][] = [[100, "A bonsai in Development"], [500, "An aquarium in the meeting room"], [1000, "A jukebox in Creative"], [2500, "A telescope in Business"], [5000, "A fountain in Development"], [10_000, "The sign in gold"]];
/** The highest milestone of the jobs reached by then, 0 before the first. */
export const grown = (m: Milestones | undefined, t: number) => Math.max(0, ...(m?.jobs.marks ?? []).filter((x) => x.at !== null && x.at <= t).map((x) => x.n));
/** The same in words, in the card of the sign. */
export const growth = ({ jobs }: Milestones, t: number) => GROWTH.map(([n, what]) => { const at = jobs.marks.find((x) => x.n === n)?.at; return { what, more: at ? `${num(n)} jobs finished, on ${dated(at, t)}` : `At ${num(n)} jobs finished: ${num(n - jobs.count)} to go` }; });

/** The company, until you name it yours. */
export const COMPANY = { name: "SuperBot Inc.", symbol: "robot" };
/** The update that is installed for good: run.json says so and the server that answers is that one. null: none. */
export const fitted = (commit: string, state: UpdateState) => (state.phase === "done" && state.commit && commit.startsWith(state.commit) ? state.commit : null);

/** Percent left of a window; null once it began again after the last reading. */
const left = (w: LimitWindow, t: number) => ((resetAt(w, t) ?? Infinity) <= t ? null : Math.max(0, 100 - Math.round(w.used_percent)));
const windows = (l: HarnessLimits) => ([["5 hours", l.five_hour], ["week", l.week]] as const).flatMap(([name, w]) => (w ? [{ name, w, seen: w.seen_at ?? l.seen_at }] : []));
/** The window with the least left, of all harnesses: what stops the work first. null: nothing is known. */
export function tightest(limits: Limits, paused: Record<string, number>, t: number): { h: string; left: number; seen: number; until?: number } | null {
  const all = Object.entries(limits).flatMap(([h, l]) => windows(l).flatMap(({ w, seen }) => { const n = left(w, t); return n === null ? [] : [{ h, left: n, seen }]; }));
  const out = Object.entries(paused).filter(([, until]) => until > t).map(([h, until]) => ({ h, left: 0, seen: t, until }));
  return [...out, ...all].sort((a, b) => a.left - b.left)[0] ?? null;
}
function quota({ paused, t }: Data, limits: Limits): Thing {
  const least = tightest(limits, paused, t), lvl = least ? level(100 - least.left) : "ok", old = (seen: number) => (t - seen > STALE_MS ? `, at ${clock(seen, t)}` : "");
  return { id: "#quota", name: "Usage left", alert: lvl === "ok" ? "" : lvl, none: "No harness has told its limits.",
    label: !least ? "Usage: unknown" : least.until ? `${short(least.h)}: none until ${hhmm(least.until)}` : `${short(least.h)}: ${least.left}% left${old(least.seen)}`,
    rows: Object.entries(limits).flatMap(([h, l]) => windows(l).map(({ name, w, seen }) => { const n = left(w, t), at = relReset(resetAt(w, t), t); return { key: h + name, what: `${short(h)}, ${name}`, more: n === null ? "— It began again, and wasn't read since" : `${n}% left${at ? `, resets ${at}` : ""}${old(seen)}` }; })) };
}

/** The machine. `load` is only read while its card is open. */
export function system(h: Health | null, load: LoadView | null = null): Thing {
  const bad = h?.warnings.filter((w) => !w.startsWith("backup")) ?? [];
  const part = (key: string, x: { total: number } | null | undefined, free = 0) => (x ? [{ key, what: key, more: `${gb(free)} free of ${gb(x.total)}` }] : []);
  return { id: "#system", name: "System", alert: !bad.length ? "" : bad.includes("disk_low") || bad.includes("telegram_down") ? "full" : "high", none: "The system's state couldn't be read.",
    label: bad.length ? `${WRONG[bad[0]]}${bad.length > 1 ? ` +${bad.length - 1}` : ""}` : h?.mem ? `Memory: ${gb(h.mem.total - h.mem.available)} of ${gb(h.mem.total)}` : h ? "System: ok" : "System: unknown",
    rows: [...bad.map((w) => ({ key: w, what: "Warning", more: WARNING_TEXT[w] })),
      ...(load ? meters(load).map((m) => ({ key: m.name, what: m.name, more: [m.name === "CPU" ? `${Math.round(m.part * 100)}% used` : "", m.text, m.word].filter(Boolean).join(", ") })) : h ? [...part("Memory", h.mem, h.mem?.available), ...part("Disk", h.disk, h.disk?.free)] : [])] };
}

/** The next time each routine runs, the soonest first. One that failed or was missed in the last day is what is wrong. */
function next(d: Data, plans: Around["plans"]): Thing {
  const all = d.bots.flatMap((b) => (plans?.[b.id] ?? []).filter((r) => r.enabled).map((r) => ({ r, b }))), soon = all.filter(({ r }) => r.next_run_at).sort((x, y) => x.r.next_run_at! - y.r.next_run_at!);
  const bad = all.filter(({ r }) => lastRun(r)?.failed && r.last_run!.at > d.t - DAY).sort((x, y) => y.r.last_run!.at - x.r.last_run!.at), one = bad[0]?.r;
  return { id: "#next", name: "Routines", alert: one ? "high" : "", none: plans ? "No routine is planned." : "The routines couldn't be read.",
    label: one ? `${one.last_run!.status === "skipped" ? "Missed" : "Failed"}: ${one.name}` : soon.length ? `Next: ${clock(soon[0].r.next_run_at!, d.t)} ${soon[0].r.name}` : plans ? "Nothing planned" : "Routines: unknown",
    rows: [...bad.map(({ r, b }) => ({ key: `!${r.id}`, what: r.name, more: `${b.name}, ${lastRun(r)!.text}` })), ...soon.slice(0, 6).map(({ r, b }) => ({ key: r.id, what: r.name, more: `${b.name}, ${clock(r.next_run_at!, d.t)}` }))] };
}
/** The earliest time in the plans: once it is past they are read again. */
export const due = (plans: Around["plans"]) => Math.min(...Object.values(plans ?? {}).flat().flatMap((r) => (r.enabled && r.next_run_at) || []));

/** When each of the last 7 days began here, today at the end. A day isn't always 24 hours. */
export const days = (t: number) => { const d = new Date(t); return Array.from({ length: 7 }, (_, i) => +new Date(d.getFullYear(), d.getMonth(), d.getDate() - 6 + i)); };
/** How high each day stands on the screen in Business, up to 13 px. One alone is seen too, next to a day of a hundred. */
export function bars(jobs: Ended[]): [done: number, failed: number][] {
  const most = Math.max(1, ...jobs.map((j) => j.done + j.failed)), px = (n: number) => (n ? Math.max(1, Math.round((13 * n) / most)) : 0);
  return jobs.map(({ done, failed }) => { const f = Math.min(px(failed), done ? 12 : 13); return [done && Math.max(1, px(done + failed) - f), f]; });
}
/** What was finished and what failed, day by day: all the Bots together, and nobody's name. */
function daily({ t }: Data, jobs: Around["jobs"]): Thing {
  const say = ({ done, failed }: Ended) => `${done} done${failed ? `, ${failed} failed` : ""}`, name = (at: number, ago: number) => (ago < 2 ? ["Today", "Yesterday"][ago] : new Date(at).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }));
  const most = Math.max(1, ...(jobs ?? []).map((j) => j.done + j.failed)), last = jobs?.at(-1);
  return { id: "#jobs", name: "Last 7 days", alert: "", label: last ? `Today: ${say(last)}` : "Jobs by day: unknown", none: "The days couldn't be read.",
    rows: (jobs ?? []).map((j, i, all) => ({ key: j.from, what: name(j.from, all.length - 1 - i), more: say(j), bar: [(100 * j.done) / most, (100 * j.failed) / most] as [number, number] })).reverse() };
}

function backup(h: Health | null, t: number): Thing {
  const at = h?.backup?.lastAt, failed = h?.warnings.includes("backup_failed"), old = h?.warnings.includes("backup_old"), when = at ? clock(at, t) : "";
  return { id: "#backup", name: "Last backup", alert: failed ? "full" : old ? "high" : "", none: !h ? "The system's state couldn't be read." : h.backup ? "There is no backup yet." : "Backups are not set up.",
    label: failed ? "Backup failed" : old ? `Last backup: ${when}` : at ? `Backup: ${when}` : h ? "No backup yet" : "Backup: unknown",
    rows: [...(failed ? [{ key: "failed", what: "Last try", more: "Failed" }] : []), ...(at ? [{ key: "at", what: "Last good one", more: when }] : [])] };
}

/** The table: who is in the meeting and who speaks, or when the last one was. Never the question: it is your own words, and those stay in its window. */
function meeting({ talk, t }: Data, last: Around["meeting"]): Thing {
  const say = (label: string, rows: Thing["rows"] = [], none = ""): Thing => ({ id: "#meeting", name: "Meeting", label, alert: "", rows, none });
  if (talk) {
    const at = `turn ${talk.turn} of ${talk.turns}`, who = talk.bots.find((b) => b.id === talk.speaking)?.name;
    return say(who ? `${who} speaks, ${at}` : "Writing the minutes", [...talk.bots.map((b) => ({ key: b.id, what: b.name, more: b.id === talk.speaking ? `Speaking, ${at}` : "In the meeting" })), ...(who ? [] : [{ key: "minutes", what: "Minutes", more: "Being written" }])]);
  }
  if (last === undefined || last?.state === "running") return say("Meeting: unknown", [], "The meetings couldn't be read."); // at work, but who speaks isn't read yet
  if (!last) return say("No meeting yet", [], "There was no meeting yet.");
  const when = last.endedAt ? clock(last.endedAt, t) : "";
  return say(`Last meeting: ${when || STATE[last.state]}`, [{ key: "last", what: last.bots.map((b) => b.name).join(", "), more: [last.state === "done" ? "The minutes are ready" : `${STATE[last.state]}, without minutes`, when].filter(Boolean).join(", ") }]);
}

/** The parcel in the server room: only while there is an update that isn't installed. The armed one first: it is what installs next. */
function parcel(u: Around["update"]): Thing[] {
  const waiting = u?.state.armed, armed = waiting && !u!.fresh?.installed?.startsWith(waiting.commit) ? waiting : undefined, of = armed ?? (u?.fresh?.available ? u.fresh : null);
  if (!of) return [];
  const { count, commits } = of, phase = u!.state.phase, more = armed ? "It installs as soon as no Bot is working" : phase === "preparing" ? "Being built and tested" : phase === "installing" ? "Being installed" : "It waits for you to start it";
  return [{ id: "#update", name: "SuperBot update", label: `Update ${armed ? "ready" : "available"}${count ? `: ${plural(count, "change")}` : ""}`, alert: "", none: "",
    rows: [{ key: "state", what: armed ? "Ready" : "Not installed", more }, ...(commits ?? []).slice(0, 10).map((c) => ({ key: c.sha, what: c.subject, more: "" })), ...(commits ? ((count ?? 0) > 10 ? [{ key: "older", what: `And ${count! - 10} older`, more: "" }] : []) : [{ key: "unread", what: "What it brings", more: "It couldn't be read" }])] }];
}

/** How long the cats eat after a meal: the feeder tells when it gave one, not for how long it lasts. */
export const MEAL = 120_000;
export const eats = (feeder: { at: number | null } | null, t: number) => !!feeder?.at && Math.abs(t - feeder.at) < MEAL; // the server's clock may be ahead
function cats({ t }: Data, c: Around["cats"]): Thing[] {
  if (!c) return [];
  const at = c.feeder?.at, when = at ? clock(at, t) : "";
  return [{ id: "#cats", name: "The cats", alert: "", label: c.eat ? "The cats are eating" : at ? `Last meal: ${when}` : c.feeder ? "No meal yet" : "No feeder connected",
    rows: at ? [{ key: "at", what: "Last meal", more: when }] : [], none: c.feeder ? "Your feeder hasn't told a meal yet." : "They eat when a real feeder gives a meal. Connect yours in Settings." }];
}

/** Its card has the questions themselves, with their buttons: here only how many they are. */
const desk = ({ name, asks }: NonNullable<Around["you"]>): Thing => ({ id: "#you", name: "Your desk", label: asks ? `${name}: ${asks} to decide` : name, alert: asks ? "high" : "", rows: [], none: "" });

/** At most twelve: the feeder only with the cats on, the parcel only when there is one. Looking back only what is kept is there: the queue and what was finished. */
export const things = (v: View, a: Around): Thing[] => (v.past ? [queue(v.d, true), done(v, true)] : [...(a.you ? [desk(a.you)] : []), queue(v.d, a.board), quota(v.d, a.limits), system(a.health), next(v.d, a.plans), daily(v.d, a.jobs), backup(a.health, v.d.t), done(v, a.board), meeting(v.d, a.meeting), ...parcel(a.update), ...cats(v.d, a.cats), ...(a.company ? [{ id: "#company" as const, name: a.company, label: a.company, alert: "" as const, rows: [], none: "" }] : [])]);

export interface Absence { from: number; groups: { name: string; /** `task`: it opens it, else its Bot's card. */ rows: { key: string | number; bot: string; what: string; more: string; /** Why it stands still. */ why?: string; task: number | null }[] }[] }
type Row = Absence["groups"][number]["rows"][number];
/** What both cards have: who is on show, what needs you now, and what ended in the period. */
function told(p: Past, v: View) {
  const shown = (x: { bot: string }) => v.bots.some((b) => b.id === x.bot), who = (id: string, at: number) => `${named(v.d, id)}, ${clock(at, v.d.t)}`;
  const asks: Row[] = v.d.now.open.filter(shown).map((c) => ({ key: c.id, bot: c.bot, what: c.title, more: who(c.bot, c.at), task: null }));
  const ended = (st: "done" | "fail") => p.jobs.filter((j) => j.st === st && j.end! > p.of.from && j.end! <= p.of.to && !j.dismissed && shown(j) && (st === "fail" || j.task !== null)).sort((a, b) => b.end! - a.end!);
  return { shown, asks, ended, row: (j: Job): Row => ({ key: j.key, bot: j.bot, what: j.title, more: who(j.bot, j.end!), task: j.task }) };
}
/** While you were away: what waits for you now, what failed and what was finished. null: nothing of that. */
export function absence(p: Past, v: View): Absence | null {
  const { asks, ended, row } = told(p, v);
  const groups = [{ name: "Needs you", rows: asks }, { name: "Failed", rows: ended("fail").map(row) }, { name: "Finished", rows: ended("done").map(row) }].filter((g) => g.rows.length);
  return groups.length ? { from: p.of.from, groups } : null;
}

/** What a review said that stops the work. */
export const VERDICT: Record<string, string> = { changes: "asked for changes", blocked: "asked for a decision" };
/** The day of a stand-up begins at 5: who works late is still in the old one. */
export const newDay = (last: number | undefined, now: number) => last === undefined || new Date(last - 5 * 3_600_000).toDateString() !== new Date(now - 5 * 3_600_000).toDateString();
/** What its card is called at that time. */
export const morningName = (t: number) => (new Date(t).getHours() < 12 ? "This morning" : "Today");
/** This morning: what waits for you now, what stands still and why, and what was finished. What went wrong and went on (a Retry, the fixes a review asked for)
 *  isn't still; a job that only waits for the one before it isn't either. */
export function morning(p: Past, v: View): Absence {
  const { shown, asks, ended, row } = told(p, v), by = new Map([...p.tasks, ...v.d.tasks].map((k) => [k.id, k])), first = (s: string) => s.trim().split("\n")[0];
  const root = (id: number): number => { const up = by.get(id)?.continues; return up != null && up < id ? root(up) : id; };
  const wentOn = (id: number, ...of: number[]) => { const roots = of.map(root); return [...by.values()].some((x) => x.id > id && x.continues != null && x.status !== "cancelled" && roots.includes(root(x.id))); };
  const why = (j: Job) => {
    const k = by.get(j.task ?? 0), back = VERDICT[k?.verdict?.code ?? ""];
    if (j.st === "fail") return k && wentOn(k.id, k.id) ? "" : `Failed${j.error ? `: ${first(j.error)}` : ""}`;
    return k && back && !wentOn(k.id, k.id, k.after ?? k.id) ? `${back.charAt(0).toUpperCase()}${back.slice(1)}${k.verdict!.note ? `: ${first(k.verdict!.note)}` : ""}` : "";
  };
  const done = ended("done"), still = [...ended("fail"), ...done].sort((a, b) => b.end! - a.end!).map((j): Row => ({ ...row(j), why: why(j) })).filter((r) => r.why), keys = new Set(still.map((r) => r.key));
  const queue = inOrder(v.d.tasks.filter((k) => k.status === "queued" && shown(k) && !ahead(k, v.d))).map((k): Row => ({ key: `t${k.id}`, bot: k.bot, what: k.title || `Task #${k.id}`, more: named(v.d, k.bot), why: `Not started: ${waits(k, v.d)}`, task: k.id })); // no title: its text is the prompt, and that stays out of here
  return { from: p.of.from, groups: [{ name: "Needs you", rows: asks }, { name: "Stopped", rows: [...still, ...queue] }, { name: "Finished", rows: done.filter((j) => !keys.has(j.key)).map(row) }].filter((g) => g.rows.length) };
}
