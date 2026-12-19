// Browser notifications (off by default; the permission is asked only from the switch in Settings).
// Only for live bot messages while this page is in the background. No service worker: a closed page shows nothing.
import type { Store } from "./store.svelte.ts";
import type { ServerEvent } from "./types.ts";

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
  return card ? { id, title: `${who} ${card.approval ? "asks for your approval" : "needs you"}`, body: card.title } : { id, title: e.message.error ? `${who} failed` : `${who} replied`, body: e.bot?.preview || e.message.text.slice(0, 140) };
}

/** Watches the store's live updates: `apply` gets only updates from /api/events, never the loads. */
export function watch(store: Store) {
  const apply = store.apply.bind(store);
  store.apply = (e: ServerEvent) => {
    apply(e);
    if (!enabled() || !supported() || Notification.permission !== "granted") return;
    if (document.visibilityState === "visible" && document.hasFocus()) return;
    if (e.type==="task" && (e.status==="failed" || e.status==="interrupted") && store.taskAlerts) {
      const note = new Notification("Task #"+e.id+" "+e.status, {body:store.bot(e.bot)?.name, tag:"task-"+e.id});
      note.onclick=()=>{window.focus();store.openTask(e.id);note.close();};
      return;
    }
    const n = toShow(e, (id) => store.bot(id)?.name);
    if (!n) return;
    const urgent = e.type === "message" && (e.message.error || !!e.bot?.pending?.length);
    const note = new Notification(n.title, { body: n.body, tag: `${n.id}:${urgent ? "attention" : "update"}`, icon: "/icon-192.png" });
    note.onclick = () => { window.focus(); store.openChat(n.id); note.close(); };
  };
}
