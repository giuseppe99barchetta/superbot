// What the chat's message actions need, as plain functions (Chat.svelte, Palette).
import type { Message, TaskStatus } from "./types.ts";

/** A message as a Markdown quote: `> ` on every line, at most 20, then `> …`. */
export function quote(text: string): string {
  const lines = text.trim().split("\n");
  const shown = lines.slice(0, 20).map((l) => `> ${l}`.trimEnd());
  return (lines.length > 20 ? [...shown, "> …"] : shown).join("\n");
}

/** Where Retry shows and what it sends again: the last user message nobody answered, or the last answer that failed
 *  (then the user message before it). Never while the Bot works. */
export function retryTarget(list: Message[] | undefined, working: boolean): { id: number; text: string; thread: number } | null {
  if (!list || working) return null;
  const chat = list.filter((m) => m.role === "user" || m.role === "bot");
  const last = chat.at(-1);
  if (last?.role === "user") return { id: last.id, text: last.text, thread: last.thread };
  if (last?.role === "bot" && last.error) {
    const users = chat.filter((m) => m.role === "user"); // what it answered: with several threads, not always the last one
    const asked = users.find((m) => m.id === last.replyTo) ?? users.at(-1);
    return asked ? { id: last.id, text: asked.text, thread: asked.thread } : null;
  }
  return null;
}

/** The progress line of task #N in the chat: a spinner only while the task is open; a still icon once it ended;
 *  a neutral one when the task is unknown (old, archived, not loaded yet), never a spinner. */
export function progressLine(status: TaskStatus | undefined): { spin: boolean; icon: "check" | "close" | "info"; text: string } {
  if (status === "queued" || status === "running") return { spin: true, icon: "info", text: status === "queued" ? "queued" : "progress" };
  if (status === "done") return { spin: false, icon: "check", text: "done" };
  if (status === "failed" || status === "cancelled" || status === "interrupted") return { spin: false, icon: "close", text: status };
  return { spin: false, icon: "info", text: "progress" };
}
