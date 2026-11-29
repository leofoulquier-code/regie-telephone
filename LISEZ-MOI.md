# Régie sur téléphone

Une page web qui s'installe sur l'écran d'accueil du téléphone, comme une app.
Elle ne contient aucune donnée : elle lit et écrit dans **un seul dossier** du drive, `OneDrive / Applications / Régie`.

- `donnees.json` : écrit par Régie sur le PC (contrats, frais, synthèse, 507 h, À faire).
- `base.db` : copie de la base, écrite en même temps (sans la clé Google ni les textes d'apprentissage).
  Le moteur de calcul de la page (le même code Python que le PC, dans `py/`) repart de cette base,
  y ajoute les modifications du téléphone et refait tous les chiffres : tout marche même PC éteint.
- `envois/` : les modifications faites sur le téléphone. Régie les applique puis les supprime.
- `À déposer/` : les photos et les PDF. Régie les lit, les renomme et les range.

Démo sans compte, avec des données inventées : ouvrir la page avec `?demo` à la fin de l'adresse.

## Mise en ligne (une fois)

### 1. GitHub Pages

1. Sur GitHub, créer un dépôt **public** nommé `regie-telephone`, vide.
2. Y mettre le contenu de ce dossier `telephone/`.
3. Dans le dépôt : Settings > Pages > Source « Deploy from a branch », branche `main`, dossier `/ (root)`.
4. L'adresse de la page est alors `https://<compte>.github.io/regie-telephone/`.

### 2. Déclaration chez Microsoft

1. Aller sur https://entra.microsoft.com (ou portal.azure.com) avec son compte Microsoft.
2. Menu « Inscriptions d'applications », puis « Nouvelle inscription » :
   - Nom : `Régie` (c'est aussi le nom du dossier dans OneDrive).
   - Types de comptes : « Comptes dans un annuaire organisationnel et comptes Microsoft personnels ».
   - URI de redirection : plateforme « Application monopage (SPA) », adresse de la page (étape 1.4).
3. Copier l'« ID d'application (client) » et le coller dans `config.js` (`clientId`).
4. Dans « Autorisations d'API » : Microsoft Graph, délégué, `Files.ReadWrite.AppFolder`. Ne rien ajouter d'autre.

Les autres personnes n'ont rien à déclarer : elles ouvrent la même page et se connectent avec leur propre compte.

## Côté PC

Régie trouve tout seul `OneDrive/Applications/Régie` dès que le téléphone s'est connecté une fois.
Avec un autre drive, choisir le dossier dans Paramètres > Téléphone.
Quand Régie tourne sur le PC, il applique les modifications du téléphone (mêmes règles, km recalculés)
et réécrit `donnees.json` et `base.db`.

## Moteur de calcul (`py/`)

Fabriqué à la publication par `python outils/moteur_telephone.py` : Pyodide et quelques bibliothèques à des versions
fixes, chaque fichier vérifié par son empreinte SHA-256, plus le code de Régie. Tout est servi par la page elle-même.
Test : `node outils/test_moteur_telephone.mjs`.

## Sécurité

- Code à 6 chiffres : tout ce que la page garde sur le téléphone (connexion Microsoft, données, base, modifications
  en attente) est chiffré (AES-GCM, clé tirée du code par PBKDF2, 600 000 tours). Verrouillage après 5 minutes
  en arrière-plan. 5 codes faux : tout est effacé du téléphone (rien n'est perdu sur le drive).
- La page ne contacte que Microsoft (règle CSP dans `index.html`) : aucun script ni style venu d'ailleurs ou écrit
  dans le HTML, aucune adresse envoyée pour les km (le PC les calcule), pas d'ouverture dans le cadre d'un autre site.
- Microsoft ne donne à la page que le dossier `Applications / Régie`, jamais le reste du drive. La connexion d'une
  page web dure au plus 24 h, ensuite il faut se reconnecter (mot de passe + double authentification).
- Publication : la page est poussée par une clé de déploiement qui ne peut écrire que dans `regie-telephone`.
- Se déconnecter efface tout du téléphone.
- Tests : `node outils/test_page_telephone.js` (navigateur, faux OneDrive, données inventées).
