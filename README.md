# DD1 Foot Analyse

Application mobile d'aide à la décision pour paris sportifs football.
Basée sur l'analyse des **5, 10 et 20 derniers matchs** (xG, grosses occasions, absents)
et la comparaison avec les cotes des bookmakers. Le [`cahier des charges`](CAHIER_DES_CHARGES.md)
et la [`roadmap d'avancement`](ROADMAP.md) font foi pour les limites du MVP.

## Installation rapide (Termux)

Copiez cette commande unique dans Termux :

```bash
curl -sL https://raw.githubusercontent.com/dd1-web/DD1-Foot-Analyse/main/install.sh | bash
```

Le script installe Python, télécharge l'app, configure le lanceur et ouvre l'application.

### Lancement manuel

```bash
cd ~/DD1-Foot-Analyse
sh lancer.sh
```

Puis ouvrez **http://127.0.0.1:8080/** dans votre navigateur.

### Raccourci Termux:Widget

Après installation, un raccourci **« DD1 Foot Analyse »** apparaît dans Termux:Widget.
Un simple toucher lance l'app et ouvre le navigateur.

## Installation comme application (PWA)

1. Ouvrez http://127.0.0.1:8080/ dans Chrome
2. Menu ⋮ → **« Installer l'application »** ou **« Ajouter à l'écran d'accueil »**
3. L'app apparaît avec son icône, comme une vraie application

## Fonctionnalités

- **Matchs sur 5 jours** : 12 compétitions européennes suivies
- **Cotes du marché actualisées toutes les 10 min** : 1X2, BTTS, Over/Under 1,5 et 2,5 buts visibles, double chance ; les autres lignes restent calculées pour le modèle mais masquées
- **Comparateur multi-books** : Winamax, Unibet, Betclic, PMU, Pinnacle
- **Modèle xG** : Poisson/Dixon-Coles avec verdict « valeur / pas de valeur / données insuffisantes »
- **Gestion de bankroll** : paper trading, PnL, ROI et calibration indicative
- **Backtest chronologique local et auto-apprentissage validé** : sélection sur le passé, évaluation sur le futur, calibration, intervalles d’incertitude, ablations appariées, validation des ajustements (saison, pondération, Dixon-Coles, absents et fenêtre 20 pondérée), couverture et audit des champs/historique par compétition, audit temporal des prédictions, évolution automatique après gain confirmé avec retour arrière et export JSON pour analyse externe manuelle
- **Collecte et import dans l’onglet Modèle** : guide complet, template JSON téléchargeable et import manuel des prédictions en JSON ou CSV avec fusion, contrôle des dates et sauvegarde de l’historique ; aucune collecte ou transmission automatique
- **Configuration expérimentale `fenetre20`** : 20 matchs avec 65 % de poids pour les 5 derniers, probabilités non disponibles si moins de 20 matchs par équipe et activation automatique uniquement après validation chronologique
- **Fiabilité par marché dans Modèle** : précision du verdict, Brier, Log Loss et calibration sur les matchs appariés du test chronologique, avec comparaison `full`/`fenetre20`
- **Exclusions automatiques de sécurité** : les prédictions sans qualité xG ou avec couverture/historique insuffisant ne génèrent aucune opportunité automatique ; leur historique reste conservé pour le backtest
- **Historique enrichi** : tableau de bord global local replié avec prédictions, opportunités potentielles, absents et fraîcheur des données ; sections réordonnables avec les flèches ↑/↓ et ordre mémorisé sur l’appareil ; section **Exports et traçabilité** repliable ; Bankroll reste dans son propre onglet
- **Alerte modèle repliable** : configuration active et raison du changement signalées dans la fiche, avec retour à la couleur normale après consultation
- **Traçabilité bookmaker** : cotes, lignes et dates conservées, avec métriques par bookmaker dans un bloc replié par défaut
- **Météo au stade** : contexte indicatif
- **Absents et compositions** : alerte clignotante si au moins deux absents confirmés ont chacun joué plus de 75 % des 450 minutes possibles sur les cinq derniers matchs terminés de leur équipe ; le badge ouvre le détail dans **Historique → tableau de bord**
- **Configuration `avecAbsents`** : collecte paresseuse et cache de 24 h pour les minutes, analyse WOWY avec/sans joueur et comparaison automatique avec les autres versions après validation chronologique ; elle peut être activée ou retirée automatiquement seulement si le gain est confirmé, avec un historique discret

## Configuration

La clé API The Odds API (pour le comparateur multi-books) se configure dans
l'app : **Mes paris → Comparateur de cotes**.

Les compétitions suivies sont configurées dans [`competitions.json`](competitions.json) :
modifier `enabled` à `false` pour en retirer une, puis redémarrer le serveur. Le fichier est
partagé par le client et le backend ; la matrice des sources et licences est dans
[`DATA_SOURCES.md`](DATA_SOURCES.md).

## Données

- Vos paris sont sauvegardés dans `historique_bets.json` (dossier de l'app)
- Exports CSV des paris et des prédictions depuis **Historique → Exports et traçabilité**, avec modèle, sources, bookmakers, lignes, horodatages et snapshots disponibles
- Guide et template d’import des prédictions en JSON ou CSV dans **Modèle → Collecte et import de données** : [`IMPORT.md`](IMPORT.md) et [`import_predictions_template.json`](import_predictions_template.json)
- Les données de cotes sont relevées toutes les 10 minutes (`odds_snapshots.jsonl`)
- Les actualisations périodiques de SofaScore, Kambi, Polymarket et The Odds API sont calées sur 10 minutes, avec un backoff progressif en cas d'erreur 401, 403 ou 429
- Les minutes des absents sont collectées paresseusement, seulement pour les cartes avec au moins deux absents confirmés, avec un cache de 24 heures ; aucun import massif d’historique n’est déclenché
- Le cache navigateur et les miroirs restent bornés ; le serveur local peut conserver un historique plus volumineux pour ton usage personnel, avec alerte de budget. La vue « Mes paris » affiche le total et signale les dépassements sans effacer les données
- L’auto-apprentissage utilise uniquement les prédictions settles locales et les configurations déjà calculées ; aucun réentraînement sur des données externes et aucune activation sans validation chronologique

## Sources de données

- **SofaScore** : matchs, statistiques xG, cotes (API publique)
- **The Odds API** : comparateur multi-bookmakers (clé requise)
- **Unibet/Kambi** : cotes Unibet Belgique (backend)
- **Polymarket** : probabilités de marché (backend)
- **Open-Meteo** : météo (sans clé)

L'accès public d'une source ne vaut pas autorisation de redistribution. Les sources envisagées,
leurs limites et les droits à vérifier sont listés dans le [`cahier des charges`](CAHIER_DES_CHARGES.md).
Le suivi des prédictions réglées est indicatif et ne remplace pas le backtest chronologique de la phase 4.

## Avertissement

Outil d'aide à la décision basé sur des statistiques. Aucun résultat ne peut être garanti.
Vérifiez toujours les cotes chez votre bookmaker. Jouez de façon responsable.

## Licence

Usage personnel.
