// Web Push from the page's side: subscribe this device, keep the subscription tied to the server's current key and
// this login, tell the server whether a page is in view (it then skips replies the user already sees). The worker shows them (public/sw.js).
import * as api from "./api.ts";

const KEY = "push";
/** Does this device have push turned on? Sync, so notify.watch can stay quiet (the server sends instead: no doubles). */
export const on = () => { try { return localStorage.getItem(KEY) === "on"; } catch { return false; } };
const keep = (v: boolean) => { try { v ? localStorage.setItem(KEY, "on") : localStorage.removeItem(KEY); } catch { /* not kept */ } };

/** iOS only has PushManager in the installed app; a plain Safari tab has none. */
export const available = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
export const needsInstall = () => typeof navigator !== "undefined" && /iPhone|iPad|iPod/.test(navigator.userAgent) && !available();
export const INSTALL_HINT = "Install the app (Share → Add to Home Screen) to get notifications";

export const decode = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
/** The key a subscription was made with equals the server's current one. */
export function sameKey(have: ArrayBuffer | null | undefined, key: string) {
  const a = have ? new Uint8Array(have) : null, b = decode(key);
  return !!a && a.length === b.length && a.every((x, i) => x === b[i]);
}

type Reg = Pick<ServiceWorkerRegistration, "pushManager">;

/** Make the subscription match the server's key and this login. False when there is none (no permission). */
export async function syncWith(reg: Reg, permission = Notification.permission): Promise<boolean> {
  const { key } = await api.pushKey();
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options.applicationServerKey, key)) { // the server's key changed: the old one is dead
    const old = sub.endpoint;
    await sub.unsubscribe();
    await api.delPushSub(old).catch(() => {});
    sub = null;
  }
  if (!sub && permission === "granted") sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decode(key) as BufferSource });
  if (!sub) return false;
  await api.putPushSub(sub.toJSON()); // idempotent: also ties it to the session after a new login
  return true;
}

const registration = async () => { const r = await navigator.serviceWorker.getRegistration(); if (!r?.active) throw new Error("The app is not ready yet. Reload and try again."); return r; };
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** From the switch (a user gesture: iOS asks for nothing else). Resolves to what the switch shows next, and why if it stays off. */
export async function enable(): Promise<{ on: boolean; why?: string }> {
  if (!available()) return { on: false, why: needsInstall() ? INSTALL_HINT : "Not supported in this browser" };
  try {
    const p = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (p !== "granted") return { on: false, why: p === "denied" ? "Blocked in the browser settings" : "Not allowed" };
    if (!(await syncWith(await registration(), p))) return { on: false, why: "Not allowed" };
    keep(true);
    return { on: true };
  } catch (e) { return { on: false, why: msg(e) }; }
}

/** Switch off: the server forgets this device, then the browser does. Errors don't keep it on. */
export async function disable() {
  keep(false);
  await leave(true);
}

/** Logout: this device stops (the server's rows went with the session). */
export async function forget() { keep(false); await leave(); }

/** Unsubscribes this device (logout, switch). `tell`: also say so to the server; at logout it cascades from the session. */
export async function leave(tell = false) {
  try {
    const sub = await (await registration()).pushManager.getSubscription();
    if (!sub) return;
    if (tell) await api.delPushSub(sub.endpoint).catch(() => {});
    await sub.unsubscribe();
  } catch { /* nothing to undo */ }
}

/** At start, logged in: only for a device that turned push on. Permission taken away in the browser turns it off here too. */
export async function sync() {
  if (!on() || !available()) return;
  try { if (!(await syncWith(await registration()))) keep(false); } catch { /* server down: next start */ }
}

/** Whether a page is in view and focused, sent on changes and every minute while it is (the server counts 90 s). */
export function watchPresence(loggedIn: () => boolean, every = 60_000) {
  const send = () => { if (loggedIn()) void api.presence(document.visibilityState === "visible" && document.hasFocus()).catch(() => {}); };
  for (const t of ["focus", "blur"]) addEventListener(t, send);
  document.addEventListener("visibilitychange", send);
  const t = setInterval(() => { if (document.visibilityState === "visible" && document.hasFocus()) send(); }, every);
  return () => { clearInterval(t); for (const e of ["focus", "blur"]) removeEventListener(e, send); document.removeEventListener("visibilitychange", send); };
}
