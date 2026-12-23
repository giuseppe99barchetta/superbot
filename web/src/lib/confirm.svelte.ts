// One confirm dialog for the whole app, in its own look (ConfirmDialog.svelte shows it).
// Buttons say what they do ("Delete Bot"), not OK/Cancel. Esc, the backdrop and Cancel all answer false.
export interface Ask { title: string; text?: string; /** Ours, never the Bot's words: shown apart from `text`, so no text can pass for it. */ note?: string; ok: string; cancel?: string; danger?: boolean }
type Pending = Ask & { done: (yes: boolean) => void };

class ConfirmState { req = $state<Pending | null>(null); }
export const confirmState = new ConfirmState();

/** Resolves true only when the user picks the action. A second ask answers the first one false. */
export function ask(a: Ask): Promise<boolean> {
  confirmState.req?.done(false);
  return new Promise((done) => { confirmState.req = { ...a, done }; });
}

/** How long an approval for the whole request lasts: the server's `WORK_DAYS` (db.rs). It takes a yes only from a page that says the same. */
export const WORK_DAYS = 3;
/** How far it goes, on the card and in the confirm. */
export const WORK = `Every Bot on it, for ${WORK_DAYS} days. Only what is written above.`;

/** Every Approve in the app asks this first, with the whole text: the Bot writes it, so no word in it can tell what is harmless. */
export const askApprove = (bot: string, { title, work }: { title: string; work?: boolean }) =>
  ask(work ? { title: "Approve the whole request?", text: title, note: WORK, ok: `Approve for ${WORK_DAYS} days` } : { title: `Approve for ${bot}?`, text: title, ok: "Approve" });
