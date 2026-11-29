// Coffre : tout ce que Régie garde sur le téléphone (connexion Microsoft, données, modifications en attente, base)
// est chiffré (AES-GCM 256) avec une clé tirée du code à 6 chiffres (PBKDF2-SHA256, 600 000 tours).
// La clé n'existe qu'en mémoire, page déverrouillée. 5 codes faux de suite : tout est effacé du téléphone.
// En clair seulement : le thème, et le réglage du coffre (sel, nombre d'erreurs).
(() => {
"use strict";

// la page ne s'ouvre jamais dans le cadre d'un autre site (piège à clics)
if (window.top !== window.self) { document.documentElement.innerHTML = ""; throw new Error("Régie ne s'ouvre pas dans un cadre"); }

const DEMO = new URLSearchParams(location.search).has("demo");
const META = "regie-coffre";
const PREFIXE = "regie-c:";              // entrées chiffrées
const TOURS = 600000;
const ESSAIS_MAX = 5;
const enClair = (k) => k === META || k.startsWith(PREFIXE) || k.endsWith("theme") || k.startsWith("regie-demo-");

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const deb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const ls = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* rien */ } },
  cles() { try { return Object.keys(localStorage); } catch (e) { return []; } },
};

let cle = null;          // CryptoKey, seulement page déverrouillée
const cache = {};        // valeurs déchiffrées
const ecritures = {};    // une écriture à la fois par entrée

async function deriver(code, sel) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: sel, iterations: TOURS }, base,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function chiffrer(octets, k = cle) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const c = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, octets));
  const tout = new Uint8Array(12 + c.length);
  tout.set(iv); tout.set(c, 12);
  return tout;
}
async function dechiffrer(tout, k = cle) {
  const t = tout instanceof Uint8Array ? tout : new Uint8Array(tout);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: t.slice(0, 12) }, k, t.slice(12)));
}
const meta = () => { try { return JSON.parse(ls.get(META)); } catch (e) { return null; } };

function persister(k) {
  if (!cle) return;
  ecritures[k] = (ecritures[k] || Promise.resolve()).then(async () => {
    if (!(k in cache)) return ls.del(PREFIXE + k);
    const c = await chiffrer(new TextEncoder().encode(JSON.stringify(cache[k])));
    ls.set(PREFIXE + k, b64(c));
  }).catch(() => {});
}

// Effacement complet : stockage de la page, base du moteur, caches de données
async function toutEffacer() {
  cle = null;
  for (const k of Object.keys(cache)) delete cache[k];
  for (const k of ls.cles()) if (k.startsWith("regie")) ls.del(k);
  try { sessionStorage.clear(); } catch (e) { /* rien */ }
  await new Promise((ok) => { try { const r = indexedDB.deleteDatabase("regie-moteur"); r.onsuccess = r.onerror = r.onblocked = () => ok(); } catch (e) { ok(); } });
}

// Ancienne version de la page (rien de chiffré) : on reprend ses valeurs en mémoire et on efface le clair
for (const k of ls.cles()) {
  if (DEMO || !k.startsWith("regie") || enClair(k)) continue;
  try { cache[k] = JSON.parse(ls.get(k)); } catch (e) { /* illisible */ }
  ls.del(k);
}

// Même usage que localStorage (valeurs JSON) ; les entrées protégées passent par le coffre
const stock = {
  get(k) {
    if (DEMO || enClair(k)) { try { return JSON.parse(ls.get(k)); } catch (e) { return null; } }
    return k in cache ? cache[k] : null;
  },
  set(k, v) {
    if (DEMO || enClair(k)) return void ls.set(k, JSON.stringify(v));
    cache[k] = v; persister(k);
  },
  del(k) {
    if (DEMO || enClair(k)) return ls.del(k);
    delete cache[k]; persister(k); ls.del(PREFIXE + k);
  },
};

const Coffre = {
  actif: !DEMO,
  existe() { return !DEMO && !!meta(); },
  ouvert() { return DEMO || !!cle; },
  essaisRestants() { return ESSAIS_MAX - (meta()?.erreurs || 0); },

  async creer(code) {
    const sel = crypto.getRandomValues(new Uint8Array(16));
    const k = await deriver(code, sel);
    const verif = await chiffrer(new TextEncoder().encode("regie"), k);
    ls.set(META, JSON.stringify({ sel: b64(sel), verif: b64(verif), erreurs: 0, v: 1 }));
    cle = k;
    Object.keys(cache).forEach(persister);   // ce qui attendait en mémoire (connexion qui vient d'aboutir…)
  },

  // true : déverrouillé ; false : code faux ; "efface" : trop d'erreurs, tout a été effacé
  async ouvrir(code) {
    const m = meta();
    if (!m) return false;
    const k = await deriver(code, deb64(m.sel));
    try {
      await dechiffrer(deb64(m.verif), k);
    } catch (e) {
      m.erreurs = (m.erreurs || 0) + 1;
      if (m.erreurs >= ESSAIS_MAX) { await toutEffacer(); return "efface"; }
      ls.set(META, JSON.stringify(m));
      return false;
    }
    m.erreurs = 0;
    ls.set(META, JSON.stringify(m));
    cle = k;
    for (const kk of ls.cles()) {
      if (!kk.startsWith(PREFIXE)) continue;
      try { cache[kk.slice(PREFIXE.length)] = JSON.parse(new TextDecoder().decode(await dechiffrer(deb64(ls.get(kk))))); } catch (e) { /* entrée abîmée : ignorée */ }
    }
    return true;
  },

  fermer() { cle = null; for (const k of Object.keys(cache)) delete cache[k]; },

  // pour la base du moteur (gardée dans IndexedDB)
  async chiffrerOctets(buf) { return DEMO ? buf : (await chiffrer(new Uint8Array(buf))).buffer; },
  async dechiffrerOctets(buf) { return DEMO ? buf : (await dechiffrer(new Uint8Array(buf))).buffer; },

  toutEffacer,
};

window.Coffre = Coffre;
window.Coffre.stock = stock;
})();
