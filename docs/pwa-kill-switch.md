# Service worker kill switch

If the service worker misbehaves, copy `docs/sw-kill-switch.js` over `web/public/sw.js`, build and deploy.

**Never remove the `/sw.js` route.** If it returns 404, browsers keep the old worker. Always serve a working file there.
