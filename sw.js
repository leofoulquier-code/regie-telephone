// Garde la page en cache pour qu'elle s'ouvre sans réseau. Les données passent par le drive, jamais par ce cache.
const CACHE = "regie-tel-1";
const FICHIERS = ["./", "index.html", "style.css", "app.js", "drive.js", "config.js", "manifest.webmanifest", "icone-180.png", "icone-512.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FICHIERS)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  // réseau d'abord (mises à jour de la page), cache si pas de réseau
  e.respondWith(fetch(e.request).then((r) => {
    const copie = r.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copie));
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
