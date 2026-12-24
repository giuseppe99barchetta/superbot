// Comments on the lines a task changed, and the text they become for its Bot.
import type { ChangeLine } from "./types.ts";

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
