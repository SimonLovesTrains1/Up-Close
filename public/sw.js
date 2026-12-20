// Up Close service worker.
// - Offline: keeps the game, its data and the paintings on the device so it opens without a connection.
// - Daily alert: shows the morning notification and puts the red dot on the home-screen icon.
const CACHE = "upclose-v2";
const SHELL = ["/", "/paintings.js", "/art.json", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/apple-touch-icon.png", "/icons/favicon-32.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

const isImage = (u) => /^\/(img|art|met|icons)\//.test(u.pathname) || u.pathname.startsWith("/api/img/");
const isFont = (u) => u.hostname === "fonts.googleapis.com" || u.hostname === "fonts.gstatic.com";

// Paintings and fonts never change: use the saved copy, and save new ones as they're seen.
async function cacheFirst(req) {
  const c = await caches.open(CACHE);
  const hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === "opaque") c.put(req, res.clone());
  return res;
}
// The page, its code and the scoreboard: try the network so updates show, fall back to the saved copy offline.
async function networkFirst(req, fallback) {
  const c = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) c.put(req, res.clone());
    return res;
  } catch (e) {
    return (await c.match(req, { ignoreSearch: true })) || (fallback && (await c.match(fallback))) || Response.error();
  }
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const u = new URL(req.url);
  if (isFont(u)) return e.respondWith(cacheFirst(req));
  if (u.origin !== self.location.origin) return;
  if (isImage(u)) return e.respondWith(cacheFirst(req));
  if (u.pathname.startsWith("/api/")) return;   // the scoreboard is live only; offline, the game keeps results on the device
  if (req.mode === "navigate") return e.respondWith(networkFirst(req, "/"));
  e.respondWith(networkFirst(req));
});

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) {}
  const title = d.title || "Up Close";
  const body = d.body || "Today's painting is ready.";
  e.waitUntil(Promise.all([
    self.registration.showNotification(title, { body, icon: "icons/icon-192.png", badge: "icons/icon-192.png", tag: "daily", data: { url: "/" } }),
    self.navigator && self.navigator.setAppBadge ? self.navigator.setAppBadge(1).catch(() => {}) : null,
  ]));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) if ("focus" in c) return c.focus();
    return self.clients.openWindow("/");
  })());
});
