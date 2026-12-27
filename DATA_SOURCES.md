# Audit des sources de données — phase 0

Audit initial à partir du [`cahier des charges`](CAHIER_DES_CHARGES.md). Les mappings sont configurés dans [`competitions.json`](competitions.json). La présence d’un mapping ne prouve pas la couverture effective : les champs, les historiques et les droits doivent être vérifiés avant publication ou monétisation.

## Compétitions configurées

| TID SofaScore | Compétition | The Odds API | Kambi / Unibet | Audit de couverture |
|---:|---|---|---|---|
| 17 | Premier League | `soccer_epl` | `football/england/premier_league` | À mesurer |
| 8 | LaLiga | `soccer_spain_la_liga` | `football/spain/la_liga` | À mesurer |
| 35 | Bundesliga | `soccer_germany_bundesliga` | `football/germany/bundesliga` | À mesurer |
| 23 | Serie A | `soccer_italy_serie_a` | `football/italy/serie_a` | À mesurer |
| 34 | Ligue 1 | `soccer_france_ligue_one` | `football/france/ligue_1` | À mesurer |
| 37 | Eredivisie | `soccer_netherlands_eredivisie` | `football/netherlands/eredivisie` | À mesurer |
| 18 | Championship | `soccer_efl_champ` | `football/england/the_championship` | À mesurer |
| 238 | Liga Portugal | `soccer_portugal_primeira_liga` | `football/portugal/primeira_liga` | À mesurer |
| 52 | Süper Lig | `soccer_turkey_super_league` | `football/turkey/super_lig` | À mesurer |
| 7 | Ligue des Champions | `soccer_uefa_champs_league` | `football/champions_league` | À mesurer |
| 679 | Ligue Europa | `soccer_uefa_europa_league` | `football/europa_league` | À mesurer |
| 17015 | Ligue Conférence | `soccer_uefa_europa_conference_league` | `football/conference_league` | À mesurer |

Pour chaque compétition, l’audit doit renseigner : nombre de matchs couverts, présence des xG/xGA, compositions, absences, cotes 1X2/BTTS, lignes Over/Under disponibles, historique exploitable et date de dernière collecte.

Le rapport local `/api/backtest` mesure désormais ces compteurs à partir des prédictions et relevés déjà présents : absents, 1X2, BTTS, Over/Under, historique exploitable et dernière collecte. Le bloc **Audit des champs et de l’historique** les affiche par compétition. Ces mesures décrivent uniquement les données locales ; elles ne prouvent pas la couverture externe exhaustive et ne valident aucune licence.

## Sources actuellement intégrées

| Source | Usage actuel | Horodatage / traçabilité | Licence et action requise |
|---|---|---|---|
| SofaScore | Matchs, statistiques xG, compositions, cotes via relais | Événements et cache client ; nouvelles prédictions avec sources et dates | API publique consultée, mais conditions de redistribution et de stockage à vérifier |
| The Odds API | Cotes multi-bookmakers avec clé serveur | `last_update` des bookmakers et `observed_at` de la réponse | Quota, clé et conditions d’utilisation à vérifier avant diffusion |
| Unibet / Kambi | Cotes backend via Kambi | Mapping configuré ; horodatage complet à compléter | Conditions d’accès automatisé et de redistribution à vérifier |
| Polymarket | Probabilités de marché backend | Réponses et événements à horodater de façon homogénéisée | Conditions Gamma et redistribution à vérifier |
| Open-Meteo | Météo indicative | Prévisions et coordonnées du stade | Conditions d’utilisation et attribution à vérifier |

## Sources envisagées, non intégrées

| Source | Décision phase 0 |
|---|---|
| StatsBomb Open Data | Évaluer les fichiers et l’attribution ; couverture partielle, pas de flux live complet |
| Football-Data.co.uk | Ne pas intégrer pour un produit public/commercial sans autorisation adaptée ; le cahier des charges signale des restrictions d’usage |
| Understat | Explorer manuellement sans supposer que le scraping ou la redistribution est autorisé |
| TheStatsAPI | Option payante à évaluer uniquement après preuve d’amélioration et validation des droits |

## Usage déclaré et relevé documentaire — 27 décembre 2026

- Usage déclaré par le propriétaire : **personnel, non commercial, pour son propre plaisir**.
- Cette déclaration ne vaut pas autorisation de redistribution ou de commercialisation des données des tiers.
- [Open-Meteo](https://open-meteo.com/en/terms) réserve son API gratuite à un usage non commercial et publie les données sous [CC BY 4.0](https://open-meteo.com/en/licence) : l'attribution et le lien de licence sont ajoutés dans le pied de page.
- [The Odds API](https://the-odds-api.com/terms-and-conditions.html) permet l'affichage dans une application, mais interdit de revendre ou redistribuer ses données comme produit de données autonome.
- [Polymarket](https://polymarket.com/tos) contient des restrictions sur l'extraction et l'exploitation commerciale des données ; les conditions SofaScore et Unibet/Kambi restent à relire manuellement dans leur version applicable.
- Le champ `licenceStatus` du rapport local reste `à_valider_manuellement` : la présence de données ou l'usage personnel déclaré ne constitue pas une validation de licence.

## Règles de conservation et de validation

- Conserver les données brutes avec `source`, `retrieved_at`, `event_time`, `competition_id`, `match_id` et la version de la métrique.
- Séparer les données pré-match et post-match et interdire leur mélange dans un backtest.
- Mesurer la couverture réelle par compétition avant d’annoncer une couverture européenne homogène.
- Ne pas intégrer une source gratuite sans avoir vérifié ses licences, quotas et droits de redistribution.
- Cache navigateur : 15 Mo ; miroirs utilisateur : 5 Mo chacun ; relevés serveur : 40 Mo. Le seuil d’alerte du dossier serveur est de 70 Mo par défaut (`DD1_DATA_BUDGET_BYTES`) et l’import de fichier est limité à 200 Mo par requête (`DD1_IMPORT_MAX_BYTES`). Pour l’instant, le propriétaire accepte un historique serveur supérieur à 100 Mo ; le dépassement est signalé sans effacer les fichiers, tandis que les caches du téléphone restent bornés.
- `/api/backtest` produit aussi une couverture locale par compétition : prédictions, xG, relevés et sources SofaScore/Unibet/Polymarket. Les nouveaux relevés portent `competitionId` ; les anciens sont rattachés par `eventId`, et `unmappedSnapshots` signale ceux qui ne peuvent pas être rattachés. Le champ `licenceStatus` reste `à_valider_manuellement` : aucun droit de redistribution n'est déduit de la présence de données.
- L’auto-apprentissage utilise uniquement les prédictions settles locales et les configurations déjà calculées, avec et sans absents. Il ne réentraîne pas le modèle sur des données externes et n’active aucun changement sans validation chronologique ; l’historique des changements est conservé dans les réglages locaux.
- La configuration expérimentale `fenetre20` utilise 20 matchs avec une hypothèse de 65 % de poids pour les 5 derniers. Elle reste `null` si l’historique est insuffisant et ne peut être activée automatiquement qu’après validation chronologique ; aucune donnée externe n’est réentraînée.
- Le bloc **Fiabilité par marché** utilise uniquement les prédictions settles du test chronologique et des paires communes entre configurations. Il ne valide ni une licence ni un gain de pari.
- Le bloc **Validation des ajustements** compare la saison, la pondération, Dixon-Coles et les absents sur des matchs appariés du test chronologique. Il affiche les écarts Brier/Log Loss et un statut de validation ; il ne modifie pas les prédictions enregistrées et ne valide aucune licence.
- Les opportunités automatiques exigent une qualité xG connue : couverture minimale de 50 % et au moins 5 matchs pour chaque équipe. Une qualité absente ou insuffisante exclut la prédiction de ces opportunités, sans effacer son historique pour le backtest.
- L’import manuel des prédictions en JSON ou CSV est disponible dans **Modèle → Collecte et import de données**, avec [`IMPORT.md`](IMPORT.md) et [`import_predictions_template.json`](import_predictions_template.json). Il fusionne par `eventId`, refuse les consultations post-coup d’envoi et conserve une sauvegarde locale ; aucune collecte ou transmission automatique n’est déclenchée.
- Le rapport JSON `/api/backtest` et les exports CSV sont téléchargeables manuellement pour une analyse externe par l’utilisateur. Aucune donnée n’est envoyée automatiquement à une IA ou à un service tiers.
