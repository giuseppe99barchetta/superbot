// Desktop shell (Tauri): system notifications for live updates, only when the shell injects window.__TAURI__.
// Desktop notifications have no click event, so coming back to the window soon after one opens that Bot's chat.
import { toShow } from "./notify.ts";
import type { Store } from "./store.svelte.ts";
import type { ServerEvent } from "./types.ts";

type Plugin = { isPermissionGranted(): Promise<boolean>; requestPermission(): Promise<string>; sendNotification(o: { title: string; body?: string }): void };
const plugin = () => (globalThis as { __TAURI__?: { notification?: Plugin } }).__TAURI__?.notification;
export const BACK_MS = 10 * 60_000;

/** Wraps `store.apply` like notify.watch does; a no-op in a normal browser. */
export function watch(store: Store) {
  try { hook(store); } catch { /* the shell's extras must never stop the app from starting */ }
}

function hook(store: Store) {
  const n = plugin();
  if (!n) return;
  let last: { id: string; at: number } | null = null;
  const apply = store.apply.bind(store);
  store.apply = (e: ServerEvent) => {
    apply(e);
    if (document.visibilityState === "visible" && document.hasFocus()) return;
    const s = toShow(e, (id) => store.bot(id)?.name);
    if (!s) return;
    (async () => {
      if (!(await n.isPermissionGranted()) && (await n.requestPermission()) !== "granted") return;
      n.sendNotification({ title: s.title, body: s.body });
      last = { id: s.id, at: Date.now() };
    })().catch(() => { /* no notification, nothing else lost */ });
  };
  addEventListener("focus", () => {
    if (last && Date.now() - last.at < BACK_MS) store.openChat(last.id);
    last = null;
  });
}
