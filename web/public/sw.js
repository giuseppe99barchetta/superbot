// Minimal service worker: no data of its own. It keeps the static shell for network drops, shows a waiting page when
// the server can't be reached, and shows notifications (local, and Web Push with a generic text). /api/* and anything not in SHELL is never touched or cached.
// Kill switch: serve docs/sw-kill-switch.js as /sw.js (never remove the route: on a 404 browsers keep the old worker).
const BUILD = "__BUILD__"; // replaced by the build (vite.config.ts) with a hash of the files below, the same as in the page: a deploy = a new worker
const CACHE = `shell-${BUILD}`;
const SHELL = ["/app.js", "/styles.css", "/font.woff2", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", "/apple-touch-icon.png"];
// It asks again every 5 s and reloads as soon as something other than a proxy error answers.
const OFFLINE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>SuperBot</title>
<body style="font:16px system-ui;display:grid;place-content:center;justify-items:center;gap:16px;min-height:100vh;margin:0;padding:16px;box-sizing:border-box;text-align:center">
<p role="status" style="margin:0">Can't reach SuperBot. Trying again…</p><button type="button" onclick="location.reload()" style="font:inherit;min-height:44px;padding:0 20px">Retry</button>
<script>const ask=()=>fetch("/",{cache:"no-store",signal:AbortSignal.timeout(4500)}).then((r)=>{if(![502,503,504].includes(r.status))location.reload()},()=>{});addEventListener("online",ask);setInterval(ask,5000)</script>`;
const NO_ANSWER = 10_000;

/** What to do with a request: "nav" (network first, waiting page), "shell" (network first, cache as a fallback) or null (hands off). */
function route(req, origin) {
  if (req.method !== "GET") return null;
  const url = new URL(req.url);
  if (url.origin !== origin || url.pathname.startsWith("/api/")) return null;
  if (req.mode === "navigate") return "nav";
  return SHELL.includes(url.pathname) && !url.search ? "shell" : null;
}

/** The network's answer. Throws when the server isn't there: no connection, a proxy error, or silence. */
async function ask(req) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), NO_ANSWER); // aborted, not left behind: the next try for the same page would queue after it
  try {
    const res = await fetch(req, { signal: c.signal });
    if ([502, 503, 504].includes(res.status)) throw new Error(`HTTP ${res.status}`);
    return res;
  } finally { clearTimeout(t); }
}

const keep = (res) => res.ok && !res.redirected && res.type === "basic";

self.addEventListener("install", (e) => {
  // No skipWaiting: taking over while a page loads can leave Chrome's next page loads hanging. It starts when the app is closed; pages are new before that anyway (network first).
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map(async (p) => {
    const res = await fetch(new Request(p, { cache: "reload", credentials: "omit" }));
    if (!keep(res)) throw new Error(`${p}: ${res.status}`); // a bad shell fails the install: the old worker stays
    await c.put(p, res);
  }))));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const kind = route(e.request, self.location.origin);
  if (!kind) return;
  e.respondWith((async () => {
    try {
      const res = await ask(e.request);
      if (kind === "shell" && keep(res)) { const c = await caches.open(CACHE); await c.put(new URL(e.request.url).pathname, res.clone()); }
      return res;
    } catch {
      if (kind === "nav") return new Response(OFFLINE, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      const hit = await caches.match(new URL(e.request.url).pathname, { cacheName: CACHE });
      return hit ?? Response.error();
    }
  })());
});

self.addEventListener("message", (e) => {
  if (e.data?.type === "page" && e.data.build !== BUILD) e.source.postMessage({ type: "update" }); // an older page: it offers the update
  if (e.data?.type === "skip-waiting") self.skipWaiting(); // pages from before "page"
  if (e.data?.type === "clear") e.waitUntil(caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k)))));
  if (e.data?.type === "read") e.waitUntil(inTurn(async () => { for (const n of await self.registration.getNotifications()) if (e.data.chats.includes(n.data?.chat)) n.close(); }));
});

// Local notifications only (shown by the page through registration.showNotification): a click opens or focuses the chat.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const d = e.notification.data ?? {}; // { chat: botId } or { task: id }
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const win = all.find((c) => c.url.startsWith(self.location.origin)) ?? null;
    if (!win) return void (await self.clients.openWindow(`/?${new URLSearchParams(d)}`)); // the app reads it at start
    win.postMessage({ type: "open", ...d }); // first: a refused focus must not lose it
    await win.focus().catch(() => {});
  })());
});

// Web Push: the payload is only {k, chat|task} (no text). It is always shown: browsers drop subscriptions whose pushes show nothing.
const TITLES = { approval: "Approval needed", reply: "A Bot replied", failed: "Something failed", done: "Task finished", test: "Test notification" };
// One at a time: Chrome forgets a notification that is being shown while getNotifications() reads the list.
let last = Promise.resolve();
const inTurn = (f) => (last = last.catch(() => {}).then(f));
self.addEventListener("push", (e) => {
  let d = null;
  try { d = e.data?.json(); } catch { /* unreadable: the generic one below */ }
  if (!d || typeof d !== "object" || !Object.hasOwn(TITLES, d.k)) d = {};
  const id = d.chat ?? d.task;
  const data = d.chat != null ? { chat: String(d.chat) } : d.task != null ? { task: String(d.task) } : {}; // what notificationclick opens
  const tag = d.k && id != null ? `${d.k}-${id}` : d.k;
  e.waitUntil(inTurn(async () => {
    await self.registration.showNotification(TITLES[d.k] ?? "SuperBot", { body: "Open SuperBot to read it.", icon: "/icon-192.png", data, ...(tag && { tag, renotify: true }) });
    // The icon's number while the app is closed: the chats with a notification. A page in view sets the exact one; one in the background, if awake, right after.
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (pages.some((c) => c.visibilityState === "visible")) return;
    const chats = new Set((await self.registration.getNotifications()).map((n) => n.data?.chat).filter(Boolean));
    if (chats.size) await self.navigator.setAppBadge?.(chats.size);
    for (const c of pages) c.postMessage({ type: "badge" });
  }));
});
