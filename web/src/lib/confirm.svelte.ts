// One confirm dialog for the whole app, in its own look (ConfirmDialog.svelte shows it).
// Buttons say what they do ("Delete Bot"), not OK/Cancel. Esc, the backdrop and Cancel all answer false.
export interface Ask { title: string; text?: string; ok: string; cancel?: string; danger?: boolean }
type Pending = Ask & { done: (yes: boolean) => void };

class ConfirmState { req = $state<Pending | null>(null); }
export const confirmState = new ConfirmState();

/** Resolves true only when the user picks the action. A second ask answers the first one false. */
export function ask(a: Ask): Promise<boolean> {
  confirmState.req?.done(false);
  return new Promise((done) => { confirmState.req = { ...a, done }; });
}

/** Every Approve in the app asks this first, with the whole text: the Bot writes it, so no word in it can tell what is harmless. */
export const askApprove = (bot: string, text: string) => ask({ title: `Approve for ${bot}?`, text, ok: "Approve" });
