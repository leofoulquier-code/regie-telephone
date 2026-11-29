// Moteur de calcul de Régie, à part de la page (la page reste fluide pendant le chargement).
// Fait tourner le MÊME code Python que le PC (py/regie.zip) avec Pyodide, servi par la page elle-même.
// Messages reçus : {type:"base", octets} puis {type:"calculer", n, ops, km, params}. Répond {type, n, ...}.
"use strict";

let py = null, moteur = null, pret = null;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

// Fichier de la page, refusé si son empreinte n'est pas celle de moteur.json
async function fichierVerifie(info, nom) {
  const attendu = info.empreintes[nom];
  if (!attendu) throw new Error("fichier inconnu : " + nom);
  const r = await fetch("py/" + nom + "?h=" + attendu.slice(0, 12));
  if (!r.ok) throw new Error("fichier manquant : " + nom);
  const b = await r.arrayBuffer();
  if (hex(await crypto.subtle.digest("SHA-256", b)) !== attendu) throw new Error("fichier modifié : " + nom);
  return new Uint8Array(b);
}

async function charger() {
  const info = await (await fetch("py/moteur.json", { cache: "no-cache" })).json();
  importScripts(`py/${info.pyodide}/pyodide.js`);
  py = await self.loadPyodide({ indexURL: `py/${info.pyodide}/`, stdout: () => {}, stderr: () => {} });
  await py.loadPackage(info.paquets, { messageCallback: () => {} });
  for (const nom of info.roues) py.unpackArchive(await fichierVerifie(info, nom), "wheel");
  py.unpackArchive(await fichierVerifie(info, "regie.zip"), "zip", { extractDir: "/regie" });
  py.FS.mkdirTree("/home/regie");
  py.runPython("import sys; sys.path.insert(0, '/regie')");
  moteur = py.pyimport("moteur");
}

self.onmessage = async (e) => {
  const m = e.data || {};
  try {
    if (m.type === "base") {
      pret = pret || charger().catch((err) => { pret = null; throw err; });
      await pret;
      py.FS.writeFile("/home/regie/base.db", new Uint8Array(m.octets));
      if (!self.ouvert) { moteur.ouvrir(); self.ouvert = true; }
      self.postMessage({ type: "pret", n: m.n });
    } else if (m.type === "calculer") {
      await pret;
      const json = moteur.calculer(JSON.stringify(m.ops || []), JSON.stringify(m.km || {}), JSON.stringify(m.params || {}));
      self.postMessage({ type: "resultat", n: m.n, json });
    }
  } catch (err) {
    self.postMessage({ type: "erreur", n: m.n, message: String(err && err.message || err).slice(-600) });
  }
};
