// Emergency service worker: serve this file as /sw.js (replace web/public/sw.js, build, deploy).
// Browsers fetch /sw.js on their next check; this one deletes every cache and unregisters itself.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k)))).then(() => self.registration.unregister()),
  ),
);
