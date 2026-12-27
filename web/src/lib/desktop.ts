// Desktop shell (Tauri): system notifications for live updates, only when the shell injects window.__TAURI__.
// A click on a notification is handled by the shell (it shows the window and fires "superbot:open-chat"); where the OS
// reports no click (Windows once the toast moved to the Action Center), coming back to the window soon after one opens that Bot's chat.
import { getFile } from "./api.ts";
import { toShow } from "./notify.ts";
import type { Store } from "./store.svelte.ts";
import type { Bot, ServerEvent } from "./types.ts";

type Plugin = { isPermissionGranted(): Promise<boolean>; requestPermission(): Promise<string>; sendNotification(o: { title: string; body?: string; extra?: { botId: string } }): void };
const plugin = () => (globalThis as { __TAURI__?: { notification?: Plugin } }).__TAURI__?.notification;
export const OPEN_CHAT = "superbot:open-chat";
export const BACK_MS = 30_000;

/** Wraps `store.apply` like notify.watch does; a no-op in a normal browser. */
export function watch(store: Store) {
  try { hook(store); } catch { /* the shell's extras must never stop the app from starting */ }
  try { checkDownloads(store); } catch { /* same */ }
  try { pushStatus(store); } catch { /* same */ }
}

/** macOS app only: WebKit saves an error answer as if it were the file, and the shell isn't told the status. So the page asks
    for the file first, and starts the download only after a good answer. */
function checkDownloads(store: Store) {
  if (!tauri()?.window || wantsTitleBar()) return;
  document.addEventListener("click", (e) => {
    const a = (e.target as Element).closest<HTMLAnchorElement>("a[download]");
    if (!a || !e.isTrusted) return; // the page's own click(): a blob, or the one below
    e.preventDefault();
    const link = a.cloneNode() as HTMLAnchorElement, asked = new AbortController(); // a copy: the view may close meanwhile
    getFile(link.href, asked.signal).then(async (r) => {
      if (!r.ok) throw Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
      asked.abort(); // the status was enough
      link.click();
    }).catch((err) => store.toast(`Couldn't download ${link.download}: ${err.message}`));
  });
}

export type Summary = { unread: number; state: "idle" | "work" | "wait" };
/** Unread chats, and the team's state: waiting for the CEO beats working beats quiet. */
export function summarize(bots: Bot[], isRead: (b: Bot) => boolean): Summary {
  const own = bots.filter((b) => !b.hidden);
  return {
    unread: own.filter((b) => !isRead(b)).length,
    state: own.some((b) => b.pending?.length || b.attention === "wait") ? "wait" : own.some((b) => b.working || b.active > 0) ? "work" : "idle",
  };
}
export const STATUS_MS = 2000;

/** Tells the shell (tray tooltip and icon, taskbar badge) when the summary changes; the shell checks the payload again. */
function pushStatus(store: Store) {
  const core = tauri()?.core;
  if (!core) return;
  let last = "";
  const tick = () => {
    const s = summarize(store.bots, store.isRead), k = JSON.stringify(s);
    if (k === last) return;
    last = k;
    core.invoke("set_status", s).catch(() => { last = ""; }); // not delivered: try again at the next tick
  };
  setInterval(tick, STATUS_MS);
  tick();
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
  addEventListener(OPEN_CHAT, () => { last = null; }); // the chat itself is opened by sw.ts
}

// Integrated title bar: only in the desktop shell, never on macOS (it keeps its native bar).
export const showTitleBar = (tauri: boolean, platform: string) => tauri && !/mac|iphone|ipad/i.test(platform);
export const maxLabel = (maximized: boolean) => (maximized ? "Restore" : "Maximize");

type Win = { setTheme(t: "light" | "dark" | null): Promise<void>; minimize(): Promise<void>; toggleMaximize(): Promise<void>; close(): Promise<void>; isMaximized(): Promise<boolean> };
type Tauri = { core?: { invoke(c: string, args?: Record<string, unknown>): Promise<unknown> }; window?: { getCurrentWindow(): Win } };
const tauri = () => (globalThis as { __TAURI__?: Tauri }).__TAURI__;

export const wantsTitleBar = () => showTitleBar(!!tauri()?.window, (navigator as { userAgentData?: { platform: string } }).userAgentData?.platform ?? navigator.platform);
export const appWindow = () => tauri()!.window!.getCurrentWindow();
/** What the shell answered to the last theme (macOS app only), shown in Settings > Diagnostics > Layout panel. */
export const nativeTheme = { last: "" };
/** macOS keeps its native bar: its text and buttons get the theme picked in Settings (Auto = back to the system). Its background is the page's (ui.css, body). */
export async function followTheme(scheme: string) {
  if (!tauri()?.window || wantsTitleBar()) return;
  const theme = scheme === "light" || scheme === "dark" ? scheme : null, name = theme ?? "auto";
  try { await appWindow().setTheme(theme); nativeTheme.last = `${name} accepted`; }
  catch (e) { nativeTheme.last = `${name} refused: ${e instanceof Error ? e.message : String(e)}`; } // an app before 0.1.6
}
/** Asks the shell to drop the native bar; the custom one is drawn only if this succeeds (never a window without controls). */
export const titleBarReady = () => tauri()!.core!.invoke("titlebar_ready");
