# Collecte et import des matchs

Ce guide explique comment préparer un fichier JSON ou CSV pour enrichir le backtest local. L’import est **manuel** : l’application ne télécharge pas elle-même un grand historique et ne transmet aucune donnée à un service externe.

## 1. Collecter un match

Pour chaque match, conserve au minimum :

- `eventId` : identifiant unique du match ;
- `home` et `away` : noms des équipes ;
- `competition` et, si possible, `competitionId` ;
- `kickoff` : coup d’envoi en secondes Unix ou en date ISO UTC ;
- `finalScore` pour un match terminé, par exemple `2–1` ou `2-1` ;
- `source` ou `dataSources`, avec la date de récupération ;
- les statistiques xG/xGA disponibles et leur nombre de matchs ;
- les compositions et absents, si elles étaient connues avant le match ;
- les cotes avec `observedAt`, pour conserver leur horodatage.

**Un score brut seul ne suffit pas au backtest.** Il faut aussi les probabilités que le modèle avait calculées avant le coup d’envoi. Ne fabrique pas ces probabilités après avoir connu le résultat.

### Méthode simple

1. Note l’identifiant du match, les équipes, la compétition et le coup d’envoi à partir de la source utilisée.
2. Avant le match, enregistre les probabilités du modèle et les cotes avec leur heure de relevé. Conserve les compositions et absents connus à ce moment-là.
3. Après le match, ajoute seulement le score final et passe `settled` à `true`. Ne modifie pas `consultedAt` : il doit rester la preuve que la prédiction existait avant le coup d’envoi.
4. Place un objet par match dans `predictions`. Les matchs sans probabilités peuvent rester dans tes notes brutes, mais ne seront pas importés comme prédictions exploitables.

## 2. Préparer le fichier JSON

Ouvre [`import_predictions_template.json`](import_predictions_template.json). Le fichier contient :

- `predictions` : la liste réelle des matchs à importer, initialement vide ;
- `example` : un exemple complet à copier dans `predictions`, puis à adapter.

Pour chaque match, copie l’exemple dans `predictions`, remplace ses valeurs et supprime `example` si tu veux un fichier d’import pur. Le JSON ne doit contenir ni commentaire ni virgule finale.

### Champs indispensables pour le backtest

- `eventId`, `kickoff`, `home`, `away` ;
- `consultedAt` ou `recordedAt`, **strictement antérieur à `kickoff`** ;
- `probs`, avec au moins une configuration du modèle contenant des probabilités valides ;
- `settled: true` et un `finalScore` valide pour un match terminé.

Les configurations reconnues sont `full`, `poisson`, `dixon`, `sansSaison`, `sansPondération`, `avecAbsents` et `fenetre20`. Une configuration non disponible peut rester `null`. Pour `fenetre20`, les deux analyses doivent contenir au moins 20 matchs ; la configuration utilise une hypothèse de **65 % de poids pour les 5 derniers matchs**, à valider par backtest.

Exemple de structure des probabilités, en fractions de 1 et non en pourcentages :

```json
{
  "full": {
    "home": 0.5,
    "draw": 0.25,
    "away": 0.25,
    "over25": 0.55,
    "btts": 0.45,
    "ou": {
      "2.5": { "over": 0.55, "under": 0.45 }
    }
  },
  "poisson": null,
  "dixon": null,
  "sansSaison": null,
  "sansPondération": null,
  "avecAbsents": null,
  "fenetre20": null
}
```

Pour valider les ajustements saison, pondération, Dixon-Coles et absents, renseigne aussi les configurations correspondantes lorsque tu les as calculées.

### Qualité des données

`dataQuality` utilise des **compteurs**, pas des pourcentages :

- `homeXgCoverage` : nombre de matchs domicile avec xG ;
- `awayXgCoverage` : nombre de matchs extérieur avec xG ;
- `homeMatches` et `awayMatches` : nombre total de matchs analysés.

L’application convertit ces compteurs en couverture pour contrôler les opportunités automatiques.

## 3. Importer un fichier JSON

1. Dans l’onglet **Modèle**, ouvre **Collecte et import de données**.
2. Télécharge le template si nécessaire et remplis ton fichier JSON.
3. Choisis ce fichier avec le bouton de sélection, puis clique sur **Importer le fichier**.
4. Consulte le nombre de lignes ajoutées, ignorées comme doublons ou refusées pour erreur de format.
5. Ouvre le backtest pour vérifier que les nouvelles prédictions sont prises en compte.

L’import fusionne les entrées par `eventId` : un match déjà présent n’est pas réécrit. Les entrées avec une consultation postérieure au coup d’envoi, un score invalide ou des probabilités absentes ou hors de l’intervalle 0–1 sont refusées. Lorsque le fichier existe, une copie de sauvegarde `predictions.json.bak` est conservée dans le dossier de données du serveur avant chaque import avec ajout.

## 4. Importer un CSV exporté

1. Dans **Historique → Exports et traçabilité**, télécharge **Prédictions CSV**.
2. Ouvre ou modifie le fichier dans Excel ou Google Sheets en conservant le séparateur `;` et les cellules JSON comme `probas_modele`, `qualite_donnees` et `cotes`.
3. Enregistre le fichier en **CSV UTF-8**, puis sélectionne ce `.csv` dans **Modèle → Collecte et import de données** et clique sur **Importer le fichier**.

Les heures `consultee_le` sont interprétées en **Europe/Paris** puis converties en UTC ; les anciens timestamps numériques sont également acceptés. Une ligne avec un JSON invalide est comptée comme invalide sans bloquer les autres lignes.

## 5. Stockage et licences

Le cache du téléphone reste borné. Pour l’instant, le propriétaire accepte que les données du **serveur local** dépassent 100 Mo. La taille maximale d’une requête d’import est configurable avec `DD1_IMPORT_MAX_BYTES` (200 Mo par défaut) ; le seuil d’alerte du stockage serveur est configurable avec `DD1_DATA_BUDGET_BYTES`.

Un usage personnel ne vaut pas autorisation de redistribution. Vérifie les conditions de chaque source avant de conserver ou de partager un grand historique.
