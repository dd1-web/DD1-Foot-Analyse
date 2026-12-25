# Book Grok

Desk personnel de décision paris sportifs (paper trading).
Hérite de **DD1 Foot Analyse** + multi-books via **The Odds API** + modèle xG 5 vs 10.

## Lancer (Termux)

```bash
cd "/storage/emulated/0/Download/Book Grok"   # ou le chemin où tu as copié le dossier
sh lancer.sh
```

Ouvrir **http://127.0.0.1:8080** (pas localhost).

### Raccourci Termux:Widget « Book Grok »

1. Copie `Book_Grok.sh` dans `~/.shortcuts/` :
   ```bash
   mkdir -p ~/.shortcuts
   cp Book_Grok.sh ~/.shortcuts/
   chmod +x ~/.shortcuts/Book_Grok.sh
   ```
2. Dans Termux:Widget, le raccourci **Book_Grok** apparaît à côté de tes autres scripts.

## The Odds API

- Clé côté **serveur uniquement** (`odds_api_config.json`) — jamais dans le navigateur.
- Books : Winamax, Unibet, Betclic, PMU, Pinnacle.
- Cache ~7 min pour préserver le quota (500 crédits / mois).
- Endpoint local : `/api/odds-books`, `/api/odds-quota`.


# DD1 Foot Analyse

App d'aide à la décision pour paris sportifs, centrée sur la **performance des 5 derniers matchs**
(xG créés/encaissés, grosses occasions, tirs, touches dans la surface…) plutôt que sur les résultats.

## Lancer l'app

Dans Termux :

```bash
cd "/storage/emulated/0/Download/DD1 Foot Analyse"
sh lancer.sh
```

(L'application se trouve dans le dossier `Download/DD1 Foot Analyse` de l'appareil.
Le raccourci Termux:Widget `DD1Foot Analyse` démarre tout automatiquement.)

Puis ouvrir **http://127.0.0.1:8080** dans le navigateur.
(127.0.0.1 plutôt que localhost : sur Android, « localhost » passe d'abord par IPv6 où le serveur n'écoute pas.)
(Sur le même téléphone, le navigateur suffit ; pas besoin de Wi-Fi.)

## Ce que contient l'app

- **Matchs sur 5 jours** (3 onglets visibles à la fois, les 2 jours suivants accessibles en faisant glisser la rangée d'onglets) : Premier League, LaLiga, Bundesliga,
  Serie A, Ligue 1, Eredivisie, Championship, Liga Portugal, Süper Lig (Turquie)
  + Ligue des Champions, Ligue Europa, Ligue Conférence.
  Filtres par championnat, recherche d'équipe, favoris (étoile), matchs en direct,
  badge « absents certains » sur les cartes (détail au survol/appui long).
- **Cotes temps réel** sur chaque match (1X2, +/− 2,5 buts, les deux équipes marquent, double chance),
  avec flèches de mouvement (▼/▲) et rafraîchissement automatique toutes les 30 s dans le détail.
- **Détail d'un match** (toucher une carte) :
  - compte à rebours du coup d'envoi, stade, arbitre, positions au classement ;
  - **xG des 5 derniers matchs des deux équipes** : tableau match par match (xG+, xG−, xGOT,
    grosses occasions créées/ratées, tirs, cadrés, touches dans la surface, possession),
    courbes d'évolution, moyennes comparées, % de BTTS / +2,5 buts sur les 5 derniers ;
  - **météo prévue au coup d'envoi** au stade (température, conditions, vent, pluie — Open-Meteo)
    avec signalement des conditions pouvant influer sur le jeu ;
  - **modèle de Poisson** basé sur ces xG : probabilités 1X2 / +2,5 / BTTS comparées aux cotes,
    **verdict « favorable / pas de valeur »** et mise prudente indicative (Kelly ¼, % de bankroll) ;
    le badge « Valeur » peut aussi apparaître sur la carte du match ;
  - **enregistrement de paris** : cliquez une cote du détail (ou « + Paris » dans le modèle,
    ou le bouton du verdict) pour sauvegarder le pari avec sa mise (défaut : Kelly prudent) ;
  - **compositions** probables ou officielles et **absents certains** (blessés, suspendus)
    avec motif et date de retour prévue ;
  - confrontations directes.
- **Mes paris / bankroll** (logo en haut à gauche ou bouton « Mes paris ») : bankroll qui se met
  à jour automatiquement (règlement au résultat final officiel), PnL/ROI, courbe de PnL,
  paris en cours et historique — et **fiabilité du modèle** mesurée sur vos paris réglés
  (réussite réelle vs probabilités annoncées, par marché et par tranche d'écart), pour vérifier
  sur la durée si le modèle a raison. Données conservées dans **`historique_bets.json`**
  (dossier de l'app), exportables en CSV pour tableur depuis la vue Mes paris ;
  en secours dans le stockage du navigateur.
  Corrigé : recliquer le logo (ou « Mes paris ») dans la vue bankroll ramène aux matchs, et
  toucher un jour/filtre/recherche depuis la bankroll ou un détail ramène aussi aux matchs du jour choisi.
  Un **bandeau fixe en bas** (Matchs · Paris avec compteur · Bankroll avec montant · Historique · Modèle)
  navigue entre les vues en défilant à la section correspondante ;

## Source des données

SofaScore (API publique, sans clé), relayée par le petit serveur local `server.py`
(les appels directs du navigateur sont parfois bloqués par un défi anti-robot 403 ;
le relais côté téléphone contourne ce blocage).
Le serveur relève aussi les cotes toutes les 5 minutes pour les matchs des 48 prochaines heures
(`odds_snapshots.jsonl`) : cela sert au **CLV indicatif** de vos paris (dernière cote avant le
coup d'envoi, même bookmaker — pas la référence « sharp ») et aux badges de chute de cote
sur les cartes (« depuis l'ouverture » / « en ~30 min »).
Le serveur relève aussi les cotes **Unibet** (API publique Kambi `ubbe` — c'est la licence
belge, le code .fr n'est pas public) pour les mêmes matchs, mais elles restent **en backend
uniquement** : rien n'est affiché, sauf si l'écart atteint **+5 % ou plus** sur une sélection,
auquel cas une **alerte rouge clignotante** apparaît sur la carte du match et dans son détail
(décote systématique Unibet de **0,08** déduite avant comparaison, pour éviter les faux positifs).
Le serveur relève aussi les probabilités **Polymarket** (marché « sharp », sans clé) : elles
s'affichent en référence dans le détail des cotes, et un badge « Marché +x % » signale quand la
cote affichée dépasse d'au moins 7 % la cote juste estimée par le marché.
Le serveur lancé par le raccourci est **lié à sa session Termux** : il tourne pendant que la
session reste ouverte, et **fermer Termux l'arrête automatiquement** (les relevés s'arrêtent
aussi) ; retoucher l'icône le relance. Lancé manuellement via `lancer.sh`, il tourne au premier
plan dans le terminal, donc fermer ce terminal l'arrête également. Tests effectués : Coteur et
SportyTrader n'exposent pas de cotes live exploitables en HTML (contenu affilié / widgets JS),
OddScanner est injoignable depuis l'appareil. Si l'écran reste sur « Source de données
injoignable », attendez quelques minutes (limite temporaire de l'API) puis touchez « Actualiser ».
Journal du serveur : `~/parisfoot-server.log`, journal du raccourci : `~/parisfoot.log`.
Les cotes proviennent d'un flux unique indicatif : vérifiez toujours les cotes chez votre
bookmaker avant de parier.

## Nouveautés modèle (v2)

- **Comparaison 5 vs 10 matchs** : le détail d'un match charge les deux fenêtres en parallèle et affiche les probabilités côte à côte.
- **Pondération récente** : les matchs les plus récents pèsent davantage (décroissance ~0,85).
- **Avantage domicile** : +8 % sur les buts attendus de l'équipe à domicile.
- **Alerte de divergence** : si 5 et 10 matchs divergent de ≥ 8 points de probabilité, un bandeau orange s'affiche.
- **Couverture xG** : indicateur de fiabilité selon le % de matchs avec stats xG disponibles.

Toutes les autres fonctionnalités de DD1 (cotes live, absents, compositions, météo, bankroll papier, historique, PWA…) sont conservées.

