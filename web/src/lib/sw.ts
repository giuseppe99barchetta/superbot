// Service worker (public/sw.js) from the page's side: register it, offer the update, wipe its caches, open what a notification points at.
import { OPEN_CHAT } from "./desktop.ts";
import type { Store } from "./store.svelte.ts";

/** Only where browsers allow it (https, localhost) and only in the built app: `vite dev` would serve the unprocessed worker. */
export const canRegister = (g: { isSecureContext?: boolean; navigator?: { serviceWorker?: unknown } }, prod: boolean) => prod && !!g.isSecureContext && !!g.navigator?.serviceWorker;

/** A notification click (message from the worker) or a fresh window opened by it (?chat= / ?task=). */
export function open(store: Store, d: { chat?: string; task?: string | number }) {
  if (d.chat) dispatchEvent(new CustomEvent(OPEN_CHAT, { detail: d.chat }));
  const n = Number(d.task);
  if (Number.isInteger(n) && n > 0) store.openTask(n); // ?task=abc is ignored
}

/** Everything the worker keeps is static files, but a logout leaves nothing behind anyway. */
export async function clearCaches() {
  try {
    for (const k of await caches.keys()) await caches.delete(k);
    (await navigator.serviceWorker?.getRegistration())?.active?.postMessage({ type: "clear" });
  } catch { /* no caches here */ }
}

export function register(store: Store) {
  addEventListener(OPEN_CHAT, (e) => store.openChat(String((e as CustomEvent).detail)));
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
  let had = !!sw.controller, reloading = false;
  sw.addEventListener("controllerchange", () => { if (had && !reloading) { reloading = true; location.reload(); } had = true; });
  const offer = (w: ServiceWorker) => store.toast("Nuova versione disponibile — Aggiorna", { label: "Aggiorna", run: () => w.postMessage({ type: "skip-waiting" }) });
  sw.register("/sw.js", { scope: "/", updateViaCache: "none" }).then((reg) => {
    if (reg.waiting && sw.controller) offer(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => { if (w.state === "installed" && sw.controller) offer(w); });
    });
    addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
  }).catch(() => { /* the app works without it */ });
}
