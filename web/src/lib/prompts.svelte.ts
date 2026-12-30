// Saved prompts, per Bot: read once per Bot, kept here. The Composer offers them after a "/", Details manages them.
import * as api from "./api.ts";
import type { Prompt } from "./types.ts";

export const prompts = $state<Record<string, Prompt[] | "loading" | "failed" | undefined>>({});
const byName = (a: Prompt, b: Prompt) => a.name.localeCompare(b.name);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function loadPrompts(botId: string, again = false) {
  if (!again && prompts[botId]) return;
  prompts[botId] = "loading";
  try { prompts[botId] = await api.getPrompts(botId); } catch { prompts[botId] = "failed"; } // an older server has none: no popup
}
export const promptsOf = (botId: string | null | undefined) => { const l = botId ? prompts[botId] : undefined; return Array.isArray(l) ? l : []; };

/** What the field says before the server does: letters, digits, "-" and "_", 1 to 40 (it is typed after a "/"). */
export const NAME_RULE = "Use 1 to 40 letters, digits, - or _ (no spaces).";
export const validName = (n: string) => /^[A-Za-z0-9_-]{1,40}$/.test(n);

/** The word after the first "/" when the whole field is exactly "/word" (no space, no line, not "//"); else null. */
export const slashWord = (text: string) => /^\/([\w-]*)$/.exec(text)?.[1] ?? null;

/** Names that start with the word first, then those that contain it; at most 8. Case does not matter. */
export function filterPrompts(list: Prompt[], word: string): Prompt[] {
  const w = word.toLowerCase();
  const starts = list.filter((p) => p.name.toLowerCase().startsWith(w)), has = list.filter((p) => !p.name.toLowerCase().startsWith(w) && p.name.toLowerCase().includes(w));
  return [...starts, ...has].slice(0, 8);
}
/** First non-empty line, for the popup. */
export const preview = (text: string) => text.split("\n").find((l) => l.trim())?.trim() ?? "";

function check(name: string | undefined, text: string | undefined) {
  if (name !== undefined && !validName(name)) throw new Error(NAME_RULE);
  if (text !== undefined && (!text.trim() || [...text].length > 20_000)) throw new Error("The text must be 1 to 20,000 characters.");
}
/** All three throw the server's message (409: the name is taken). */
export async function savePrompt(botId: string, name: string, text: string) {
  check(name, text);
  const p = await api.createPrompt(botId, name, text);
  const l = promptsOf(botId);
  prompts[botId] = [...l.filter((x) => x.id !== p.id), p].sort(byName);
  return p;
}
/** `was`: the prompt as the user started from it. Changed since: the list is read again and this throws, with theirs. */
export async function editPrompt(botId: string, id: number, patch: { name?: string; text?: string }, was?: Prompt) {
  check(patch.name, patch.text);
  let p: Prompt;
  try { p = await api.patchPrompt(id, was ? { ...patch, was: { name: was.name, text: was.text } } : patch); }
  catch (err) {
    if (!was || (err as { status?: number }).status !== 409) throw err;
    const list = await api.getPrompts(botId), theirs = list.find((x) => x.id === id);
    if (!theirs || (theirs.name === was.name && theirs.text === was.text)) throw err; // another reason, such as a taken name
    prompts[botId] = list;
    throw Object.assign(new Error(`${msg(err)} Theirs is now /${theirs.name}: “${theirs.text.slice(0, 300)}”. Save again to replace it with yours.`), { theirs });
  }
  prompts[botId] = promptsOf(botId).map((x) => (x.id === id ? p : x)).sort(byName);
  return p;
}
export async function removePrompt(botId: string, id: number) {
  try { await api.deletePrompt(id); } catch (err) { if ((err as { status?: number }).status !== 404) throw new Error(msg(err)); } // already gone is fine
  prompts[botId] = promptsOf(botId).filter((x) => x.id !== id);
}
