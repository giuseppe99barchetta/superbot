// Desktop shell (Tauri): system notifications for live updates, only when the shell injects window.__TAURI__.
// A click on a notification is handled by the shell (it shows the window and fires "superbot:open-chat"); where the OS
// reports no click (Windows once the toast moved to the Action Center), coming back to the window soon after one opens that Bot's chat.
import { toShow } from "./notify.ts";
import type { Store } from "./store.svelte.ts";
import type { ServerEvent } from "./types.ts";

type Plugin = { isPermissionGranted(): Promise<boolean>; requestPermission(): Promise<string>; sendNotification(o: { title: string; body?: string; extra?: { botId: string } }): void };
const plugin = () => (globalThis as { __TAURI__?: { notification?: Plugin } }).__TAURI__?.notification;
export const OPEN_CHAT = "superbot:open-chat";
export const BACK_MS = 30_000;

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
      n.sendNotification({ title: s.title, body: s.body, extra: { botId: s.id } });
      last = { id: s.id, at: Date.now() };
    })().catch(() => { /* no notification, nothing else lost */ });
  };
  addEventListener("focus", () => {
    if (last && Date.now() - last.at < BACK_MS) store.openChat(last.id);
    last = null;
  });
  addEventListener(OPEN_CHAT, (e) => { last = null; store.openChat(String((e as CustomEvent).detail)); });
}

// Integrated title bar: only in the desktop shell, never on macOS (it keeps its native bar).
export const showTitleBar = (tauri: boolean, platform: string) => tauri && !/mac|iphone|ipad/i.test(platform);
export const maxLabel = (maximized: boolean) => (maximized ? "Restore" : "Maximize");

type Win = { minimize(): Promise<void>; toggleMaximize(): Promise<void>; close(): Promise<void>; isMaximized(): Promise<boolean> };
type Tauri = { core?: { invoke(c: string): Promise<unknown> }; window?: { getCurrentWindow(): Win } };
const tauri = () => (globalThis as { __TAURI__?: Tauri }).__TAURI__;

export const wantsTitleBar = () => showTitleBar(!!tauri()?.window, (navigator as { userAgentData?: { platform: string } }).userAgentData?.platform ?? navigator.platform);
export const appWindow = () => tauri()!.window!.getCurrentWindow();
/** Asks the shell to drop the native bar; the custom one is drawn only if this succeeds (never a window without controls). */
export const titleBarReady = () => tauri()!.core!.invoke("titlebar_ready");
