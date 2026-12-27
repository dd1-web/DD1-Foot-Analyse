/* DD1 Foot Analyse — Service Worker PWA v24
   Stratégie : récupération RÉSEAU FORCÉE (cache: reload) pour les fichiers
   applicatifs afin de toujours servir le code à jour, quel que soit le cache
   HTTP du navigateur. Cache Storage en secours uniquement hors-ligne.
   Les appels API ne sont jamais cachés (temps réel). */
const CACHE = "dd1-pwa-v24";
const APP_FILES = new Set(["index.html", "app.js", "style.css", "manifest.webmanifest", "sw.js", "competitions.json", "import_predictions_template.json", "IMPORT.md"]);
const ASSETS = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "competitions.json",
  "import_predictions_template.json",
  "IMPORT.md",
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

  // Ne jamais cacher les appels API (cotes, paris = temps réel) ni le cross-origin
  if (e.request.method !== "GET" || url.pathname.includes("/api/") || url.origin !== location.origin) {
    return;
  }

  // Fichiers applicatifs : forcer le réseau (ignore le cache HTTP du navigateur)
  // pour garantir que le code à jour est toujours servi.
  const isAppFile = url.pathname === "/" || APP_FILES.has(url.pathname.slice(1));

  e.respondWith(
    fetch(e.request, { cache: isAppFile ? "reload" : "default" })
      .then(resp => {
        if (resp.ok) {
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
