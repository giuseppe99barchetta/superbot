// Unsaved editor text, kept while the page is open, so leaving a view never loses it. An entry exists only while the text differs.
import type { LineComment } from "./changes.ts";

/** Per Bot. `before` is the memory the edit started from: the server refuses the save when it changed meanwhile. */
export const memoryDraft = $state<Record<string, { before: string; text: string }>>({});
/** Per task: the comments on its changes, not sent yet. */
export const lineComments = $state<Record<number, LineComment[]>>({});
/** Per file copy in Files. */
export const fileDraft = $state<Record<string, string>>({});
