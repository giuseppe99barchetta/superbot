// Browser notifications (off by default; the permission is asked only from the switch in Settings).
// Only for live bot messages while this page is in the background. Shown through the service worker when there is one
// (the only way on Android and iOS). A closed page is covered by Web Push (push.ts); a device with push on shows nothing here.
import type { Store } from "./store.svelte.ts";
import type { ServerEvent } from "./types.ts";
import { closeDialogs } from "./nav.ts";
import * as push from "./push.ts";
import { plainText } from "./workspace.ts";

export const supported = () => typeof window !== "undefined" && "Notification" in window;
const KEY = "notify";
export const enabled = () => { try { return localStorage.getItem(KEY) === "on"; } catch { return false; } };
const keep = (on: boolean) => { try { on ? localStorage.setItem(KEY, "on") : localStorage.removeItem(KEY); } catch { /* not kept */ } };

/** From the switch (a user gesture). Resolves to what the switch shows next, and why if it stays off. */
export async function turnOn(): Promise<{ on: boolean; why?: string }> {
  if (!supported()) return { on: false, why: "Not supported in this browser" };
  const p = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  keep(p === "granted");
  return p === "granted" ? { on: true } : { on: false, why: p === "denied" ? "Blocked in the browser settings" : "Not allowed" };
}
export const turnOff = () => keep(false);

/** What a live update would show, or null. Exported for the test. */
export function toShow(e: ServerEvent, name: (id: string) => string | undefined) {
  if (e.type !== "message" || e.message.role !== "bot" || e.message.progress) return null;
  const id = e.message.botId, who = e.bot?.name ?? name(id) ?? "A Bot";
  const card = e.bot?.pending?.at(-1);
  return card ? { id, title: `${who} ${card.approval ? "asks for your approval" : "needs you"}`, body: card.title } : { id, title: e.message.error ? `${who} failed` : `${who} replied`, body: e.bot?.preview || plainText(e.message.text).slice(0, 140) };
}

/** Via the service worker's registration (a click then reaches the right chat even if the tab is gone), else the page's own Notification. */
export async function show(title: string, o: { body?: string; tag: string; icon?: string }, data: { chat: string } | { task: string }, onClick: () => void) {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg?.active) return await reg.showNotification(title, { ...o, data });
  } catch { /* fall back */ }
  try {
    const note = new Notification(title, o);
    note.onclick = () => { window.focus(); onClick(); note.close(); };
  } catch { /* Android Chrome refuses the constructor: nothing to show without a worker */ }
}

/** Closes the notifications of these Bots' chats: they were read, here or on another device. The worker does it, in turn with the pushes:
 *  Chrome forgets a notification that is being shown while anyone reads their list, and a tap on it then does nothing. */
export async function closeRead(bots: string[]) {
  try { (await navigator.serviceWorker?.getRegistration())?.active?.postMessage({ type: "read", chats: bots }); } catch { /* no notifications here */ }
}

/** The number on the installed app's icon; 0 takes it away. */
export const badge = (n: number) => { navigator.setAppBadge?.(n).catch(() => { /* not allowed: no number */ }); };

/** Watches the store's live updates: `apply` gets only updates from /api/events, never the loads. */
export function watch(store: Store) {
  const apply = store.apply.bind(store);
  store.apply = (e: ServerEvent) => {
    apply(e);
    if (push.on() || !enabled() || !supported() || Notification.permission !== "granted") return;
    if (document.visibilityState === "visible" && document.hasFocus()) return;
    if (e.type==="task" && (e.status==="failed" || e.status==="interrupted") && store.taskAlerts) {
      void show("Task #"+e.id+" "+e.status, {body:store.bot(e.bot)?.name, tag:"task-"+e.id}, {task:String(e.id)}, ()=>void closeDialogs().then(()=>store.openTask(e.id)));
      return;
    }
    const n = toShow(e, (id) => store.bot(id)?.name);
    if (!n) return;
    const urgent = e.type === "message" && (e.message.error || !!e.bot?.pending?.length);
    void show(n.title, { body: n.body, tag: `${n.id}:${urgent ? "attention" : "update"}`, icon: "/icon-192.png" }, { chat: n.id }, () => void closeDialogs().then(() => store.openChat(n.id)));
  };
}
