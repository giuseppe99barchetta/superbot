// One request in the Office (ADR 0030): who has it now, who comes next and where it stands still, as a plain function of (data, time): no DOM,
// no timer, no request. A request is its thread: the server says of each job, chat run and question which one it belongs to. Nothing is guessed.
import type { Job } from "./bridge.ts";
import type { Task } from "./types.ts";
import { jobState, STATES, type Data } from "./office.ts";
import { inOrder, waits } from "./officethings.ts";
import { duration, hhmm, shortly } from "./format.ts";

export interface Step { key: string; bot: string; /** null: no task to open. */ task: number | null; what: string; more: string }
export interface Flow { /** In one line. */ said: string; tone: "" | "you" | "fail"; now: Step[]; next: Step[]; /** Over, well or not, the last one first. */ done: Step[]; /** Over too, but not listed. */ earlier: number; /** Who has it or will. */ team: Set<string> }

const MOST = 5;
/** Its card, next to those of the Bots and of the things. */
export const cardOf = (thread: number) => `#r${thread}`;
export const threadOf = (id: string | null) => (id && /^#r\d+$/.test(id) ? +id.slice(2) : null);

/** What a review said that stops the work; "" if it doesn't. */
const VERDICT: Record<string, string> = { changes: "asked for changes", blocked: "asked for a decision" };
const sentBack = (k: Task | undefined) => (k?.status === "done" && VERDICT[k.verdict?.code ?? ""]) || "";

/** null: nothing of it is known. */
export function flow(thread: number, d: Data): Flow | null {
  const mine = (j: Job) => j.thread === thread, task = (id: number | null) => d.tasks.find((k) => k.id === id), name = (id: string) => d.bots.find((b) => b.id === id)?.name ?? "A Bot";
  const running = d.now.running.filter(mine).sort((a, b) => Number(a.task === null) - Number(b.task === null)), all = d.now.ended.filter(mine), jobs = all.filter((j) => j.task !== null), over = jobs.length ? jobs : all /* only an answer in the chat */, asks = d.now.open.filter((c) => c.thread === thread);
  const queued = inOrder(d.tasks.filter((k) => k.status === "queued" && k.thread === thread));
  if (!running.length && !queued.length && !over.length && !asks.length) return null;
  const step = (j: Job, more: string): Step => ({ key: j.key, bot: j.bot, task: j.task, what: j.task === null ? "In its chat" : task(j.task)?.title || `Task #${j.task}`, more }); // no title: its text is the prompt, and that stays out of here

  const now = [
    ...asks.filter((c) => !running.some((j) => j.bot === c.bot)).map((c): Step => ({ key: `q${c.id}`, bot: c.bot, task: null, what: c.title, more: `Needs you, ${shortly(d.t - c.at)}` })),
    ...running.map((j) => { const b = d.bots.find((x) => x.id === j.bot), c = asks.find((x) => x.bot === j.bot); return step(j, c ? `Needs you, ${shortly(d.t - c.at)}` : `${STATES[b ? jobState(j, b, d) : "working"][1]}, started ${shortly(d.t - j.start!)} ago`); }), // not "Testing, 38m": in the bubble that is how long it tests
  ].sort((a, b) => Number(b.bot === asks[0]?.bot) - Number(a.bot === asks[0]?.bot)); // who waits for you comes first: the view goes there
  const next = queued.map((k): Step => ({ key: `t${k.id}`, bot: k.bot, task: k.id, what: k.title || `Task #${k.id}`, more: waits(k, d) }));
  const ended = (j: Job) => { const at = hhmm(j.end!), back = sentBack(task(j.task)); return j.st === "fail" ? `failed at ${at}${j.error ? `: ${j.error.split("\n")[0]}` : ""}` : j.st === "stop" ? `cancelled at ${at}` : `${back ? `${back}, ` : ""}${j.start ? `${duration(j.end! - j.start).replace(/ \d+s$/, "")}, ` : ""}ended ${at}`; };
  /** What went wrong and didn't go on: since then that Bot did nothing more of it, and nobody reviewed it again. */
  const stuck = over.find((j) => (j.st === "fail" || sentBack(task(j.task))) && !over.some((x) => (x.bot === j.bot || task(x.task)?.verdict) && (x.start ?? 0) >= j.end!));

  const names = (l: Step[]) => { const all = [...new Set(l.map((s) => name(s.bot)))]; return all.length > 2 ? `${all[0]}, ${all[1]} and ${all.length - 2} more` : all.join(" and "); }, have = (l: Step[]) => `${names(l)} ${new Set(l.map((s) => s.bot)).size > 1 ? "have" : "has"} it`;
  const said = asks.length ? `${name(asks[0].bot)} waits for you` : now.length ? `${have(now)}${next.length ? `, then ${name(next[0].bot)}` : ""}` : next.length ? `${name(next[0].bot)} is next, ${next[0].more}`
    : `Nothing is open. ${!stuck ? `The last job ${over[0].st === "stop" ? "was cancelled at" : "ended"} ${hhmm(over[0].end!)}` : `${name(stuck.bot)} ${stuck.st === "fail" ? `failed at ${hhmm(stuck.end!)}` : sentBack(task(stuck.task))}`}`;
  return { said, tone: asks.length ? "you" : !now.length && !next.length && stuck ? "fail" : "", now, next, done: over.slice(0, MOST).map((j) => step(j, ended(j))), earlier: Math.max(0, over.length - MOST), team: new Set([...now, ...next].map((s) => s.bot)) };
}
