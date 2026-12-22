// Notes to a Bot at work (ADR 0021): what the page says about them.
import type { Note } from "./types.ts";

/** Unsent, one per run: it outlives the component, and `clientId` makes a second try the same note. */
export interface NoteDraft { bot: string; text: string; open: boolean; busy?: boolean; clientId?: string; error?: string; /** no answer came: the server may have it */ unsure?: boolean; /** its run ended first */ late?: boolean; /** it can't read notes any more, only wait or restart */ choose?: boolean }
export type NoteMode = Note["mode"];
export const MAX_NOTE = 4000;

/** Where a note is. "Read" only when the harness said so. */
export function noteState(n: Note, running: boolean): string {
  if (n.state === "missed") return "Didn't reach it";
  if (n.state === "read") return running ? "Read, still working" : "Read";
  if (n.next != null) return "Goes on in";
  if (n.mode === "after") return "Waits for this run to end";
  if (n.mode === "restart") return "Stopping, then it starts again with this";
  return running ? "Sent, not read yet" : "Sent";
}
