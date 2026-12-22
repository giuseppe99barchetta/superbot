// Service worker (public/sw.js) from the page's side: register it, offer the update, wipe its caches, open what a notification points at.
import { OPEN_CHAT } from "./desktop.ts";
import { closeDialogs } from "./nav.ts";
import { badge } from "./notify.ts";
import type { Store } from "./store.svelte.ts";

/** Only where browsers allow it (https, localhost) and only in the built app: `vite dev` would serve the unprocessed worker. */
export const canRegister = (g: { isSecureContext?: boolean; navigator?: { serviceWorker?: unknown } }, prod: boolean) => prod && !!g.isSecureContext && !!g.navigator?.serviceWorker;

/** A notification click (message from the worker) or a fresh window opened by it (?chat= / ?task=). */
export async function open(store: Store, d: { chat?: string; task?: string | number }) {
  if (d.chat) dispatchEvent(new CustomEvent(OPEN_CHAT, { detail: d.chat }));
  const n = Number(d.task);
  if (!Number.isInteger(n) || n <= 0) return; // ?task=abc is ignored
  await closeDialogs();
  store.openTask(n);
}

/** Everything the worker keeps is static files, but a logout leaves nothing behind anyway. */
export async function clearCaches() {
  try {
    for (const k of await caches.keys()) await caches.delete(k);
    (await navigator.serviceWorker?.getRegistration())?.active?.postMessage({ type: "clear" });
  } catch { /* no caches here */ }
}

const NEW = "New version ready";
/** Update only reloads: pages come from the network, so the new one opens; its worker takes over once the app is closed.
 *  Not while a message is on its way or may have arrived: a reload forgets its id, and sent again it would be a second one. */
export function offerOn(store: Store, reload: () => void) {
  if (!store.toasts.some((t) => t.text === NEW)) store.toast(NEW, { label: "Update", run: reload, wait: () => store.updateWait });
}

export function register(store: Store) {
  addEventListener(OPEN_CHAT, (e) => void closeDialogs().then(() => store.openChat(String((e as CustomEvent).detail))));
  const q = new URLSearchParams(location.search);
  const want = { chat: q.get("chat") ?? undefined, task: q.get("task") ?? undefined };
  if (want.chat || want.task) {
    history.replaceState(history.state, "", location.pathname);
    let tries = 0; // the Bot isn't known until the first load
    const ready = () => store.auth === "in" && (want.task || store.bot(want.chat));
    const t = setInterval(() => { if (ready()) { clearInterval(t); open(store, want); } else if (++tries > 60) clearInterval(t); }, 500);
  }
  if (!canRegister(globalThis, import.meta.env.PROD)) return;
  const sw = navigator.serviceWorker;
  sw.addEventListener("message", (e) => { if (e.data?.type === "open") open(store, e.data); });
  sw.addEventListener("message", (e) => { if (e.data?.type === "update") offerOn(store, () => location.reload()); });
  sw.addEventListener("message", (e) => { if (e.data?.type === "badge" && store.syncedAt) badge(store.waiting); }); // the worker's was a guess
  const build = document.querySelector<HTMLMetaElement>('meta[name="build"]')?.content;
  // Tells a new worker which version this page is: if another, it answers "update". Never one that was waiting before this
  // page opened: the page comes from the network, so it is not older than that one.
  const greet = (w: ServiceWorker) => { if (w.state === "installed") w.postMessage({ type: "page", build }); };
  const follow = (w: ServiceWorker | null) => { if (w) { greet(w); w.addEventListener("statechange", () => greet(w)); } };
  sw.register("/sw.js", { scope: "/", updateViaCache: "none" }).then((reg) => {
    follow(reg.installing); // the browser's own check can start before this line
    reg.addEventListener("updatefound", () => follow(reg.installing ?? reg.waiting));
    addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
  }).catch(() => { /* the app works without it */ });
}
