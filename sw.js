/* DD1 Foot Analyse — Service Worker PWA v3
   Stratégie : réseau d'abord pour les données, cache applicatif en secours.
   Optimisé pour une installation PWA fluide sur Android. */
const CACHE = "dd1-pwa-v3";
const ASSETS = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "manifest.webmanifest",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png"
];

self.addEventListener("install", e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k !== CACHE).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);

  // Ne jamais cacher les appels API (cotes, paris = temps réel)
  if (e.request.method !== "GET" || url.pathname.includes("/api/")) {
    return;
  }

  // Stratégie : réseau d'abord, cache en secours
  e.respondWith(
    fetch(e.request)
      .then(resp => {
        if (resp.ok && url.origin === location.origin) {
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return resp;
      })
      .catch(() =>
        caches.match(e.request, { ignoreSearch: true })
          .then(cached => cached || caches.match("./index.html"))
      )
  );
});

/* Message au SW pour forcer la mise à jour du cache */
self.addEventListener("message", e => {
  if (e.data && e.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});
