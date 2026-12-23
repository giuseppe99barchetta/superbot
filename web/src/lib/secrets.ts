// Keys saved from the app (ADR 0027): what the dialog accepts. The server checks again (server/src/secrets.rs).
export interface Secret { name: string; bots: string[]; /** ms; null: not known. */ savedAt: number | null }

export const MAX_VALUE = 4096;
/** As it is typed: capitals, and _ for what usually joins words. Same length, so the caret can stay where it is. */
export const shape = (name: string) => name.replace(/[a-z]/g, (c) => c.toUpperCase()).replace(/[\s-]/g, "_");
/** What is wrong with it, or "". */
export function nameError(name: string): string {
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(name)) return "Use 2 to 64 capitals, digits and _, starting with a letter.";
  return /^(PATH|HOME|LD_.*|BOT_.*)$/.test(name) ? "This name is reserved." : "";
}
/** The field would join the lines without a word, so a text with more than one is refused before. */
export const oneLine = (text: string) => !/[\r\n\u2028\u2029]/.test(text.trim());
/** The draft with the news for the Bot on a line of its own at the end. Only the name. */
export const tell = (draft: string, name: string) => `${draft}${draft && !draft.endsWith("\n") ? "\n" : ""}Secret saved: ${name} (use it with botctl secret run)`;
