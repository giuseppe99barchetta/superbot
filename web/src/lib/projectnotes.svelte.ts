// The notes of one project as they are being written: saved a moment after the last key, one request at a time. What isn't
// on the server yet is also kept in this browser, so leaving the page, a reload or no network lose nothing.
import { newClientId, store } from "./store.svelte.ts";
import type { Project } from "./workspace.ts";

const PAUSE = 500;
/** An unsaved text as a page left it. `at` tells one writing from the next; `from`: the older ones it grew out of, by key. */
type Draft = { text: string; base: string; at: number; from: Record<string, number> };
function read(key: string): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(key) ?? "null");
    return typeof d?.text === "string" && typeof d.base === "string" ? { ...d, from: d.from ?? {} } : null;
  } catch { return null; }
}

export class ProjectNotes {
  text = $state("");
  st = $state<"" | "saving" | "saved" | "failed">("");
  error = $state("");
  kept = $state(true); // what isn't saved is also in this browser
  /** What the server has instead of the text this one was written from: nothing is saved until the user chooses. */
  theirs = $state<string | null>(null);
  #base = $state(""); // the server's text this one was written from
  #timer: ReturnType<typeof setTimeout> | undefined;
  #busy = $state(false);
  #from: Draft["from"] = {};
  #left: string[] = []; // drafts found here at the start, of this page before a reload or of another one
  readonly id: string;
  readonly #key: string; // its own: another page never writes there
  constructor(p: Project) {
    this.id = p.id;
    this.#key = `notes:${p.id}:${newClientId()}`;
    this.text = this.#base = p.notes;
    try {
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i)!; if (k.startsWith(`notes:${p.id}:`)) this.#left.push(k); }
    } catch { /* none can be read */ }
    // Another page took this text over and settled it. This one is still here, with its own: it stays kept.
    globalThis.addEventListener?.("storage", (e) => { if (e.key === this.#key && e.newValue === null) this.#keep(); });
    void this.save();
  }

  /** The project was read again: a text nobody is changing here follows it. */
  follow(p: Project) {
    if (!this.#busy && this.text === this.#base) this.text = this.#base = p.notes;
  }
  write(text: string) {
    this.text = text;
    this.#keep();
    clearTimeout(this.#timer);
    if (this.theirs === null) this.#timer = setTimeout(() => void this.save(), PAUSE);
  }
  #keep() {
    try {
      if (this.text !== this.#base) localStorage.setItem(this.#key, JSON.stringify({ text: this.text, base: this.#base, at: Date.now(), from: this.#from } satisfies Draft));
      else {
        localStorage.removeItem(this.#key);
        for (const [key, at] of Object.entries(this.#from)) if (read(key)?.at === at) localStorage.removeItem(key); // not what was written there since
        this.#from = {};
      }
      this.kept = true;
    } catch { this.kept = false; }
  }
  /** Goes on with the newest draft left here, if any. */
  #recover() {
    const all = this.#left.map((key) => ({ key, d: read(key) })).filter((x): x is { key: string; d: Draft } => !!x.d);
    const old = (x: { key: string; d: Draft }) => all.some((o) => o.d.from[x.key] === x.d.at);
    const next = all.filter((x) => !old(x)).sort((x, y) => y.d.at - x.d.at)[0];
    if (!next) return false;
    this.#left = this.#left.filter((k) => k !== next.key && next.d.from[k] === undefined);
    this.text = next.d.text; this.#base = next.d.base;
    this.#from = { ...next.d.from, [next.key]: next.d.at };
    return true;
  }
  async save() {
    clearTimeout(this.#timer);
    if (this.#busy || this.theirs !== null) return;
    this.#busy = true;
    while (this.theirs === null && (this.text !== this.#base || this.#recover())) { // again for what was written during a save
      const sent = this.text;
      this.st = "saving";
      try {
        let other = "";
        // By the words, not the revision: a restored backup takes that back.
        const saved = await store.editProject(this.id, (p) => (p.notes === this.#base || p.notes === sent ? { notes: sent } : ((other = p.notes), null)));
        if (saved) { this.#base = sent; this.st = "saved"; }
        else { this.theirs = other; this.st = ""; }
        this.#keep();
      } catch (err) { this.st = "failed"; this.error = err instanceof Error ? err.message : String(err); this.#keep(); break; }
    }
    this.#busy = false;
  }
  #settle() { this.#base = this.theirs ?? this.#base; this.theirs = null; }
  keepMine() { this.#settle(); this.#keep(); return this.save(); }
  takeTheirs() { this.#settle(); this.text = this.#base; this.st = ""; this.#keep(); return this.save(); }
}

const open = new Map<string, ProjectNotes>();
/** Always the same one for a project: its unsaved text outlives the page that shows it. */
export function notesOf(p: Project): ProjectNotes {
  let n = open.get(p.id);
  if (!n) open.set(p.id, (n = new ProjectNotes(p)));
  return n;
}
