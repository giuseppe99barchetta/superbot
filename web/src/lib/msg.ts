// What the chat's message actions need, as plain functions (Chat.svelte, Palette).
import type { Message, TaskStatus } from "./types.ts";

/** A message as a Markdown quote: `> ` on every line, at most 20, then `> …`. */
export function quote(text: string): string {
  const lines = text.trim().split("\n");
  const shown = lines.slice(0, 20).map((l) => `> ${l}`.trimEnd());
  return (lines.length > 20 ? [...shown, "> …"] : shown).join("\n");
}

/** Where Retry shows (the message's id) and the user's message it sends again: the last one nobody answered, and each whose
 *  last answer failed (none if that was to a result, a routine, or something not loaded: never another request).
 *  Not one that went again already, and never while the Bot works. */
export function retries(list: Message[] | undefined, working: boolean): Map<number, Message> {
  const out = new Map<number, Message>();
  if (!list || working) return out;
  const chat = list.filter((m) => m.role === "user" || m.role === "bot"), last = chat.at(-1);
  if (last?.role === "user") out.set(last.id, last);
  for (const q of chat) {
    if (q.role !== "user") continue;
    const answer = chat.filter((m) => m.role === "bot" && m.replyTo === q.id).at(-1);
    if (answer?.error && !chat.some((m) => m.role === "user" && m.id > q.id && m.thread === q.thread && m.text === q.text)) out.set(answer.id, q);
  }
  return out;
}

/** What came since the user's last visit, oldest first: where a chat with something unread opens. */
export const newSince = (list: Message[], seenAt: number) => list.filter((m) => m.at > seenAt && m.role !== "user" && !m.progress);

/** The progress line of task #N in the chat: a spinner only while the task is open; a still icon once it ended;
 *  a neutral one when the task is unknown (old, archived, not loaded yet), never a spinner. */
export function progressLine(status: TaskStatus | undefined): { spin: boolean; icon: "check" | "close" | "info"; text: string } {
  if (status === "queued" || status === "running") return { spin: true, icon: "info", text: status === "queued" ? "queued" : "progress" };
  if (status === "done") return { spin: false, icon: "check", text: "done" };
  if (status === "failed" || status === "cancelled" || status === "interrupted") return { spin: false, icon: "close", text: status };
  return { spin: false, icon: "info", text: "progress" };
}
