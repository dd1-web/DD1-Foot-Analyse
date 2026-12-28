# DD1 Foot Analyse — dossier de reconstruction

Ce document est une **spécification historique** de reconstruction. Certains passages ne
décrivent plus l'interface actuelle. Pour l'état réel et les priorités, suivre
[`ROADMAP.md`](ROADMAP.md) ; le [`cahier des charges`](CAHIER_DES_CHARGES.md) fait foi pour le MVP.

---

## 1. Prompt prêt à copier (à donner à une IA pour reconstruire l'app)

> Construis « DD1 Foot Analyse », une application mobile d'aide à la décision pour paris
> sportifs football, tournant entièrement sur le téléphone (Termux, Android), sans aucun
> service payant ni clé API.
>
> **Principe** : aider à décider un pari sur les statistiques de performance des 5 derniers
> matchs (xG créés/encaissés, grosses occasions, tirs…), indépendamment des résultats, et
> comparer ces probabilités aux cotes annoncées.
>
> **Stack** : page web unique vanilla (HTML/CSS/JS, aucun framework, aucun build) servie par
> un petit serveur Python local (`server.py`, stdlib uniquement, port 8080 sur 127.0.0.1)
> qui fait aussi office de relais pour l'API SofaScore (les appels directs depuis le
> navigateur sont bloqués par un défi anti-robot 403), relève les cotes toutes les 10 minutes
> en arrière-plan (flux principal + Unibet via Kambi + Polymarket), et sauvegarde les paris
> dans `historique_bets.json`, exportable en CSV pour Google Sheets.
>
> **Écrans** : liste des matchs sur 3 jours (12 compétitions : 9 championnats dont Liga
> Portugal et Süper Lig, + 3 coupes d'Europe), filtres par championnat, recherche,
> favoris, cotes 1X2 par carte ; détail d'un match (météo au coup d'envoi, cotes temps
> réel rafraîchies toutes les 10 min, modèle de Poisson basé sur les xG des 5 derniers
> matchs avec verdict « favorable/pas de valeur » et mise Kelly prudente, tableaux xG
> détaillés, compositions et absents certains avec motifs, confrontations directes) ;
> vue « Mes paris » (enregistrer un pari en cliquant une cote, bankroll réglée
> automatiquement au résultat final, PnL/courbe/ROI, fiabilité du modèle mesurée sur les
> paris réglés, CLV indicatif) ; barre de navigation basse fixe (Matchs, Paris, Bankroll,
> Historique, Modèle). Thème sombre, accent **orange**, police lisible mobile-first.
>
> **Données** : SofaScore (API publique, endpoints en section 5), Kambi Unibet (API
> publique `ubbe`), Polymarket Gamma (sans clé, probabilités de marché), Open-Meteo
> (météo par stade).
>
> Lancer via un script widget Termux lié à la session (fermer Termux arrête le serveur),
> URL `http://127.0.0.1:8080` (jamais `localhost` : IPv6 Android), PWA installable
> (manifeste + service worker réseau-d'abord + icônes ballon orange).
>
> Détails complets, formules, endpoints et pièges connus : voir le reste de ce document.

---

## 2. Concept et philosophie

- L'app sert à **décider**, pas à prédire des scores : elle compare (a) les probabilités
  issues des xG récents des deux équipes à (b) la cote annoncée. Un écart ≥ 5 points entre
  modèle et prix du marché est présenté comme une valeur potentielle — jamais comme une
  garantie, avec avertissement visible.
- Les résultats importent peu : une équipe peut perdre en créant beaucoup de xG (bonne
  performance sous-jacente) ou gagner en en concédant beaucoup (chance). L'analyse xG des
  5 derniers matchs est le cœur du produit.
- Toutes les cotes de référence multiples (flux SofaScore, Unibet/Kambi, Polymarket) sont
  utilisées en **relevés backend** : l'utilisateur ne voit Unibet que via une alerte rouge
  clignotante si l'écart ajusté ≥ +5 % (voir §7).
- Aucun compte, aucun cloud par défaut : tout vit sur le téléphone (fichiers dans le
  dossier de l'app). Le partage se fait par zip du dossier (sans les données).

## 3. Inventaire des fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Structure : en-tête (logo cliquable, recherche, favoris, Mes paris, Installer, Actualiser, onglets jours, chips ligues), vues `#homeView` / `#detailView` / `#betsView`, fenêtre d'enregistrement `betModal`, toast, barre de navigation basse `#bottomBar`, footer d'avertissement. |
| `style.css` | Thème sombre orange, mobile-first, ~600 lignes. Variables : fond `#0b0f14`, cartes `#151d29/#10161f`, accent orange `#ea580c → #fb923c → #f97316`, texte `#e8eff7`, atténué `#8fa3ba`. |
| `app.js` | Toute la logique cliente (~1600 lignes) : données, rendu liste/détail/bankroll, modèle, paris, PWA. |
| `server.py` | Serveur local stdlib : sert les fichiers, relaie `/api/*` vers SofaScore, thread de relevés de cotes, endpoints paris/closing/moves/export CSV. |
| `lancer.sh` | Démarrage manuel au premier plan : `PORT=8080 python3 server.py` (le wd doit être le dossier de l'app ; le script fait `cd` sur son propre dossier). |
| `manifest.webmanifest`, `sw.js`, `icons/icon-*.png` | PWA installable (voir §11). |
| `README.md` | Mode d'emploi court utilisateur. |
| `RECONSTRUIRE.md` | Ce document. |
| `historique_bets.json` | **Les paris de l'utilisateur** : `{settings:{startBankroll,defaultStake}, bets:[…]}` (voir §9). C'est LE fichier à sauvegarder/exporter. |
| `odds_snapshots.jsonl` | Relevés de cotes du backend (une ligne JSON par changement), sert au CLV et aux mouvements. |
| (hors dossier) `~/.shortcuts/DD1Foot Analyse` | Script widget Termux (voir §12). |

## 4. Architecture

```
Navigateur (page app.js)
    │  fetch /api/v1/...        │  fetch /api/bets | /api/moves | /api/closing | /api/bets/export.csv
    ▼                           ▼
server.py (ThreadingHTTPServer, 127.0.0.1:8080)
    ├─ fichiers statiques du dossier (index.html, app.js, style.css, icons/, sw.js…), Cache-Control: no-store
    ├─ relais /api/* ─────────────────────────────► https://www.sofascore.com/api/v1/*
    ├─ thread de relevés (toutes les 600 s) ──────► SofaScore (fixtures+cotes) + Kambi Unibet + Polymarket Gamma
    │        └─ écrit odds_snapshots.jsonl (à chaque changement de cote)
    ├─ GET/POST /api/bets ────────────────────────► historique_bets.json
    └─ GET /api/bets/export.csv ──────────────────► CSV tableur (voir §9)
Météo : navigateur ─► api.open-meteo.com (direct, CORS ouvert, timeout 15 s)
```

- Si la page est ouverte en `file://`, `app.js` bascule en accès direct à
  `https://www.sofascore.com/api/v1` et les paris restent en localStorage (les endpoints
  locaux sont injoignables) — mode dégradé acceptable.
- Concurrence réseau cliente : file limitée à 6 requêtes simultanées + déduplication des
  URLs identiques en cours (`fetchJSON` dans app.js), timeout 15 s par requête
  (AbortController), cache localStorage par type de donnée (données dynamiques 10 min,
  settings et saisons 24 h, stats de matchs terminés 30 j, classements 6 h).

## 5. Sources de données et endpoints exacts

### 5.1 SofaScore (base navigateur : `/api/v1` via le relais ; direct : `https://www.sofascore.com/api/v1`)

| Besoin | Endpoint |
|---|---|
| Saison courante d'une compétition | `GET /unique-tournament/{tid}/seasons` → `seasons[0].id` |
| Matchs à venir / récents | `GET /unique-tournament/{tid}/season/{sid}/events/next/0` (et `/1` si fenêtre > 3 j), `.../events/last/0` |
| 5 derniers matchs d'une équipe | `GET /team/{id}/events/last/0` (filtrer `status.type=="finished"`, **trier par `startTimestamp` décroissant**, prendre les 5 premiers — ⚠️ l'API renvoie les 30 derniers en ordre **croissant**, sans ce tri on prend les plus anciens !) |
| Statistiques d'un match (xG…) | `GET /event/{id}/statistics` → période `ALL`, items par `key` (premier occurrence gagne) |
| Détail match (stade, arbitre, coordonnées) | `GET /event/{id}` |
| Compositions + absents | `GET /event/{id}/lineups` → `confirmed`, `home/away.players[]`, `formation`, **`missingPlayers[]`** (`player`, `description`, `expectedEndDate`) |
| Cotes (1X2, BTTS, Over/Under…) | `GET /event/{id}/odds/1/all` → `markets[]` (`marketGroup`, `marketPeriod`, `choiceGroup`=ligne, `choices[].fractionalValue`, `choices[].change`) |
| Confrontations | `GET /event/{id}/h2h` → `teamDuel{homeWins,draws,awayWins}`, `events[]` si présents |
| Classement | `GET /unique-tournament/{tid}/season/{sid}/standings/total` → `standings[0].rows[]` |
| Logo équipe | `GET /team/{id}/image/small` |

Clés de statistiques utilisées (`statisticsItems[].key`) : `expectedGoals`,
`expectedGoalsOnTarget`, `bigChanceCreated`, `bigChanceMissed`, `totalShotsOnGoal` (tirs
totaux), `shotsOnGoal` (cadrés), `touchesInOppBox`, `ballPossession`, `hitWoodwork`,
`errorsLeadToShot`, `cornerKicks`, `fouls`… Valeurs via `homeValue`/`awayValue` numériques.

**Compétitions suivies** (id SofaScore → nom → badge) :
17 Premier League (PL), 8 LaLiga (LL), 35 Bundesliga (BL), 23 Serie A (SA), 34 Ligue 1 (L1),
37 Eredivisie (ERE), 18 Championship (CH), **238 Liga Portugal (POR)**, **52 Süper Lig (TUR)**,
7 Ligue des Champions (UCL), 679 Ligue Europa (UEL), 17015 Ligue Conférence (UECL).
Fenêtre : 3 jours glissants (aujourd'hui → J+2), onglets par jour local.

Cotes : `fractionalValue` au format `"7/5"` → décimale `1 + 7/5 = 2.40` (`"EVS"` → 2.00).
Sens du champ `change` : négatif = cote raccourcie (▼, probabilité en hausse), positif =
allongée (▲). Marchés affichés : 1X2 temps plein, Double chance, Plus/Moins 2,5
(`choiceGroup=="2.5"`), Les deux équipes marquent, (historique) Draw No Bet non affiché.

### 5.2 Kambi / Unibet (deuxième bookmaker, backend uniquement)

- Base : `https://eu.offering-api.kambicdn.com/offering/v2018/ubbe`
  (licence **Belgique** ; le code `.fr` n'est pas public — codes testés `ubfr`/`ubf` → 400
  « customer inconnu », `unibetfr` → 429 « No access »).
- Par compétition : `GET /listView/{chemin}.json?lang=fr_BE&market=BE&channel_id=1`
  avec `Referer: https://www.unibet.be/`. Chemins vérifiés (200) :
  `football/england/premier_league`, `football/spain/la_liga`, `football/germany/bundesliga`,
  `football/italy/serie_a`, `football/france/ligue_1`, `football/netherlands/eredivisie`,
  `football/england/the_championship` ⚠️ (pas `.../championship`, qui renvoie 404),
  `football/portugal/primeira_liga`, `football/turkey/super_lig`,
  `football/champions_league`, `football/europa_league`, `football/conference_league`.
- Parsing : `betOffers` où `betOfferType.englishName=="Match"` et
  `criterion.occurrenceType=="GOALS"` ; outcomes `OT_ONE/OT_CROSS/OT_TWO`, cote décimale =
  `odds/1000`.
- Matching avec un match SofaScore : même minute de coup d'envoi (UTC, `start[:16]` ==
  `%Y-%m-%dT%H:%M` du timestamp) **et** premier mot normalisé des équipes concordant
  (ordre libre, inversion 1↔2 si nécessaire). Normalisation : NFKD → ASCII, minuscules,
  suppression des suffixes de club (fc, afc, cf, sc, fk, sk, cd, ud, sv, ifk, bsc), split.

### 5.3 Polymarket (référence « marché sharp », backend)

- Bulk : `GET https://gamma-api.polymarket.com/events?active=true&closed=false&tag_slug=soccer&end_date_min={d0}T00:00:00Z&end_date_max={d1}T23:59:59Z&limit=100&offset={0..400}&order=volume&ascending=false`
  (fenêtre = min/max des dates de coup d'envoi des matchs ciblés, cache mémoire 10 min).
  ⚠️ **Piège** : les pages `limit>50` exigent l'en-tête `Accept-Encoding: gzip`
  (sinon HTTP 406 `gzip_required`) et la réponse doit être décompressée — `server.py`
  envoie l'en-tête et décompresse (`gzip.decompress`) dans son helper de fetch.
- Matching (repris d'App-Betting, éprouvé) : les deux noms d'équipes normalisés présents
  dans le `title`, même date (`endDate` date == date du coup d'envoi UTC), exclusion des
  sous-marchés si le titre contient un mot parmi {halftime, exact, corners, first, result,
  total, more, half, score, card, cards}. Probabilités : `outcomePrices[0]` de chaque
  marché (chaîne JSON dans le bulk, liste parfois) ventilées par `groupItemTitle`
  (draw / domicile / extérieur), normalisées pour sommer à 1 → cotes justes `1/p`.
  Stockées telles quelles (`{"home":p,"draw":p,"away":p}`) dans les relevés.

### 5.4 Météo (Open-Meteo, sans clé, direct depuis le navigateur)

- Coordonnées : `venue.venueCoordinates` du détail d'événement ; repli géocodage par ville
  (`https://geocoding-api.open-meteo.com/v1/search?name={ville}&count=1&language=fr`).
- Prévisions : `https://api.open-meteo.com/v1/forecast?latitude=…&longitude=…&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m,relative_humidity_2m&timezone=GMT&start_date={jour UTC}&end_date={jour UTC}`
  → ligne de l'heure UTC du coup d'envoi. Codes WMO traduits en français
  (0 Dégagé, 61 Pluie faible, 95 Orage…). Signalements d'impact factuels si vent ≥ 30/40 km/h,
  pluie ≥ 60/80 %, neige marquée, ≤ 0 °C ou ≥ 32 °C. Masqué pour les matchs terminés.

## 6. Backend `server.py` en détail

- `ThreadingHTTPServer` sur `127.0.0.1:8080`, sert le dossier de l'app, `Cache-Control:
  no-store` sur tout (les fichiers évoluent souvent ; évite aussi le bfcache).
- **Relais** `/api/*` → SofaScore : essaie 3 profils d'agent (Chrome/Android complet,
  Mozilla Android court, curl) jusqu'à une réponse non-401/403/429, `Accept-Encoding: gzip`
  + décompression systématique. Images (logos) relayées en binaire telles quelles.
  Les hôtes en 401/403/429 passent en backoff serveur progressif (10 min → 20 min → 40 min,
  maximum 1 h) et le proxy répond 429 pendant cette période.
- **Thread de relevés** (`snapshot_loop`, toutes les 600 s) : pour les matchs des 48
  prochaines heures des 12 ligues, relève les cotes du flux principal, **Unibet/Kambi**
  (une requête par compétition et par passage) et **Polymarket** (bulk caché 10 min) ;
  n'écrit une ligne dans `odds_snapshots.jsonl` que si les cotes ont changé.
  Format d'une ligne : `{"ts":epoch,"eventId":id,"kickoff":epoch,"odds":{home,draw,away,over,under,bttsYes,bttsNo},"unibet":{home,draw,away},"poly":{home,draw,away}}`
  (`unibet`/`poly` omis si non appariés). Purge au démarrage : garde 45 jours.
- Endpoints locaux :
  | Endpoint | Réponse |
  |---|---|
  | `GET /api/bets` | contenu de `historique_bets.json` (défaut si absent) |
  | `POST /api/bets` | persiste `{settings,bets}` (écriture atomique tmp+rename) |
  | `GET /api/bets/export.csv` | CSV tableur (voir §9), `Content-Disposition: attachment; filename="historique_bets.csv"`, BOM UTF-8 |
  | `GET /api/closing?eventId=…` | dernière ligne avant le coup d'envoi : `{closingOdds, closingUnibetOdds, closingPolyOdds, closingTs, kickoff}` |
  | `GET /api/moves` | par événement : `openOdds/latestOdds/openUnibet/latestUnibet/openPoly/latestPoly`, `moveOpenPct`/`move30Pct` par sélection (%), `snapshots` |
- Migration au démarrage : si `bets.json` (ancien nom) existe et `historique_bets.json`
  non, l'ancien est renommé automatiquement.

## 7. Modèle de probabilités et signaux (formules exactes)

- Pour chaque équipe : moyenne des 5 derniers matchs terminés → `xGFor`, `xGAgainst`
  (et xGOT, grosses occasions, tirs, cadrés, touches de surface, possession, % BTTS,
  % +2,5 buts, % clean sheets — affichés dans le détail).
- **λ (buts attendus)** : `λ_dom = (xG créé domicile + xG encaissé extérieur) / 2`,
  `λ_ext = (xG créé extérieur + xG encaissé domicile) / 2`, bornées à [0,15 ; 3,6].
- **Poisson** bivarié indépendant (grille 0–10 buts) → P(1), P(N), P(2), P(+2,5 buts),
  P(BTTS oui). Probabilités « marché » = implicites des cotes, marge retirée par
  normalisation (Σ 1/cote).
- **Verdict** (section modèle, sur le meilleur écart modèle−marché parmi
  1/N/2, +2,5, BTTS) : écart ≥ seuil+5 pts → « Paris favorable selon le modèle » ;
  écart ≥ seuil → « Légère valeur détectée » ; sinon → « Pas de valeur nette ».
  Le seuil (défaut 5 pts) et la fraction de Kelly (défaut 1/4, options 1/8–1/2) sont
  **réglables dans Mes paris** (`settings.minEdge` / `settings.kellyFrac`, persistés).
  Mise suggérée par **Kelly prudent** : `f = (p·(c−1) − (1−p)) / (c−1)`, affichée à la
  fraction réglée, plafonnée à 8 % de bankroll, puis divisée par 2 si la cote est strictement supérieure à 3. La fenêtre d'enregistrement affiche
  « Proba modèle de cette sélection X % (marché Y %) » + lecture explicite
  (Pour le modèle / Contre le modèle / Modèle ≈ marché selon le signe de l'écart) —
  la proba affichée est toujours celle **de la sélection cliquée** (un outsider à 28 %
  est normal, « contre le modèle » = écart négatif, pas proba faible).
- **Alertes Unibet (backend uniquement)** : soit `d = (cote_Unibet − 0,08) / cote_affichée − 1`
  (la **décote systématique de 0,08** est déduite pour éviter les faux positifs — les cotes
  Unibet sont structurellement ~0,08 plus hautes). Alerte rouge clignotante affichée
  **seulement si d ≥ 5 %** sur une sélection (1/N/2), sur la carte et dans le détail ;
  sinon rien n'est visible (les cotes Unibet ne sont jamais affichées en clair).
- **Badge « Marché +x % »** : si la cote affichée dépasse d'au moins **7 %** la cote juste
  estimée par Polymarket (`cote / (1/p_poly) − 1 ≥ 7 %`) sur une sélection.
- **Badges de mouvement** (relevés serveur) : chute ≥ 10 % depuis le premier relevé →
  alerte rouge « depuis l'ouverture » ; sinon chute ≥ 5 % sur ~30 min → alerte ambre
  « chute rapide ».
- **CLV (indicatif)** : à la liquidation d'un pari, le serveur retrouve la dernière cote
  relevée avant le coup d'envoi (même bookmaker) : `CLV % = (cote_pris / cote_clôture − 1) × 100`.
  C'est un CLV *même book*, donc indicatif — pas la clôture « sharp ». Les clôtures
  Unibet/Polymarket sont aussi exposées par `/api/closing` pour un futur usage.

## 8. Interface (vues et comportements)

- **En-tête collant** : logo ballon orange (**cliquable = bascule domicile ⇄ bankroll**),
  titre « DD1 FOOT Analyse », interrupteur « Cotes live » (rafraîchissement auto des cotes
  du détail toutes les 10 min, avec flash visuel sur les cotes modifiées), recherche équipe,
  bouton Favoris, bouton « Mes paris » (compteur de paris ouverts), bouton « Installer »
  (PWA, visible quand le navigateur propose l'installation), Actualiser, onglets
  Aujourd'hui/Demain/J+2 (toucher un onglet depuis la bankroll ou un détail **ramène
  toujours aux matchs** de ce jour), chips de ligues (avec compteurs du jour).
  Sur mobile (< 560 px), les libellés texte des boutons du haut sont masqués (icônes
  seules) et la recherche est rétrécissable (`min-width:0`) — sinon la rangée déborde.
- **Liste** : cartes groupées par compétition, triées par horaire. Chaque carte : heure
  ou minute LIVE/score, compte à rebours, lieu, étoile favori, les deux équipes (logos,
  position au classement quand connue, points de forme V/N/D des 5 derniers matchs
  chargés paresseusement), chips de cotes 1X2 (chargées paresseusement, flèches de
  mouvement ▲▼), badges conditionnels : absents certains (nb, noms en infobulle),
  alerte Unibet rouge clignotante (voir §7), badge « Marché +x % », badge « Valeur »
  (modèle déjà calculé en cache), badges de chute de cote. Clic sur la carte → détail
  (clic sur l'étoile → favori sans ouvrir).
- **Détail d'un match** (dans l'ordre) : hero (logos, compte à rebours temps réel ou
  score, stade, arbitre, positions) ; **météo au coup d'envoi** (température géante,
  conditions, vent, pluie, humidité, note d'impact éventuelle) ; cotes temps réel
  (1X2 avec proba implicites et barre de répartition, alerte Unibet éventuelle, encadré
  Polymarket si disponible, +/−2,5 buts, BTTS, double chance — **chaque cote est
  cliquable pour enregistrer un pari**) ; **modèle** (verdict encadré + bouton
  « Enregistrer ce pari », λ des deux équipes, tableau marchés avec probabilités modèle
  vs marché, écarts surlignés ≥ 5 pts, bouton « + Paris » par ligne) ; **analyse xG**
  (par équipe : moyennes, courbes SVG xG créé/concédé sur 5 matchs, tableau match par
  match xG+/xG−/xGOT/grosses occasions/tirs/cadrés/touches/possession, comparaisons
  domicile-extérieur en barres symétriques, KPI % BTTS et % +2,5 des 5 derniers) ;
  **compositions** (probables ou officielles selon `confirmed`, formation, notes des
  joueurs) et **absents certains** (motif traduit FR : blessé, suspendu cartons/rouge,
  malade…, date de retour prévue) ; **confrontations directes** (bilan + derniers
  résultats si fournis) ; **informations** (stade complet, arbitre et son historique
  cartons, tour, compétition).
- **Mes paris / bankroll** (`#betsView`, aussi ouverte par le logo) : KPI bankroll
  disponible / PnL net / ROI / mises en cours, courbe de PnL cumulé (SVG), réglages
  (capital de départ, mise par défaut, seuil d'écart min., fraction de Kelly) ;
  section « Le modèle a-t-il eu raison ? » (calibration : réussite réelle vs proba
  moyenne annoncée, PnL modèle, CLV moyen indicatif + % de paris ayant battu la
  clôture, tableaux par proba annoncée / marché / tranche d'écart / cote prise / ligue,
  et **diagnostics automatiques en langage clair** — `modelDiagnostics(bets)` :
  surconfiance globale, tranche ≥10 % décevante, favoris >60 % surestimés, marché en
  perte, CLV négatif — qui conseillent d'ajuster les seuils ; l'app **n'auto-ajuste
  jamais** ses paramètres sur de petits échantillons, elle diagnostique et l'utilisateur
  règle) ; paris en cours (supprimables) ; historique réglé (score final, PnL,
  cote de clôture et CLV par pari) ; bouton **« Exporter tous les paris (CSV tableur) »**.
- **Fenêtre d'enregistrement** : sélection, proba modèle/écart si connus, cote et mise
  éditables (mise par défaut = Kelly ¼ de la bankroll disponible si le modèle a une
  probabilité, sinon mise par défaut des réglages), enregistrement avec toast.
- **Barre de navigation basse fixe** (5 onglets, `flex:1 1 0; min-width:0`, `max-width:100vw`,
  libellés tronqués proprement) : Matchs / Paris (badge compteur ouverts) / Bankroll
  (montant compact « 1,00 k€ ») / Historique / Modèle — chaque onglet ouvre la vue
  bankroll défilée à la section correspondante (`scroll-margin-top` pour l'en-tête
  collant), onglet actif surligné en orange.
- **Divers** : financement visuel des changements de cotes par flash, squelettes de
  chargement, états vides explicites (dont erreur « Source de données injoignable » avec
  consigne de réessayer — jamais de spinner infini), barres de défilement masquées
  (`scrollbar-width:none` + `::-webkit-scrollbar{display:none}`), débordement horizontal
  interdit (`overflow-x:hidden` sur html/body).

## 9. Données persistées (schéma exact)

### `historique_bets.json`
```json
{
  "settings": {"startBankroll": 1000, "defaultStake": 20, "minEdge": 0.05, "kellyFrac": 0.25},
  "bets": [
    {
      "id": "b172…" (timestamp ms), "eventId": 16363733,
      "match": "Domicile vs Extérieur", "homeTeam": "…", "awayTeam": "…",
      "competition": "Premier League", "kickoff": 1798288200 (epoch s),
      "market": "1x2" | "over25" | "btts",
      "selection": "1"|"X"|"2"|"over"|"under"|"yes"|"no",
      "label": "Victoire … (1)", "odd": 2.15, "stake": 20,
      "prob": 0.55 | null,          // proba modèle au moment du pari
      "edge": 0.07 | null,          // écart modèle−marché (fraction)
      "source": "model" | "manual",
      "modelVersion": "xg-poisson-1.0", "modelConfig": { "window": 5, "seasonWeight": 0.25 },
      "dataSources": { "statistics": "SofaScore", "standings": "SofaScore", "odds": "SofaScore" },
      "oddSource": "SofaScore" | "manual", "oddObservedAt": ISO UTC,
      "status": "open"|"win"|"loss", "pnl": 23.00 | null,
      "finalScore": "3–1" | null, "settledAt": ISO | null,
      "closingOdd": 2.00 | null, "clvPct": 7.5 | null,
      "createdAt": ISO UTC
    }
  ]
}
```
Règlement automatique (`settleOpenBets`) : interroge le détail de l'événement ; s'il est
`finished`, calcule l'issue selon marché/sélection, PnL = `mise × (cote−1)` si gagné,
`−mise` si perdu ; récupère la clôture via `/api/closing` et calcule le CLV. Bankroll
disponible = `startBankroll + Σ PnL réglés − Σ mises des paris ouverts`. Les mises en
cours sont ainsi déduites ; supprimer un pari ouvert rembourse sa mise. Le fichier est lu/écrit en entier à chaque
changement (simple, suffisant pour un usage personnel) + miroir localStorage en secours.

### `predictions.json`

Seules les prédictions dont le coup d'envoi est encore à venir sont enregistrées. Chaque
nouvelle entrée conserve `consultedAt`/`recordedAt`, `kickoff`, `modelVersion`,
`modelConfig`, `dataSources`, `dataQuality` et l'instantané `odds` avec ses dates de
relevé et d'observation. Les analyses rétrospectives ne créent pas de prédiction.

L’onglet **Modèle → Collecte et import de données** fournit [`IMPORT.md`](IMPORT.md) et
[`import_predictions_template.json`](import_predictions_template.json) pour préparer un import
manuel en JSON ou CSV, y compris de matchs déjà settled. L’import fusionne par `eventId`, refuse les dates
post-coup d’envoi et conserve une sauvegarde locale ; il ne lance aucune collecte automatique.

### Export CSV (`GET /api/bets/export.csv`)
BOM UTF-8, séparateur `;`, décimales à la française (`2,15`), tri par `createdAt`.
Colonnes (21) : `date_heure_pari` (Europe/Paris, repli règle CET/CEST si pas de tzdata),
`date_match`, `heure_match`, `ligue`, `domicile`, `exterieur`, `match`, `marche`,
`selection_libelle`, `selection`, `cote_pris`, `mise_eur`, `proba_modele_pct`,
`ecart_modele_pct`, `source`, `statut`, `score_final`, `cote_cloture`, `clv_pct`,
`pnl_eur`, `event_id`. Les lignes anciennes sans `homeTeam/awayTeam` sont déduites du
libellé `match`. Importable tel quel dans Google Sheets (Fichier → Importer) et Excel FR.

## 10. PWA

- `manifest.webmanifest` : nom « DD1 Foot Analyse », `short_name` « DD1 Foot »,
  `display: standalone`, portrait, couleurs `#0b0f14`, icônes 192/512 + maskable 512.
- Icônes générées en **Python pur** (pas de PIL disponible sous Termux) : canevas 512
  dessiné pixel par pixel (fond dégradé orange sombre→clair, ballon blanc, pentagone
  central + 5 patchs et coutures sombres, texte « DD1 » en bitmap 5×7 augmenté),
  encodées en PNG via zlib/struct, version 192 par échantillonnage.
- `sw.js` : **réseau d'abord** (jamais de cache pour `/api/`), cache des seuls fichiers
  de l'app en secours hors-ligne, activation qui purge les anciens caches.
- Bouton « Installer » : capte `beforeinstallprompt`, l'affiche quand disponible, sinon
  toast expliquant le menu ⋮ du navigateur. **Limite assumée** : servi depuis
  `127.0.0.1`, la PWA n'a pas d'URL publique partageable — le partage se fait par zip du
  dossier (§12).

## 11. Lancement, cycle de vie, partage

- **Raccourci widget** (`~/.shortcuts/DD1Foot Analyse`, Termux:Widget) : démarre le
  serveur **dans sa session** (pas de `nohup` détaché), attend qu'il réponde, ouvre
  `http://127.0.0.1:8080/` via `termux-open-url` (repli `am start VIEW`), puis **attend**
  que le serveur se termine. Un `trap … EXIT HUP TERM INT` tue le serveur à la fermeture
  de la session/Termux. Si le serveur tourne déjà (autre session), le raccourci ouvre
  juste le navigateur et se termine.
- **Manuel** : `sh lancer.sh` dans le dossier → serveur au premier plan dans le terminal
  (fermer le terminal = arrêter le serveur).
- Conséquence assumée : relevés de cotes uniquement pendant que Termux est ouvert
  (c'est le choix de l'utilisateur : pas de service détaché permanent).
- **Partage** : zip du dossier de l'app **sans** `historique_bets.json`,
  `odds_snapshots.jsonl`, logs et `__pycache__`. Le destinataire dézippe, lance
  `sh lancer.sh` sous Termux (Python 3 requis), ouvre l'URL locale : chacun a son
  serveur, ses données, sa PWA installable.

## 12. Pièges connus et solutions éprouvées (à ne pas redécouvrir)

1. **SofaScore bloque les appels directs du navigateur (403 « challenge »)** après un
   certain volume / selon le profil de requête → relais côté serveur avec rotation de
   User-Agent (Chrome Android complet → Mozilla Android → curl) ; le navigateur ne parle
   plus qu'au serveur local.
2. **`localhost` casse sur Android** (résolution IPv6 `::1` sans écoute alors que le
   serveur est en IPv4 `127.0.0.1`) → toujours ouvrir `http://127.0.0.1:8080`.
3. **`uniqueTournament` vaut `null` dans les listes d'événements SofaScore** → étiqueter
   chaque événement avec son id de compétition à l'import (`__tid`) et ne jamais s'appuyer
   sur `uniqueTournament.id` dans les listes.
4. **Gamma Polymarket exige `Accept-Encoding: gzip`** pour `limit>50` (406 sinon) et
   renvoie du gzip qu'il faut décompresser soi-même côté urllib.
5. **Cotes fractionnaires** (`"7/5"`) partout côté SofaScore : convertir en décimal
   (`1 + a/b`, `EVS` → 2.0) ; champ `choiceGroup` = la ligne (2.5) pour Over/Under.
6. **Kambi** : le Championship est `football/england/the_championship` ; certains
   endpoints alternatifs (`events/next` pour la Ligue Conférence chez SofaScore)
   renvoient 404 → traiter chaque compétition en `allSettled` et dégrader proprement.
7. **Cache navigateur** qui ressert d'anciennes versions malgré les corrections
   (`no-cache` insuffisant à cause du bfcache) → `Cache-Control: no-store` + assets
   versionnés (`?v=N`) à chaque changement.
8. **Spinner infini** si toutes les sources échouent → états explicites
   `loading/loaded/error` + timeout de 15 s sur chaque fetch + message de réessai.
9. **Débordements mobiles** : rangée de contrôles (recherche non rétrécissable sans
   `min-width:0`, boutons avec texte) et barre basse en grid rigide → flex `1 1 0`,
   `min-width:0`, libellés tronqués, montant bankroll compact en « k€ ».
10. **Heures** : pas de tzdata fiable sous Termux → repli manuel CET/CEST pour l'export
    CSV (et dates locales navigateur pour l'affichage).
11. **`events/last/0` est en ordre chronologique croissant** (les 30 derniers matchs du
    plus ancien au plus récent) : sans tri décroissant explicite, `.slice(0,5)` sélectionne
    les matchs les plus anciens de la page (ex. avril pour Leeds) et **tout le modèle xG est
    faux**. Même piège pour les matchs récents d'un arbitre. Toujours trier par
    `startTimestamp` décroissant avant de tronquer.

## 13. Vérifications à refaire après reconstruction

- `node --check app.js` ; tests unitaires des fonctions pures exportées
  (`__PF` : conversions de cotes, Poisson, Kelly, `betOutcome`, `computeBetStats` avec CLV).
- `python3 -m py_compile server.py`.
- Démarrer le serveur, vérifier : page servie, `/api/bets` GET/POST, `/api/bets/export.csv`
  (en-têtes + ligne d'essai complète), `/api/moves` contient des `latestUnibet` et
  `latestPoly`, `/api/closing?eventId=…` renvoie les 3 clôtures.
- Ouvrir un match récent : les 5 derniers matchs des deux équipes se chargent avec des
  xG non vides sur les grosses ligues ; enregistrer un pari, vérifier sa présence dans
  `historique_bets.json` puis son export CSV.
- Cycle de vie : lancer via le raccourci (serveur actif, navigateur ouvert), fermer
  Termux → le port 8080 ne répond plus.
