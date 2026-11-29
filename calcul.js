// Calculs de Régie sur le téléphone, même PC éteint.
// La base vient du PC (base.db, écrite à côté de donnees.json) ; le moteur (calcul-worker.js) y rejoue les
// modifications du téléphone pas encore appliquées, puis donne exactement les mêmes chiffres que le PC.
// Km : jamais calculés ici (aucune adresse ne part du téléphone) : le PC les calcule quand il applique les modifications.
// La base gardée sur le téléphone est chiffrée par le coffre (coffre.js).
(() => {
"use strict";

const Coffre = window.Coffre;

// ------------------------------------------------------------ base gardée sur le téléphone (pour marcher sans réseau)
const IDB = "regie-moteur";
function idb() {
  return new Promise((ok, ko) => {
    const r = indexedDB.open(IDB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("f");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
}
async function idbFaire(mode, f) {
  const d = await idb();
  return new Promise((ok, ko) => {
    const t = d.transaction("f", mode);
    const req = f(t.objectStore("f"));
    t.oncomplete = () => { d.close(); ok(req?.result); };
    t.onerror = () => { d.close(); ko(t.error); };
  });
}
const idbLire = (k) => idbFaire("readonly", (s) => s.get(k)).catch(() => null);
const idbEcrire = (k, v) => idbFaire("readwrite", (s) => s.put(v, k)).catch(() => null);

// ------------------------------------------------------------ moteur
let worker = null, n = 0, attentes = {}, etat = "rien";   // rien | chargement | pret | erreur
function envoyer(msg) {
  return new Promise((ok, ko) => {
    msg.n = ++n;
    attentes[msg.n] = { ok, ko };
    worker.postMessage(msg, msg.octets ? [msg.octets] : []);
  });
}
function demarrerWorker() {
  if (worker) return;
  worker = new Worker("calcul-worker.js");
  worker.onmessage = (e) => {
    const m = e.data, a = attentes[m.n];
    delete attentes[m.n];
    if (!a) return;
    if (m.type === "erreur") a.ko(new Error(m.message)); else a.ok(m);
  };
  worker.onerror = () => { etat = "erreur"; Object.values(attentes).forEach((a) => a.ko(new Error("moteur arrêté"))); attentes = {}; };
}

const Moteur = {
  get etat() { return etat; },
  disponible() { return typeof Worker !== "undefined" && typeof indexedDB !== "undefined" && typeof WebAssembly !== "undefined"; },

  // base : ArrayBuffer (nouvelle base reçue du drive) ou rien (reprend celle gardée sur le téléphone)
  async charger(pfx, base, date) {
    if (!this.disponible()) return false;
    if (base) await idbEcrire(pfx + "base", { octets: await Coffre.chiffrerOctets(base.slice(0)), date });
    let g = base ? { octets: base, date } : await idbLire(pfx + "base");
    if (!g?.octets) return false;
    if (!base) {
      try { g = { octets: await Coffre.dechiffrerOctets(g.octets), date: g.date }; } catch (e) { return false; }
    }
    demarrerWorker();
    etat = etat === "pret" ? "pret" : "chargement";
    try {
      await envoyer({ type: "base", octets: g.octets.slice(0) });
      etat = "pret";
      this.date = g.date;
      return true;
    } catch (e) {
      etat = "erreur";
      this.erreur = e.message;
      console.warn("Moteur :", e.message);
      return false;
    }
  },

  async dateBase(pfx) { return (await idbLire(pfx + "base"))?.date || null; },

  // Renvoie les données de la page (même forme que donnees.json) avec les modifications rejouées
  async calculer(ops, params) {
    if (etat !== "pret") return null;
    return JSON.parse((await envoyer({ type: "calculer", ops, km: {}, params })).json);
  },

  // Déconnexion : rien de Régie ne reste sur le téléphone
  async effacer() {
    try { worker?.terminate(); } catch (e) { /* rien */ }
    worker = null; etat = "rien";
    await new Promise((ok) => { const r = indexedDB.deleteDatabase(IDB); r.onsuccess = r.onerror = r.onblocked = () => ok(); });
  },
};

window.Moteur = Moteur;
})();
