# Roadmap DD1 Foot Analyse

Source de référence : [`CAHIER_DES_CHARGES.md`](CAHIER_DES_CHARGES.md), version 1.0 du 26 décembre 2026.

Ce document suit l'avancement sans réécrire les fonctionnalités déjà implémentées. Le MVP n'est pas validé tant que les critères restants ne sont pas clos.

## Déjà implémenté — ne pas refaire

- Relais SofaScore, cache et backoff anti-403/429, actualisations périodiques à 10 minutes.
- Modèle Poisson de référence, Dixon-Coles configurable, fenêtres 5/10/20 matchs, contexte domicile/extérieur, adversaires et saison.
- Marchés 1X2, Over/Under 1,5 et 2,5 buts et BTTS, probabilités implicites avec retrait de la marge par normalisation.
- Prédictions automatiques, paris paper trading, règlement, Brier, Log Loss, CLV et ablations indicatives.
- Interface mobile/PWA, compositions et absences, comparateur multi-bookmakers, CI GitHub Actions.

## Corrections de cette passe

- Interdiction d'enregistrer une prédiction ou un pari après le coup d'envoi.
- Audit temporal des prédictions dans le rapport de backtest : total, valides, anomalies post-coup d’envoi ou horodatages manquants, avec les 100 premiers détails ; aucune donnée historique n’est modifiée.
- Historique des statistiques limité aux matchs antérieurs au coup d'envoi du match analysé ; pas de classement actuel utilisé pour une analyse rétrospective.
- Les matchs passés ou en cours sont présentés comme des analyses rétrospectives, sans value pré-match.
- Les nouvelles prédictions et les nouveaux paris pré-match contiennent la version du modèle, ses paramètres, les sources et la qualité des données.
- Les cotes SofaScore ont une date de relevé ; le comparateur The Odds API expose sa date d'observation.
- Les valeurs sont masquées lorsque la couverture xG ou les échantillons sont insuffisants.
- Les textes contredisant le modèle ou les délais de collecte sont corrigés.
- Les compétitions sont centralisées dans `competitions.json` et la matrice initiale des sources/licences est documentée dans `DATA_SOURCES.md`.
- Stockage distingué : cache navigateur 15 Mo et miroirs utilisateurs 5 Mo chacun restent bornés ; les relevés serveur sont limités à 40 Mo, tandis que le seuil d’alerte du dossier serveur est de 70 Mo par défaut et configurable. Les fichiers serveur ne sont pas effacés en cas de dépassement ; le propriétaire peut accepter un historique serveur supérieur à 100 Mo pour son usage personnel.
- Moteur Over/Under étendu à toutes les lignes disponibles pour les probabilités, le backtest, le règlement, l’export CSV et le laboratoire automatique, avec compatibilité des anciens paris 2,5 buts.
- Lignes Over/Under visibles et enregistrables : 1,5 et 2,5 buts ; les autres lignes restent calculées pour le modèle et le backtest mais sont masquées. Les anciens paris ne sont pas supprimés.
- Backtest chronologique initial (`/api/backtest`) : sélection de la configuration sur le passé, évaluation sur le futur, exclusion des données post-coup d'envoi et rapport de couverture locale.
- Couverture locale enrichie avec les relevés de cotes et leurs sources par compétition, avec rattachement des anciens relevés par identifiant de match.
- Backtest v2 : calibration en cinq tranches, intervalles approximatifs à 95 % (Wilson pour le taux observé), comparaison modèle/marché appariée, ablations hors échantillon et résultats par compétition.
- Validation des ajustements existants dans un bloc replié par défaut : saison, pondération, Dixon-Coles et absents sont comparés sur les mêmes matchs du test chronologique, avec nombre de matchs appariés, écarts Brier/Log Loss et statut `ameliore`, `non_retenu` ou `indetermine` ; aucune donnée historique n’est réécrite.
- Adaptation locale prudente : après au moins 500 prédictions settles dont 150 sur le test, le backtest peut recommander une configuration si elle améliore Brier sans dégrader Log Loss. L’évolution automatique n’active qu’une configuration validée chronologiquement, conserve un historique discret et revient en arrière si les performances se dégradent ; `full` reste la configuration de sécurité par défaut.
- Alerte de changement dans la section Modèle : configuration active et recommandation repliables, titre coloré tant que l’alerte n’est pas consultée, puis retour à la couleur normale.
- Traçabilité bookmaker : les prédictions conservent les cotes, lignes et dates de mise à jour par bookmaker ; le backtest compare le modèle à chaque bookmaker sur des paires communes et affiche leur couverture.
- Alertes de compositions : les nouvelles prédictions conservent un snapshot des absents, de leur statut de confirmation et des formations ; la section Modèle affiche une alerte repliée par défaut et le backtest mesure la couverture des compositions. Cette alerte ne bloque pas un pari manuel et ne déclenche aucune exclusion automatique.
- Alerte d’absence clignotante : au moins deux absents confirmés, chacun avec plus de 75 % des 450 minutes possibles sur les cinq derniers matchs terminés de leur équipe, les non-apparitions comptant pour zéro minute ; sans ce seuil, le badge reste statique. Le clic ouvre **Historique → tableau de bord**, avec les noms, motifs et minutes.
- Configuration `avecAbsents` : collecte paresseuse des minutes avec cache de 24 h, historique équipe avec/sans joueur et validation WOWY chronologique. Elle est comparée aux autres versions et peut être activée ou retirée automatiquement uniquement après validation du backtest ; elle ne soustrait jamais mécaniquement les xG/90 du joueur.
- Le backtest exige aussi des matchs de test avec probabilités complètes pour la configuration candidate ; un petit sous-échantillon d’absences ne peut pas valider son activation.
- Auto-apprentissage local : les versions avec et sans absents sont calculées en arrière-plan et comparées sur les prédictions settles ; seule une amélioration chronologique confirmée est activée automatiquement, avec retour arrière et historique de 50 changements au maximum.
- Export d’analyse externe : le rapport JSON `/api/backtest` et les prédictions CSV sont téléchargeables depuis un bloc replié ; aucune transmission automatique à une IA ou à un service tiers.
- Sections de Historique réordonnables avec les flèches ↑/↓, ordre normalisé et mémorisé localement sur l’appareil ; les blocs restent repliés par défaut.
- Section **Exports et traçabilité** réordonnable et repliable : export CSV des paris enrichi et export CSV des prédictions avec probabilités, sources, bookmakers, lignes, horodatages et snapshots disponibles.
- Audit local par compétition dans un bloc replié : absents, 1X2, BTTS, Over/Under, historique exploitable selon les règles temporelles et dernière collecte ; les licences restent à valider manuellement.
- Collecte et import manuel dans l’onglet **Modèle → Collecte et import de données** : guide [`IMPORT.md`](IMPORT.md), template [`import_predictions_template.json`](import_predictions_template.json), import JSON ou CSV avec fusion par `eventId`, ignor des doublons, refus des dates post-coup d’envoi et sauvegarde `predictions.json.bak`. Aucun import historique n’est lancé automatiquement.
- Configuration expérimentale `fenetre20` : 20 matchs avec une hypothèse de 65 % de poids pour les 5 derniers, probabilités `null` si moins de 20 matchs par équipe, comparaison dans le backtest et activation automatique uniquement après validation chronologique avec retour arrière possible.
- Fiabilité par marché dans **Modèle** : précision du verdict, Brier, Log Loss et calibration sur les matchs appariés du test chronologique, avec comparaison `full`/`fenetre20` et avertissement pour les petits échantillons.
- Exclusions automatiques de sécurité : une prédiction sans qualité xG, avec couverture inférieure à 50 % ou avec moins de 5 matchs pour une équipe ne génère aucune opportunité automatique. Les prédictions restent conservées pour le backtest et ne sont pas réécrites.

## Règle d’interface durable

- Pour toute la suite de l’application, les sections et blocs d’analyse doivent être **repliables et repliés par défaut**, sans attribut `open`, pour ne pas encombrer l’écran.
- Toute nouvelle section, tout nouveau tableau ou tout nouveau bloc d’analyse suit cette règle ; les blocs existants sont convertis progressivement sans changer leurs données.
- Les alertes explicitement demandées peuvent rester signalées, mais leurs détails restent repliés jusqu’à consultation.
- Onglets « Mes paris » : Bankroll et ses réglages restent dans l’onglet Bankroll ; Historique contient provisoirement le tableau de bord global local et les paris réglés. Les sections de Historique sont réordonnables par l’utilisateur, avec mémorisation locale de l’ordre choisi.

## Matrice des critères du MVP

| Critère du cahier des charges | État actuel | Travail restant |
|---|---|---|
| Compétitions couvertes explicitement listées | Implémenté : `competitions.json` partagé client/serveur, avec activation/désactivation | Documenter et mesurer la couverture réelle par compétition |
| Source et horodatage de chaque donnée | Partiel : métadonnées brutes et bookmakers ajoutés aux nouvelles prédictions et relevés | Étendre la conservation des données brutes aux imports historiques |
| Matchs incomplets signalés | Partiel : couverture xG, alertes de compositions repliées, snapshots dans les nouvelles prédictions et garde-fou de qualité | Enrichir la qualité par source et par indicateur |
| xG/xGA sur 5, 10 et 20 matchs | Implémenté, avec filtrage temporel corrigé | Valider la couverture sur les compétitions réellement disponibles |
| Probabilités 1X2, Over/Under et BTTS | Implémenté : 1X2/BTTS et Over/Under 1,5 et 2,5 visibles ; autres lignes calculées mais masquées | Valider la couverture des lignes par source et par compétition |
| Modèle de base reproductible | Partiel : version et paramètres enregistrés pour les nouvelles prédictions | Versionner aussi les données et les paramètres historiques |
| Prédictions enregistrées avant le match | Corrigé pour les nouvelles entrées et audité pour l’historique dans le rapport de backtest | Résoudre les anomalies listées avant de réutiliser les anciennes prédictions |
| Aucune fuite de données post-match | Corrigé pour les nouvelles analyses | Ne pas utiliser de données historiques non horodatées dans un backtest |
| Cotes horodatées et marge traitée | Partiel : normalisation, horodatage, bookmakers et exports CSV conservés pour les nouvelles prédictions | Étendre les lignes et bookmakers aux anciennes données |
| Backtest chronologique | Partiel : hold-out v2 avec calibration, ablations appariées, validation des ajustements, évolution automatique validée et retour arrière | Ajouter les imports historiques multi-saisons, le réentraînement validé et les ablations des variables non encore couvertes |
| Affichage « aucune opportunité » | Implémenté, avec statut « données insuffisantes » | Conserver ce comportement dans toutes les vues |
| Couverture et licences documentées | Partiel : matrice initiale, usage personnel non commercial déclaré, couverture locale et audit des champs observables | Mesurer la couverture externe et relire les licences avant toute diffusion ou monétisation |

## Prochaines phases de la roadmap

### Phase 0 — Audit des données

La matrice initiale est créée dans `DATA_SOURCES.md`, et les compétitions sont centralisées dans `competitions.json`. L'usage est déclaré personnel et non commercial ; le rapport local mesure les prédictions et relevés disponibles, mais pas la couverture externe exhaustive. Il inclut aussi un audit temporal des prédictions, sans modifier l’historique. Le bloc d’audit des champs mesure désormais les absents, 1X2, BTTS, Over/Under, l’historique exploitable et la dernière collecte par compétition. Reste à mesurer la couverture externe et à relire les licences. Ne pas intégrer StatsBomb, Football-Data ou Understat sans vérifier les droits et la couverture.

### Phase 1 — Prototype statistique gratuit

La base Poisson et les fiches de match existent. Le guide [`IMPORT.md`](IMPORT.md), le template JSON et l’import manuel des prédictions en JSON ou CSV sont disponibles dans **Modèle → Collecte et import de données**. Le travail restant est la validation reproductible des imports bruts multi-saisons et la conservation des instantanés de données, sans collecte automatique.

### Phase 2 — Ajustements

Les ajustements existants sont conservés. Le rapport `/api/backtest` compare désormais chaque ajustement (saison, pondération, Dixon-Coles, absents, fenêtre 20 pondérée) sur les mêmes matchs du test chronologique. Un statut `ameliore` exige au moins 150 matchs appariés, un gain Brier d’au moins 0,01 et un Log Loss non dégradé ; sinon le statut est `non_retenu`, ou `indetermine` si l’échantillon est trop petit. Ces mesures sont visibles dans **Validation des ajustements**, replié par défaut, et incluses dans l’export JSON. Le rapport est téléchargeable depuis **Exporter pour analyse externe**, avec les prédictions CSV associés : l’utilisateur peut les donner à une IA de son choix pour analyse. Aucune donnée n’est transmise automatiquement et cette analyse externe ne modifie pas le modèle sans validation chronologique locale.

### Phase 3 — Cotes et value

La détection de value et les paris Over/Under 1,5 et 2,5 sont implémentés ; les autres lignes restent dans les calculs et le backtest mais sont masquées. Les nouvelles prédictions conservent les lignes, bookmakers et horodatages ; le backtest expose les métriques par bookmaker dans un bloc replié par défaut. Les exports CSV des paris et des prédictions conservent cette traçabilité et les snapshots disponibles. Restent à faire : étendre cette traçabilité aux données historiques.

### Phase 4 — Backtesting sérieux

Le endpoint `/api/backtest` fournit un hold-out chronologique v2 sur les prédictions locales valides : calibration en cinq tranches, intervalles approximatifs à 95 % (Wilson pour le taux observé), comparaison modèle/marché sur les mêmes paires, ablations hors échantillon, validation des cinq ajustements, fiabilité par marché et résultats par compétition. Avec au moins 500 prédictions settles dont 150 sur le test, il peut recommander une configuration si elle améliore Brier sans dégrader Log Loss ; pour une configuration candidate, les 150 matchs de test doivent aussi avoir des probabilités complètes. L’évolution automatique n’active qu’une configuration validée chronologiquement, avec un historique discret et un retour arrière si les performances se dégradent ; les configurations avec et sans absents sont comparées sur les mêmes règles de couverture. Il ne réentraîne pas automatiquement le modèle sur des données historiques externes ; les imports multi-saisons et les ablations des variables non couvertes restent à compléter avant toute conclusion de performance.

### Phase 5 — Automatisation globale

Les relevés backend périodiques et les alertes de compositions existent. Les nouvelles prédictions conservent le snapshot des compositions et le backtest expose leur couverture. Le tableau de bord global local reste dans l’onglet Historique, avec les sections réordonnables et leur ordre mémorisé localement. L’alerte d’absence ouvre ce tableau de bord sur le match concerné. Les exclusions automatiques des données insuffisantes sont actives pour les opportunités : qualité xG absente, couverture inférieure à 50 % ou historique de moins de 5 matchs pour une équipe bloque la génération automatique, sans supprimer la prédiction du backtest. Restent à développer l’analyse programmée et les exclusions automatiques dans les autres vues, sans modifier l’onglet Historique validé.

### Phase 6 — Fournisseur payant

Non engagé. Aucune décision d'abonnement sans amélioration mesurée, couverture suffisante et droits d'utilisation acceptables.
