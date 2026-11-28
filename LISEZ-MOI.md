# Régie sur téléphone

Une page web qui s'installe sur l'écran d'accueil du téléphone, comme une app.
Elle ne contient aucune donnée : elle lit et écrit dans **un seul dossier** du drive, `OneDrive / Applications / Régie`.

- `donnees.json` : écrit par Régie sur le PC (contrats, frais, synthèse, 507 h, À faire).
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
Les données du téléphone se mettent à jour quand Régie tourne sur le PC.
