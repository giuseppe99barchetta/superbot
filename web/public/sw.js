// Minimal service worker: no data of its own. It keeps the static shell for network drops, shows an offline page when
// opening the app fails, and shows notifications (local, and Web Push with a generic text). /api/* and anything not in SHELL is never touched or cached.
// Kill switch: serve docs/sw-kill-switch.js as /sw.js (never remove the route: on a 404 browsers keep the old worker).
const BUILD = "__BUILD__"; // replaced by the build (vite.config.ts) with a hash of the files below: a deploy = a new worker
const CACHE = `shell-${BUILD}`;
const SHELL = ["/app.js", "/styles.css", "/font.woff2", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", "/apple-touch-icon.png"];
const OFFLINE = `<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>SuperBot</title><body style="font:16px system-ui;display:grid;place-items:center;min-height:100vh;margin:0"><p role="status">Sei offline, riprovo…</p><script>addEventListener("online",()=>location.reload());setInterval(()=>location.reload(),5000)</script>`;

/** What to do with a request: "nav" (network first, offline page), "shell" (network first, cache as a fallback) or null (hands off). */
function route(req, origin) {
  if (req.method !== "GET") return null;
  const url = new URL(req.url);
  if (url.origin !== origin || url.pathname.startsWith("/api/")) return null;
  if (req.mode === "navigate") return "nav";
  return SHELL.includes(url.pathname) && !url.search ? "shell" : null;
}

const keep = (res) => res.ok && !res.redirected && res.type === "basic";

self.addEventListener("install", (e) => {
  // No skipWaiting here: the page asks for it (message below) when the user taps "Aggiorna".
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
      const res = await fetch(e.request);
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
  if (e.data?.type === "skip-waiting") self.skipWaiting();
  if (e.data?.type === "clear") e.waitUntil(caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k)))));
});

// Local notifications only (shown by the page through registration.showNotification): a click opens or focuses the chat.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const d = e.notification.data ?? {}; // { chat: botId } or { task: id }
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const win = all.find((c) => c.url.startsWith(self.location.origin)) ?? null;
    if (!win) return void (await self.clients.openWindow(`/?${new URLSearchParams(d)}`)); // the app reads it at start
    await win.focus();
    win.postMessage({ type: "open", ...d });
  })());
});

// Web Push: the payload is only {k, chat|task} (no text). It is always shown: browsers drop subscriptions whose pushes show nothing.
const TITLES = { approval: "Approval needed", reply: "A Bot replied", failed: "Something failed", done: "Task finished", test: "Test notification" };
self.addEventListener("push", (e) => {
  let d = null;
  try { d = e.data?.json(); } catch { /* unreadable: the generic one below */ }
  if (!d || typeof d !== "object" || !Object.hasOwn(TITLES, d.k)) d = {};
  const id = d.chat ?? d.task;
  const data = d.chat != null ? { chat: String(d.chat) } : d.task != null ? { task: String(d.task) } : {}; // what notificationclick opens
  const tag = d.k && id != null ? `${d.k}-${id}` : d.k;
  e.waitUntil(self.registration.showNotification(TITLES[d.k] ?? "SuperBot", { body: "Open SuperBot to read it.", icon: "/icon-192.png", data, ...(tag && { tag, renotify: true }) }));
});
