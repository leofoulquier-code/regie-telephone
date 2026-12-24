// Régie sur téléphone : lit les données écrites par Régie (PC) dans le drive, et y dépose photos et modifications.
// Le moteur de calcul (calcul.js, même code Python que le PC) refait tous les chiffres ici, même PC éteint.
// Quand le PC tourne, il applique les modifications (mêmes règles) puis réécrit les données.
"use strict";

const { OneDrive, Serveur, Demo, stock, ErreurDrive } = window.Drives;
const Moteur = window.Moteur;
const Coffre = window.Coffre;
const DEMO = new URLSearchParams(location.search).has("demo");
const DRIVE = DEMO ? Demo : (window.REGIE_CONFIG || {}).serveur ? Serveur : OneDrive;
const PFX = DEMO ? "regie-demo-" : "regie-";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nb = (v, d = 0) => Number(v || 0).toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = (v) => Number(v || 0).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
const eur0 = (v) => Number(v || 0).toLocaleString("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const dfr = (d) => (d && d.length >= 10 ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "");
const dcourt = (d) => (d && d.length >= 10 ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : "");
const iso = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
const AUJ = () => iso(new Date());
const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const JOURS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const pl = (n, un, plusieurs = un + "s") => `${n} ${Math.abs(Number(n)) >= 2 ? plusieurs : un}`;
const majuscule = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const joursEntre = (a, b) => {
  if (!a) return [];
  const res = [], d = new Date(a.slice(0, 10) + "T12:00"), f = new Date((b || a).slice(0, 10) + "T12:00");
  for (let i = 0; d <= f && i < 400; i++) { res.push(iso(d)); d.setDate(d.getDate() + 1); }
  return res;
};
// Jours travaillés d'un contrat : la grille (jours, tarifs) ; ancien contrat : tous les jours du « du » au « au »
const tarifsDe = (c) => jsonListe(c?.tarifs).filter((x) => x && Array.isArray(x.jours) && x.jours.length)
  .map((x) => ({ jours: [...new Set(x.jours)].sort(), heures: Number(x.heures) || 0, cachets: Number(x.cachets) || 0, brut_jour: Number(x.brut_jour) || 0 }));
const joursDuContrat = (c) => {
  const s = new Set(jsonListe(c?.jours).filter((j) => typeof j === "string"));
  tarifsDe(c).forEach((x) => x.jours.forEach((j) => s.add(j)));
  return s.size ? [...s].sort() : joursEntre(c?.date_debut, c?.date_fin);
};
const aDesTrous = (js) => js.length > 1 && js.length < joursEntre(js[0], js[js.length - 1]).length;
// « 9, 10, 11 mars, 2 avril »
const listeJours = (js) => {
  const parMois = [];
  js.forEach((j) => { const m = j.slice(0, 7), d = parMois[parMois.length - 1]; if (d && d.m === m) d.j.push(Number(j.slice(8))); else parMois.push({ m, j: [Number(j.slice(8))] }); });
  return parMois.map((x) => `${x.j.join(", ")} ${MOIS[Number(x.m.slice(5)) - 1]}`).join(", ");
};
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const jsonListe = (s) => { try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; } };

// ------------------------------------------------------------------ état
let SNAP = null;      // instantané écrit par le PC
let DATA = null;      // ce que la page affiche : SNAP, ou le résultat du moteur
let CALC_N = 0;       // nombre de modifications déjà comprises dans DATA (moteur)
let FILE = [];        // modifications pas encore envoyées
let ENVOYES = [];     // envoyées, pas encore appliquées par le PC : [{nom, temps, ops}]
let DEPOTS = [];      // photos et fichiers envoyés : [{nom, date, etat}]
function chargerEtat() {   // après déverrouillage : tout est chiffré sur le téléphone
  SNAP = DATA = stock.get(PFX + "donnees");
  FILE = stock.get(PFX + "file") || [];
  ENVOYES = stock.get(PFX + "envoyes") || [];
  DEPOTS = stock.get(PFX + "depots") || [];
  CALC_N = 0;
}
let EN_LIGNE = true, SYNCHRO_EN_COURS = false;
const UI = { tab: "accueil", page: null, cal: null, jour: null, seg: "factures", annee: null };
const sauver = () => { stock.set(PFX + "file", FILE); stock.set(PFX + "envoyes", ENVOYES); stock.set(PFX + "depots", DEPOTS.slice(-30)); };

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.m); toast.m = setTimeout(() => (t.hidden = true), 2800);
}

const enCours = () => [...ENVOYES.flatMap((e) => e.ops), ...FILE];   // pas encore appliquées par le PC

// Numéro local d'une fiche créée sur le téléphone (moteur) <-> son identifiant provisoire « tmp-… »
const versTmp = (table, id) => DATA?.ids_locaux?.[table]?.[String(id)] || id;
function versLocal(table, id) {
  const l = DATA?.ids_locaux?.[table] || {};
  return Object.keys(l).find((k) => l[k] === id) ?? id;
}

// Les données vues par la page = résultat du moteur (ou instantané du PC) + modifications pas encore calculées
function vue(table) {
  let lignes = (DATA?.[table] || []).map((x) => ({ ...x }));
  const ops = enCours();
  if (DATA?.moteur) {
    const touchees = new Set(ops.slice(0, CALC_N).filter((o) => o.table === table).map((o) => String(versLocal(table, o.id))));
    lignes.forEach((x) => { if (touchees.has(String(x.id))) x._attente = true; });
  }
  for (const op of DATA?.moteur ? ops.slice(CALC_N) : ops) {
    if (op.table !== table) continue;
    const id = DATA?.moteur ? versLocal(table, op.id) : op.id;
    if (op.op === "creer") lignes.push({ ...op.donnees, id, _attente: true });
    else if (op.op === "modifier") lignes = lignes.map((x) => (String(x.id) === String(id) ? { ...x, ...op.donnees, _attente: true } : x));
    else if (op.op === "supprimer") lignes = lignes.filter((x) => String(x.id) !== String(id));
  }
  return lignes;
}

// Refait tous les calculs avec le moteur (base du PC + modifications du téléphone)
async function recalculer() {
  if (Moteur.etat !== "pret") return;
  if (recalculer.cours) { recalculer.encore = true; return; }
  recalculer.cours = true;
  try {
    do {
      recalculer.encore = false;
      const ops = enCours();
      const d = await Moteur.calculer(ops, {});
      if (d && !recalculer.encore) {
        d.genere = SNAP?.genere || d.genere;
        d.base_sha = SNAP?.base_sha;
        DATA = d; CALC_N = ops.length;
        rendre();
      }
    } while (recalculer.encore);
  } catch (e) {
    console.warn("Calcul :", e.message);
  } finally {
    recalculer.cours = false;
  }
}
const fiche = (table, id) => vue(table).find((x) => String(x.id) === String(id));
const enAttente = () => FILE.length + ENVOYES.reduce((n, e) => n + e.ops.length, 0);

async function enregistrer(table, op, id, donnees, avant) {
  if (id != null && DATA?.moteur) id = versTmp(table, id);   // fiche créée ici : le PC la connaît par son identifiant provisoire
  const o = { op, table, id: id ?? "tmp-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), donnees: donnees || {} };
  if (avant) o.avant = avant;
  FILE.push(o);
  sauver();
  rendre();
  recalculer();
  await envoyer();
  return o.id;
}

async function envoyer() {
  if (!FILE.length || !DRIVE.connecte()) return;
  const ops = FILE.slice();
  const nom = `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 7)}.json`;
  try {
    await DRIVE.ecrire("envois/" + nom, new Blob([JSON.stringify({ cree: new Date().toISOString(), operations: ops })], { type: "application/json" }));
    FILE = FILE.slice(ops.length);
    ENVOYES.push({ nom, temps: Date.now(), ops });
    EN_LIGNE = true;
    sauver();
    rendre();
  } catch (e) {
    EN_LIGNE = false;
    if (e.statut === 401) rendre();
  }
}

async function synchroniser(manuel) {
  if (!DRIVE.connecte() || SYNCHRO_EN_COURS) return;
  SYNCHRO_EN_COURS = true;
  try {
    await envoyer();
    const txt = await DRIVE.lire("donnees.json");
    const neuf = txt ? JSON.parse(txt) : null;
    // base du PC pour le moteur : seulement celle qui va avec donnees.json (même empreinte)
    // (lue pendant que le PC la réécrivait : on garde l'ancien état, la prochaine synchro reprendra)
    let baseOk = !neuf?.base_sha || !Moteur.disponible();
    if (!baseOk && neuf.base_sha === await Moteur.dateBase(PFX)) {
      baseOk = true;
      if (Moteur.etat !== "pret") await Moteur.charger(PFX);
    } else if (!baseOk) {
      const octets = await DRIVE.lireOctets("base.db");
      if (octets && hex(await crypto.subtle.digest("SHA-256", octets)) === neuf.base_sha) {
        baseOk = true;
        await Moteur.charger(PFX, octets, neuf.base_sha);   // si le moteur échoue, la page garde l'instantané du PC
      }
    }
    // les données du PC sont toujours prises (avant : si la base du moteur ne suivait pas, la page restait bloquée
    // sur d'anciennes données sans rien dire) ; seul le moteur de calcul attend sa base
    if (neuf) { SNAP = neuf; stock.set(PFX + "donnees", SNAP); }
    const genere = baseOk && SNAP?.genere ? new Date(SNAP.genere).getTime() : 0;   // base pas à jour : on garde tout
    const restants = new Set((await DRIVE.lister("envois")).map((f) => f.nom));
    const avant = enCours().length;
    ENVOYES = ENVOYES.filter((e) => restants.has(e.nom) || genere <= e.temps);
    if (!DATA?.moteur || enCours().length !== avant || DATA.base_sha !== SNAP?.base_sha) { DATA = SNAP; CALC_N = 0; }
    const boite = new Set((await DRIVE.lister("À déposer")).map((f) => f.nom));
    DEPOTS.forEach((d) => { if (d.etat === "attente" && !boite.has(d.nom)) d.etat = "range"; });
    EN_LIGNE = true;
    sauver();
    if (manuel) toast(txt ? "À jour" : "Pas encore de données : ouvre Regie sur le PC");
  } catch (e) {
    EN_LIGNE = false;
    if (manuel || e.statut === 401) toast(e.message || "Pas de réseau");
  } finally {
    SYNCHRO_EN_COURS = false;
    rendre();
    recalculer();
  }
}

// ------------------------------------------------------------------ photos et fichiers
async function compresser(f) {
  if (!f.type.startsWith("image/") || f.size < 900 * 1024) return f;
  try {
    const img = await createImageBitmap(f);
    const r = Math.min(1, 2200 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * r); c.height = Math.round(img.height * r);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    const b = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.85));
    return b && b.size < f.size ? b : f;
  } catch (e) { return f; }
}

async function deposer(fichiers, photo) {
  if (!DRIVE.connecte()) return toast("Connecte-toi d'abord");
  for (const f of fichiers) {
    const maintenant = new Date();
    const horo = `${iso(maintenant)} ${String(maintenant.getHours()).padStart(2, "0")}-${String(maintenant.getMinutes()).padStart(2, "0")}-${String(maintenant.getSeconds()).padStart(2, "0")}`;
    const blob = await compresser(f);
    const ext = blob.type === "image/jpeg" ? ".jpg" : (f.name.match(/\.[a-z0-9]+$/i)?.[0] || "").toLowerCase();
    const nom = photo ? `Photo ${horo}${ext || ".jpg"}` : (f.name || `Fichier ${horo}${ext}`).replace(/[\\/:*?"<>|]/g, "-");
    const d = { nom, date: maintenant.toISOString(), etat: "envoi" };
    DEPOTS.push(d); rendre();
    try {
      await DRIVE.ecrire("À déposer/" + nom, blob, (p) => { const b = $(`[data-depot="${CSS.escape(nom)}"] .progres i`); if (b) b.style.width = Math.round(p * 100) + "%"; });
      d.etat = "attente";
      toast("Envoyé : Regie le rangera");
    } catch (e) {
      d.etat = "erreur";
      toast(e.message || "Envoi impossible");
    }
    sauver(); rendre();
  }
}
$("#in-photo").onchange = (ev) => { deposer([...ev.target.files], true); ev.target.value = ""; };
$("#in-fichier").onchange = (ev) => { deposer([...ev.target.files], false); ev.target.value = ""; };

// ------------------------------------------------------------------ rendu
function haut(titre, sous = "", droite = "", retour = "") {
  $("#haut").innerHTML = `<div>${retour ? `<button class="lien" data-retour>‹ ${esc(retour)}</button>` : ""}<h1>${titre}</h1>${sous ? `<div class="sous">${sous}</div>` : ""}</div><div class="haut-d">${droite}${cloche()}</div>`;
  const r = $("[data-retour]");
  if (r) r.onclick = () => { UI.page = null; rendre(); };
}

// Cloche : notifications du PC (restent tant que ce n'est pas fait), moins ceux cochés ici et pas encore envoyés
function rappelsVisibles() {
  const faitsIci = new Set(enCours().filter((o) => o.table === "rappels" && o.op === "fait").map((o) => o.id));
  return (DATA?.rappels || []).filter((r) => !r.cle || !faitsIci.has(r.cle));
}
function cloche() {
  const n = rappelsVisibles().length;
  return `<button type="button" class="cloche" data-cloche aria-label="Notifications${n ? ` (${n})` : ""}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0"/></svg>${n ? `<span class="pastille">${n > 99 ? "99+" : n}</span>` : ""}</button>`;
}
function ouvrirRappels() {
  const f = $("#feuille"), liste = rappelsVisibles();
  const ligne = (r) => `<div class="rappel"><button type="button" class="notif" data-r-aller="${esc(r.aller)}"><b>${esc(r.titre || r.texte)}</b>${r.detail ? `<small>${esc(r.detail)}</small>` : ""}</button>${r.cle ? `<button type="button" class="btn-fait" data-r-fait="${esc(r.cle)}">Fait</button>` : `<span class="fl" aria-hidden="true">›</span>`}</div>`;
  const datees = liste.filter((r) => r.cle), autres = liste.filter((r) => !r.cle);
  f.innerHTML = `<header><span></span><h2>Notifications</h2><button type="button" id="f-annuler">Fermer</button></header>
    <form autocomplete="off">${liste.length
      ? (datees.length ? `<p class="groupe-n">À faire avant une date</p>${datees.map(ligne).join("")}` : "") + (autres.length ? `<p class="groupe-n">Il manque</p>${autres.map(ligne).join("")}` : "")
      : `<p class="doux">Rien à faire.</p>`}</form>`;
  f.hidden = false;
  const fermer = () => { f.hidden = true; f.innerHTML = ""; };
  $("#f-annuler").onclick = fermer;
  $$("[data-r-aller]", f).forEach((b) => (b.onclick = () => { fermer(); aller(b.dataset.rAller); }));
  $$("[data-r-fait]", f).forEach((b) => (b.onclick = async () => {
    if (DEMO) { toast("Démo : rien n'est envoyé"); return; }
    b.disabled = true;
    await enregistrer("rappels", "fait", b.dataset.rFait, {});
    ouvrirRappels();
  }));
}
function majPastilleIcone() {
  const n = rappelsVisibles().length;
  try { if (navigator.setAppBadge) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {}); } catch (e) { /* pas pris en charge */ }
}

function etatSynchro() {
  if (DEMO) return `<span class="puce ne">Démo</span>`;
  if (!EN_LIGNE) return `<span class="puce al">Hors ligne</span>`;
  if (enAttente()) return `<span class="puce ${DATA?.moteur ? "ne" : "al"}">${DATA?.moteur ? "Calculé ici" : "En attente du PC"}</span>`;
  return `<span class="puce ok">À jour</span>`;
}

// Couleur d'un employeur, MÊME règle et même palette que le PC (static/app.js, couleurEmp, COULEURS_EMP) : celle
// choisie dans sa fiche, sinon sa place dans la liste A→Z de tous les employeurs (fiches + contrats).
// Palette = classes e0..e9 / ce0..ce9 (style.css, --e0..--e9) ; seule une couleur choisie sur le PC est posée
// en direct après l'affichage (la règle de sécurité interdit le style écrit dans le HTML).
const normaliser = (t) => (t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
let TABLE_COULEURS = null;   // remise à zéro à chaque affichage (rendre), modifications en attente comprises
function tableCouleurs() {
  if (!TABLE_COULEURS) {
    const emps = vue("employeurs"), alias = new Map();
    for (const e of emps) {
      alias.set(normaliser(e.nom), e);
      for (const a of String(e.autres_noms || "").split("\n")) if (normaliser(a)) alias.set(normaliser(a), e);
    }
    TABLE_COULEURS = { alias, noms: [...new Set(emps.map((e) => normaliser(e.nom)))].sort() };
  }
  return TABLE_COULEURS;
}
const empreinteNom = (n) => { let h = 0; for (const ch of n) h = (h * 31 + ch.codePointAt(0)) >>> 0; return h; };
const rangEmp = (nom) => {
  const t = tableCouleurs(), n = normaliser(nom || "?"), e = t.alias.get(n);
  return (e ? t.noms.indexOf(normaliser(e.nom)) : empreinteNom(n)) % 10;
};
const couleurChoisie = (nom) => tableCouleurs().alias.get(normaliser(nom || "?"))?.couleur || "";
function couleursEmp() {
  $$("#ecran [data-emp]").forEach((i) => { const c = couleurChoisie(i.dataset.emp); if (c) i.style.background = c; });
  $$("#ecran [data-empfond]").forEach((i) => { const c = couleurChoisie(i.dataset.empfond); if (c) i.style.setProperty("--ce", c); });
}
new MutationObserver(couleursEmp).observe(document.getElementById("ecran") || document.body, { childList: true, subtree: true });
function rendre() {
  document.documentElement.dataset.theme = stock.get(PFX + "theme") || "sombre";
  $$("#tabs button").forEach((b) => b.classList.toggle("actif", b.dataset.tab === UI.tab));
  const ecran = $("#ecran");
  TABLE_COULEURS = null;
  ecran.classList.remove("fige");   // la fiche du jour la remet si elle est encore ouverte après l'affichage
  const garde = ecran.scrollTop, meme = rendre.dernier === UI.tab + UI.page;
  rendre.dernier = UI.tab + UI.page;
  rendre.meme = meme;   // même écran redessiné (synchro) : les écrans gardent leur saisie en cours
  if (!DRIVE.pret() || !DRIVE.connecte()) { $("#tabs").hidden = true; return accueilConnexion(); }
  $("#tabs").hidden = false;
  if (!DATA) DATA = { _vide: true, annee: new Date().getFullYear(), params: {}, rappels: [], france_travail: { heures: 0, objectif: 507, manque: 507 } };
  UI.annee = UI.annee || DATA.annee || new Date().getFullYear();
  if (!({ accueil: 1, calendrier: 1, ajouter: 1, frais: 1, plus: 1 })[UI.tab]) UI.tab = "accueil";
  ({ accueil, calendrier, ajouter, frais, plus })[UI.tab]();
  majBadgeRattacher();
  majPastilleIcone();
  if (meme) ecran.scrollTop = garde; else ecran.scrollTop = 0;
  lier();
}

function lier() {
  $$("[data-pct]").forEach((i) => (i.style.width = Math.max(0, Math.min(100, Number(i.dataset.pct) || 0)) + "%"));
  $$("[data-photo]").forEach((b) => (b.onclick = () => $("#in-photo").click()));
  $$("[data-fichier]").forEach((b) => (b.onclick = () => $("#in-fichier").click()));
  $$("[data-synchro]").forEach((b) => (b.onclick = () => synchroniser(true)));
  $$("[data-cloche]").forEach((b) => (b.onclick = ouvrirRappels));
  $$("[data-aller]").forEach((b) => (b.onclick = () => aller(b.dataset.aller)));
  $$("[data-tab-aller]").forEach((b) => (b.onclick = () => { UI.tab = b.dataset.tabAller; UI.page = null; rendre(); }));
  $$("[data-contrat]").forEach((b) => (b.onclick = () => formContrat(fiche("contrats", b.dataset.contrat))));
  $$("[data-nouveau]").forEach((b) => (b.onclick = () => FORMS[b.dataset.nouveau](null, b.dataset.jour)));
  $$("[data-edit]").forEach((b) => (b.onclick = () => { const [t, id] = b.dataset.edit.split(":"); FORMS[t](fiche(t, id)); }));
}

// Liens de la liste « À faire » du PC vers les écrans du téléphone
function aller(cible) {
  const vers = { "a-completer": ["plus", "documents"], rattacher: ["plus", "documents"], contrats: ["plus", "contrats"], mois: ["plus", "contrats"], factures: ["frais", null, "factures"],
    chomage: ["plus", "chomage"], ft: ["plus", "chomage"], conges: ["plus", "cs"], parametres: ["plus", "reglages"], impots: ["plus", "impots"], documents: ["plus", "documents"],
    employeurs: ["plus", "employeurs"], trajets: ["frais", null, "km"], repas: ["frais", null, "repas"] }[cible] || [cible, null];
  if (!({ accueil: 1, calendrier: 1, ajouter: 1, frais: 1, plus: 1 })[vers[0]]) { vers[0] = "accueil"; vers[1] = null; }
  UI.tab = vers[0]; UI.page = vers[1]; if (vers[2]) UI.seg = vers[2];
  rendre();
}

function accueilConnexion() {
  haut("", "");
  $("#haut").innerHTML = "";
  const pret = DRIVE.pret();
  $("#ecran").innerHTML = `<div class="bienvenue"><h1 class="sans-marge logo-mot">Re<b>gie</b></h1>
    ${pret ? `<p class="doux">Connecte ton compte Microsoft. Regie n'aura accès qu'à un seul dossier de ton OneDrive : Applications / Régie.</p>
      <p class="doux">Microsoft doit te demander seulement « accès aux fichiers de l'application ». S'il demande plus (tous tes fichiers, tes mails…), refuse : ce n'est pas Regie.</p>
      <button class="btn" id="btn-connexion">Se connecter avec Microsoft</button>`
      : `<p class="doux">Page pas encore reliée à Microsoft (identifiant manquant dans config.js).</p>`}
    <a class="lien" href="?demo">Essayer avec des données inventées</a></div>`;
  const b = $("#btn-connexion");
  if (b) b.onclick = () => DRIVE.connecter().catch((e) => toast(e.message));
}

// ------------------------------------------------------------------ Accueil (refonte 2026 : blocs, comme le PC)
const SERVEUR = !DEMO && !!(window.REGIE_CONFIG || {}).serveur;
// couleur d'un employeur : une classe (aucun style écrit dans le HTML)
const classeEmp = (nom) => "e" + rangEmp(nom);
// premier employeur (hors prépa) d'un jour : sa couleur teinte la case, comme sur le PC
const empDuJour = (x) => (x.items.find((it) => !it.prepa) || x.items[0])?.c.employeur || "";
const tuile = (o) => `<${o.href ? `a href="${esc(o.href)}" target="_blank" rel="noopener"` : o.attrs ? `button ${o.attrs}` : "div"} class="tuile ${o.cls || ""}">
  ${o.haut ? `<small>${o.haut}</small>` : ""}${o.titre ? `<span class="tt">${o.titre}</span>` : ""}${o.sous ? `<span class="ts">${o.sous}</span>` : ""}${o.m != null ? `<b>${o.m}</b>` : ""}
  </${o.href ? "a" : o.attrs ? "button" : "div"}>`;
const rangee = (titre, n, tuiles) => `<div class="csep">${titre}${n != null ? ` <span>${n}</span>` : ""}</div><div class="rangee">${tuiles}</div>`;
// heures d'un contrat tombant dans un mois (grille de jours si elle existe, sinon le contrat entier s'il commence ce mois-là)
function heuresDuMois(c, mm) {
  const t = tarifsDe(c);
  // « heures » d'un groupe de la grille = total du groupe (periodes.py) : réparti sur ses jours
  if (t.length) return t.reduce((s, x) => s + x.heures * x.jours.filter((j) => j.startsWith(mm)).length / x.jours.length, 0);
  return (c.date_debut || "").startsWith(mm) ? Number(c.nb_heures || 0) : 0;
}
function chiffresAccueil() {
  const a = DATA.annee, s = DATA.synthese?.[a], d = s?.declaration || {};
  const mm = AUJ().slice(0, 7), rm = (DATA.revenus_mois || []).find((x) => x.mois === mm) || {};
  const ft = DATA.france_travail || {}, imp = DATA.impot || {};
  return {
    mm, net: rm.total == null ? null : Number(rm.total), estime: !!(rm.salaire_estime || rm.ft_estime),
    heures: vue("contrats").reduce((t, c) => t + heuresDuMois(c, mm), 0),
    ft, ok: (ft.heures || 0) >= (ft.objectif || 507), pct: Math.min(100, (ft.heures || 0) / (ft.objectif || 507) * 100),
    frais: Number(s?.total_frais_reels ?? d.case_1AK ?? 0), dix: Number(d.abattement_10 || 0),
    impot: imp.impot, impotEstime: !!imp.alerte_estime,
  };
}
function accueil() {
  const k = chiffresAccueil(), mois = majuscule(MOIS[Number(k.mm.slice(5)) - 1]);
  haut(`${mois} <span class="doux">${k.mm.slice(0, 4)}</span>`, "", etatSynchro());
  const auj = AUJ();
  const avenir = vue("contrats").flatMap((c) => joursDuContrat(c).filter((j) => j >= auj).map((j) => ({ j, c }))).sort((x, y) => x.j.localeCompare(y.j)).slice(0, 12);
  const rappels = rappelsVisibles();
  $("#ecran").innerHTML = `
    ${DATA._vide ? `<div class="carte"><h3>En attente du PC</h3><div class="doux">Ouvre une fois Regie sur le PC. Ensuite tout marche ici.</div>
      <button class="btn espace-haut" data-photo>Prendre une photo</button></div>` : ""}
    <div><small class="doux">Net ${k.estime ? "estimé " : ""}du mois</small><div class="tres-gros">${k.net == null ? "–" : eur0(k.net)}</div></div>
    <div class="tuiles2">
      ${tuile({ attrs: 'data-tab-aller="calendrier"', haut: "Heures ce mois", m: nb(k.heures, 1).replace(",0", "") + " h" })}
      ${tuile({ attrs: 'data-aller="chomage"', cls: k.ok ? "ok" : "", haut: "Renouvellement", m: `${nb(k.ft.heures || 0, 0)} h / ${k.ft.objectif || 507} h`, sous: `<small>${k.ok ? "objectif atteint" : `il manque ${nb(k.ft.manque ?? 507, 0)} h`}</small><span class="jauge"><i data-pct="${Math.round(k.pct)}"></i></span>` })}
      ${tuile({ attrs: 'data-tab-aller="frais"', haut: "Frais réels " + DATA.annee, m: eur0(k.frais), sous: k.dix ? "10 % : " + eur0(k.dix) : "" })}
      ${tuile({ attrs: 'data-aller="impots"', haut: "Impôt estimé " + DATA.annee, m: k.impot == null ? "–" : eur0(k.impot), sous: k.impotEstime ? '<span class="w">chômage estimé</span>' : "" })}
    </div>
    ${rangee("À venir", null, avenir.length ? avenir.map(({ j, c }) => tuile({ attrs: `data-contrat="${esc(c.id)}"`, haut: `<i class="ty ${classeEmp(c.employeur)}" data-emp="${esc(c.employeur || "")}"></i>${esc(majuscule(JOURS[new Date(j + "T12:00").getDay()]).slice(0, 3))} ${Number(j.slice(8))} ${MOIS_C[Number(j.slice(5, 7)) - 1].toLowerCase()}`, titre: esc(c.employeur || "Contrat"), sous: esc(c.lieu || c.poste || "") })).join("") : `<div class="doux">Rien de prévu.</div>`)}
    ${rappels.length ? rangee("À faire", rappels.length, rappels.map((r) => tuile({ cls: "warn", attrs: `data-aller="${esc(r.aller)}"`, titre: esc(r.titre || r.texte), sous: esc(r.detail || "") })).join("")) : ""}
    <div class="sync">${pied()}</div>`;
}

// ------------------------------------------------------------------ Plus
const PAGES = {
  chomage: "Chômage", cs: "Congés Spectacles", impots: "Impôts", documents: "Documents", employeurs: "Employeurs", moi: "Moi", reglages: "Réglages",
};
function plus() {
  if (UI.page) return (PAGE[UI.page] || PAGE.reglages)();
  haut("Plus", "", etatSynchro());
  const k = chiffresAccueil(), cs = csEnCours(), mm = AUJ().slice(0, 7);
  const resume = {
    chomage: k.ok ? "507 h atteintes" : `Il manque ${nb(k.ft.manque ?? 507)} h`,
    cs: cs ? "Estimé " + eur0(cs.indemnite) : "",
    impots: k.impot == null ? "" : eur0(k.impot) + " estimé",
    documents: `${(DATA.documents || []).filter((d) => (d.date || "").startsWith(mm)).length} ce mois`,
    employeurs: `${vue("employeurs").length}`,
    moi: "", reglages: DEMO ? "Démo" : "",
  };
  $("#ecran").innerHTML = `<div class="menu-l">${Object.entries(PAGES).map(([p, l]) => `<button class="ligne" data-page="${p}"><span class="g">${l}</span><span class="fl">${esc(resume[p])} ›</span></button>`).join("")}</div>
    <div class="sync">${pied()}</div>`;
  $$("[data-page]").forEach((b) => (b.onclick = () => { UI.page = b.dataset.page; rendre(); }));
}
function csEnCours() {
  const l = DATA.conges || [];
  return l.find((x) => x.etat === "en_cours") || l[l.length - 1] || null;
}

// Vue globale : « Du 09/03 au 20/11 · 42 jours · 310 h · 9 800 € »
function resumeAnnee(l) {
  const js = [...new Set(l.flatMap(joursDuContrat))].sort();
  const h = l.reduce((t, c) => t + Number(c.nb_heures || 0), 0), ca = l.reduce((t, c) => t + Number(c.nb_cachets || 0), 0);
  const b = l.reduce((t, c) => t + Number(c.brut || 0), 0);
  return `<div class="carte"><h3>Total ${UI.annee}</h3><div class="resume-c">${js.length ? `Du ${dcourt(js[0])} au ${dcourt(js[js.length - 1])} · ` : ""}${js.length} jour${js.length > 1 ? "s" : ""}${h ? ` · ${nb(h, 1).replace(",0", "")} h` : ""}${ca ? ` · ${nb(ca, 1).replace(",0", "")} cachet${ca > 1 ? "s" : ""}` : ""} · <b>${eur0(b)}</b></div>
    <div class="doux">${l.length} contrat${l.length > 1 ? "s" : ""}</div></div>`;
}
const navAnnee = () => `<div class="nav-mois"><button id="a-prec" aria-label="Année précédente">‹</button><button id="a-suiv" aria-label="Année suivante">›</button></div>`;
const lierAnnee = () => { const p = $("#a-prec"), s = $("#a-suiv"); if (p) p.onclick = () => { UI.annee--; rendre(); }; if (s) s.onclick = () => { UI.annee++; rendre(); }; };
const ligneV = (g, d) => `<div class="ligne"><span class="g">${g}</span><span class="d"><b>${d}</b></span></div>`;

const PAGE = {
  contrats() {
    haut("Contrats", String(UI.annee), `<button class="lien" data-nouveau="contrats">+ Nouveau</button>`, "Plus");
    const l = vue("contrats").filter((c) => String(c.date_debut || c.annee).startsWith(String(UI.annee))).sort((x, y) => (y.date_debut || "").localeCompare(x.date_debut || ""));
    const parMois = {};
    l.forEach((c) => (parMois[(c.date_debut || "").slice(0, 7)] = [...(parMois[(c.date_debut || "").slice(0, 7)] || []), c]));
    $("#ecran").innerHTML = (l.length ? Object.entries(parMois).map(([m, cs]) => `<div class="carte"><h3>${m ? majuscule(MOIS[Number(m.slice(5, 7)) - 1]) : "Sans date"} · ${eur0(cs.reduce((t, c) => t + Number(c.brut || 0), 0))}</h3>
      ${cs.map((c) => ligneContrat(c)).join("")}</div>`).join("") + resumeAnnee(l) : `<div class="vide">Aucun contrat en ${UI.annee}.</div>`)
      + `<div class="centre-f">${navAnnee()}</div>`;
    lierAnnee();
  },
  chomage() {
    haut("Chômage", "", "", "Plus");
    const k = chiffresAccueil(), ft = k.ft;
    const droits = (DATA.droits_ft || []).slice().sort((x, y) => (y.date_debut || "").localeCompare(x.date_debut || ""));
    const d0 = droits[0];
    const mois = (DATA.estimation_ft?.mois || []).filter((m) => m.jours_payes || m.net || m.verse_net);
    const verse = mois.reduce((t, m) => t + Number(m.verse_net || 0), 0);
    const estime = mois.filter((m) => m.verse_net == null).reduce((t, m) => t + Number(m.net || 0), 0);
    $("#ecran").innerHTML = `
      <div><small class="doux">Renouvellement${ft.debut ? ` · du ${dfr(ft.debut)} au ${dfr(ft.fin)}` : ""}</small>
      <div class="tres-gros ${k.ok ? "ok-t" : ""}">${nb(ft.heures || 0, 0)} h / ${ft.objectif || 507} h</div>
      <div class="jauge grande"><i data-pct="${Math.round(k.pct)}"></i></div><small class="doux">${k.ok ? "objectif atteint" : `il manque ${nb(ft.manque ?? 507, 0)} h`}${ft.anniversaire ? ` · date anniversaire dans ${ft.jours_avant} jours` : ""}</small></div>
      <div class="tuiles2">
        ${tuile({ haut: "Versé " + DATA.annee, m: eur0(verse) })}
        ${tuile({ cls: estime ? "warn" : "", haut: "Estimé, pas encore versé", m: eur0(estime) })}
        ${d0 ? tuile({ haut: "Allocation par jour", m: eur(d0.aj_nette), sous: "nette" }) : ""}
        ${d0 ? tuile({ haut: "Fin des droits", m: dfr(d0.fin || d0.date_fin) || "–" }) : ""}
      </div>
      ${d0 ? `<div class="csep">Mes droits</div><div class="liste">
        ${ligneV("Depuis le", dfr(d0.date_debut))}${d0.annexe ? ligneV("Annexe", esc(d0.annexe)) : ""}
        ${d0.salaire_reference ? ligneV("Salaire de référence", eur0(d0.salaire_reference)) : ""}${d0.heures ? ligneV("Heures retenues", nb(d0.heures) + " h") : ""}</div>` : ""}
      ${mois.length ? `<div class="csep">Mois par mois</div><div class="liste">${mois.map((m) => `<div class="ligne"><span class="g">${majuscule(MOIS[Number(m.mois.slice(5, 7)) - 1])}
        <span class="doux"> · ${m.jours_payes} j payés</span></span><span class="d"><b>${eur0(m.verse_net ?? m.net)}</b>${m.verse_net == null ? `<br><span class="doux">estimé</span>` : ""}</span></div>`).join("")}</div>` : ""}`;
  },
  // ancien nom, gardé pour les liens « À faire » du PC
  ft() { UI.page = "chomage"; return PAGE.chomage(); },
  cs() {
    haut("Congés Spectacles", "", "", "Plus");
    const l = (DATA.conges || []).slice().reverse(), c = csEnCours();
    $("#ecran").innerHTML = c ? `
      <div><small class="doux">Période du ${dfr(c.debut)} au ${dfr(c.fin)} · versé à partir du ${dfr(c.versement)}</small>
      <div class="tres-gros">${eur0(c.indemnite)}</div><small class="doux">${c.etat === "en_cours" ? "estimé à ce jour" : "estimé"}</small></div>
      <div class="tuiles2">
        ${tuile({ haut: "Jours de congé", m: nb(c.jours_conges, 1).replace(",0", "") + " j" })}
        ${tuile({ haut: "Brut de la période", m: eur0(c.brut) })}
        ${c.plafond_jour ? tuile({ haut: "Plafond par jour", m: eur0(c.plafond_jour) }) : ""}
        ${tuile({ haut: "Contrats", m: nb(c.nb_contrats) })}
      </div>
      ${l.length > 1 ? `<div class="csep">Périodes</div><div class="liste">${l.map((x) => ligneV(`${dfr(x.debut).slice(-4)}-${dfr(x.fin).slice(-4)}<span class="doux"> · ${x.recu != null ? "reçu" : "estimé"}</span>`, eur0(x.recu ?? x.indemnite))).join("")}</div>` : ""}`
      : `<div class="vide">Rien à estimer pour l'instant.</div>`;
  },
  impots() {
    const a = UI.annee, s = DATA.synthese?.[a], imp = a === DATA.annee ? DATA.impot : null;
    haut(`Impôts <span class="doux">${a}</span>`, "", navAnnee(), "Plus");
    if (!s) { $("#ecran").innerHTML = `<div class="vide">Pas de chiffres pour ${a} sur le téléphone.</div>`; return lierAnnee(); }
    const d = s.declaration || {}, reels = imp ? imp.deduction_type === "frais réels" : d.conseil === "frais_reels";
    const reelsCases = d.conseil === "frais_reels";   // les cases suivent le même choix que la case 1AJ affichée
    const cas = (l, v, cls = "") => `<div class="cas ${cls}"><span>${l}</span><b>${v}</b></div>`;
    $("#ecran").innerHTML = `
      ${imp ? `<div><small class="doux">Impôt estimé pour l'année</small><div class="tres-gros">${eur0(imp.impot)}</div>
        <small class="doux">${reels ? "Frais réels plus avantageux" : "Forfait 10 % plus avantageux"}</small></div>
        <div class="csep">Du revenu à l'impôt</div><div class="cascade">
        ${cas("Revenus", eur0(Number(imp.revenu_imposable || 0) + Number(imp.deduction || 0)))}
        ${cas(imp.deduction_type === "frais réels" ? "− Frais réels" : "− Forfait 10 %", eur0(imp.deduction), "moins")}
        ${cas("= Revenu imposable", eur0(imp.revenu_imposable), "egal")}
        ${Number(imp.dons_reduction) ? cas("− Dons", eur0(imp.dons_reduction), "moins") : ""}
        ${cas("= Impôt estimé", eur0(imp.impot), "egal fort")}
        ${Number(imp.deja_preleve) ? cas("Déjà prélevé", eur0(imp.deja_preleve), "moins") : ""}</div>
        ${imp.alerte_estime ? `<p class="w">Plus de la moitié des revenus sont du chômage estimé.</p>` : ""}` : ""}
      <div class="csep">Cases de la déclaration</div>
      <div class="tuiles2">
        ${tuile({ haut: "Case 1AJ", titre: "Salaires", m: eur0(d.case_1AJ_a_declarer ?? d.case_1AJ) })}
        ${tuile({ haut: "Case 1AK", titre: "Frais réels", m: eur0(d.case_1AK), cls: reelsCases ? "ok" : "" })}
        ${d.case_1AP ? tuile({ haut: "Case 1AP", titre: "Chômage", m: eur0(d.case_1AP) }) : ""}
        ${tuile({ haut: "Forfait 10 %", titre: "Si pas de frais réels", m: eur0(d.abattement_10), cls: reelsCases ? "" : "ok" })}
      </div>
      ${(s.frais?.groupes || []).length ? `<div class="csep">Détail des frais</div><div class="liste">${s.frais.groupes.map(([g, tot]) => ligneV(esc(g), eur0(tot))).join("")}</div>` : ""}`;
    lierAnnee();
  },
  documents() {
    haut("Documents", "", "", "Plus");
    const NOMS = { recap: "Récap", contrat: "Contrats", fiche_paie: "Bulletins", aem: "AEM", conges: "Congés Spectacles", facture: "Frais", frais: "Frais", indemnite: "France Travail", impots: "Impôts", autre: "Autres" };
    const ORDRE = Object.keys(NOMS);
    const q = (UI.qdoc || "").toLowerCase();
    const l = (DATA.documents || []).filter((d) => !q || (d.nom || "").toLowerCase().includes(q)).sort((x, y) => (y.date || "").localeCompare(x.date || ""));
    const parMois = {};
    l.forEach((d) => { const m = (d.date || "").slice(0, 7) || "sans"; (parMois[m] = parMois[m] || {}); (parMois[m][d.type] = parMois[m][d.type] || []).push(d); });
    const nomMois = (m) => (m === "sans" ? "Sans date" : `${majuscule(MOIS[Number(m.slice(5, 7)) - 1])} ${m.slice(0, 4)}`);
    $("#ecran").innerHTML = `<input class="champ-r" type="search" id="q-doc" aria-label="Chercher un document" value="${esc(UI.qdoc || "")}">`
      + (l.length ? Object.entries(parMois).map(([m, types]) => `<div class="mois-t">${nomMois(m)}</div>` + Object.entries(types).sort(([a], [b]) => ORDRE.indexOf(a) - ORDRE.indexOf(b))
        .map(([t, ds]) => rangee(NOMS[t] || esc(t), ds.length, ds.map((d) => tuile({ href: SERVEUR ? `/fichiers/${encodeURIComponent(d.id)}` : "", haut: `<i class="ty d-${esc(d.type)}"></i>${dcourt(d.date)}`, titre: esc(d.nom) })).join(""))).join("")).join("")
        : `<div class="vide">${q ? "Aucun document trouvé." : "Aucun document."}</div>`);
    const c = $("#q-doc");
    c.oninput = () => { UI.qdoc = c.value; clearTimeout(c.t); c.t = setTimeout(() => { if (UI.tab !== "plus" || UI.page !== "documents") return; rendre(); const n = $("#q-doc"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); };
  },
  employeurs() {
    haut("Employeurs", "", `<button class="btn-p" data-nouveau="employeurs">+ Nouveau</button>`, "Plus");
    const MODES = { aucun: "rien", plafond: "remboursé sur ticket, max", panier: "panier fixe", exonere: "défraiement" };
    const l = vue("employeurs").sort((a, b) => String(a.nom || "").localeCompare(String(b.nom || ""), "fr"));
    $("#ecran").innerHTML = `<div class="liste">${l.length ? l.map((e) => { const r = e.regle_repas; return `<button class="ligne" data-edit="employeurs:${esc(e.id)}"><span class="g"><b><i class="ty ${classeEmp(e.nom)}" data-emp="${esc(e.nom || "")}"></i>${esc(e.nom)}</b>
      <span class="doux">${r && r.mode ? `Repas : ${MODES[r.mode] || esc(r.mode)}${r.montant && r.mode !== "aucun" ? " " + eur(r.montant) : ""}` : e.annee ? `${e.annee.contrats} contrat${e.annee.contrats > 1 ? "s" : ""} en ${DATA.annee} · ${eur0(e.annee.brut)}` : esc(e.adresse || "")}</span></span>
      <span class="crayon" aria-label="Modifier"></span></button>`; }).join("") : `<div class="vide">Aucun employeur.</div>`}</div>`;
  },
  moi() {
    haut("Moi", "", "", "Plus");
    const p = DATA.params || {}, v = p.vehicule || {}, b = (p.bureau || {})[String(DATA.annee)] || null;
    const fixes = vue("frais_fixes").filter((x) => !x.annee || Number(x.annee) === DATA.annee);
    const d0 = (DATA.droits_ft || []).slice().sort((x, y) => (y.date_debut || "").localeCompare(x.date_debut || ""))[0];
    const PROF = { autre: "Technicien", artiste: "Artiste", dramatique: "Artiste dramatique" };
    $("#ecran").innerHTML = `<div class="tuiles2">
      ${tuile({ titre: "Identité", sous: [esc(p.nom || ""), PROF[p.profession] || esc(p.profession || "")].filter(Boolean).join(" · ") || "à remplir sur le PC" })}
      ${tuile({ titre: "Domicile", sous: esc(p.adresse_domicile || "à remplir sur le PC") })}
      ${tuile({ titre: "Foyer et impôt", sous: `${nb(p.parts_foyer || 1, 1).replace(",0", "")} part${Number(p.parts_foyer || 1) > 1 ? "s" : ""}${p.taux_pas ? ` · PAS ${nb(p.taux_pas, 1)} %` : ""}` })}
      ${tuile({ titre: "Véhicule", sous: v.cv ? `${esc(v.cv)} CV${v.electrique ? " · électrique" : ""}` : "à remplir sur le PC" })}
      ${tuile({ titre: "Bureau", sous: b && b.piece ? `${nb(b.piece)} m² sur ${nb(b.total)} m²` : "à remplir sur le PC" })}
      ${tuile({ attrs: 'data-moi="fixes"', titre: "Frais fixes", sous: `${fixes.length} frais` })}
      ${tuile({ attrs: 'data-aller="chomage"', titre: "France Travail", sous: d0 ? `Droits au ${dfr(d0.date_debut)}` : "pas de fiche" })}
    </div>
    <div id="moi-fixes" ${UI.moi === "fixes" ? "" : "hidden"}><div class="csep">Frais fixes ${DATA.annee}</div><div class="liste">
      ${fixes.length ? fixes.map((x) => `<button class="ligne" data-edit="frais_fixes:${esc(x.id)}"><span class="g"><b>${esc(x.libelle || x.nature || "Frais fixe")}</b>
        <span class="doux">${x.periodicite === "an" ? "par an" : "par mois"} · ${nb(x.part_pro)} % pro</span></span><span class="d"><b>${eur(x.montant)}</b></span></button>`).join("") : `<div class="vide">Aucun frais fixe.</div>`}</div>
      <button class="btn2" data-nouveau="frais_fixes"><span>+ Nouveau frais fixe</span><span class="fl">›</span></button></div>`;
    $$("[data-moi]").forEach((x) => (x.onclick = () => { UI.moi = UI.moi === "fixes" ? null : "fixes"; rendre(); }));
  },
  reglages() {
    haut("Réglages", "", "", "Plus");
    const theme = stock.get(PFX + "theme") || "sombre";
    $("#ecran").innerHTML = `<div class="liste">
      <div class="ligne"><span class="g">Thème</span><div class="seg"><button data-theme="sombre" class="${theme === "sombre" ? "on" : ""}">Sombre</button><button data-theme="clair" class="${theme === "clair" ? "on" : ""}">Clair</button></div></div>
      <div class="ligne"><span class="g">${DEMO ? "Démo, données inventées" : esc(DRIVE.nom)}</span><span class="${DEMO ? "doux" : "ok-t"}">${DEMO ? "Démo" : "Connecté"}</span></div>
      ${SERVEUR ? "" : `<div class="ligne"><span class="g">Dossier</span><span class="doux">${esc(DRIVE.dossier || "Applications / Régie")}</span></div>`}
      ${enAttente() ? `<div class="ligne"><span class="g">En attente du PC</span><span class="doux">${pl(enAttente(), "modification")}</span></div>` : ""}</div>
      <button class="btn2" data-synchro><span>Actualiser maintenant</span></button>
      ${DEMO ? "" : `<div class="liste" id="bloc-faceid" hidden></div>`}
      ${DEMO ? "" : `<button class="btn2" id="btn-verrou"><span>Verrouiller maintenant</span></button>`}
      ${DEMO ? `<a class="btn2" href="./"><span>Quitter la démo</span></a>` : `<button class="danger" id="btn-deco">Se déconnecter et tout effacer du téléphone</button>`}`;
    const v = $("#btn-verrou");
    if (v) v.onclick = verrouiller;
    if (!rendre.meme) { Object.assign(FID_UI, { etape: "", msg: "", saisie: "", code: "" }); Coffre.oublierFaceIdAConfirmer(); }
    blocFaceId();
    $$("#ecran [data-theme]").forEach((b) => (b.onclick = () => { stock.set(PFX + "theme", b.dataset.theme); rendre(); }));
    const d = $("#btn-deco");
    if (d) d.onclick = async () => {
      if (enAttente() && !d.dataset.sur) {
        d.dataset.sur = "1"; d.textContent = `${pl(enAttente(), "modification pas encore reçue", "modifications pas encore reçues")} par le PC : toucher encore pour tout effacer`;
        return;
      }
      await toutEffacer();
    };
  },
  compte() { UI.page = "reglages"; return PAGE.reglages(); },
};

// Réglages > Face ID : activer (code vérifié d'abord, puis bouton qui lance Face ID) ou désactiver.
// Caché si le téléphone ne le permet pas. L'état est gardé hors de l'écran : un rafraîchissement ne perd rien.
const FID_UI = { etape: "", msg: "", saisie: "", code: "" };
async function blocFaceId(etape, msg = "") {
  if (etape !== undefined) Object.assign(FID_UI, { etape, msg, saisie: "" }, etape === "activer" ? {} : { code: "" });
  if (etape !== undefined && etape !== "confirmer") Coffre.oublierFaceIdAConfirmer();
  if (!(await Coffre.faceIdPossible())) return;
  const b = $("#bloc-faceid");   // relu après l'attente : l'écran a pu être redessiné
  if (!b) return;
  const actif = Coffre.faceIdActif(), e = FID_UI.etape;
  b.hidden = false;
  b.innerHTML = `<div class="ligne"><span class="g">Face ID</span>${actif ? `<span class="ok-t">Activé</span>` : `<span class="doux">Code seulement</span>`}</div>
    ${e === "code" ? `<form class="ligne" id="f-fid" autocomplete="off"><input id="in-fid" class="code-petit" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required aria-label="Ton code">
      <button class="btn-p" id="fid-ok">Valider</button></form>` : ""}
    ${FID_UI.msg ? `<div class="ligne"><span class="doux">${esc(FID_UI.msg)}</span></div>` : ""}
    ${e === "activer" || e === "confirmer" ? `<button class="ligne" id="fid-lancer"><span class="g">${e === "confirmer" ? "Confirmer avec Face ID" : "Activer Face ID maintenant"}</span><span class="fl">›</span></button>` : ""}
    ${e ? "" : `<button class="ligne" id="fid-basculer"><span class="g">${actif ? "Désactiver Face ID" : "Activer Face ID"}</span><span class="fl">›</span></button>`}`;
  const t = $("#fid-basculer");
  if (t) t.onclick = () => { if (actif) { Coffre.desactiverFaceId(); blocFaceId("", "Face ID désactivé. Le code reste demandé."); } else blocFaceId("code", "Tape ton code."); };
  const f = $("#f-fid");
  if (f) {
    const champ = $("#in-fid");
    champ.value = FID_UI.saisie;
    champ.oninput = () => { FID_UI.saisie = champ.value; };
    champ.focus();
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      const c = champ.value;
      if (!/^\d{6}$/.test(c)) return blocFaceId("code", "Il faut 6 chiffres.");
      $("#fid-ok").disabled = true;
      const r = await Coffre.verifierCode(c);
      if (r === "efface") { location.replace(location.pathname); return; }
      if (r !== true) return blocFaceId("code", `Code faux. Encore ${pl(Coffre.essaisRestants(), "essai")} avant effacement.`);
      FID_UI.code = c;
      blocFaceId("activer");
    };
  }
  const l = $("#fid-lancer");
  if (l) l.onclick = async () => {
    l.disabled = true;
    // Face ID s'affiche tout de suite (geste du toucher) ; 2e toucher si l'iPhone le demande
    const r = FID_UI.etape === "confirmer" ? await Coffre.confirmerFaceId() : await Coffre.activerFaceId(FID_UI.code);
    FID_UI.code = "";
    if (r === "confirmer") return blocFaceId("confirmer", "Encore une fois pour confirmer.");
    if (r === true) blocFaceId("", "Face ID activé.");
    else blocFaceId("", r === "Annulé." ? "" : r);
  };
}


function pied() {
  const g = DATA?.genere ? new Date(DATA.genere) : null;
  const n = enAttente();
  return `<span class="dot ${n || !EN_LIGNE ? "attente" : ""}"></span>${g ? `Données du PC : ${dcourt(iso(g))} à ${String(g.getHours()).padStart(2, "0")}:${String(g.getMinutes()).padStart(2, "0")}` : "Pas encore de données du PC"}${n ? ` · ${n} modification${n > 1 ? "s" : ""} en attente du PC` : ""}
    · <button class="lien" data-synchro>Actualiser</button>`;
}

// ------------------------------------------------------------------ Calendrier
// Vues : mois (les mois défilent au doigt), 3 mois (plus petit), année. Toucher un jour ouvre sa fiche en bas.
const VUES_CAL = { mois: "Mois", liste: "Liste", annee: "Année" };
const NOMS_DOC = { contrat: "Contrat", fiche_paie: "Bulletin", aem: "AEM", conges: "Congés", facture: "Facture", frais: "Frais", repas: "Repas", indemnite: "France Travail", impots: "Impôts", autre: "Autre" };
const ONGLETS_DOC = [["contrat", "Contrat"], ["fiche_paie", "Bulletin"], ["aem", "AEM"], ["conges", "Congés"], ["frais", "Frais"]];
const cleMois = (a, m) => `${a}-${String(m + 1).padStart(2, "0")}`;
const posDans = (el) => el.getBoundingClientRect().top - $("#ecran").getBoundingClientRect().top + $("#ecran").scrollTop;
const MOIS_C = ["Janv.", "Févr.", "Mars", "Avr.", "Mai", "Juin", "Juil.", "Août", "Sept.", "Oct.", "Nov.", "Déc."];
const moisPlus = (a, m, n) => { const t = a * 12 + m + n; return { a: Math.floor(t / 12), m: ((t % 12) + 12) % 12 }; };

function infoJours() {   // {date: {contrats:[], items:[{c, prepa}], prepa:bool, presta:bool, docs:n}}
  const res = {};
  for (const c of vue("contrats")) {
    const prepa = new Set(jsonListe(c.jours_prepa));
    const nd = (c.docs || []).length;
    for (const j of joursDuContrat(c)) {
      res[j] = res[j] || { contrats: [], items: [], prepa: false, presta: false, docs: 0 };
      res[j].contrats.push(c);
      res[j].items.push({ c, prepa: prepa.has(j) });
      res[j].docs += nd;
      if (prepa.has(j)) res[j].prepa = true; else res[j].presta = true;
    }
  }
  return res;
}

function grilleMois(a, m, info, classe = "") {
  const decal = (new Date(a, m, 1).getDay() + 6) % 7, nbj = new Date(a, m + 1, 0).getDate();
  let cases = `<span class="j v"></span>`.repeat(decal), presta = 0, prepa = 0;
  for (let j = 1; j <= nbj; j++) {
    const k = `${cleMois(a, m)}-${String(j).padStart(2, "0")}`, x = info[k], we = (decal + j - 1) % 7 >= 5;
    if (x) { if (x.presta) presta++; else prepa++; }
    const barres = x ? x.items.slice(0, 3).map((it) => it.prepa ? `<i class="bp"></i>`
      : `<i class="bc ${classeEmp(it.c.employeur)}" data-emp="${esc(it.c.employeur || "")}"></i>`).join("") : "";
    const emp = x && x.presta ? empDuJour(x) : null;
    cases += `<button class="j ${x ? (x.presta ? "c" : "p") : ""}${emp !== null ? ` c${classeEmp(emp)}` : ""} ${we ? "we" : ""} ${k === AUJ() ? "auj" : ""} ${k === UI.jour ? "sel" : ""}" data-jour="${k}"${emp !== null ? ` data-empfond="${esc(emp)}"` : ""}>`
      + `${x && x.items.length > 3 ? `<small class="x">+${x.items.length - 3}</small>` : ""}${x && x.docs ? `<small class="pt"></small>` : ""}`
      + `<span>${j}</span>${barres ? `<span class="barres">${barres}</span>` : ""}</button>`;
  }
  const n = presta + prepa;
  return `<section class="mois-cal ${classe}" data-mois="${cleMois(a, m)}"><div class="mois-t"><b>${majuscule(MOIS[m])} ${a}</b>`
    + `<span class="doux">${n ? `${n} jour${n > 1 ? "s" : ""}` : ""}</span></div><div class="grille cal">${cases}</div></section>`;
}

function blocAnnee(a, info) {
  let h = "";
  for (let m = 0; m < 12; m++) {
    const decal = (new Date(a, m, 1).getDay() + 6) % 7, nbj = new Date(a, m + 1, 0).getDate();
    let g = `<i class="v"></i>`.repeat(decal), n = 0;
    for (let j = 1; j <= nbj; j++) {
      const x = info[`${cleMois(a, m)}-${String(j).padStart(2, "0")}`];
      if (x) n++;
      g += x && x.presta ? `<i class="c c${classeEmp(empDuJour(x))}" data-empfond="${esc(empDuJour(x))}"></i>` : `<i class="${x ? "p" : ""}"></i>`;
    }
    const cur = cleMois(a, m) === AUJ().slice(0, 7);
    h += `<button class="an-m ${cur ? "cur" : ""}" data-ouvrir="${cleMois(a, m)}"><span class="entre"><b>${MOIS_C[m]}</b><span class="doux">${n} j</span></span><span class="an-g">${g}</span></button>`;
  }
  const cs = vue("contrats").filter((c) => joursDuContrat(c).some((j) => j.startsWith(a + "-")));
  let jp = 0, jr = 0;
  Object.entries(info).forEach(([k, x]) => { if (k.startsWith(a + "-")) { if (x.presta) jp++; else jr++; } });
  return `<section class="annee-cal" data-mois="${a}-01"><div class="mois-t"><b>${a}</b></div>
    <div class="carte mini4"><div><b>${jp + jr}</b><span class="doux">jours</span></div><div><b>${nb(cs.reduce((t, c) => t + Number(c.nb_heures || 0), 0))}</b><span class="doux">heures</span></div>
    <div><b>${cs.length}</b><span class="doux">contrats</span></div><div><b>${eur0(cs.reduce((t, c) => t + Number(c.brut || 0), 0))}</b><span class="doux">brut</span></div></div>
    <div class="an-grille">${h}</div></section>`;
}

function calendrier() {
  const auj = new Date();
  UI.vueCal = UI.vueCal || stock.get(PFX + "vue-cal") || "mois";
  if (!VUES_CAL[UI.vueCal]) UI.vueCal = "mois";
  UI.cal = UI.cal || { a: auj.getFullYear(), m: auj.getMonth() };
  const v = UI.vueCal, info = infoJours();
  $("#haut").innerHTML = `<div class="haut-cal">
    <div class="seg seg-cal">${Object.entries(VUES_CAL).map(([k, t]) => `<button data-vue="${k}" class="${k === v ? "on" : ""}">${t}</button>`).join("")}</div>
    <div class="entre-c"><span class="doux">${v === "liste" ? `${majuscule(MOIS[UI.cal.m])} ${UI.cal.a}` : ""}</span><span class="nav-cal">${v === "liste" ? `<button class="puce-b" id="cal-prec" aria-label="Mois précédent">‹</button><button class="puce-b" id="cal-suiv" aria-label="Mois suivant">›</button>` : ""}<button class="puce-b" id="cal-auj">Aujourd'hui</button></span></div>
    ${v !== "mois" ? "" : `<div class="grille jours-sem">${["L", "M", "M", "J", "V", "S", "D"].map((x) => `<span class="e">${x}</span>`).join("")}</div>`}</div>`;
  if (v === "liste") return calListe(info);
  UI.calPlage = { de: -6, a: 6 };   // mois (ou années) autour de UI.cal
  $("#ecran").innerHTML = `<div id="cal-liste" class="cal-liste ${v}">${blocsCal(UI.calPlage.de, UI.calPlage.a, info)}</div>${ficheJourHtml(info)}`;
  $$("[data-vue]").forEach((b) => (b.onclick = () => { UI.vueCal = b.dataset.vue; stock.set(PFX + "vue-cal", UI.vueCal); UI.calAncre = null; rendre(); }));
  $("#cal-auj").onclick = () => { UI.cal = { a: auj.getFullYear(), m: auj.getMonth() }; UI.calAncre = null; UI.jour = null; rendre(); };
  lierCal(info);
  queueMicrotask(() => placerCal());   // après rendre() (qui remet le défilement à zéro)
}

// Liste façon agenda : les jours du mois qui ont un contrat, un repas ou une facture
function calListe(info) {
  const { a, m } = UI.cal, mm = cleMois(a, m), auj = AUJ();
  const jours = {};
  Object.entries(info).forEach(([k, x]) => { if (k.startsWith(mm)) (jours[k] = jours[k] || { c: [], r: [], f: [] }).c = x.contrats; });
  vue("repas").filter((r) => (r.date || "").startsWith(mm)).forEach((r) => (jours[r.date] = jours[r.date] || { c: [], r: [], f: [] }).r.push(r));
  vue("frais").filter((f) => (f.date || "").startsWith(mm)).forEach((f) => (jours[f.date] = jours[f.date] || { c: [], r: [], f: [] }).f.push(f));
  const REPAS = { petit_dejeuner: "Petit-déjeuner", dejeuner: "Déjeuner", diner: "Dîner" };
  const h = Object.keys(jours).sort().map((k) => {
    const x = jours[k], d = new Date(k + "T12:00");
    return `<div class="ag-d ${k === auj ? "auj" : ""}">${majuscule(JOURS[d.getDay()])} ${d.getDate()} ${MOIS[d.getMonth()]}${k === auj ? " · aujourd'hui" : ""}</div>`
      + x.c.map((c) => `<button class="ag-r" data-contrat="${esc(c.id)}"><i class="ty ${classeEmp(c.employeur)}" data-emp="${esc(c.employeur || "")}"></i><span class="g"><b>${esc(c.employeur || "Contrat")}</b>
        <span class="doux">${esc([c.lieu, c.intitule].filter(Boolean).join(" · "))}</span></span></button>`).join("")
      + x.r.map((r) => `<button class="ag-r" data-edit="repas:${esc(r.id)}"><i class="ty"></i><span class="g"><b>${REPAS[r.type_repas] || "Repas"}</b>
        <span class="doux">${eur(r.montant_paye)}${String(r.ticket) === "0" ? ` · <span class="w">sans ticket</span>` : ""}</span></span></button>`).join("")
      + x.f.map((f) => `<button class="ag-r" data-edit="frais:${esc(f.id)}"><i class="ty d-facture"></i><span class="g"><b>${esc(f.description || f.fournisseur || "Facture")}</b>
        <span class="doux">${esc(f.categorie || "")} · ${eur(f.montant)}</span></span></button>`).join("");
  }).join("");
  $("#ecran").innerHTML = `<div class="liste-ag">${h || `<div class="vide">Rien ce mois-ci.</div>`}</div>
    <button class="btn2" data-nouveau="contrats" data-jour="${mm === auj.slice(0, 7) ? auj : mm + "-01"}"><span>+ Nouveau contrat</span><span class="fl">›</span></button>`;
  $$("[data-vue]").forEach((b) => (b.onclick = () => { UI.vueCal = b.dataset.vue; stock.set(PFX + "vue-cal", UI.vueCal); UI.calAncre = null; rendre(); }));
  const allerMois = (n) => { UI.cal = moisPlus(UI.cal.a, UI.cal.m, n); rendre(); };
  $("#cal-prec").onclick = () => allerMois(-1);
  $("#cal-suiv").onclick = () => allerMois(1);
  $("#cal-auj").onclick = () => { const d = new Date(); UI.cal = { a: d.getFullYear(), m: d.getMonth() }; rendre(); };
}

function blocsCal(de, a, info) {
  let h = "";
  for (let i = de; i <= a; i++) {
    if (UI.vueCal === "annee") h += blocAnnee(UI.cal.a + i, info);
    else { const x = moisPlus(UI.cal.a, UI.cal.m, i); h += grilleMois(x.a, x.m, info); }
  }
  return h;
}

// Remet le calendrier où il était (après une actualisation), sinon centre le mois choisi
function placerCal() {
  const ecran = $("#ecran"), liste = $("#cal-liste");
  if (!liste) return;
  const cible = UI.vueCal === "annee" ? `${UI.cal.a}-01` : cleMois(UI.cal.a, UI.cal.m);
  const an = UI.calAncre && $(`[data-mois="${UI.calAncre.mois}"]`, liste);
  if (an) ecran.scrollTop = posDans(an) - UI.calAncre.dy;
  else {
    const el = $(`[data-mois="${cible}"]`, liste);
    if (el) ecran.scrollTop = posDans(el) - Math.max(8, (ecran.clientHeight - el.offsetHeight) / 2);
  }
  if (UI.jour) montrerJour(UI.jour);
  noterAncre();
}

function noterAncre() {
  const ecran = $("#ecran"), liste = $("#cal-liste");
  if (!liste) return;
  const milieu = ecran.scrollTop + ecran.clientHeight / 2;
  const blocs = $$("[data-mois]", liste);
  const b = blocs.find((x) => posDans(x) + x.offsetHeight > milieu) || blocs[blocs.length - 1];
  if (b) UI.calAncre = { mois: b.dataset.mois, dy: posDans(b) - ecran.scrollTop };
}

function lierCal(info) {
  const ecran = $("#ecran"), liste = $("#cal-liste");
  const lierJours = (r) => {
    $$("button.j[data-jour]", r).forEach((b) => (b.onclick = () => ouvrirJour(b.dataset.jour, info)));
    $$("[data-ouvrir]", r).forEach((b) => (b.onclick = () => {
      const [a, m] = b.dataset.ouvrir.split("-").map(Number);
      UI.cal = { a, m: m - 1 }; UI.vueCal = "mois"; stock.set(PFX + "vue-cal", "mois"); UI.calAncre = null; rendre();
    }));
  };
  lierJours(liste);
  lierFiche();
  // défilement sans fin : on ajoute des mois en haut ou en bas quand on s'en approche
  ecran.onscroll = () => {
    if (!$("#cal-liste")) { ecran.onscroll = null; return; }
    const pas = UI.vueCal === "annee" ? 1 : 6;
    if (ecran.scrollTop < 400) {
      const avant = liste.scrollHeight, de = UI.calPlage.de;
      UI.calPlage.de -= pas;
      liste.insertAdjacentHTML("afterbegin", blocsCal(de - pas, de - 1, info));
      lierJours(liste);
      ecran.scrollTop += liste.scrollHeight - avant;
    } else if (ecran.scrollTop + ecran.clientHeight > ecran.scrollHeight - 400) {
      const a = UI.calPlage.a;
      UI.calPlage.a += pas;
      liste.insertAdjacentHTML("beforeend", blocsCal(a + 1, a + pas, info));
      lierJours(liste);
    }
    noterAncre();
  };
}

function ouvrirJour(k, info) {
  if (UI.jour === k) return fermerJour();
  UI.jour = k;
  $$("#cal-liste .j.sel").forEach((x) => x.classList.remove("sel"));
  $$(`#cal-liste .j[data-jour="${k}"]`).forEach((x) => x.classList.add("sel"));
  const f = $("#fiche-jour");
  f.outerHTML = ficheJourHtml(info);
  lierFiche();
  montrerJour(k);
}

function fermerJour() {
  UI.jour = null;
  $$("#cal-liste .j.sel").forEach((x) => x.classList.remove("sel"));
  const f = $("#fiche-jour");
  if (f) { f.hidden = true; f.innerHTML = ""; f.style.transform = ""; f.style.transition = ""; }
  $("#fond-fiche")?.remove();
  $("#ecran")?.classList.remove("fige");
  $("#cal-liste")?.classList.remove("avec-fiche");
}

// Place la fiche au-dessus de la barre du bas et fait remonter le jour choisi s'il est caché dessous
function montrerJour(k) {
  const f = $("#fiche-jour"), ecran = $("#ecran");
  if (!f || f.hidden) return;
  f.style.bottom = $("#tabs").offsetHeight + "px";
  $("#cal-liste")?.classList.add("avec-fiche");
  const c = $(`#cal-liste .j[data-jour="${k}"]`);
  if (!c) return;
  const haut = f.getBoundingClientRect().top, r = c.getBoundingClientRect(), e = ecran.getBoundingClientRect();
  if (r.bottom > haut - 8) ecran.scrollTop += r.bottom - haut + 16;
  else if (r.top < e.top + 8) ecran.scrollTop -= e.top - r.top + 16;
}

function docsDuJour(k, x) {
  const noms = {};
  (DATA.documents || []).forEach((d) => (noms[d.id] = d));
  const res = [];
  for (const c of x ? x.contrats : []) {
    const qui = c.employeur || "Sans employeur";
    const vus = new Set();
    for (const d of c.docs || []) {
      vus.add(d.type);
      res.push({ type: d.type, titre: NOMS_DOC[d.type] || "Document", sous: qui, nom: noms[d.id]?.nom || "", etat: "ok" });
    }
    // documents attendus pas encore là (contrat terminé)
    const s = c.suivi || {}, fini = (c.date_fin || c.date_debut || "") < AUJ();
    if (fini) [["fiche_paie", "bulletin"], ["aem", "aem"]].forEach(([t, cle]) => {
      if (!vus.has(t) && s[cle] && !s[cle].ok) res.push({ type: t, titre: NOMS_DOC[t], sous: qui, nom: "", etat: "manque" });
    });
  }
  for (const [table, t] of [["frais", "frais"], ["repas", "frais"]]) {
    vue(table).filter((f) => f.date === k).forEach((f) => res.push({
      type: t, titre: table === "repas" ? "Repas" : (f.description || f.categorie || "Facture"),
      sous: eur(table === "repas" ? f.montant_paye : f.montant), nom: f.document_id ? noms[f.document_id]?.nom || "" : "",
      etat: f.document_id ? "ok" : "sans", edit: `${table}:${f.id}`,
    }));
  }
  return res;
}

function ficheJourHtml(info) {
  const k = UI.jour;
  if (!k) return `<div id="fiche-jour" class="fiche-jour" hidden></div>`;
  const x = info[k], dj = new Date(k + "T12:00");
  const docs = docsDuJour(k, x);
  UI.ongletDoc = UI.ongletDoc && docs.some((d) => d.type === UI.ongletDoc) ? UI.ongletDoc : "tous";
  const onglets = [["tous", "Tous", docs.length], ...ONGLETS_DOC.map(([t, n]) => [t, n, docs.filter((d) => d.type === t).length]).filter((o) => o[2])];
  const montres = UI.ongletDoc === "tous" ? docs : docs.filter((d) => d.type === UI.ongletDoc);
  const ETAT = { ok: ["ok", "Rangé"], manque: ["al", "À déposer"], sans: ["ne", "Sans justificatif"] };
  const n = x ? x.items.length : 0;
  return `<div id="fiche-jour" class="fiche-jour"><div class="poignee" id="fiche-poignee"><i></i></div>
    <div class="fj-corps">
    <div class="entre-c"><div><h2>${majuscule(JOURS[dj.getDay()])} ${dj.getDate()} ${MOIS[dj.getMonth()]}</h2>
      <div class="doux">${n ? `${n} contrat${n > 1 ? "s" : ""}` : "Rien ce jour-là"}</div></div>
      <span class="fj-actions"><button class="btn-p" data-nouveau="contrats" data-jour="${k}">+ Ajouter</button>
      <button class="fj-croix" id="fiche-fermer" aria-label="Fermer"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></span></div>
    ${x ? `<div class="carte">${x.contrats.map((c) => ligneContrat(c, k)).join("")}</div>` : ""}
    ${docs.length ? `<div class="titre-bloc">Documents rattachés</div>
      <div class="onglets">${onglets.map(([t, nom, nb]) => `<button data-onglet="${t}" class="${t === UI.ongletDoc ? "on" : ""}">${nom} ${nb}</button>`).join("")}</div>
      <div class="carte">${montres.map((d) => `<${d.edit ? `button data-edit="${d.edit}"` : "div"} class="ligne"><span class="g"><b>${esc(d.titre)}</b>
        <span class="doux">${esc(d.sous)}</span></span><span class="puce ${ETAT[d.etat][0]}">${ETAT[d.etat][1]}</span></${d.edit ? "button" : "div"}>`).join("")}</div>` : ""}
    </div></div>`;
}

function lierFiche() {
  const f = $("#fiche-jour");
  if (!f || f.hidden) return;
  $("#fiche-fermer").onclick = fermerJour;
  $$("[data-onglet]", f).forEach((b) => (b.onclick = () => {
    UI.ongletDoc = b.dataset.onglet;
    f.outerHTML = ficheJourHtml(infoJours());
    lierFiche(); montrerJour(UI.jour);
  }));
  // fiche ouverte : le calendrier derrière ne bouge plus, et toucher à côté la ferme
  $("#ecran").classList.add("fige");
  if (!$("#fond-fiche")) {
    const fond = document.createElement("div");
    fond.id = "fond-fiche";
    fond.className = "fond-fiche";
    fond.addEventListener("click", fermerJour);
    fond.addEventListener("touchmove", (e) => e.preventDefault(), { passive: false });
    f.before(fond);
  }
  // glisser la fiche vers le bas pour la fermer (depuis la poignée, ou n'importe où si son contenu est en haut)
  const corps = $(".fj-corps", f);
  let y0 = null, dy = 0;
  f.ontouchstart = (e) => {
    y0 = e.target.closest("#fiche-poignee") || corps.scrollTop <= 0 ? e.touches[0].clientY : null;
    dy = 0;
    if (y0 !== null) f.style.transition = "none";
  };
  f.ontouchmove = (e) => {
    if (y0 === null) return;
    dy = e.touches[0].clientY - y0;
    if (dy > 0) { e.preventDefault(); f.style.transform = `translateX(-50%) translateY(${dy}px)`; }
    else if (!e.target.closest("#fiche-poignee")) y0 = null;   // vers le haut : on laisse défiler le contenu de la fiche
  };
  f.ontouchend = () => {
    if (y0 !== null && dy > 70) fermerJour();
    else f.style.transform = "";
    f.style.transition = "";
    y0 = null; dy = 0;
  };
  lier();
}

function ligneContrat(c, jour) {
  const prepa = jour && jsonListe(c.jours_prepa).includes(jour);
  const qte = [Number(c.nb_cachets) ? `${nb(c.nb_cachets, 1).replace(",0", "")} cachet${c.nb_cachets > 1 ? "s" : ""}` : "", Number(c.nb_heures) ? `${nb(c.nb_heures)} h` : ""].filter(Boolean).join(" · ");
  const s = c.suivi || {};
  const js = joursDuContrat(c), nt = tarifsDe(c).length;
  const quand = js.length ? `${dcourt(js[0])}${js.length > 1 ? " au " + dcourt(js[js.length - 1]) : ""}${aDesTrous(js) ? ` · ${js.length} jours` : ""}${nt > 1 ? ` · ${nt} tarifs` : ""} · ` : "";
  return `<button class="ligne" data-contrat="${esc(c.id)}"><span class="g"><b>${esc(c.employeur || "Sans employeur")}</b>
    <span class="doux">${jour ? "" : quand}${esc(c.intitule || c.metier || "")}${qte ? " · " + qte : ""}${prepa ? " · Prépa" : ""}</span></span>
    <span class="d">${Number(c.brut) ? `<b>${eur0(c.brut)}</b><br>` : ""}${c._attente ? `<span class="puce ne">En attente</span>` : s.bulletin ? `<span class="puce ${s.bulletin.ok ? "ok" : "al"}">${s.bulletin.ok ? "Bulletin" : "Sans bulletin"}</span>` : ""}</span></button>`;
}

// ------------------------------------------------------------------ Ajouter
function ajouter() {
  haut("Ajouter", "Rangé tout seul par Regie", etatSynchro());
  const recents = DEPOTS.filter((d) => Date.now() - new Date(d.date).getTime() < 7 * 864e5).slice(-8).reverse();
  const ETAT = { envoi: ["ne", "Envoi…"], attente: ["ne", "En attente du PC"], range: ["ok", "Rangé"], erreur: ["al", "Pas envoyé"] };
  $("#ecran").innerHTML = `
    <button class="photo" data-photo><span class="rond"><i></i></span><b>Prendre en photo</b><span class="doux">ticket, facture, bulletin, AEM</span></button>
    <button class="btn2" data-fichier><span>Choisir une photo ou un PDF</span><span class="fl">›</span></button>
    ${recents.length ? `<div class="carte"><h3>Envoyés récemment</h3>${recents.map((d) => `<div class="ligne" data-depot="${esc(d.nom)}"><span class="g"><b>${esc(d.nom)}</b>
      ${d.etat === "envoi" ? `<div class="progres"><i></i></div>` : ""}</span><span class="puce ${ETAT[d.etat][0]}">${ETAT[d.etat][1]}</span></div>`).join("")}</div>` : ""}
    <button class="btn2" data-nouveau="contrats"><span>+ Nouveau contrat</span><span class="fl">›</span></button>
    <button class="btn2" data-nouveau="frais"><span>+ Nouvelle facture</span><span class="fl">›</span></button>
    <button class="btn2" data-nouveau="trajets"><span>+ Nouveau trajet</span><span class="fl">›</span></button>
    <button class="btn2" data-nouveau="repas"><span>+ Nouveau repas</span><span class="fl">›</span></button>`;
}

// ------------------------------------------------------------------ Frais
function kmRetenu(t) {
  const km = (t.type_trajet || "domicile") === "domicile" && !Number(t.justifie) ? Math.min(Number(t.km_aller) || 0, 40) : Number(t.km_aller) || 0;
  return km * (Number(t.aller_retour) ? 2 : 1) * (Number(t.nb_trajets) || 1);
}

function frais() {
  const a = UI.annee, s = DATA.synthese?.[a], d = s?.declaration || {};
  haut(`Frais <span class="doux">${a}</span>`, "", navAnnee());
  const deA = (x) => String(x || "").startsWith(String(a));
  const fm = a === DATA.annee ? DATA.frais_mois : null;
  const parMois = {};
  // mois AAAA-MM, sinon « sans date » (AAAA-00)
  const mois = (dt) => (/^\d{4}-(0[1-9]|1[0-2])/.test(dt || "") ? dt.slice(0, 7) : `${a}-00`);
  const ajout = (m, cle, html) => { ((parMois[m] = parMois[m] || { km: [], repas: [], factures: [] })[cle]).push(html); };
  vue("trajets").filter((t) => deA(t.date)).sort((x, y) => (y.date || "").localeCompare(x.date || "")).forEach((t) =>
    ajout(mois(t.date), "km", tuile({ attrs: `data-edit="trajets:${esc(t.id)}"`, haut: dcourt(t.date), titre: esc(t.arrivee || t.motif || "Trajet"),
      cls: t._attente && !Number(t.km_aller) ? "warn" : "", m: t._attente && !Number(t.km_aller) ? "km à calculer" : nb(kmRetenu(t)) + " km" })));
  const REPAS = { petit_dejeuner: "Petit-déjeuner", dejeuner: "Déjeuner", diner: "Dîner" };
  vue("repas").filter((r) => deA(r.date)).sort((x, y) => (y.date || "").localeCompare(x.date || "")).forEach((r) =>
    ajout(mois(r.date), "repas", tuile({ attrs: `data-edit="repas:${esc(r.id)}"`, cls: String(r.ticket) === "0" ? "warn" : "", haut: dcourt(r.date),
      titre: REPAS[r.type_repas] || "Repas", sous: String(r.ticket) === "0" ? '<span class="w">sans ticket</span>' : esc(r.employeur || ""), m: eur(r.montant_paye) })));
  vue("frais").filter((f) => deA(f.date) || (!f.date && Number(f.annee) === a)).sort((x, y) => (y.date || "").localeCompare(x.date || "")).forEach((f) =>
    ajout(mois(f.date), "factures", tuile({ attrs: `data-edit="frais:${esc(f.id)}"`, cls: !f.document_id && !f._attente ? "warn" : "", haut: esc(f.categorie || "Facture"),
      titre: esc(f.description || f.fournisseur || "Facture"), sous: f._attente ? "en attente" : !f.document_id ? '<span class="w">sans pièce</span>' : "", m: eur(f.montant) })));
  const totalMois = (m) => { const x = fm?.mois?.find((y) => Number(y.mois) === Number(m.slice(5, 7))); return x && x.total ? x.total : null; };
  const fixes = vue("frais_fixes").filter((x) => !x.annee || Number(x.annee) === a);
  const ms = Object.keys(parMois).sort().reverse();
  const reels = d.conseil === "frais_reels";
  $("#ecran").innerHTML = `
    <div><small class="doux">Frais réels ${a}</small><div class="tres-gros">${s ? eur0(s.total_frais_reels ?? d.case_1AK) : "–"}</div>
      ${s ? `<small class="${reels ? "ok-t" : "doux"}">${reels ? `Mieux que le forfait 10 % (${eur0(d.abattement_10)})` : `Forfait 10 % plus avantageux : ${eur0(d.abattement_10)}`}</small>` : ""}</div>
    <div class="ajouts"><button class="btn-p" data-nouveau="frais">+ Facture</button><button class="btn-p" data-nouveau="repas">+ Repas</button><button class="btn-p" data-nouveau="trajets">+ Trajet</button></div>
    ${ms.length ? ms.map((m) => {
      const x = parMois[m], t = m.endsWith("-00") ? null : totalMois(m);
      return `<div class="mois-t entre"><span>${m.endsWith("-00") ? "Sans date" : majuscule(MOIS[Number(m.slice(5, 7)) - 1])}</span>${t != null ? `<span class="doux">${eur0(t)}</span>` : ""}</div>`
        + (x.km.length ? rangee("Kilomètres", x.km.length, x.km.join("")) : "")
        + (x.repas.length ? rangee("Repas", x.repas.length, x.repas.join("")) : "")
        + (x.factures.length ? rangee("Factures", x.factures.length, x.factures.join("")) : "");
    }).join("") : `<div class="vide">Aucun frais en ${a}.</div>`}
    ${fm && Number(fm.achats_total) ? `<div class="mois-t entre"><span>Gros achats</span><span class="doux">${eur0(fm.achats_total)}</span></div><div class="doux">Étalés sur 3 ans, la part de ${a}.</div>` : ""}
    <div class="mois-t">Frais fixes</div>
    <div class="liste">${fixes.length ? fixes.map((x) => `<button class="ligne" data-edit="frais_fixes:${esc(x.id)}"><span class="g"><b>${esc(x.libelle || x.nature || "Frais fixe")}</b>
      <span class="doux">${x.periodicite === "an" ? "par an" : "par mois"} · ${nb(x.part_pro)} % pro</span></span><span class="d"><b>${eur(x.montant)}</b></span></button>`).join("") : `<div class="vide">Aucun frais fixe.</div>`}</div>
    <button class="btn2" data-nouveau="frais_fixes"><span>+ Nouveau frais fixe</span><span class="fl">›</span></button>
    <div class="sync">${pied()}</div>`;
  lierAnnee();
}

// Déconnexion : le compte, les données, la base et les modifications en attente sont effacés du téléphone
async function toutEffacer() {
  DRIVE.deconnecter();
  await Moteur.effacer();
  for (const k of ["donnees", "file", "envoyes", "depots"]) stock.del(PFX + k);
  SNAP = DATA = null; FILE = []; ENVOYES = []; DEPOTS = []; CALC_N = 0;
  if (!DEMO) { await Coffre.toutEffacer(); location.replace(location.pathname); return; }
  rendre();
}

// ------------------------------------------------------------------ code de verrouillage
function verrouiller() { FID_UI.code = ""; Coffre.fermer(); location.replace(location.pathname + location.search); }

const CODE_SIMPLE = (c) => /^(\d)\1{5}$/.test(c) || "01234567890".includes(c) || "09876543210".includes(c);

// mode : "ouvrir" (code déjà choisi) ou "creer" (première connexion)
function ecranCode(mode) {
  return new Promise((fini) => {
    $("#tabs").hidden = true;
    $("#haut").innerHTML = "";
    let premier = null;
    const dessiner = (msg = "") => {
      const titre = mode === "ouvrir" ? "Code de Regie" : premier ? "Retape le code" : "Choisis un code à 6 chiffres";
      const fid = mode === "ouvrir" && Coffre.faceIdActif();
      $("#ecran").innerHTML = `<div class="bienvenue"><img src="icone-180.png" alt=""><h1 class="sans-marge">${titre}</h1>
        ${fid ? `<button class="btn" id="btn-faceid">Ouvrir avec Face ID</button><p class="doux">ou tape ton code</p>` : ""}
        ${mode === "creer" && !premier ? `<p class="doux">Il protège tout ce que Regie garde sur ce téléphone. Après 5 erreurs, tout est effacé du téléphone (rien n'est perdu sur le drive).</p>` : ""}
        <form id="f-code" autocomplete="off"><input id="in-code" class="code" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="off" required></form>
        <p class="doux" id="msg-code">${esc(msg)}</p>
        <button class="btn" id="btn-code">${mode === "ouvrir" ? "Déverrouiller" : "Valider"}</button>
        ${mode === "ouvrir" ? `<button class="lien" id="btn-oubli">Code oublié : tout effacer du téléphone</button>` : ""}</div>`;
      const champ = $("#in-code");
      if (!fid) champ.focus();
      // Face ID : au bouton, et une fois tout seul à l'ouverture (si l'iPhone le permet sans toucher)
      const faceId = async () => {
        const b = $("#btn-faceid");
        if (!b || b.disabled) return;
        b.disabled = true;
        const r = await Coffre.ouvrirFaceId();
        if (r === true) return fini();
        if (r === "efface") { location.replace(location.pathname); return; }
        if (r === false) return dessiner("Le code a changé : tape-le, puis réactive Face ID dans Réglages.");
        if ($("#btn-faceid")) $("#btn-faceid").disabled = false;
      };
      if (fid) { $("#btn-faceid").onclick = faceId; if (!dessiner.essaye) { dessiner.essaye = true; faceId(); } }
      const valider = async () => {
        const c = champ.value;
        if (!/^\d{6}$/.test(c)) return dessiner("Il faut 6 chiffres.");
        if (mode === "creer") {
          if (!premier) {
            if (CODE_SIMPLE(c)) return dessiner("Trop simple, choisis-en un autre.");
            premier = c;
            return dessiner();
          }
          if (c !== premier) { premier = null; return dessiner("Les deux codes sont différents, recommence."); }
          $("#btn-code").disabled = true;
          await Coffre.creer(c);
          return proposerFaceId(c).then(fini);
        }
        $("#btn-code").disabled = true;
        $("#msg-code").textContent = "Vérification…";
        const r = await Coffre.ouvrir(c);
        if (r === true) return proposerFaceId(c).then(fini);
        if (r === "efface") { location.replace(location.pathname); return; }
        dessiner(`Code faux. Encore ${pl(Coffre.essaisRestants(), "essai")} avant effacement.`);
      };
      $("#btn-code").onclick = valider;
      $("#f-code").onsubmit = (e) => { e.preventDefault(); valider(); };
      const o = $("#btn-oubli");
      if (o) o.onclick = async () => {
        if (!o.dataset.sur) { o.dataset.sur = "1"; o.textContent = "Toucher encore pour tout effacer (il faudra se reconnecter)"; return; }
        await Coffre.toutEffacer();
        location.replace(location.pathname);
      };
    };
    dessiner();
  });
}

// Après le code : propose Face ID une seule fois (« Pas maintenant » : plus redemandé, activable dans Réglages)
async function proposerFaceId(code) {
  if (Coffre.faceIdActif() || Coffre.faceIdRefuse() || !(await Coffre.faceIdPossible())) return;
  let confirmer = false;
  await new Promise((ok) => {
    const dessiner = (msg = "") => {
      $("#ecran").innerHTML = `<div class="bienvenue"><img src="icone-180.png" alt=""><h1 class="sans-marge">Ouvrir avec Face ID ?</h1>
        <p class="doux">La prochaine fois, Face ID suffira. Le code marche toujours si Face ID ne marche pas.</p>
        <p class="doux" id="msg-fid">${esc(msg)}</p>
        <button class="btn" id="fid-oui">${confirmer ? "Confirmer avec Face ID" : "Activer Face ID"}</button>
        <button class="lien" id="fid-non">Pas maintenant</button></div>`;
      $("#fid-oui").onclick = async () => {
        $("#fid-oui").disabled = true;
        const r = confirmer ? await Coffre.confirmerFaceId() : await Coffre.activerFaceId(code);
        if (r === true) { toast("Face ID activé"); return ok(); }
        confirmer = r === "confirmer";
        dessiner(confirmer ? "Encore une fois pour confirmer." : r === "Annulé." ? "" : r);
      };
      $("#fid-non").onclick = () => { Coffre.oublierFaceIdAConfirmer(); Coffre.refuserFaceId(); ok(); };
    };
    dessiner();
  });
}

// ------------------------------------------------------------------ formulaires
function champ(nom, lib, val, type = "text", extra = "") {
  if (type === "select") return `<label class="champ"><span>${lib}</span><select name="${nom}">${extra}</select></label>`;
  if (type === "textarea") return `<label class="champ"><span>${lib}</span><textarea name="${nom}">${esc(val ?? "")}</textarea></label>`;
  const num = type === "number" ? ` inputmode="decimal" step="any"` : "";
  return `<label class="champ"><span>${lib}</span><input name="${nom}" type="${type}" value="${esc(val ?? "")}"${num} ${extra}></label>`;
}
const opts = (liste, v) => liste.map(([k, l]) => `<option value="${esc(k)}" ${String(k) === String(v ?? "") ? "selected" : ""}>${esc(l)}</option>`).join("");
const caseC = (nom, lib, v) => `<label class="case"><input type="checkbox" name="${nom}" ${Number(v) ? "checked" : ""}> ${lib}</label>`;

function ouvrirFeuille(titre, html, { surEnregistrer, surSupprimer, apres } = {}) {
  const f = $("#feuille");
  f.innerHTML = `<header><button type="button" id="f-annuler">Annuler</button><h2>${titre}</h2><button type="button" id="f-ok">OK</button></header>
    <form autocomplete="off">${html}${surSupprimer ? `<button type="button" class="danger" id="f-suppr">Supprimer</button>` : ""}</form>`;
  f.hidden = false;
  const fermer = () => { f.hidden = true; f.innerHTML = ""; };
  $("#f-annuler").onclick = fermer;
  const ok = async () => { const form = $("form", f); if (!form.reportValidity()) return; if ((await surEnregistrer(form)) !== false) { fermer(); toast(DEMO ? "Enregistré (démo)" : "Enregistré"); } };
  $("#f-ok").onclick = ok;
  $("form", f).onsubmit = (e) => { e.preventDefault(); ok(); };
  if (surSupprimer) $("#f-suppr").onclick = async () => { if (confirm("Supprimer ?")) { await surSupprimer(); fermer(); toast("Supprimé"); } };
  apres?.($("form", f));
}

function lireForm(form, numeriques = [], cases = []) {
  const d = {};
  for (const el of form.elements) {
    if (!el.name || el.dataset.ignore) continue;
    if (cases.includes(el.name)) d[el.name] = el.checked ? 1 : 0;
    else if (numeriques.includes(el.name)) d[el.name] = el.value === "" ? null : Number(String(el.value).replace(",", "."));
    else d[el.name] = el.value.trim();
  }
  return d;
}

// Enregistre seulement ce qui a changé ; garde l'ancienne valeur pour repérer un conflit avec le PC
async function sauverFiche(table, orig, d) {
  if (!orig) return enregistrer(table, "creer", null, d);
  const diff = {}, avant = {};
  for (const [k, v] of Object.entries(d)) {
    const a = orig[k];
    const pareil = (a ?? "") === (v ?? "") || (a != null && v != null && a !== "" && v !== "" && !isNaN(a) && !isNaN(v) && Number(a) === Number(v));
    if (!pareil) { diff[k] = v; avant[k] = a ?? null; }
  }
  if (!Object.keys(diff).length) return;
  return enregistrer(table, "modifier", orig.id, diff, avant);
}
const supprimerFiche = (table, orig) => enregistrer(table, "supprimer", orig.id, {}, null);

// Ancien réglage « N allers-retours » -> trajet de chaque jour (même règle que le PC)
function trajetsDepuisNombre(jours, nb) {
  const res = {}, n = jours.length;
  if (nb == null || nb === "" || Number(nb) === n) return res;
  nb = Math.max(0, Number(nb));
  if (nb === 1 && n > 1) { jours.forEach((j, i) => (res[j] = i === 0 ? "aller" : i === n - 1 ? "retour" : "rien")); return res; }
  if (nb > n) { res[jours[0]] = "ar2"; return res; }
  jours.forEach((j, i) => { if (i >= nb) res[j] = "rien"; });
  return res;
}

// Contrat : grille des jours travaillés (avec des trous possibles) et un tarif par groupe de jours, comme sur le PC
function formContrat(c, jourDefaut) {
  const emps = [...new Set(vue("employeurs").map((e) => e.nom).concat(vue("contrats").map((x) => x.employeur)).filter(Boolean))].sort();
  const s = c?.suivi || {};
  const G = {
    jours: new Set(c ? joursDuContrat(c) : jourDefaut ? [jourDefaut] : []),
    tarifs: tarifsDe(c),
    sel: new Set(),
  };
  G.prepa = new Set(jsonListe(c?.jours_prepa).filter((j) => G.jours.has(j)));
  // trajet de chaque jour (comme sur le PC) ; ancien contrat sans ce choix : rien n'est envoyé tant qu'on n'y touche pas
  let tj0 = null;
  try { tj0 = c?.trajets_jours ? JSON.parse(c.trajets_jours) : null; } catch (e) { tj0 = null; }
  // ancien contrat : les boutons partent de l'ancien réglage (nombre d'allers-retours), comme sur le PC
  G.trajets = tj0 && typeof tj0 === "object" ? { ...tj0 } : trajetsDepuisNombre([...G.jours].sort().filter((j) => !G.prepa.has(j)), c?.nb_allers_retours);
  G.trajetsTouche = !c || !!tj0;
  G.mois = ([...G.jours].sort()[0] || jourDefaut || AUJ()).slice(0, 7);
  const etat = () => JSON.stringify([[...G.jours].sort(), G.tarifs]);
  const depart = etat();
  const nbx = (v) => nb(v, 2).replace(/,?0+$/, "");
  ouvrirFeuille(c ? "Contrat" : "Nouveau contrat", `
    <div class="etape"><span>1</span>Qui</div>
    ${champ("employeur", "Employeur", c?.employeur, "text", `list="l-emp" required`)}<datalist id="l-emp">${emps.map((e) => `<option value="${esc(e)}">`).join("")}</datalist>
    <div class="deux">${champ("metier", "Type", "", "select", opts([["technicien", "Technicien"], ["artiste", "Artiste"]], c?.metier || DATA.params?.metier_defaut || "technicien"))}${champ("intitule", "Intitulé", c?.intitule)}</div>
    <div class="etape"><span>2</span>Quels jours</div>
    <div class="resume-c" id="gj-resume"></div>
    <div class="entre"><b id="gj-titre"></b><div class="nav-mois"><button type="button" id="gj-prec" aria-label="Mois précédent">‹</button><button type="button" id="gj-suiv" aria-label="Mois suivant">›</button></div></div>
    <div class="grille gj" id="gj-grille"></div>
    <div class="doux">Touche les jours, puis donne leur tarif.</div>
    <div class="gj-choix" id="gj-choix" hidden>
      <div class="entre"><b id="gj-nb"></b><button type="button" class="lien" id="gj-vider">Annuler</button></div>
      <div class="doux" id="gj-quels"></div>
      <div class="trois">${champ("gj_heures", "Heures (total)", "", "number", `data-ignore="1"`)}${champ("gj_cachets", "Cachets (total)", "", "number", `data-ignore="1"`)}${champ("gj_brut", "Brut par jour", "", "number", `data-ignore="1"`)}</div>
      <button type="button" class="btn" id="gj-appliquer">Appliquer</button>
      <button type="button" class="danger" id="gj-retirer">Pas travaillé</button>
    </div>
    <div class="etape"><span>3</span>Combien</div>
    <div id="gj-tarifs"></div>
    <div class="deux">${champ("nb_cachets", "Cachets", c?.nb_cachets ?? "", "number")}${champ("nb_heures", "Heures", c?.nb_heures ?? "", "number")}</div>
    ${champ("brut", "Brut", c?.brut ?? "", "number")}
    <div class="etape"><span>4</span>Où</div>
    ${champ("lieu", "Lieu", c?.lieu)}
    <div class="titre-bloc">Trajet de chaque jour</div>
    <div id="tj-liste" class="tj-liste"></div>
    <div class="doux">Les km sont calculés par Regie sur le serveur.</div>
    <details class="apres-paie"${c && (Number(c.net_imposable) || Number(c.net) || c.bulletin_ok || c.paye || c.date_paiement || (c.date_debut || "").slice(5, 7) === "12") ? " open" : ""}><summary>Après la paie</summary>
    <div class="deux">${champ("net_imposable", "Net imposable", c?.net_imposable ?? "", "number")}${champ("net", "Net payé", c?.net ?? "", "number")}</div>
    <div class="deux">${champ("defraiements", "Défraiements", c?.defraiements ?? "", "number")}${champ("date_paiement", "Payé le", c?.date_paiement ?? "", "date")}</div>
    ${caseC("bulletin_ok", "Bulletin reçu" + (s.bulletin?.auto ? " (document rattaché)" : ""), c?.bulletin_ok || (s.bulletin?.auto ? 1 : 0))}
    ${caseC("aem_ok", "AEM reçue" + (s.aem?.auto ? " (document rattachée)" : ""), c?.aem_ok || (s.aem?.auto ? 1 : 0))}
    ${caseC("paye", "Payé", c?.paye)}
    ${caseC("conges_ok", "Congés Spectacles versés", c?.conges_ok)}
    ${champ("notes", "Notes", c?.notes, "textarea")}
    </details>
    ${c?.docs?.length ? `<div class="titre-bloc">Documents rattachés</div><div class="doux">${pl(c.docs.length, "document")}, aperçu sur le PC.</div>` : ""}`, {
    apres(form) {
      const e = form.elements;
      const tarifDe = (j) => G.tarifs.findIndex((x) => x.jours.includes(j));
      const avec = (k) => G.tarifs.some((x) => x[k]);
      const somme = (f) => +G.tarifs.reduce((n, x) => n + f(x), 0).toFixed(2);
      // enlève des jours de leur tarif (heures et cachets du groupe au prorata) et, si retirer, des jours travaillés
      const enlever = (jours, retirer) => {
        G.tarifs.forEach((x) => {
          const reste = x.jours.filter((j) => !jours.includes(j));
          if (reste.length !== x.jours.length) {
            const part = reste.length / x.jours.length;
            x.heures = +(x.heures * part).toFixed(2); x.cachets = +(x.cachets * part).toFixed(2); x.jours = reste;
          }
        });
        G.tarifs = G.tarifs.filter((x) => x.jours.length);
        if (retirer) jours.forEach((j) => { G.jours.delete(j); G.prepa.delete(j); });
      };
      const dessiner = () => {
        const [an, m] = G.mois.split("-").map(Number);
        $("#gj-titre").textContent = `${majuscule(MOIS[m - 1])} ${an}`;
        const nbj = new Date(an, m, 0).getDate(), decal = (new Date(an, m - 1, 1).getDay() + 6) % 7;
        let h = ["L", "M", "M", "J", "V", "S", "D"].map((x) => `<span class="e">${x}</span>`).join("") + `<span class="j v"></span>`.repeat(decal);
        for (let d = 1; d <= nbj; d++) {
          const j = `${G.mois}-${String(d).padStart(2, "0")}`, i = tarifDe(j);
          const cls = ["j", G.jours.has(j) ? (i >= 0 ? `t${i % 6}` : "trav") : "", G.sel.has(j) ? "sel" : "", j === AUJ() ? "auj" : ""].filter(Boolean).join(" ");
          h += `<button type="button" class="${cls}" data-j="${j}">${d}${G.prepa.has(j) ? `<small>prépa</small>` : ""}</button>`;
        }
        $("#gj-grille").innerHTML = h;
        $$("#gj-grille [data-j]").forEach((b) => (b.onclick = () => {
          G.sel.has(b.dataset.j) ? G.sel.delete(b.dataset.j) : G.sel.add(b.dataset.j);
          b.classList.toggle("sel");
          panneau();
        }));
        panneau();
        synchro();
      };
      const panneau = () => {
        const sel = [...G.sel].sort();
        $("#gj-choix").hidden = !sel.length;
        if (sel.length) {
          $("#gj-nb").textContent = `${sel.length} jour${sel.length > 1 ? "s" : ""} choisi${sel.length > 1 ? "s" : ""}`;
          $("#gj-quels").textContent = sel.length <= 8 ? listeJours(sel) : `du ${dcourt(sel[0])} au ${dcourt(sel[sel.length - 1])}`;
          // jours choisis tous du même tarif : ses valeurs sont proposées
          const ts = new Set(sel.map(tarifDe)), x = ts.size === 1 ? G.tarifs[[...ts][0]] : null, part = x ? sel.length / x.jours.length : 0;
          e.gj_heures.value = x && x.heures ? +(x.heures * part).toFixed(2) : "";
          e.gj_cachets.value = x && x.cachets ? +(x.cachets * part).toFixed(2) : "";
          e.gj_brut.value = x && x.brut_jour ? x.brut_jour : "";
        }
        const lignes = G.tarifs.map((x, i) => {
          const n = x.jours.length;
          const quoi = [`${n} jour${n > 1 ? "s" : ""}`, x.heures && nbx(x.heures) + " h", x.cachets && nbx(x.cachets) + " cachet" + (x.cachets > 1 ? "s" : ""), x.brut_jour && eur(x.brut_jour) + "/j"].filter(Boolean).join(" · ");
          return `<button type="button" class="ligne" data-t="${i}"><span class="pastille t${i % 6}">${"ABCDEF"[i % 6]}</span><span class="g">${quoi}<span class="doux">${esc(listeJours(x.jours))}</span></span><b>${x.brut_jour ? eur(x.brut_jour * n) : ""}</b></button>`;
        });
        const sans = [...G.jours].filter((j) => tarifDe(j) < 0).length;
        if (sans && G.tarifs.length) lignes.push(`<div class="doux">${sans} jour${sans > 1 ? "s" : ""} sans tarif</div>`);
        $("#gj-tarifs").innerHTML = lignes.length ? `<div class="titre-bloc">Tarifs</div>${lignes.join("")}` : "";
        $$("#gj-tarifs [data-t]").forEach((b) => (b.onclick = () => {
          const x = G.tarifs[b.dataset.t];
          G.sel = new Set(x.jours); G.mois = x.jours[0].slice(0, 7);
          dessiner();
        }));
      };
      // grille → totaux du contrat et résumé « Du … au … · jours · h · € »
      const synchro = () => {
        if (avec("heures")) e.nb_heures.value = somme((x) => x.heures);
        if (avec("cachets")) e.nb_cachets.value = somme((x) => x.cachets);
        const brutAuto = G.tarifs.length && G.tarifs.every((x) => x.brut_jour);
        if (brutAuto) e.brut.value = somme((x) => x.brut_jour * x.jours.length);
        [["nb_heures", avec("heures")], ["nb_cachets", avec("cachets")], ["brut", brutAuto]].forEach(([k, auto]) => {
          e[k].readOnly = !!auto;
          e[k].closest("label").classList.toggle("auto", !!auto);
        });
        resume();
        trajets();
      };
      // un choix par jour travaillé : A/R par défaut
      const TJ = [["ar", "A/R"], ["ar2", "A/R ×2"], ["aller", "Aller"], ["retour", "Retour"], ["rien", "Rien"]];
      const trajets = () => {
        const js = [...G.jours].sort();
        $("#tj-liste").innerHTML = !js.length ? `<div class="doux">Choisis d'abord les jours.</div>`
          : js.map((j) => `<div class="tj"><span>${dcourt(j)}</span><div class="seg">${TJ.map(([k, l]) => `<button type="button" data-tj="${esc(j)}" data-t="${k}" class="${(G.trajets[j] || "ar") === k ? "on" : ""}">${l}</button>`).join("")}</div></div>`).join("");
        $$("#tj-liste [data-tj]").forEach((b) => (b.onclick = () => { G.trajetsTouche = true; G.trajets[b.dataset.tj] = b.dataset.t; trajets(); }));
      };
      const resume = () => {
        const js = [...G.jours].sort(), h = Number(e.nb_heures.value) || 0, ca = Number(e.nb_cachets.value) || 0, b = Number(e.brut.value) || 0;
        $("#gj-resume").innerHTML = js.length ? `${js.length > 1 ? `Du ${dcourt(js[0])} au ${dcourt(js[js.length - 1])}` : `Le ${dcourt(js[0])}`} · ${js.length} jour${js.length > 1 ? "s" : ""}${aDesTrous(js) ? " (avec des trous)" : ""}${h ? ` · ${nbx(h)} h` : ""}${ca ? ` · ${nbx(ca)} cachet${ca > 1 ? "s" : ""}` : ""}${b ? ` · <b>${eur(b)}</b>` : ""}`
          : `<span class="doux">Aucun jour choisi.</span>`;
      };
      $("#gj-prec").onclick = () => { const [an, m] = G.mois.split("-").map(Number), d = new Date(an, m - 2, 1); G.mois = iso(d).slice(0, 7); dessiner(); };
      $("#gj-suiv").onclick = () => { const [an, m] = G.mois.split("-").map(Number), d = new Date(an, m, 1); G.mois = iso(d).slice(0, 7); dessiner(); };
      $("#gj-vider").onclick = () => { G.sel.clear(); dessiner(); };
      const appliquer = () => {
        const sel = [...G.sel].sort();
        if (!sel.length) return;
        const v = (el) => Number(String(el.value).replace(",", ".")) || 0;
        const heures = v(e.gj_heures), cachets = v(e.gj_cachets), brut_jour = v(e.gj_brut);
        enlever(sel, false);
        sel.forEach((j) => G.jours.add(j));
        if (heures || cachets || brut_jour) {
          // même tarif par jour qu'un groupe existant : les jours le rejoignent
          const n = sel.length, pareil = G.tarifs.find((x) => x.brut_jour === brut_jour
            && Math.abs(x.heures / x.jours.length - heures / n) < 0.01 && Math.abs(x.cachets / x.jours.length - cachets / n) < 0.01);
          if (pareil) { pareil.jours = [...pareil.jours, ...sel].sort(); pareil.heures += heures; pareil.cachets += cachets; }
          else G.tarifs.push({ jours: sel, heures, cachets, brut_jour });
        }
        G.sel.clear();
        dessiner();
      };
      $("#gj-appliquer").onclick = appliquer;
      [e.gj_heures, e.gj_cachets, e.gj_brut].forEach((el) => (el.onkeydown = (ev) => { if (ev.key === "Enter") { ev.preventDefault(); appliquer(); } }));
      $("#gj-retirer").onclick = () => { enlever([...G.sel], true); G.sel.clear(); dessiner(); };
      ["nb_heures", "nb_cachets", "brut"].forEach((k) => (e[k].oninput = resume));
      dessiner();
    },
    surEnregistrer(form) {
      const js = [...G.jours].sort();
      if (!js.length) { toast("Choisis au moins un jour"); return false; }
      const d = lireForm(form, ["nb_cachets", "nb_heures", "brut", "net_imposable", "net", "defraiements"], ["bulletin_ok", "aem_ok", "paye", "conges_ok"]);
      ["nb_cachets", "nb_heures", "brut", "net_imposable", "net", "defraiements"].forEach((k) => (d[k] = d[k] ?? 0));
      if (s.bulletin?.auto && !c?.bulletin_ok) d.bulletin_ok = c?.bulletin_ok ?? 0;   // la case cochée par le document n'est pas une saisie
      if (s.aem?.auto && !c?.aem_ok) d.aem_ok = c?.aem_ok ?? 0;
      if (!c || etat() !== depart) {   // grille changée : jours, tarifs et dates envoyés (le PC refait les totaux)
        d.jours = JSON.stringify(js);
        d.tarifs = G.tarifs.length ? JSON.stringify(G.tarifs) : "";
        d.date_debut = js[0];
        d.date_fin = js[js.length - 1];
        d.annee = Number(js[0].slice(0, 4));
      }
      if (G.trajetsTouche) {
        d.trajets_jours = JSON.stringify(Object.fromEntries(js.map((j) => [j, G.trajets[j] || "ar"])));
      } else if (c && etat() !== depart) {
        // ancien contrat dont les jours changent : la prépa des jours retirés disparaît
        const prepa = JSON.stringify(js.filter((j) => G.prepa.has(j)));
        if (prepa !== JSON.stringify(jsonListe(c.jours_prepa))) d.jours_prepa = prepa;
      }
      if (!c) d.document_ids = "[]";
      return sauverFiche("contrats", c, d);
    },
    surSupprimer: c ? () => supprimerFiche("contrats", c) : null,
  });
}

function formFacture(f) {
  const cats = DATA.categories || ["Autre"];
  ouvrirFeuille(f ? "Facture" : "Nouvelle facture", `
    <div class="deux">${champ("date", "Date", f?.date || AUJ(), "date", "required")}${champ("montant", "Montant TTC", f?.montant ?? "", "number", "required")}</div>
    ${champ("fournisseur", "Fournisseur", f?.fournisseur)}
    ${champ("description", "Quoi", f?.description)}
    ${champ("categorie", "Catégorie", "", "select", opts(cats.map((c) => [c, c]), f?.categorie || cats[0]))}
    <div class="deux">${champ("part_pro", "Part pro (%)", f?.part_pro ?? 100, "number")}${champ("amorti_annees", "Amortir", "", "select", opts([[0, "Non"], [3, "Sur 3 ans"]], f?.amorti_annees || 0))}</div>
    <div class="doux">Le justificatif : prends-le en photo depuis Ajouter, Regie le rattachera.</div>`, {
    surEnregistrer(form) {
      const d = lireForm(form, ["montant", "part_pro", "amorti_annees"]);
      d.annee = Number(d.date.slice(0, 4));
      return sauverFiche("frais", f, d);
    },
    surSupprimer: f ? () => supprimerFiche("frais", f) : null,
  });
}

function formTrajet(t, jour) {
  ouvrirFeuille(t ? "Trajet" : "Nouveau trajet", `
    ${champ("date", "Date", t?.date || jour || AUJ(), "date", "required")}
    ${champ("depart", "Départ", t?.depart ?? DATA.params?.adresse_domicile ?? "")}
    ${champ("arrivee", "Arrivée", t?.arrivee, "text", "required")}
    <div class="deux">${champ("km_aller", "Km aller (vide : calcul PC)", t?.km_aller || "", "number")}${champ("nb_trajets", "Nombre", t?.nb_trajets ?? 1, "number")}</div>
    ${champ("type_trajet", "Type", "", "select", opts([["domicile", "Domicile - travail"], ["deplacement", "Déplacement (tournée…)"]], t?.type_trajet || "domicile"))}
    ${caseC("aller_retour", "Aller-retour", t ? t.aller_retour : 1)}
    ${caseC("justifie", "Plus de 40 km justifiés", t ? t.justifie : 1)}
    ${champ("motif", "Motif", t?.motif)}`, {
    surEnregistrer(form) {
      const d = lireForm(form, ["km_aller", "nb_trajets"], ["aller_retour", "justifie"]);
      d.km_aller = d.km_aller || 0; d.nb_trajets = d.nb_trajets || 1;
      d.annee = Number(d.date.slice(0, 4));
      return sauverFiche("trajets", t, d);
    },
    surSupprimer: t ? () => supprimerFiche("trajets", t) : null,
  });
}

function formRepas(r, jour) {
  const emps = [...new Set(vue("employeurs").map((e) => e.nom).filter(Boolean))].sort();
  ouvrirFeuille(r ? "Repas" : "Nouveau repas", `
    <div class="deux">${champ("date", "Date", r?.date || jour || AUJ(), "date", "required")}${champ("type_repas", "Repas", "", "select", opts([["petit_dejeuner", "Petit-déjeuner"], ["dejeuner", "Déjeuner"], ["diner", "Dîner"]], r?.type_repas || "dejeuner"))}</div>
    ${champ("montant_paye", "Prix payé (TTC)", r?.montant_paye ?? "", "number", "required")}
    ${champ("employeur", "Employeur", r?.employeur, "text", `list="l-emp2"`)}<datalist id="l-emp2">${emps.map((e) => `<option value="${esc(e)}">`).join("")}</datalist>
    <div class="doux" id="regle-repas"></div>
    ${caseC("ticket", "J'ai le ticket", r ? (String(r.ticket) === "0" ? 0 : 1) : 1)}
    <div class="doux">Sans ticket : seul le forfait (valeur d'un repas pris chez soi, fixée chaque année) est déduit.</div>
    ${r ? "" : `<button type="button" class="btn2" data-photo><span>Envoyer aussi la photo du ticket</span><span class="fl">›</span></button><div class="doux">La photo est rangée dans Documents par Regie.</div>`}
    ${champ("lieu", "Lieu", r?.lieu)}`, {
    apres(form) {
      const MODES = { aucun: "rien", plafond: "remboursé sur ticket, max", panier: "panier fixe", exonere: "défraiement" };
      const maj = () => {
        const e = vue("employeurs").find((x) => (x.nom || "").toLowerCase() === form.elements.employeur.value.trim().toLowerCase());
        const rg = e?.regle_repas;
        $("#regle-repas").textContent = rg && rg.mode ? `Fiche employeur : ${MODES[rg.mode] || rg.mode}${rg.montant && rg.mode !== "aucun" ? " " + eur(rg.montant) : ""}` : "";
      };
      form.elements.employeur.oninput = maj;
      maj();
      lier();
    },
    surEnregistrer(form) {
      const d = lireForm(form, ["montant_paye"], ["ticket"]);
      d.annee = Number(d.date.slice(0, 4));
      return sauverFiche("repas", r, d);
    },
    surSupprimer: r ? () => supprimerFiche("repas", r) : null,
  });
}

function formFixe(x) {
  ouvrirFeuille(x ? "Frais fixe" : "Nouveau frais fixe", `
    ${champ("libelle", "Libellé", x?.libelle, "text", "required")}
    ${champ("nature", "Nature", "", "select", opts([["abonnement", "Abonnement"], ["telephone", "Téléphone et internet"], ["logement", "Logement"]], x?.nature || "abonnement"))}
    <div class="deux">${champ("montant", "Montant", x?.montant ?? "", "number", "required")}${champ("periodicite", "Par", "", "select", opts([["mois", "Mois"], ["an", "An"]], x?.periodicite || "mois"))}</div>
    <div class="deux">${champ("part_pro", "Part pro (%)", x?.part_pro ?? 100, "number")}${champ("annee", "Année", x?.annee || UI.annee, "number")}</div>
    <div class="deux">${champ("mois_debut", "Du mois", x?.mois_debut ?? 1, "number")}${champ("mois_fin", "Au mois", x?.mois_fin ?? 12, "number")}</div>`, {
    surEnregistrer(form) {
      const d = lireForm(form, ["montant", "part_pro", "annee", "mois_debut", "mois_fin"]);
      if (!x) d.document_ids = "[]";
      return sauverFiche("frais_fixes", x, d);
    },
    surSupprimer: x ? () => supprimerFiche("frais_fixes", x) : null,
  });
}

function formEmployeur(e) {
  ouvrirFeuille(e ? "Employeur" : "Nouvel employeur", `
    ${champ("nom", "Nom", e?.nom, "text", "required")}
    ${champ("adresse", "Adresse (prépa)", e?.adresse)}
    ${champ("siret", "SIRET", e?.siret, "text", `inputmode="numeric"`)}
    ${champ("contact", "Contact", e?.contact)}
    <div class="champ"><span>Secteur <button type="button" class="info" aria-label="Explication : secteur" aria-expanded="false" data-bulle>i</button></span>
      <select name="secteur" aria-label="Secteur">${opts([["", "Spectacle, audiovisuel (sans plafond)"], ["evenementiel", "Prestataire / événementiel (plafond par jour)"]], e?.secteur)}</select>
      <div class="bulle-info" hidden>Prestataire / événementiel : une boîte technique qui fournit du matériel ou des techniciens (son, lumière, vidéo, salons, concerts). Tes Congés Spectacles y sont calculés sur 272 € par jour au plus. Les autres (théâtre, compagnie, festival, salle) n'ont pas ce plafond. Pour savoir : regarde la convention collective sur ton bulletin.</div></div>
    ${champ("notes", "Notes", e?.notes, "textarea")}
    ${e?.total ? `<div class="doux">Depuis le début : ${e.total.contrats} contrats, ${eur0(e.total.brut)} brut.</div>` : ""}`, {
    apres(form) {
      const bt = $("[data-bulle]", form), bulle = $(".bulle-info", form);
      bt.onclick = () => { bulle.hidden = !bulle.hidden; bt.setAttribute("aria-expanded", String(!bulle.hidden)); };
    },
    surEnregistrer(form) { return sauverFiche("employeurs", e, lireForm(form)); },
    surSupprimer: e ? () => supprimerFiche("employeurs", e) : null,
  });
}

const FORMS = { contrats: formContrat, frais: formFacture, trajets: formTrajet, repas: formRepas, frais_fixes: formFixe, employeurs: formEmployeur };

// ------------------------------------------------------------------ démarrage
$$("#tabs button").forEach((b) => (b.onclick = () => { UI.tab = b.dataset.tab; UI.page = null; rendre(); }));

async function demarrer() {
  if (Coffre.actif && Coffre.existe()) await ecranCode("ouvrir");   // le code d'abord, avant de lire quoi que ce soit
  try {
    if (await DRIVE.retourConnexion()) toast("Compte connecté");
  } catch (e) { toast(e.message); }
  if (Coffre.actif && !Coffre.existe() && DRIVE.connecte()) await ecranCode("creer");   // première connexion
  chargerEtat();
  // verrouillage automatique : page cachée plus de 5 minutes
  let cachee = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") cachee = Date.now();
    else if (Coffre.actif && Coffre.existe() && cachee && Date.now() - cachee > 5 * 60000) verrouiller();
  });
  rendre();
  // moteur : repart de la base gardée sur le téléphone (marche sans réseau), puis la synchro apporte la plus récente
  if (DRIVE.connecte()) Moteur.charger(PFX).then((ok) => ok && recalculer());
  if (DRIVE.connecte()) await synchroniser();
  setInterval(() => document.visibilityState === "visible" && synchroniser(), 60000);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && synchroniser());
  window.addEventListener("online", () => synchroniser());
  if ("serviceWorker" in navigator && !DEMO && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
}
demarrer();

// ------------------------------------------------------------------ À rattacher
// Mêmes propositions que sur le PC : rien n'est rattaché sans validation. Le choix part au PC comme une modification.
const TYPES_DOC = { contrat: "Contrat", aem: "AEM", fiche_paie: "Bulletin", conges: "Congés", facture: "Note de frais", indemnite: "France Travail", impots: "Impôts", autre: "À trier" };
const AR_T = { onglet: null, caches: new Set() };
const traitesIci = () => new Set(enCours().filter((o) => o.table === "documents" || (o.table === "contrats" && o.op === "revu")).map((o) => `${o.table}:${o.id}`));
function arDonnees() {
  const r = DATA.a_rattacher || { onglets: [], documents: [], revoir: [] };
  const faits = traitesIci();
  const docs = (r.documents || []).filter((d) => !faits.has(`documents:${d.id}`));
  const revoir = (r.revoir || []).filter((c) => !faits.has(`contrats:${c.id}`));
  const onglets = (r.onglets || []).map((o) => ({ ...o, nb: o.cle === "revoir" ? revoir.length : docs.filter((d) => d.onglet === o.cle).length }));
  return { ...r, docs, revoir, onglets, total: docs.length + revoir.length };
}
function majBadgeRattacher() {
  const b = $('#tabs [data-tab="rattacher"] .badge');
  if (!b || !DATA) return;
  const n = DATA.a_rattacher ? arDonnees().total : 0;
  b.textContent = n; b.hidden = !n;
}
const quandD = (x) => (x.jours?.length ? listeJours(x.jours) : x.date_debut ? (x.date_fin && x.date_fin !== x.date_debut ? `${dcourt(x.date_debut)} → ${dcourt(x.date_fin)}` : dfr(x.date_debut)) : x.date ? dfr(x.date) : "dates ?");
const chiffresD = (x) => [x.nb_cachets && `${nb(x.nb_cachets)} cachet${x.nb_cachets > 1 ? "s" : ""}`, x.nb_heures && `${nb(x.nb_heures)} h`, x.brut && `${eur0(x.brut)} brut`, x.montant_ttc && eur(x.montant_ttc)].filter(Boolean).join(" · ");
const valC = (k, v) => (k === "brut" ? eur0(v) : nb(v) + (k === "nb_heures" ? " h" : ""));
function rattacher() {
  const r = arDonnees();
  haut("À compléter", r.total ? `${r.total} à valider` : "Tout est rangé", etatSynchro());
  if (!DATA.a_rattacher) { $("#ecran").innerHTML = `<div class="carte vide">Rien reçu du PC pour l'instant.</div>`; return; }
  if (!AR_T.onglet || !r.onglets.some((o) => o.cle === AR_T.onglet && o.nb)) AR_T.onglet = (r.onglets.find((o) => o.nb) || r.onglets[0] || {}).cle;
  const tabs = `<div class="ar-tabs">${r.onglets.filter((o) => o.nb || o.cle === AR_T.onglet).map((o) => `<button class="${o.cle === AR_T.onglet ? "on" : ""}" data-og="${o.cle}">${esc(o.libelle.replace("Congés Spectacles", "Congés"))} ${o.nb}</button>`).join("")}</div>`;
  let corps;
  if (!r.total) corps = `<div class="carte vide">Rien à compléter.</div>`;
  else if (AR_T.onglet === "revoir") corps = `<div class="doux">Créés par l'ancien dépôt. Vérifie-les une fois.</div>` + r.revoir.map((c) => `<div class="carte ar-c ar-ok"><span class="puce ne">Contrat</span>
      <b>${esc(c.employeur || "?")}</b><div class="doux">${listeJours(c.jours || [])}${chiffresD(c) ? " · " + chiffresD(c) : ""}</div>
      <div class="ar-bt"><button class="btn" data-revu="${c.id}">C'est bon</button><button class="btn2 centre" data-contrat="${c.id}">Modifier</button></div></div>`).join("");
  else corps = r.docs.filter((d) => d.onglet === AR_T.onglet && !AR_T.caches.has(d.id)).map(carteTel).join("") || `<div class="carte vide">Rien ici.</div>`;
  $("#ecran").innerHTML = tabs + corps;
  $$("[data-og]").forEach((b) => (b.onclick = () => { AR_T.onglet = b.dataset.og; rendre(); }));
  $$("[data-revu]").forEach((b) => (b.onclick = () => enregistrer("contrats", "revu", Number(b.dataset.revu), {}).then(() => toast("Contrat validé"))));
  $$(".ar-c[data-doc]").forEach((el) => brancherTel(el, r.docs.find((d) => d.id == el.dataset.doc), r));
}
function carteTel(d) {
  const x = d.extraction || {}, cs = d.candidats || [];
  const ecart = d.statut === "sur" && (cs[0]?.ecarts || []).length;
  const voir = DRIVE === Serveur ? `<a class="lien" href="../fichiers/${d.id}" target="_blank" rel="noopener">Voir</a>` : "";
  const tete = `<div class="entre"><span class="puce ne">${TYPES_DOC[d.type] || "Document"}</span>${voir}</div>
    <b>${esc(d.type === "facture" ? (x.employeur || "Note de frais") : (x.employeur || "Employeur ?"))}</b><div class="doux">${quandD(x)}${chiffresD(x) ? " · " + chiffresD(x) : ""}</div>`;
  let h = "";
  if (d.statut === "frais") {
    const cats = DATA.a_rattacher.categories || [], ok = cs.filter((c) => c.score >= 3);
    h = `<label class="doux">Catégorie<select data-cat><option value="">Choisir…</option>${cats.map((c) => `<option ${c === x.categorie ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
      <div class="deux"><label class="doux">Montant<input type="number" step="0.01" inputmode="decimal" data-montant value="${esc(x.montant_ttc || "")}"></label>
      <label class="doux">Date<input type="date" data-date value="${esc(x.date || "")}"></label></div>
      <div data-zone-c hidden>${ok.length ? ok.slice(0, 3).map((c, i) => `<label class="ar-o"><input type="radio" name="c${d.id}" value="${c.id}" ${i ? "" : "checked"}> ${esc(c.employeur)} · ${listeJours(c.jours || [])}</label>`).join("") + `<label class="ar-o"><input type="radio" name="c${d.id}" value=""> Aucun contrat</label>` : `<div class="doux">Pas de contrat ce jour-là.</div>`}</div>
      <label class="case" data-amortir hidden><input type="checkbox"> Amortir sur 3 ans (plus de 500 € HT)</label>
      <div class="ar-bt"><button class="btn" data-a="frais">Enregistrer</button><button class="btn2 centre" data-a="tard">Plus tard</button></div>`;
  } else if (d.statut === "classer") {
    h = `<div class="doux">${d.type === "impots" ? "Avis ou déclaration d'impôt." : d.type === "indemnite" ? "Document France Travail, rangé dans le mois." : "Type pas reconnu : à trier sur le PC."}</div>
      <div class="ar-bt">${d.type === "autre" ? "" : `<button class="btn" data-a="classer">C'est bon</button>`}<button class="btn2 centre" data-a="tard">Plus tard</button></div>`;
  } else {
    const choisis = cs.filter((c) => c.score >= (d.statut === "sur" ? 3 : 2)), sel = choisis[0];
    const archive = ["fiche_paie", "conges"].includes(d.type);
    h = d.statut === "aucun" ? `<div class="ar-etat ar-av">Aucune date saisie</div><div class="doux">Saisis les dates sur le PC ou dans Contrats.</div>`
      : `<div class="ar-etat ${ecart || d.statut !== "sur" ? "ar-av" : "ar-ok"}">${d.statut === "sur" ? (ecart ? "Tes dates collent, pas les chiffres" : "Tes dates collent") : choisis.length > 1 ? `${choisis.length} contrats possibles` : "Dates proches : c'est lui ?"}</div>
        ${choisis.slice(0, 3).map((c) => `<label class="ar-o ${c === sel ? "on" : ""}"><input type="radio" name="c${d.id}" value="${c.id}" ${c === sel ? "checked" : ""}> ${esc(c.employeur)} · ${listeJours(c.jours || [])}${c.nb_heures ? " · " + nb(c.nb_heures) + " h" : ""}${c.nb_cachets ? " · " + nb(c.nb_cachets) + " c." : ""}${c.brut ? " · " + eur0(c.brut) : ""}</label>`).join("")}
        ${archive ? `<div class="doux">Archivage : ton contrat ne change pas.</div>` : ""}<div data-ecarts>${ecartsTel(d, sel)}</div>`;
    h += `<div class="ar-bt">${sel ? `<button class="btn" data-a="rattacher">Rattacher</button>` : ""}${archive ? `<button class="btn2 centre" data-a="classer">Ranger sans contrat</button>` : ""}<button class="btn2 centre" data-a="tard">Plus tard</button></div>`;
  }
  return `<div class="carte ar-c ${d.statut === "sur" && !ecart ? "ar-ok" : "ar-av"}" data-doc="${d.id}">${tete}${h}</div>`;
}
function ecartsTel(d, c) {
  return (c?.ecarts || []).map((e) => `<div class="doux">${e.libelle} : ${valC(e.champ, e.contrat)} ou ${valC(e.champ, e.document)} ?</div>
    <div class="deux ar-ec" data-champ="${e.champ}"><button type="button" class="btn2 centre on" data-v="contrat">${valC(e.champ, e.contrat)} (le mien)</button>
    <button type="button" class="btn2 centre" data-v="document">${valC(e.champ, e.document)} (document)</button></div>`).join("");
}
function brancherTel(el, d, r) {
  if (!d) return;
  const envoyerDoc = (donnees, msg) => enregistrer("documents", "traiter", d.id, donnees).then(() => toast(msg));
  const choixEcarts = () => $$("[data-ecarts]", el).forEach((z) => $$(".ar-ec button", z).forEach((b) => (b.onclick = () => {
    $$("button", b.parentElement).forEach((x) => x.classList.toggle("on", x === b));
  })));
  choixEcarts();
  $$(`input[name="c${d.id}"]`, el).forEach((i) => (i.onchange = () => {
    $$(".ar-o", el).forEach((o) => o.classList.toggle("on", $("input", o).checked));
    const z = $("[data-ecarts]", el);
    if (z) { z.innerHTML = ecartsTel(d, (d.candidats || []).find((c) => String(c.id) === i.value)); choixEcarts(); }
  }));
  const cat = $("[data-cat]", el);
  const majF = () => {
    if (!cat) return;
    $("[data-zone-c]", el).hidden = !(r.categories_avec_contrat || []).includes(cat.value);
    const m = Number($("[data-montant]", el).value) || 0, am = $("[data-amortir]", el);
    am.hidden = !(cat.value && m / 1.2 > 500 && !/vêtement|repas|formation|transport|hébergement|cotisation|agent|péage|documentation|téléphone/i.test(cat.value));
    if (!am.hidden && !am.dataset.vu) { $("input", am).checked = true; am.dataset.vu = "1"; }
  };
  if (cat) { cat.onchange = majF; $("[data-montant]", el).oninput = majF; majF(); }
  $$("[data-a]", el).forEach((b) => (b.onclick = () => {
    const a = b.dataset.a, cid = $(`input[name="c${d.id}"]:checked`, el)?.value || "";
    if (a === "tard") { AR_T.caches.add(d.id); rendre(); return; }
    if (a === "classer") return envoyerDoc({ action: "classer" }, "Rangé");
    if (a === "rattacher") {
      const valeurs = {};
      $$(".ar-ec", el).forEach((z) => (valeurs[z.dataset.champ] = $("button.on", z)?.dataset.v || "contrat"));
      return envoyerDoc({ action: "rattacher", contrat_id: Number(cid), valeurs }, "Rattaché");
    }
    if (a === "frais") {
      if (!cat.value) { toast("Choisis la catégorie"); return; }
      const am = $("[data-amortir]", el);
      return envoyerDoc({ action: "frais", categorie: cat.value, montant: Number($("[data-montant]", el).value) || 0, date: $("[data-date]", el).value || "",
        contrat_id: (r.categories_avec_contrat || []).includes(cat.value) && cid ? Number(cid) : "", amorti_annees: !am.hidden && $("input", am).checked ? 3 : 0 },
      cat.value === "Repas" ? "Repas enregistré" : "Ajouté aux frais");
    }
  }));
}
