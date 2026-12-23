// Garde la page en cache pour qu'elle s'ouvre sans réseau. Les données passent par le drive, jamais par ce cache.
const CACHE = "regie-tel-21";
const CACHE_MOTEUR = "regie-tel-moteur";   // moteur de calcul : gros fichiers, gardés tant qu'ils ne changent pas
const FICHIERS = ["./", "index.html", "style.css", "app.js", "coffre.js", "drive.js", "calcul.js", "calculette.js", "calcul-worker.js", "config.js",
  "manifest.webmanifest", "icone-180.png", "icone-512.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FICHIERS)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys()
  .then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== CACHE_MOTEUR).map((k) => caches.delete(k)))).then(() => self.clients.claim())));

// py/pyodide-<version>/… et py/<fichier>?h=<empreinte> ne changent jamais à adresse égale : cache d'abord
const immuable = (u) => u.pathname.includes("/py/pyodide-") || (u.pathname.includes("/py/") && u.searchParams.has("h"));

self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  if (immuable(u)) {
    e.respondWith(caches.open(CACHE_MOTEUR).then((c) => c.match(e.request).then((m) => m || fetch(e.request).then((r) => {
      if (r.ok) {
        c.put(e.request, r.clone());
        // ancienne version du même fichier (autre empreinte) : plus utile
        if (u.searchParams.has("h")) c.keys().then((ks) => ks.forEach((k) => { const v = new URL(k.url); if (v.pathname === u.pathname && v.search !== u.search) c.delete(k); }));
      }
      return r;
    }))));
    return;
  }
  // réseau d'abord (mises à jour de la page), cache si pas de réseau
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copie = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copie)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
