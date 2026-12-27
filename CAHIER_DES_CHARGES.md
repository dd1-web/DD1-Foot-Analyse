# Cahier des charges --- Application d'analyse football et de détection de value bets

**Version :** 1.0 --- 26 décembre 2026\
**Statut :** cadrage fonctionnel et technique initial\
**Orientation :** gratuit au départ, couverture européenne, détection
automatique globale.

------------------------------------------------------------------------

## 1. Vision du produit

Construire un laboratoire d'analyse pré-match qui examine
automatiquement les rencontres de football européennes et recherche des
écarts mesurables entre :

1.  les probabilités calculées par le moteur statistique ;
2.  les probabilités implicites des cotes proposées par le marché ;
3.  la qualité et la fraîcheur des informations disponibles.

L'application ne doit pas être un simple pronostiqueur qui annonce un
vainqueur. Elle doit être capable de conclure **« aucune value
suffisamment solide détectée »**.

L'objectif n'est pas de garantir des gains --- cela est impossible ---
mais de développer, tester et mesurer une méthode qui peut
éventuellement présenter un avantage statistique durable.

### Choix validés

  Dimension                   Décision
  --------------------------- --------------------------------------------------------
  Zone                        Europe
  Marchés du MVP              1X2, Over/Under buts, BTTS
  Budget de données initial   Gratuit uniquement
  Fonctionnement              Global : analyse automatique des matchs couverts
  Approche                    Statistique, probabiliste, explicable et testable
  Priorité                    Qualité des données et validation avant sophistication

**Périmètre européen :** commencer par les grands championnats européens
et les compétitions européennes pour lesquelles les données sont
suffisamment fiables. La liste exacte des ligues doit être configurable.
Ne pas annoncer une couverture « Europe entière » si les sources ne
fournissent pas une couverture homogène.

------------------------------------------------------------------------

## 2. Principes non négociables

-   Aucune statistique ne doit être inventée ou estimée sans être
    explicitement identifiée comme estimation.
-   Chaque donnée doit avoir une source, une date de collecte, une
    compétition, un match et un niveau de fiabilité.
-   Les données connues après le coup d'envoi ne doivent jamais entrer
    dans une prédiction pré-match historique.
-   Les absences ne doivent pas être converties automatiquement en
    pénalité fixe.
-   Les statistiques récentes doivent être contextualisées par la
    qualité des adversaires.
-   Le modèle doit comparer ses performances à une référence simple et
    au marché.
-   Toute modification de pondération doit être testée hors échantillon.
-   L'application doit pouvoir s'abstenir lorsqu'elle manque de données
    ou lorsque l'incertitude est trop élevée.
-   Les performances doivent être suivies sur un grand nombre de
    prédictions, pas sur quelques paris gagnants.

------------------------------------------------------------------------

## 3. Marchés couverts au lancement

### 3.1 1X2

Probabilités de victoire domicile, match nul et victoire extérieur.

### 3.2 Over/Under

Probabilités de dépasser ou de ne pas dépasser différents seuils de
buts, selon les lignes réellement disponibles (par exemple 1,5 ; 2,5 ;
3,5). Le moteur doit calculer les probabilités à partir de la
distribution des scores, pas seulement d'une moyenne de buts.

### 3.3 BTTS

Probabilité que les deux équipes marquent au moins un but.

**Hors MVP :** corners, cartons, handicaps, buteurs, tirs et paris
joueurs. Ils pourront être étudiés ultérieurement, mais nécessitent des
données spécifiques et une validation indépendante.

------------------------------------------------------------------------

## 4. Données à collecter

### 4.1 Statistiques collectives offensives

  -----------------------------------------------------------------------
  Indicateur                          Utilité
  ----------------------------------- -----------------------------------
  xG pour                             Qualité et volume des occasions
                                      créées

  xG contre / xGA                     Qualité des occasions concédées

  xG par tir                          Qualité moyenne des tirs

  xGOT / post-shot xG                 Qualité des tirs cadrés après leur
                                      exécution, si disponible

  xA                                  Qualité des occasions créées par
                                      les passes

  Grosses occasions créées            Volume d'occasions franches

  Grosses occasions manquées          Information complémentaire sur la
                                      finition

  Tirs et tirs cadrés                 Volume offensif

  Tirs dans la surface                Dangerosité des situations

  Touches dans la surface adverse     Capacité à accéder aux zones
                                      dangereuses

  Buts réels moins xG                 Écart de finition, à interpréter
                                      avec prudence
  -----------------------------------------------------------------------

### 4.2 Construction offensive

-   Passes clés et passes progressives.
-   Passes dans le dernier tiers.
-   Entrées dans le dernier tiers et dans la surface.
-   Progressions balle au pied.
-   Récupérations hautes et tirs après récupération.
-   xGChain : implication dans les séquences menant à un tir.
-   xGBuildup : participation à la construction, hors dernière passe et
    tir selon la définition du fournisseur.

**Attention :** xGChain et xGBuildup ne sont pas disponibles partout. Ne
pas les reconstruire à partir d'une source qui ne contient pas les
événements nécessaires. Conserver la définition exacte du fournisseur.

### 4.3 Défense

-   xGA et tirs concédés.
-   Tirs concédés dans la surface.
-   Grosses occasions concédées.
-   Erreurs menant à un tir ou à un but.
-   Pression et PPDA, si disponibles.
-   Récupérations et interceptions.
-   Défense des coups de pied arrêtés.
-   Duels aériens défensifs.
-   Buts encaissés moins xGA.

### 4.4 Phases arrêtées

Séparer autant que possible : - xG sur jeu ouvert ; - xG sur corners ; -
xG sur coups francs ; - xG sur penalties ; - xGA sur phases arrêtées.

Cette séparation évite qu'un total xG flatteur masque une attaque peu
dangereuse dans le jeu ouvert ou une faiblesse défensive sur corner.

### 4.5 Gardiens

-   Gardien titulaire probable et remplaçant.
-   Minutes jouées.
-   Arrêts et tirs cadrés subis.
-   Post-shot xG / PSxG et buts évités, si disponibles.
-   Performance sur penalties, si l'échantillon est suffisant.
-   Différence de niveau estimée entre titulaire et remplaçant.

Une absence de gardien peut modifier la probabilité de buts encaissés
sans modifier les xGA de l'équipe. Il faut donc distinguer qualité des
occasions concédées et qualité de l'arrêt.

### 4.6 Contexte des rencontres

-   Domicile / extérieur.
-   Force des adversaires affrontés.
-   Repos depuis le match précédent.
-   Nombre de matchs sur les 14 et 30 derniers jours.
-   Déplacements et enchaînements de compétitions.
-   Prolongations récentes.
-   Changements d'entraîneur.
-   Changements de formation et de système.
-   Conditions météo uniquement si une donnée fiable et une utilité
    prédictive sont démontrées.
-   Situation sportive et motivation : à ne pas coder par intuition ;
    utiliser seulement des variables observables et validées.

------------------------------------------------------------------------

## 5. Fenêtres temporelles et forme

Utiliser plusieurs horizons simultanément :

  -----------------------------------------------------------------------
  Fenêtre                             Rôle
  ----------------------------------- -----------------------------------
  5 derniers matchs                   Signal de forme très récente

  10 derniers matchs                  Tendance récente

  20 derniers matchs                  Niveau plus stable

  Saison en cours                     Référence principale de la saison

  Saison précédente                   Contexte historique, avec
                                      pondération réduite si effectif ou
                                      entraîneur différents
  -----------------------------------------------------------------------

Ne pas faire une moyenne brute des 5 ou 10 derniers matchs. Le moteur
doit : - pondérer les matchs récents sans éliminer l'historique ; -
ajuster la force des adversaires ; - séparer domicile et extérieur
lorsque l'échantillon le permet ; - tenir compte du changement
d'entraîneur ou d'effectif ; - afficher le nombre de matchs et les
minutes derrière chaque indicateur ; - signaler les petits échantillons.

Les pondérations temporelles doivent être apprises ou testées par
backtesting, et non choisies uniquement parce qu'elles semblent
intuitives.

------------------------------------------------------------------------

## 6. Mesurer l'influence d'un joueur absent

### 6.1 Ne pas se limiter aux buts marqués

Un joueur peut être déterminant sans être le meilleur buteur : meneur,
ailier créateur, milieu qui casse les lignes, défenseur organisateur ou
gardien.

Pour chaque joueur important, collecter si possible : - buts, passes
décisives et minutes ; - xG/90 et xA/90 ; - tirs et tirs cadrés ; -
passes clés ; - xGChain/90 et xGBuildup/90 ; - actions progressives ; -
rôle, poste et position réelle ; - titularisations, remplacements et
temps de jeu ; - disponibilité et statut : confirmé absent, suspendu,
incertain, probable.

### 6.2 Analyse avec / sans le joueur (WOWY)

Comparer la production de l'équipe lorsque le joueur joue et lorsqu'il
ne joue pas :

-   xG pour / 90 ;
-   xGA / 90 ;
-   buts pour et contre / 90 ;
-   tirs et grosses occasions ;
-   points et résultats, uniquement comme indicateurs secondaires.

Exemple illustratif : 1,85 xG/match avec le joueur et 1,15 sans lui
correspond à une différence observée de 0,70 xG/match. Ce n'est pas
automatiquement l'effet causal du joueur.

Il faut corriger ou au minimum contrôler : - qualité des adversaires ; -
domicile / extérieur ; - coéquipiers présents ; - titularisation ou
entrée en cours de match ; - état du score et contexte ; - changement
d'entraîneur et de système ; - taille de l'échantillon.

### 6.3 Seuils de minutes : indicateurs de prudence

Ces seuils sont des repères opérationnels initiaux, pas des lois
statistiques :

  Minutes observées   Fiabilité indicative
  ------------------- --------------------------------------
  Moins de 300        Très faible
  300--600            Faible
  600--900            Intermédiaire
  900--1 500          Plus exploitable
  Plus de 1 500       Échantillon plus solide, à contrôler

Le nombre de matchs, de titularisations et la diversité des contextes
comptent aussi. Il n'existe pas de seuil de buts qui rende
automatiquement l'analyse fiable.

### 6.4 Remplaçant et ajustement tactique

L'impact de l'absence doit être estimé en comparant : 1. le joueur
absent ; 2. le remplaçant probable ; 3. le changement de rôle des
coéquipiers ; 4. les performances de l'équipe dans des configurations
similaires.

Ne jamais soustraire mécaniquement les xG/90 du joueur aux xG de
l'équipe. Le remplaçant et le collectif peuvent compenser une partie de
la production.

### 6.5 Indice d'importance individuel : hypothèse initiale

Un score explicatif peut combiner : - 25 % : contribution xG et xA ; -
25 % : implication dans la construction (xGChain / xGBuildup) ; - 20 % :
différence collective ajustée avec / sans lui ; - 15 % : niveau du
remplaçant ; - 15 % : rôle tactique.

Ces pondérations sont des hypothèses de départ. Elles doivent être
optimisées et validées hors échantillon. L'indice doit afficher ses
composantes et sa confiance, pas seulement une note opaque.

### 6.6 Gardien, défenseur, milieu, attaquant

Les absences doivent être évaluées par rôle : - gardien : qualité
d'arrêt et PSxG ; - défenseur central : défense de surface, duels,
relance et coordination ; - milieu défensif : protection de la défense,
récupérations et progression ; - créateur : xA, passes clés, progression
et implication ; - attaquant : xG, tirs, appels et fixation.

------------------------------------------------------------------------

## 7. Modèle de prédiction

### 7.1 Première version : forces offensives et défensives

Estimer les buts attendus de chaque équipe à partir de : - force
offensive ; - force défensive adverse ; - avantage domicile ; - niveau
de la compétition ; - forme récente ajustée ; - disponibilité des
joueurs ; - repos et contexte ; - qualité et fraîcheur des données.

### 7.2 Distribution de Poisson

Utiliser une distribution de Poisson pour modéliser les buts de chaque
équipe comme première référence. Elle permet de calculer les
probabilités de scores, puis d'en déduire 1X2, Over/Under et BTTS.

### 7.3 Dixon-Coles

Tester ensuite Dixon-Coles pour mieux traiter la dépendance et les
petits scores, notamment 0-0, 1-0, 0-1 et 1-1.

### 7.4 Modèles complémentaires

-   Elo : estimation de la force relative des équipes.
-   Régression logistique : modèle de comparaison pour les issues.
-   Gradient Boosting : modèle non linéaire à tester seulement lorsque
    le volume et la qualité des données le permettent.
-   Monte-Carlo : simulations à partir des distributions de buts pour
    obtenir des distributions de résultats et des intervalles
    d'incertitude.

Ne pas empiler tous les modèles dès le départ. Commencer simple,
mesurer, puis ajouter un modèle seulement s'il améliore réellement les
résultats.

### 7.5 Calibration

Les probabilités doivent être calibrées. Si le modèle annonce 60 % sur
un grand groupe de prédictions comparables, l'événement devrait se
produire environ 60 % du temps.

Mesures à suivre : - Brier Score ; - Log Loss ; - courbes de calibration
; - performance par championnat et par marché ; - comparaison avec un
modèle de base et avec le marché.

------------------------------------------------------------------------

## 8. Détection de value

### 8.1 Probabilité implicite

Pour une cote décimale `c`, la probabilité implicite brute est `1 / c`.

Pour un marché à plusieurs issues, retirer la marge du bookmaker avant
de comparer les probabilités. Pour le 1X2, normaliser les probabilités
implicites des trois issues ou utiliser une méthode de retrait de marge
documentée.

### 8.2 Cote juste

La cote juste théorique d'une issue est `1 / probabilité modèle`, si la
probabilité est fiable.

### 8.3 Espérance de rendement

Pour un pari simple à cote décimale `c` et probabilité estimée `p` :

`EV = (p × c) - 1`

Exemple pédagogique : probabilité modèle 55 %, cote 2,10 : EV = 0,55 ×
2,10 − 1 = +15,5 %.

Ce résultat dépend entièrement de la qualité de `p`. Une probabilité mal
calibrée rend le calcul trompeur.

### 8.4 Filtres de sélection

Une opportunité ne doit être affichée que si : - la cote est encore
disponible et horodatée ; - la probabilité est calibrée ; - l'écart au
marché dépasse un seuil validé ; - la qualité des données est suffisante
; - les compositions et absences sont assez fiables pour le niveau de
confiance annoncé ; - le rendement attendu reste positif après prise en
compte de l'incertitude et de la marge.

Prévoir des statuts : - aucune value ; - surveillance / cote à suivre
; - value potentielle ; - données insuffisantes ; - match exclu.

Ne pas afficher une fausse précision avec des pourcentages à plusieurs
décimales.

------------------------------------------------------------------------

## 9. Marché et Closing Line Value (CLV)

Collecter si possible : - cote d'ouverture ; - cote actuelle ; - cote
juste avant le coup d'envoi ; - bookmaker et marché ; - heure de
collecte ; - historique des variations.

La CLV compare la cote obtenue à la cote de clôture sur le même marché.
Une CLV positive récurrente peut signaler que le modèle identifie tôt
des prix intéressants, mais ne garantit pas la rentabilité.

Les cotes doivent être comparées à marché identique, ligne identique et
période comparable. Conserver les changements de ligne Over/Under.

------------------------------------------------------------------------

## 10. Backtesting et validation

Le backtesting est obligatoire avant de considérer le moteur comme
performant.

### 10.1 Simulation chronologique

-   Entraîner sur le passé et tester sur une période postérieure.
-   Respecter la date réelle à laquelle chaque donnée était disponible.
-   Ne jamais utiliser les compositions finales, blessures confirmées ou
    cotes de clôture si elles n'étaient pas connues au moment simulé.
-   Éviter les fuites de données entre entraînement et test.
-   Utiliser plusieurs saisons et plusieurs compétitions lorsque les
    données le permettent.

### 10.2 Indicateurs de qualité

-   Brier Score ;
-   Log Loss ;
-   calibration ;
-   précision des probabilités par tranches ;
-   performance par compétition et par marché.

### 10.3 Indicateurs de performance simulée

-   nombre de sélections ;
-   ROI / yield ;
-   profit théorique ;
-   drawdown maximal ;
-   CLV ;
-   résultats par marché, ligue et tranche de cote ;
-   intervalles d'incertitude et taille d'échantillon.

### 10.4 Tester l'apport de chaque variable

Effectuer des tests « avec / sans » : - absences ; - xGOT ; - xA ; -
force des adversaires ; - fatigue ; - phases arrêtées ; - cotes du
marché.

Une variable ne doit être conservée que si elle améliore les prédictions
sur des données non utilisées pour son réglage. Surveiller le
surapprentissage et le biais de sélection.

------------------------------------------------------------------------

## 11. Sources de données envisagées

Le choix des sources doit respecter les licences, les conditions
d'utilisation, les limites d'accès et les droits de redistribution. Une
source consultable gratuitement n'est pas nécessairement réutilisable
dans une application publique ou commerciale.

### 11.1 StatsBomb Open Data

-   Dépôt : https://github.com/statsbomb/open-data
-   Données JSON : compétitions, saisons, matchs, événements et
    compositions pour certaines compétitions/saisons.
-   Intérêt : apprentissage, prototypes, calculs événementiels et
    recherche.
-   Limites : couverture partielle, pas de flux live ou de cotes complet
    ; disponibilité des métriques à vérifier dans les fichiers et la
    documentation ; attribution StatsBomb à respecter.
-   Usage : excellent socle d'expérimentation, mais ne suffit pas à
    alimenter seul une application globale en temps réel.

### 11.2 Football-Data.co.uk

-   Site : https://www.football-data.co.uk/
-   Données historiques : résultats, statistiques de matchs et anciennes
    cotes en CSV/Excel pour plusieurs championnats.
-   Intérêt : prototype de backtesting historique.
-   Limite importante : les conditions publiées indiquent un usage
    personnel / recherche académique et excluent les produits
    commerciaux et les projets d'entraînement automatisé d'IA. Respecter
    les règles de téléchargement. Ne pas bâtir un service public ou
    commercial dessus sans autorisation adaptée.

### 11.3 Understat

-   Site : https://understat.com/
-   Intérêt : statistiques xG et joueurs pour plusieurs championnats.
-   Limites : vérifier la couverture, les conditions d'utilisation, les
    modalités d'accès automatisé et les droits de réutilisation avant
    toute intégration. Ne pas supposer qu'un accès via le site autorise
    le scraping ou la redistribution.
-   Usage : exploration et comparaison manuelle tant que les droits et
    l'accès ne sont pas clarifiés.

### 11.4 TheStatsAPI --- option payante à évaluer plus tard

-   Site : https://www.thestatsapi.com/football-api
-   La page consultée annonce fixtures, résultats, statistiques
    équipes/joueurs, xG, cotes et un essai de 7 jours ; l'offre Starter
    est affichée à 50 USD/mois sur la page consultée.
-   Intérêt : piste de fournisseur intégré si le prototype gratuit
    prouve son utilité.
-   Limites : essai gratuit temporaire, quotas et couverture à vérifier,
    prix susceptible de changer. Ne pas considérer cela comme une source
    gratuite permanente.
-   Avant tout abonnement : tester un échantillon de matchs des ligues
    visées, vérifier les champs réellement remplis, les historiques, les
    compositions, les blessures, les cotes d'ouverture/clôture et les
    conditions de licence.

### 11.5 Stratégie de données recommandée

**Phase gratuite :** 1. utiliser StatsBomb Open Data pour développer et
valider les premières méthodes sur les compétitions disponibles ; 2.
utiliser Football-Data uniquement dans les limites de ses conditions
pour des tests personnels non commerciaux ; 3. étudier Understat sans
scraping non autorisé ; 4. construire un adaptateur de données
indépendant du fournisseur.

**Avant toute publication ou monétisation :** - obtenir des droits
d'utilisation adaptés ; - vérifier les droits de stockage historique et
de redistribution ; - vérifier les limites d'appels et les conditions de
scraping ; - documenter les sources et les champs manquants.

**Conclusion réaliste :** un moteur gratuit peut être développé et
testé, mais une couverture européenne homogène avec xG, joueurs,
compositions, absences et cotes historiques peut être impossible à
obtenir durablement sans compromis ou abonnement. Le produit doit
afficher clairement les compétitions réellement couvertes.

------------------------------------------------------------------------

## 12. Architecture logicielle proposée

Séparer le moteur de données, les calculs, les prédictions et
l'interface.

### Modules

1.  **Collecteur** : récupère les matchs, résultats, événements,
    compositions, joueurs et cotes.
2.  **Adaptateurs fournisseurs** : convertissent les données de chaque
    source vers un format commun.
3.  **Contrôle qualité** : détecte doublons, champs absents, valeurs
    incohérentes et données trop anciennes.
4.  **Base historique** : conserve les données brutes, les données
    normalisées et les horodatages.
5.  **Moteur de caractéristiques** : calcule xG récents, tendances,
    ajustements adversaires, repos, absences et métriques joueurs.
6.  **Moteur prédictif** : Poisson, Dixon-Coles et modèles
    complémentaires.
7.  **Moteur marché** : cotes, marge, value et CLV.
8.  **Backtesting** : rejoue les prédictions et mesure les performances.
9.  **Orchestrateur global** : planifie l'analyse de toutes les
    rencontres éligibles.
10. **Interface** : calendrier, fiches matchs, opportunités,
    explications et historique.

### Schéma de flux

``` text
Sources de données
       |
       v
Adaptateurs fournisseurs
       |
       v
Normalisation + contrôle qualité
       |
       v
Base historique horodatée
       |
       v
Calcul des indicateurs et absences
       |
       v
Modèle probabiliste
       |
       v
Comparaison aux cotes / marge / CLV
       |
       v
Filtres de confiance et d'éligibilité
       |
       v
Tableau de bord + explications + suivi
       |
       v
Backtesting et recalibrage contrôlé
```

### Principes techniques

-   Stocker les données brutes afin de pouvoir recalculer les
    indicateurs.
-   Conserver `source`, `retrieved_at`, `event_time`, `competition_id`,
    `match_id` et la version de la métrique.
-   Séparer les données pré-match et post-match.
-   Versionner les modèles et les paramètres.
-   Pouvoir relancer une prédiction avec la version de données et de
    modèle d'origine.
-   Prévoir un cache pour éviter les appels répétés.
-   Gérer les limites d'API et les erreurs de collecte.
-   Ne jamais laisser une source indisponible bloquer tout le système :
    afficher les matchs avec données partielles ou les exclure selon des
    règles explicites.

------------------------------------------------------------------------

## 13. Interface : écrans recommandés

### 13.1 Tableau de bord global

-   matchs du jour et des prochains jours ;
-   nombre de matchs analysés ;
-   nombre de matchs exclus pour données insuffisantes ;
-   opportunités potentielles ;
-   alertes de compositions et absences ;
-   fraîcheur des dernières données.

### 13.2 Liste des opportunités

Pour chaque sélection : - match, compétition et heure ; - marché et
ligne ; - probabilité du modèle ; - cote observée et heure de collecte
; - probabilité du marché sans marge ; - cote juste ; - edge et EV
estimés ; - niveau de confiance ; - état des compositions ; -
principales raisons de l'écart ; - risques et facteurs contraires.

### 13.3 Fiche détaillée d'un match

-   comparaison des équipes ;
-   xG/xGA sur 5, 10 et 20 matchs ;
-   référence saisonnière ;
-   force des adversaires ;
-   domicile / extérieur ;
-   tirs et grosses occasions ;
-   phases arrêtées ;
-   gardiens ;
-   absences et remplaçants ;
-   calendrier et repos ;
-   probabilités 1X2, Over/Under et BTTS ;
-   cotes et mouvements du marché ;
-   explication du modèle ;
-   qualité des données.

### 13.4 Historique et laboratoire

-   toutes les prédictions, y compris celles sans value ;
-   probabilités initiales et résultat final ;
-   cote disponible au moment de la prédiction ;
-   cote de clôture si collectée ;
-   calibration et scores ;
-   rendement simulé ;
-   filtres par championnat, marché, cote et version de modèle.

------------------------------------------------------------------------

## 14. Score de confiance et qualité des données

Ne pas confondre : - **edge estimé** : écart entre le modèle et le
marché ; - **confiance** : qualité de l'estimation ; - **qualité des
données** : complétude, fraîcheur et fiabilité des sources.

La confiance peut tenir compte de : - couverture des statistiques
essentielles ; - taille des échantillons ; - stabilité des compositions
; - qualité de l'historique ; - calibration du modèle sur ce marché et
cette compétition ; - dispersion entre modèles ; - incertitude sur les
absences.

Une forte value estimée avec des données médiocres doit être signalée
comme fragile, pas comme une excellente opportunité.

------------------------------------------------------------------------

## 15. Feuille de route de développement

### Phase 0 --- Audit des données

-   sélectionner les compétitions de départ ;
-   examiner les fichiers et champs disponibles ;
-   vérifier les licences ;
-   mesurer les trous de données ;
-   définir un schéma commun.

**Livrable :** matrice de couverture des sources et compétitions.

### Phase 1 --- Prototype statistique gratuit

-   importer les matchs historiques disponibles ;
-   calculer les indicateurs collectifs ;
-   construire une première estimation de buts ;
-   générer 1X2, Over/Under et BTTS ;
-   enregistrer toutes les prédictions.

**Livrable :** moteur Poisson de référence et fiches de match.

### Phase 2 --- Ajustements

-   force des adversaires ;
-   domicile / extérieur ;
-   forme multi-fenêtres ;
-   gardiens et joueurs ;
-   absences et remplaçants lorsque les données sont fiables ;
-   Dixon-Coles.

**Livrable :** modèle ajusté et comparatif avec la version de base.

### Phase 3 --- Cotes et value

-   collecter les cotes disponibles légalement ;
-   retirer la marge ;
-   calculer cotes justes, edge et EV ;
-   enregistrer les mouvements de marché ;
-   suivre la CLV.

**Livrable :** détecteur de value et journal horodaté.

### Phase 4 --- Backtesting sérieux

-   validation chronologique ;
-   calibration ;
-   comparaison au marché ;
-   analyses par ligue et marché ;
-   tests d'ablation des variables ;
-   suivi des intervalles d'incertitude.

**Livrable :** rapport de validation avant toute utilisation réelle.

### Phase 5 --- Automatisation globale

-   analyse programmée des matchs ;
-   actualisation des données ;
-   alertes de compositions ;
-   détection des matchs à surveiller ;
-   exclusions automatiques des données insuffisantes.

**Livrable :** tableau de bord global autonome.

### Phase 6 --- Décision sur un fournisseur payant

Uniquement si : - le prototype démontre une amélioration mesurable ; -
la source gratuite limite réellement la qualité ou la couverture ; - le
coût et les droits d'utilisation sont acceptables ; - un test de
fournisseur confirme la complétude des données.

------------------------------------------------------------------------

## 16. Critères d'acceptation du MVP

Le MVP est considéré comme techniquement prêt lorsque :

-   les compétitions couvertes sont explicitement listées ;
-   chaque donnée affichée possède une source et un horodatage ;
-   les matchs avec données incomplètes sont signalés ;
-   les indicateurs xG/xGA et les fenêtres 5/10/20 sont calculés ;
-   les probabilités 1X2, Over/Under et BTTS sont générées ;
-   le modèle de base est reproductible ;
-   chaque prédiction est enregistrée avant le match ;
-   aucune donnée postérieure au coup d'envoi ne fuit dans le calcul ;
-   les cotes sont horodatées et leur marge est traitée ;
-   un backtest chronologique est disponible ;
-   le tableau de bord peut afficher « aucune opportunité » ;
-   les limites de couverture et les licences des sources sont
    documentées.

------------------------------------------------------------------------

## 17. Risques et erreurs à éviter

1.  **Surpondérer les cinq derniers matchs.** Petit échantillon et
    adversaires différents.
2.  **Confondre buts et xG.** Une différence peut venir de la finition,
    du gardien ou du modèle de tirs.
3.  **Pénaliser automatiquement le meilleur buteur absent.** L'effet
    dépend du rôle, du remplaçant et du collectif.
4.  **Prendre un WOWY brut pour un effet causal.** Les contextes des
    matchs diffèrent.
5.  **Multiplier les indicateurs corrélés.** xG, tirs, grosses occasions
    et touches dans la surface peuvent compter plusieurs fois la même
    information.
6.  **Surapprendre les pondérations.** Une stratégie performante sur le
    passé peut échouer ensuite.
7.  **Ignorer la marge du bookmaker.** La cote brute ne donne pas une
    probabilité juste.
8.  **Utiliser des données de clôture dans un test pré-match trop
    ancien.** Cela crée une fuite temporelle.
9.  **Croire qu'une CLV positive garantit un bénéfice.** Elle est un
    indicateur, pas une preuve absolue.
10. **Utiliser des données gratuites sans vérifier les droits.** Accès
    public et droit d'exploitation sont deux choses différentes.
11. **Afficher une précision artificielle.** 53,7 % n'est pas
    nécessairement plus fiable que 54 %.
12. **Forcer une sélection chaque jour.** L'absence de pari est une
    sortie valide du moteur.

------------------------------------------------------------------------

## 18. Sources et documentation

Les liens ci-dessous sont des points de départ à vérifier avant
intégration. Les conditions, tarifs et couvertures peuvent évoluer.

-   **StatsBomb Open Data --- dépôt et conditions :**
    https://github.com/statsbomb/open-data
-   **StatsBomb --- documentation et ressources :**
    https://statsbomb.com/resource-centre/
-   **Football-Data.co.uk --- historiques :**
    https://www.football-data.co.uk/
-   **Football-Data --- conditions d'utilisation :**
    https://www.football-data.co.uk/contact.php
-   **Understat --- statistiques xG :** https://understat.com/
-   **TheStatsAPI --- football API, endpoints et tarifs :**
    https://www.thestatsapi.com/football-api
-   **American Soccer Analysis --- analyses WOWY :**
    https://www.americansocceranalysis.com/
-   **Dixon & Coles (1997) --- modèle statistique de scores de football
    :** https://doi.org/10.1111/1467-9876.00065

### Notes de vérification des sources

-   StatsBomb Open Data fournit des événements et compositions pour
    certaines compétitions/saisons ; vérifier les champs présents et les
    conditions d'attribution avant de supposer que toutes les métriques
    souhaitées sont disponibles.
-   Football-Data indique que ses fichiers gratuits sont destinés à
    l'usage personnel et à la recherche, et exclut notamment les
    produits commerciaux et certains usages automatisés/IA. Ne pas les
    intégrer à un produit public sans autorisation.
-   TheStatsAPI affiche un essai de 7 jours et un tarif Starter sur sa
    page consultée ; il ne s'agit pas d'une offre gratuite permanente.
-   Understat est une source utile à examiner, mais l'accès visible sur
    le site ne constitue pas à lui seul une autorisation de scraping ou
    de redistribution.
-   Les fournisseurs peuvent modifier leurs tarifs, leurs champs et
    leurs conditions. Refaire un audit avant toute mise en production.

------------------------------------------------------------------------

## 19. Décision finale de conception

La première version doit rester volontairement simple :

1.  couverture européenne limitée aux compétitions réellement
    documentées ;
2.  données gratuites et légalement réutilisables ;
3.  indicateurs collectifs xG/xGA, tirs, occasions et contexte ;
4.  Poisson comme modèle de référence ;
5.  marchés 1X2, Over/Under et BTTS ;
6.  stockage de chaque prédiction avant le match ;
7.  backtesting et calibration avant d'ajouter des couches complexes.

Les absences, l'influence des joueurs, Dixon-Coles, les cotes et la CLV
sont des évolutions importantes, mais elles ne doivent être activées que
lorsque les données correspondantes sont assez fiables.

**La priorité n'est pas de produire beaucoup de pronostics. C'est de
produire des probabilités mesurables, traçables et suffisamment fiables
pour savoir quand le marché semble se tromper --- et quand il n'y a tout
simplement pas d'edge.**

------------------------------------------------------------------------

*Document de cadrage technique. Les exemples chiffrés sont illustratifs.
Ce document ne constitue pas un conseil financier ni une garantie de
gains.*
