// What the chat's message actions need, as plain functions (Chat.svelte, Palette).
import type { Message, TaskStatus } from "./types.ts";

/** A message as a Markdown quote: `> ` on every line, at most 20, then `> …`. */
export function quote(text: string): string {
  const lines = text.trim().split("\n");
  const shown = lines.slice(0, 20).map((l) => `> ${l}`.trimEnd());
  return (lines.length > 20 ? [...shown, "> …"] : shown).join("\n");
}

/** Where Retry shows and what it sends again: the last user message nobody answered, or the last answer that failed
 *  (then the user's message it answered; none if that was a result, a routine, or isn't loaded: never another request).
 *  Never while the Bot works. */
export function retryTarget(list: Message[] | undefined, working: boolean): { id: number; text: string; thread: number } | null {
  if (!list || working) return null;
  const chat = list.filter((m) => m.role === "user" || m.role === "bot");
  const last = chat.at(-1);
  if (last?.role === "user") return { id: last.id, text: last.text, thread: last.thread };
  if (last?.role === "bot" && last.error) {
    const asked = chat.find((m) => m.role === "user" && m.id === last.replyTo);
    return asked ? { id: last.id, text: asked.text, thread: asked.thread } : null;
  }
  return null;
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
