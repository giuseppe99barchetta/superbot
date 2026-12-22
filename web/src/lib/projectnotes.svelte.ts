// The notes of one project as they are being written: saved a moment after the last key, one request at a time. What isn't
// on the server yet is also kept in this browser, so leaving the page, a reload or no network lose nothing.
import { store } from "./store.svelte.ts";
import type { Project } from "./workspace.ts";

const PAUSE = 500;

export class ProjectNotes {
  text = $state("");
  st = $state<"" | "saving" | "saved" | "failed">("");
  error = $state("");
  /** What someone else wrote meanwhile: nothing is saved until the user chooses. */
  theirs = $state<string | null>(null);
  #base = $state(""); // the server's text this one was written from
  #revision = 0; // where #base was read
  #theirs = 0; // where `theirs` was
  #timer: ReturnType<typeof setTimeout> | undefined;
  #busy = $state(false);
  readonly id: string;
  constructor(p: Project) {
    this.id = p.id;
    this.text = this.#base = p.notes;
    this.#revision = p.revision;
    try {
      const kept = JSON.parse(localStorage.getItem(this.#key) ?? "null");
      if (typeof kept?.text === "string" && typeof kept.base === "string") { this.text = kept.text; this.#base = kept.base; this.#revision = Number(kept.revision) || 0; }
    } catch { /* nothing kept */ }
    if (this.text !== this.#base) void this.save();
  }
  get #key() { return `notes:${this.id}`; }

  /** The project was read again: a text nobody is changing here follows it. */
  follow(p: Project) {
    if (this.#busy || p.revision <= this.#revision || this.text !== this.#base) return;
    this.#revision = p.revision;
    this.text = this.#base = p.notes;
  }
  write(text: string) {
    this.text = text;
    this.#keep();
    clearTimeout(this.#timer);
    if (this.theirs === null) this.#timer = setTimeout(() => void this.save(), PAUSE);
  }
  #keep() {
    try {
      if (this.text !== this.#base) localStorage.setItem(this.#key, JSON.stringify({ text: this.text, base: this.#base, revision: this.#revision }));
      else localStorage.removeItem(this.#key);
    } catch { /* not kept here */ }
  }
  async save() {
    clearTimeout(this.#timer);
    if (this.#busy || this.theirs !== null) return;
    this.#busy = true;
    while (this.text !== this.#base && this.theirs === null) { // again for what was written during a save
      const sent = this.text;
      this.st = "saving";
      try {
        let other: Project | null = null;
        // What the app read before #base is no news: the server tells if it is old.
        const saved = await store.editProject(this.id, (p) => (p.revision <= this.#revision || p.notes === this.#base || p.notes === sent ? { notes: sent } : ((other = p), null)));
        if (saved) { this.#base = sent; this.#revision = saved.revision; this.st = "saved"; }
        else { const o = other as Project | null; this.theirs = o!.notes; this.#theirs = o!.revision; this.st = ""; }
        this.#keep();
      } catch (err) { this.st = "failed"; this.error = err instanceof Error ? err.message : String(err); break; }
    }
    this.#busy = false;
  }
  #settle() { this.#base = this.theirs ?? this.#base; this.#revision = this.#theirs; this.theirs = null; }
  keepMine() { this.#settle(); this.#keep(); return this.save(); }
  takeTheirs() { this.#settle(); this.text = this.#base; this.st = ""; this.#keep(); }
}

const open = new Map<string, ProjectNotes>();
/** Always the same one for a project: its unsaved text outlives the page that shows it. */
export function notesOf(p: Project): ProjectNotes {
  let n = open.get(p.id);
  if (!n) open.set(p.id, (n = new ProjectNotes(p)));
  return n;
}
