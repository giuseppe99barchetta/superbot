// Which tasks have changes to show, the comments on their lines, and the text those become for the Bot.
import type { ChangeLine, Task } from "./types.ts";

/** Of the tasks `of` picks, those whose changes can be shown (the server's rule, `changes::folder`): started, in the folder made
 *  for them or for the task they go on with. One for each such folder, the last that worked there; the newest first. */
export function changed(all: Task[], of: (t: Task) => boolean): Task[] {
  const by = new Map(all.map((t) => [t.id, t])), last = new Map<number, Task>();
  for (const t of all) {
    let first = t;
    for (let up; first.continues !== null && (up = by.get(first.continues)); ) first = up;
    if (first.repo && first.dir === t.dir && t.startedAt && of(t) && t.id > (last.get(first.id)?.id ?? 0)) last.set(first.id, t);
  }
  return [...last.values()].sort((a, b) => b.id - a.id);
}

export interface LineComment { path: string; line: number; /** A line that was removed: its number is the one before. */ gone: boolean; code: string; text: string }

export const at = (l: ChangeLine) => ({ line: (l.k === "-" ? l.old : l.new) ?? 0, gone: l.k === "-" });
export const same = (c: LineComment, path: string, l: ChangeLine) => { const a = at(l); return c.path === path && c.line === a.line && c.gone === a.gone; };
export const MAX_COMMENT = 2000;
/** What the server takes. */
export const MAX_FIX = 20_000;

/** File and line, the line itself, then the comment. By file and line, whatever the order they were written in. */
export function fixText(list: LineComment[]): string {
  return [...list].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line))
    .map((c) => `${c.path}:${c.line}${c.gone ? " (a line you removed)" : ""}\n> ${c.code.trim().slice(0, 300) || "(empty line)"}\n${c.text.trim()}`).join("\n\n");
}
