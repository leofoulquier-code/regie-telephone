// Régie — calculette dans les champs de chiffres (demande de leo, 21/12) :
// taper « 8*3 », « 12,5 + 4 » ou « 3x45 » puis Entrée (ou quitter le champ) donne le résultat.
// Aucun eval : petite lecture des + - * / et des parenthèses, rien d'autre n'est accepté.
(function () {
  "use strict";
  function lire(texte) {
    const t = String(texte || "").replace(/\s+/g, "").replace(/,/g, ".").replace(/[x×X]/g, "*").replace(/÷/g, "/").replace(/€/g, "");
    if (!t || !/^[0-9.+\-*/()]+$/.test(t)) return null;
    let i = 0;
    const nombre = () => {
      const m = /^\d*\.?\d+|^\d+\.?/.exec(t.slice(i));
      if (!m) throw new Error("nombre");
      i += m[0].length;
      return parseFloat(m[0]);
    };
    const facteur = () => {
      if (t[i] === "-") { i++; return -facteur(); }
      if (t[i] === "+") { i++; return facteur(); }
      if (t[i] === "(") { i++; const v = somme(); if (t[i] !== ")") throw new Error(")"); i++; return v; }
      return nombre();
    };
    const produit = () => {
      let v = facteur();
      while (t[i] === "*" || t[i] === "/") { const op = t[i++]; const d = facteur(); v = op === "*" ? v * d : v / d; }
      return v;
    };
    const somme = () => {
      let v = produit();
      while (t[i] === "+" || t[i] === "-") { const op = t[i++]; const d = produit(); v = op === "+" ? v + d : v - d; }
      return v;
    };
    try {
      const v = somme();
      if (i !== t.length || !isFinite(v)) return null;
      return Math.round(v * 10000) / 10000;
    } catch (e) { return null; }
  }
  // remplace le texte tapé par le résultat (seulement s'il y a un calcul ou une virgule à corriger)
  function calculer(champ) {
    const brut = champ.value;
    if (!brut || /^-?\d+(\.\d+)?$/.test(brut.trim())) return;
    const v = lire(brut);
    if (v == null) return;
    champ.value = String(v);
    champ.dispatchEvent(new Event("input", { bubbles: true }));
    champ.dispatchEvent(new Event("change", { bubbles: true }));
  }
  // un champ « nombre » du navigateur refuse « 8*3 » : il devient un champ texte qui accepte le calcul
  function brancher(champ) {
    if (champ.dataset.calc) return;
    champ.dataset.calc = "1";
    if (champ.type === "number") { champ.dataset.nombre = "1"; champ.type = "text"; champ.setAttribute("inputmode", "decimal"); }
    champ.setAttribute("autocomplete", "off");
    champ.title = champ.title || "Tu peux taper un calcul : 8*3, 12,5+4…";
    champ.addEventListener("blur", () => calculer(champ));
    champ.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter") return;
      const avant = champ.value;
      calculer(champ);
      if (champ.value !== avant) ev.preventDefault(); // Entrée sur un calcul : on montre le résultat, on n'envoie pas encore
    });
  }
  const tous = (racine) => {
    if (racine.matches && racine.matches('input[type="number"], input[data-calcul]')) brancher(racine);
    if (racine.querySelectorAll) racine.querySelectorAll('input[type="number"], input[data-calcul]').forEach(brancher);
  };
  // avant tout enregistrement, les calculs encore tapés sont faits
  document.addEventListener("submit", (ev) => ev.target.querySelectorAll("input[data-calc]").forEach(calculer), true);
  const go = () => {
    tous(document);
    new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => n.nodeType === 1 && tous(n)))).observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", go); else go();
  window.calculette = { lire };
})();
