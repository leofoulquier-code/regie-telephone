// Coffre : tout ce que Régie garde sur le téléphone (connexion Microsoft, données, modifications en attente, base)
// est chiffré (AES-GCM 256) avec une clé tirée du code à 6 chiffres (PBKDF2-SHA256, 600 000 tours).
// La clé n'existe qu'en mémoire, page déverrouillée. 5 codes faux de suite : tout est effacé du téléphone.
// En clair seulement : le thème, et le réglage du coffre (sel, nombre d'erreurs).
// Face ID (facultatif) : une clé d'accès (passkey) de l'iPhone donne, après Face ID, un secret (extension PRF de WebAuthn)
// qui déchiffre le code ; le code est ensuite vérifié comme s'il avait été tapé. Le code reste toujours valable.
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

// Face ID : demande le secret PRF de la clé d'accès (Face ID s'affiche). null si annulé ou pas possible.
// une seule demande Face ID à la fois : celle en cours est annulée quand le code est tapé ou qu'on active Face ID
let demandeFaceId = null;
function annulerFaceId() { try { demandeFaceId?.abort(); } catch (e) { /* rien */ } demandeFaceId = null; }
async function secretFaceId(id, sel) {
  annulerFaceId();
  const ctrl = new AbortController();
  demandeFaceId = ctrl;
  try {
    const a = await navigator.credentials.get({ signal: ctrl.signal, publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: location.hostname,
      allowCredentials: [{ type: "public-key", id }],
      userVerification: "required",
      timeout: 60000,
      extensions: { prf: { eval: { first: sel } } },
    } });
    const r = a?.getClientExtensionResults?.()?.prf?.results?.first;
    return r && r.byteLength >= 32 ? new Uint8Array(r) : null;
  } catch (e) { console.warn("Face ID :", e?.name, e?.message); return null; } finally { if (demandeFaceId === ctrl) demandeFaceId = null; }
}
// Range le code chiffré par le secret Face ID (après vérification du code). true ou un message.
let faceIdAConfirmer = null;
async function rangerFaceId(id, sel, code, secret) {
    const m2 = meta();
    if (!m2) return "Aucun code choisi.";
    try { await dechiffrer(deb64(m2.verif), await deriver(code, deb64(m2.sel))); } catch (e) { return "Code faux."; }
    const k = await cleFaceId(secret);
    const codeChiffre = await chiffrer(new TextEncoder().encode(code), k);
    m2.faceid = { id: b64(id), sel: b64(sel), code: b64(codeChiffre) };
    delete m2.faceid_non;
    ls.set(META, JSON.stringify(m2));
    return true;
}
async function cleFaceId(secret) {
  const base = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("regie-faceid"), info: new Uint8Array() },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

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
    annulerFaceId();   // ouvert par le code : la demande Face ID encore affichée n'a plus lieu d'être
    cle = k;
    for (const kk of ls.cles()) {
      if (!kk.startsWith(PREFIXE)) continue;
      try { cache[kk.slice(PREFIXE.length)] = JSON.parse(new TextDecoder().decode(await dechiffrer(deb64(ls.get(kk))))); } catch (e) { /* entrée abîmée : ignorée */ }
    }
    return true;
  },

  fermer() { cle = null; for (const k of Object.keys(cache)) delete cache[k]; },

  // ---------------------------------------------------------------- Face ID
  async faceIdPossible() {
    if (DEMO || !window.PublicKeyCredential || !window.isSecureContext || !navigator.credentials?.create) return false;
    try { return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch (e) { return false; }
  },
  faceIdActif() { return !DEMO && !!meta()?.faceid; },
  faceIdRefuse() { return !!meta()?.faceid_non; },
  refuserFaceId() { const m = meta(); if (m) { m.faceid_non = 1; ls.set(META, JSON.stringify(m)); } },
  desactiverFaceId() { const m = meta(); if (m) { delete m.faceid; ls.set(META, JSON.stringify(m)); } },

  // Vérifie le code sans ouvrir (compte comme un essai : 5 faux = tout effacé). true, false ou "efface"
  async verifierCode(code) {
    const m = meta();
    if (!m) return false;
    try { await dechiffrer(deb64(m.verif), await deriver(code, deb64(m.sel))); } catch (e) {
      m.erreurs = (m.erreurs || 0) + 1;
      if (m.erreurs >= ESSAIS_MAX) { await toutEffacer(); return "efface"; }
      ls.set(META, JSON.stringify(m));
      return false;
    }
    m.erreurs = 0;
    ls.set(META, JSON.stringify(m));
    return true;
  },

  // Crée la clé d'accès et y range le code (chiffré). À appeler tout de suite au toucher d'un bouton (l'iPhone
  // n'affiche Face ID que pendant un geste) : la clé est créée d'abord, le code vérifié ensuite.
  // Renvoie true, ou un message d'erreur.
  async activerFaceId(code) {
    if (!meta()) return "Aucun code choisi.";
    annulerFaceId();
    const sel = crypto.getRandomValues(new Uint8Array(32));
    let cred;
    try {
      cred = await navigator.credentials.create({ publicKey: {
        rp: { name: "Regie", id: location.hostname },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "Regie", displayName: "Regie" },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
        timeout: 60000,
        extensions: { prf: { eval: { first: sel } } },
      } });
    } catch (e) { console.warn("Face ID :", e?.name, e?.message); return e?.name === "NotAllowedError" ? "Annulé." : "Face ID n'a pas pu être activé sur ce téléphone."; }
    const ext = cred.getClientExtensionResults?.() || {};
    if (!ext.prf || ext.prf.enabled === false) return "Ce téléphone ne permet pas Face ID pour Regie (iOS 18.4 ou plus récent).";
    const id = new Uint8Array(cred.rawId);
    const secret = ext.prf.results?.first;
    // certains iPhone ne donnent le secret qu'à la lecture, qui demande un nouveau toucher : bouton « Confirmer »
    if (!secret) { faceIdAConfirmer = { id, sel, code }; return "confirmer"; }
    return rangerFaceId(id, sel, code, secret);
  },

  // 2e toucher, si activerFaceId a répondu "confirmer" : Face ID donne le secret, le code est rangé
  async confirmerFaceId() {
    const a = faceIdAConfirmer;
    faceIdAConfirmer = null;
    if (!a) return "Face ID n'a pas pu être activé sur ce téléphone.";
    const secret = await secretFaceId(a.id, a.sel);
    if (!secret) return "Face ID n'a pas pu être activé sur ce téléphone.";
    return rangerFaceId(a.id, a.sel, a.code, secret);
  },
  oublierFaceIdAConfirmer() { faceIdAConfirmer = null; },

  // Face ID puis ouverture du coffre. true : ouvert ; null : annulé ou impossible (taper le code) ; false/"efface" comme ouvrir()
  async ouvrirFaceId() {
    const f = meta()?.faceid;
    if (!f) return null;
    const secret = await secretFaceId(deb64(f.id), deb64(f.sel));
    if (!secret) return null;
    let code;
    try { code = new TextDecoder().decode(await dechiffrer(deb64(f.code), await cleFaceId(secret))); } catch (e) { return null; }
    const r = await Coffre.ouvrir(code);
    if (r === false) Coffre.desactiverFaceId();   // code changé depuis : Face ID à réactiver
    return r;
  },

  // pour la base du moteur (gardée dans IndexedDB)
  async chiffrerOctets(buf) { return DEMO ? buf : (await chiffrer(new Uint8Array(buf))).buffer; },
  async dechiffrerOctets(buf) { return DEMO ? buf : (await dechiffrer(new Uint8Array(buf))).buffer; },

  toutEffacer,
};

window.Coffre = Coffre;
window.Coffre.stock = stock;
})();
