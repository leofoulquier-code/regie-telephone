// Accès au drive. La page ne voit qu'un dossier : OneDrive / Applications / Régie (droit « Files.ReadWrite.AppFolder »).
// Chaque drive (OneDrive aujourd'hui, Google Drive plus tard) offre les mêmes fonctions :
//   connecte(), connecter(), retourConnexion(), deconnecter(), lire(chemin), ecrire(chemin, blob), lister(dossier)
(() => {
"use strict";

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hasard = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const stock = window.Coffre.stock;   // chiffré par le code de verrouillage (coffre.js)
// le temps d'un aller-retour chez Microsoft, dans cet onglet seulement (jamais gardé)
const session = {
  get(k) { try { return JSON.parse(sessionStorage.getItem(k)); } catch (e) { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* rien */ } },
  del(k) { try { sessionStorage.removeItem(k); } catch (e) { /* rien */ } },
};

class ErreurDrive extends Error {
  constructor(message, statut) { super(message); this.statut = statut; }
}

const OneDrive = {
  nom: "OneDrive",
  SCOPES: "Files.ReadWrite.AppFolder offline_access",
  GRAPH: "https://graph.microsoft.com/v1.0/me/drive/special/approot",
  get cfg() { return window.REGIE_CONFIG || {}; },
  get retour() { return location.origin + location.pathname; },
  pret() { return !!this.cfg.clientId; },
  connecte() { return !!stock.get("regie-jeton"); },

  async connecter() {
    const verif = hasard(48);
    const defi = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verif)));
    const etat = hasard(16);
    session.set("regie-pkce", { verif, etat });
    const p = new URLSearchParams({
      client_id: this.cfg.clientId, response_type: "code", redirect_uri: this.retour, scope: this.SCOPES,
      code_challenge: defi, code_challenge_method: "S256", state: etat, prompt: "select_account",
    });
    location.assign(`${this.cfg.autorite}/oauth2/v2.0/authorize?${p}`);
  },

  // Au retour de la page Microsoft : échange le code contre les jetons. Renvoie true si une connexion vient d'aboutir.
  enRetour() { const q = new URLSearchParams(location.search); return !!(q.get("code") || q.get("error")); },
  async retourConnexion() {
    const q = new URLSearchParams(location.search);
    if (!q.get("code") && !q.get("error")) return false;
    history.replaceState(null, "", this.retour);
    if (q.get("error")) throw new ErreurDrive("Connexion refusée : " + (q.get("error_description") || q.get("error")));
    const pkce = session.get("regie-pkce");
    session.del("regie-pkce");
    if (!pkce || pkce.etat !== q.get("state")) throw new ErreurDrive("Connexion interrompue, recommence.");
    await this._jetons({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: this.retour, code_verifier: pkce.verif });
    return true;
  },

  async _jetons(corps) {
    const r = await fetch(`${this.cfg.autorite}/oauth2/v2.0/token`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.cfg.clientId, scope: this.SCOPES, ...corps }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (corps.grant_type === "refresh_token") stock.del("regie-jeton");
      throw new ErreurDrive(corps.grant_type === "refresh_token" ? "Reconnecte-toi à ton compte." : "Connexion impossible : " + (j.error_description || r.status), 401);
    }
    stock.set("regie-jeton", { acces: j.access_token, fin: Date.now() + (j.expires_in - 120) * 1000, renouv: j.refresh_token });
  },

  deconnecter() { stock.del("regie-jeton"); },

  async _acces() {
    const j = stock.get("regie-jeton");
    if (!j) throw new ErreurDrive("Pas connecté.", 401);
    if (Date.now() < j.fin) return j.acces;
    await this._jetons({ grant_type: "refresh_token", refresh_token: j.renouv });
    return stock.get("regie-jeton").acces;
  },

  async _req(url, opts = {}) {
    const r = await fetch(url, { ...opts, headers: { Authorization: "Bearer " + await this._acces(), ...(opts.headers || {}) } });
    if (r.status === 401) { this.deconnecter(); throw new ErreurDrive("Reconnecte-toi à ton compte.", 401); }
    return r;
  },
  _chemin(c) { return c.split("/").map(encodeURIComponent).join("/"); },

  async lire(chemin) {   // contenu texte, ou null si le fichier n'existe pas
    const r = await this._req(`${this.GRAPH}:/${this._chemin(chemin)}:/content`);
    if (r.status === 404) return null;
    if (!r.ok) throw new ErreurDrive("Lecture impossible (" + r.status + ")", r.status);
    return r.text();
  },

  async lireOctets(chemin) {   // ArrayBuffer, ou null si le fichier n'existe pas
    const r = await this._req(`${this.GRAPH}:/${this._chemin(chemin)}:/content`);
    if (r.status === 404) return null;
    if (!r.ok) throw new ErreurDrive("Lecture impossible (" + r.status + ")", r.status);
    return r.arrayBuffer();
  },

  async info(chemin) {   // {taille, date} ou null
    const r = await this._req(`${this.GRAPH}:/${this._chemin(chemin)}?$select=size,lastModifiedDateTime`);
    if (r.status === 404) return null;
    if (!r.ok) throw new ErreurDrive("Lecture impossible (" + r.status + ")", r.status);
    const j = await r.json();
    return { taille: j.size, date: j.lastModifiedDateTime };
  },

  async lister(dossier) {   // [{nom, taille, date}] ; [] si le dossier n'existe pas
    const r = await this._req(`${this.GRAPH}:/${this._chemin(dossier)}:/children?$select=name,size,lastModifiedDateTime&$top=200`);
    if (r.status === 404) return [];
    if (!r.ok) throw new ErreurDrive("Lecture du dossier impossible (" + r.status + ")", r.status);
    return (await r.json()).value.map((x) => ({ nom: x.name, taille: x.size, date: x.lastModifiedDateTime }));
  },

  async ecrire(chemin, blob, progres) {
    if (blob.size <= 4 * 1024 * 1024) {
      const r = await this._req(`${this.GRAPH}:/${this._chemin(chemin)}:/content?@microsoft.graph.conflictBehavior=rename`, {
        method: "PUT", body: blob, headers: { "Content-Type": blob.type || "application/octet-stream" },
      });
      if (!r.ok) throw new ErreurDrive("Envoi impossible (" + r.status + ")", r.status);
      progres?.(1);
      return;
    }
    // gros fichier (PDF de plusieurs pages) : envoi par morceaux
    const s = await this._req(`${this.GRAPH}:/${this._chemin(chemin)}:/createUploadSession`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "rename" } }),
    });
    if (!s.ok) throw new ErreurDrive("Envoi impossible (" + s.status + ")", s.status);
    const { uploadUrl } = await s.json();
    const T = 320 * 1024 * 10;
    for (let i = 0; i < blob.size; i += T) {
      const bout = blob.slice(i, Math.min(blob.size, i + T));
      const r = await fetch(uploadUrl, { method: "PUT", body: bout, headers: { "Content-Range": `bytes ${i}-${i + bout.size - 1}/${blob.size}` } });
      if (!r.ok && r.status !== 202) throw new ErreurDrive("Envoi interrompu (" + r.status + ")", r.status);
      progres?.((i + bout.size) / blob.size);
    }
  },
};

// Serveur : la page est servie par Régie elle-même (mode serveur, ouvert par Tailscale). Pas de compte Microsoft :
// c'est Tailscale qui dit qui se connecte. Les fichiers sont lus et écrits directement chez Régie (même adresse).
const Serveur = {
  nom: "Serveur Régie",
  dossier: "Serveur (Tailscale)",
  pret() { return true; },
  connecte() { return true; },
  async connecter() { location.reload(); },
  enRetour() { return false; },
  async retourConnexion() { return false; },
  deconnecter() {},
  async _req(url, opts = {}) {
    let r;
    try { r = await fetch(url, { credentials: "same-origin", cache: "no-store", ...opts }); }
    catch (e) { throw new ErreurDrive("Serveur injoignable : Tailscale est-il allumé ?", 0); }
    if (r.status === 403) throw new ErreurDrive("Accès refusé par le serveur.", 403);
    return r;
  },
  _q(chemin) { return "?chemin=" + encodeURIComponent(chemin); },
  async lire(chemin) {
    const r = await this._req("../api/tel/fichier" + this._q(chemin));
    if (r.status === 404) return null;
    if (!r.ok) throw new ErreurDrive("Lecture impossible (" + r.status + ")", r.status);
    return r.text();
  },
  async lireOctets(chemin) {
    const r = await this._req("../api/tel/fichier" + this._q(chemin));
    if (r.status === 404) return null;
    if (!r.ok) throw new ErreurDrive("Lecture impossible (" + r.status + ")", r.status);
    return r.arrayBuffer();
  },
  async info(chemin) {
    const r = await this._req("../api/tel/info" + this._q(chemin));
    if (!r.ok) throw new ErreurDrive("Lecture impossible (" + r.status + ")", r.status);
    return r.json();
  },
  async lister(dossier) {
    const r = await this._req("../api/tel/liste?dossier=" + encodeURIComponent(dossier));
    if (!r.ok) throw new ErreurDrive("Lecture du dossier impossible (" + r.status + ")", r.status);
    return r.json();
  },
  async ecrire(chemin, blob, progres) {
    const r = await this._req("../api/tel/fichier" + this._q(chemin), {
      method: "PUT", body: blob, headers: { "Content-Type": blob.type || "application/octet-stream" },
    });
    if (!r.ok) throw new ErreurDrive("Envoi impossible (" + r.status + ")", r.status);
    progres?.(1);
  },
};

// Démo : données inventées (demo.json), rien ne part nulle part. Pour essayer la page sans compte.
const Demo = {
  nom: "Démo",
  fichiers: {},
  pret() { return true; },
  connecte() { return true; },
  async connecter() {},
  async retourConnexion() { return false; },
  enRetour() { return false; },
  deconnecter() {},
  async lire(chemin) {
    if (chemin === "donnees.json") {
      const r = await fetch("demo.json");
      if (!r.ok) return null;
      const d = await r.json();
      d.genere = new Date(Date.now() - 3 * 60000).toISOString().slice(0, 19);
      return JSON.stringify(d);
    }
    return this.fichiers[chemin] ? await this.fichiers[chemin].text() : null;
  },
  async lireOctets(chemin) {
    if (chemin !== "base.db") return null;
    const r = await fetch("demo.db");
    return r.ok ? r.arrayBuffer() : null;
  },
  async info(chemin) { return chemin === "base.db" ? { taille: 1, date: "demo-1" } : null; },
  async lister(dossier) {
    return Object.keys(this.fichiers).filter((k) => k.startsWith(dossier + "/")).map((k) => ({ nom: k.slice(dossier.length + 1), taille: this.fichiers[k].size }));
  },
  async ecrire(chemin, blob, progres) { this.fichiers[chemin] = blob; progres?.(1); },
};

window.Drives = { OneDrive, Serveur, Demo, stock, ErreurDrive };
})();
