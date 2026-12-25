/* DD1 Foot Analyse — service worker PWA.
   Stratégie : réseau d'abord (données toujours fraîches via le serveur local).
   Le cache ne sert qu'en secours hors-ligne, pour les fichiers de l'app uniquement.
   Les appels /api/ (cotes, paris) ne sont jamais mis en cache. */
const CACHE = "dd1-pwa-v2";
const ASSETS = ["./", "index.html", "style.css", "app.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.pathname.includes("/api/")) {
    return; // réseau navigateur par défaut : paris et cotes ne sont jamais cachés
  }
  e.respondWith(
    fetch(e.request)
      .then(resp => {
        if (resp.ok && url.origin === location.origin) {
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return resp;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
