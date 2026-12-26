// Threads in the chat (ADR 0020), as plain functions: which rows go together, which fold into "N steps", what a thread is doing.
// A thread's id is the id of the message that opened it; the server says which one each message belongs to, nothing is guessed.
import type { Bot, Message, Thread } from "./types.ts";
import { parseAttachments } from "./workspace.ts";

export const WORD = { wait: "Needs you", work: "Working", next: "Up next", done: "Closed" } as const;
export type ThreadState = keyof typeof WORD;

/** "Up next": nothing works on it, and the chat it was opened in is busy with another one, so its message waits for its turn. */
export function stateOf(t: Thread, owner: Pick<Bot, "working" | "thread" | "aside"> | undefined): ThreadState {
  if (t.state === "waits") return "wait";
  if (t.state === "closed") return "done";
  return !t.openTasks && !owner?.aside?.some((x) => x.thread === t.id) && owner?.working && owner.thread != null && owner.thread !== t.id ? "next" : "work";
}

const RANK: Record<ThreadState, number> = { wait: 0, work: 1, next: 1, done: 2 };
/** Needs you, then open, then closed; in each the last active first (the server's order). */
export const ordered = <T extends { st: ThreadState }>(list: T[]): T[] => [...list].sort((a, b) => RANK[a.st] - RANK[b.st]);

/** Colours in rotation, in the order of the requests. A thread keeps the one it got: new ones go on from there. */
export function colors(prev: Record<number, number>, ids: number[]): Record<number, number> {
  const all = { ...prev };
  let n = Object.keys(all).length;
  for (const id of [...ids].sort((a, b) => a - b)) all[id] ??= (n++ % 5) + 1;
  return all;
}

/** As botd's titles: a long line ends at a word, with "…". */
function short(line: string): string {
  if (line.length <= 80) return line;
  const head = line.slice(0, 80), words = head.replace(/\s+\S{0,39}$/, "");
  return `${words === head ? line.slice(0, 79) : words}…`;
}

/** A name for a thread the list doesn't have (a routine's, or an old one): the first line of its first message. */
export function titleOf(m: Message | undefined): string {
  if (!m) return "Earlier thread";
  const u = parseAttachments(m.text);
  const line = u.text.split("\n").find((l) => l.trim() && !l.startsWith(">"))?.trim() || u.items.map((i) => i.name).join(", ");
  return short(m.role === "routine" ? line.split(": ")[0] : line) || "Earlier thread";
}

/** The messages that fold: what happened between a request and its answer. Never the user's words, a card or an error,
 *  nor the last bubble of a turn. Of a routine also its own answer: it runs by itself. */
export function folded(list: Message[]): Set<number> {
  const last = new Map<number, number>(), routines = new Set<number>();
  for (const m of list) {
    if (m.role === "bot" && !m.progress && m.replyTo != null) last.set(m.replyTo, m.id);
    if (m.role === "routine") routines.add(m.thread);
  }
  const users = new Set(list.filter((m) => m.role === "user").map((m) => m.id));
  return new Set(list.filter((m) => {
    if (m.role === "user" || m.error || m.question) return false;
    if (m.role !== "bot" || m.progress) return true;
    if (routines.has(m.thread)) return m.replyTo == null || !users.has(m.replyTo);
    return m.replyTo != null && last.get(m.replyTo) !== m.id;
  }).map((m) => m.id));
}

export interface Block { key: number; steps: boolean; rows: Message[] }
export interface Segment { key: string; thread: number; routine: boolean; day: number | null; blocks: Block[]; live: boolean }

/** The chat in time order, cut where the thread or the day changes; in each piece the folded rows next to each other are
 *  one block. One step alone stays written in full, unless it is a result: those are long. `live`: the thread the Bot is writing in now (undefined: it isn't);
 *  `cut`: a message that starts a new piece anyway; `split` false: threads don't cut. */
export function segments(list: Message[], fold: Set<number>, { live, cut, split = true }: { live?: number; cut?: number; split?: boolean } = {}): Segment[] {
  const out: Segment[] = [], day = (ts: number) => new Date(ts).toDateString();
  const routines = new Set(list.filter((m) => m.role === "routine").map((m) => m.thread));
  const open = (thread: number, key: string, at: number | null): Segment => {
    const s = { key, thread, routine: routines.has(thread), day: at, blocks: [], live: false };
    out.push(s);
    return s;
  };
  let prev: Message | undefined;
  for (const m of list) {
    const newDay = !prev || day(prev.at) !== day(m.at);
    let s = out.at(-1);
    if (!s || newDay || m.id === cut || (split && s.thread !== m.thread)) s = open(m.thread, `${m.id}`, newDay ? m.at : null);
    const steps = fold.has(m.id), b = s.blocks.at(-1);
    if (b && b.steps === steps) b.rows.push(m);
    else s.blocks.push({ key: m.id, steps, rows: [m] });
    prev = m;
  }
  for (const s of out) if (!s.routine) for (const b of s.blocks) if (b.rows.length === 1 && b.rows[0].role !== "reply") b.steps = false;
  if (live !== undefined) (out.at(-1)?.thread === live ? out.at(-1)! : open(live, "live", null)).live = true;
  return out;
}
