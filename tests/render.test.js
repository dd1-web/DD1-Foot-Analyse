const assert = require("assert");

require("../app.js");

const pf = globalThis.__PF;
const analysis = {
  rows: [], n: 5, xgCoverage: 5,
  avgXgf: 1.4, avgXga: 1.1, wAvgXgf: 1.5, wAvgXga: 1.2,
  seasonWAvgXgf: 1.3, seasonWAvgXga: 1.0,
  homeVenueN: 3, homeVenueWAvgXgf: 1.6, homeVenueWAvgXga: 1.1,
  awayVenueN: 3, awayVenueWAvgXgf: 1.2, awayVenueWAvgXga: 1.3,
};
const ev = {
  id: 42,
  startTimestamp: (Date.now() + 86400000) / 1000,
  status: { type: "notstarted" },
  homeTeam: { id: 1, name: "Home", shortName: "H" },
  awayTeam: { id: 2, name: "Away", shortName: "A" },
};
const odds = pf.parseOdds({
  markets: [
    { marketGroup: "1X2", marketPeriod: "Full-time", choices: [
      { name: "1", decimalValue: "2.0" }, { name: "X", decimalValue: "3.0" }, { name: "2", decimalValue: "4.0" },
    ] },
    ...["1.5", "2.5", "3.5"].map(line => ({
      marketGroup: "Match goals", marketPeriod: "Full-time", choiceGroup: line,
      choices: [{ name: "Over", decimalValue: "1.8" }, { name: "Under", decimalValue: "2.1" }],
    })),
  ],
});
odds.collectedAt = new Date().toISOString();
odds.source = "SofaScore";

try {
  pf.state.detailData = {
    ev,
    homeAnalysis: analysis,
    awayAnalysis: analysis,
    homeAnalysis5: analysis,
    awayAnalysis5: analysis,
    homeAnalysis10: null,
    awayAnalysis10: null,
    homeAnalysis20: null,
    awayAnalysis20: null,
  };
  pf.state.oddsByEvent.set(ev.id, odds);
  for (const [key, label] of [["home", "1"], ["draw", "N"], ["away", "2"]]) {
    pf.state.movesByEvent.set(ev.id, {
      moveOpenPct: { home: -2, draw: -3, away: -4, [key]: -14.2 },
      move30Pct: {},
    });
    const moveCardHtml = pf.matchCardHTML(ev);
    assert(moveCardHtml.includes(`<b class="move-odd">${label}</b> ▼ -14 % depuis l'ouverture`));
    assert(!moveCardHtml.includes("<details open"));
  }
  pf.state.movesByEvent.set(ev.id, {
    moveOpenPct: { home: -2, draw: -3, away: -4 },
    move30Pct: { home: -1, draw: -6.2, away: -2 },
  });
  const rapidMoveCardHtml = pf.matchCardHTML(ev);
  assert(rapidMoveCardHtml.includes('<b class="move-odd">N</b> ▼ -6 % en ~30 min'));
  pf.state.movesByEvent.set(ev.id, { moveOpenPct: { home: null }, move30Pct: {} });
  assert(!pf.matchCardHTML(ev).includes("move-chip"));
  pf.state.movesByEvent.set(ev.id, { moveOpenPct: { home: 14.2, draw: 3, away: 2 }, move30Pct: {} });
  assert(!pf.matchCardHTML(ev).includes("move-chip"));
  pf.state.movesByEvent.delete(ev.id);
  pf.state.movesByEvent.set(ev.id, {
    openOdds: { home: 2.5, draw: 3.5, away: 4.5, over: 2.0, under: 1.9, bttsYes: 1.7, bttsNo: 2.2 },
    latestOdds: { home: 2.0, draw: 3.0, away: 4.0 },
  });
  pf.state.oddsViewByEvent.delete(ev.id);
  const currentFirstHtml = pf.oddsSectionHTML(ev, analysis, analysis);
  assert(currentFirstHtml.indexOf('data-odds-view="current"') < currentFirstHtml.indexOf('data-odds-view="open"'));
  assert(currentFirstHtml.includes('data-odds-view="current" data-odds-event="42" aria-pressed="true"'));
  assert(currentFirstHtml.includes('<div class="val">2.00'));
  assert(!currentFirstHtml.includes("Premier relevé serveur · comparaison"));
  const openingOdds = pf.openingOddsForEvent(ev.id);
  assert.equal(openingOdds.home, 2.5);
  assert.equal(openingOdds.ouLines["2.5"].Over, 2.0);
  const modelBeforeOpening = pf.modelSectionHTML(ev, analysis, analysis);
  pf.state.oddsViewByEvent.set(ev.id, "open");
  const openingHtml = pf.oddsSectionHTML(ev, analysis, analysis);
  assert(openingHtml.includes("Premier relevé serveur · comparaison"));
  assert(openingHtml.includes('<div class="val">2.50'));
  assert(openingHtml.includes("▼ depuis l’ouverture"));
  assert(!openingHtml.includes("data-record="));
  assert(!openingHtml.includes("odd-value-fav"));
  assert(!openingHtml.includes("odd-value-avoid"));
  assert.equal(pf.modelSectionHTML(ev, analysis, analysis), modelBeforeOpening);
  assert(openingHtml.includes("Plus de 1,5"));
  pf.state.oddsViewByEvent.delete(ev.id);
  pf.state.movesByEvent.delete(ev.id);
  assert(!pf.oddsSectionHTML(ev, analysis, analysis).includes("odds-view-switch"));
  pf.state.oddsByEvent.delete(ev.id);
  assert(pf.oddsSectionHTML(ev, analysis, analysis).includes("ne sont pas encore disponibles"));
  pf.state.oddsByEvent.set(ev.id, odds);
  const modelHtml = pf.modelSectionHTML(ev, analysis, analysis);
  assert(!modelHtml.includes("Modèle à consulter"));
  assert(!modelHtml.includes("<details open"));
  const oddsHtml = pf.oddsSectionHTML(ev, analysis, analysis);
  assert(oddsHtml.includes("1, N et 2"));
  assert(oddsHtml.includes("18 % / 23 % / 59 %"));
  assert(oddsHtml.includes("normalisée"));
  assert(oddsHtml.includes("▼ / ▲"));
  assert(!oddsHtml.includes("<details open"));
  assert(modelHtml.includes("Plus de 2,5 buts"));
  assert(modelHtml.includes("Plus de 1,5 buts"));
  assert(!modelHtml.includes("Plus de 3,5 buts"));
  assert(modelHtml.includes("data-line=\"2.5\""));
  assert(modelHtml.includes("data-line=\"1.5\""));
  assert(!modelHtml.includes("data-line=\"3.5\""));
  pf.state.activeModelConfig = "poisson";
  const poissonModelHtml = pf.modelSectionHTML(ev, analysis, analysis);
  assert(poissonModelHtml.includes("Configuration active : Poisson"));
  assert(poissonModelHtml.includes("Modèle à consulter"));
  assert(poissonModelHtml.includes("model-title-alert"));
  assert(poissonModelHtml.includes("data-model-notice-read"));
  pf.state.modelNoticeSeen = "poisson|full";
  const readModelHtml = pf.modelSectionHTML(ev, analysis, analysis);
  assert(!readModelHtml.includes("Modèle à consulter"));
  pf.state.activeModelConfig = "full";
  pf.state.modelNoticeSeen = "full|full";
  assert(oddsHtml.includes("Over/Under buts"));
  assert(oddsHtml.includes("data-line=\"2.5\""));
  assert(oddsHtml.includes("data-line=\"1.5\""));
  assert(!oddsHtml.includes("data-line=\"3.5\""));
  pf.state.booksByEvent.set(ev.id, {
    observed_at: "2026-01-01T00:00:00Z",
    books: { winamax_fr: { title: "Winamax", home: 2.1, draw: 3.2, away: 4.2, over: 1.9, under: 2.1, line: 2.5, updated: "2026-01-01T00:00:00Z" } },
  });
  const oddsSnapshot = pf.oddsSnapshotForEvent(ev.id, "2026-01-01T00:00:00Z");
  assert.equal(oddsSnapshot.bookmakers["winamax_fr"].line, 2.5);
  assert.equal(oddsSnapshot.bookmakersObservedAt, "2026-01-01T00:00:00Z");
  pf.state.detailData.lineups = {
    confirmed: true,
    home: { formation: "4-3-3", missingPlayers: [{ player: { name: "Joueur absent" } }] },
    away: { formation: "4-4-2", missingPlayers: [] },
  };
  const compositionSnapshot = pf.compositionSnapshotForEvent(pf.state.detailData.lineups);
  assert.equal(compositionSnapshot.confirmed, true);
  assert.equal(compositionSnapshot.missingCount, 1);
  assert.equal(compositionSnapshot.missingNames[0], "Joueur absent");
  assert.equal(compositionSnapshot.homeFormation, "4-3-3");
  const compositionModelHtml = pf.modelSectionHTML(ev, analysis, analysis);
  assert(compositionModelHtml.includes("Absents confirmés"));
  assert(compositionModelHtml.includes("Joueur absent"));
  assert(compositionModelHtml.includes("class=\"composition-alert\""));
  assert(!compositionModelHtml.includes("<details open"));
  pf.state.detailData.lineups = null;
  const backtestHtml = pf.backtestHTML({
    status: "ok",
    predictionAudit: {
      total: 7, valid: 6, invalid: 1, postKickoff: 1, missingTimestamps: 0, detailsTruncated: false,
      details: [{ eventId: 7, match: "Home vs Away", reasons: ["apres_coup_envoi"], kickoff: "2026-01-07T00:00:00+00:00", consultedAt: "2026-01-07T01:00:00+00:00" }],
    },
    deployment: { recommendedConfig: "poisson", reason: "Gain validé sur le test" },
    train: { count: 4 },
    test: {
      count: 2,
      selectedConfig: "full",
      model: { n: 10, brier: 0.2, logLoss: 0.5, brierCi95: [0.1, 0.3] },
      market: { n: 8, brier: 0.3, logLoss: 0.6 },
      calibration: [{ lower: 0, upper: 0.2, n: 4, meanProbability: 0.1, observedRate: 0.25 }],
      ablation: { poisson: { n: 4, selected: { brier: 0.2 }, config: { brier: 0.3 }, deltaBrier: 0.1 } },
      byCompetition: { 17: { name: "Premier League", count: 2, model: { n: 4, brier: 0.2 }, market: { n: 4, brier: 0.3 } } },
      byBookmaker: { winamax_fr: { model: { n: 4, brier: 0.2 }, market: { n: 4, brier: 0.25 } } },
    },
    adjustmentAnalysis: [
      { key: "saison", label: "Saison", matches: 150, deltaBrier: 0.02, deltaLogLoss: 0.01, status: "ameliore", reason: "Gain Brier confirmé." },
      { key: "absences", label: "Absents", matches: 20, deltaBrier: null, deltaLogLoss: null, status: "indetermine", reason: "Pas assez de matchs." },
    ],
    coverage: { competitions: [{ name: "Premier League", predictions: 6, withOdds: 6, withXg: 6, withBookmakers: 2, withComposition: 4, withAbsences: 2, with1X2: 6, withBtts: 5, withOverUnder: 4, exploitable: 6, historicalStatus: "exploitable", lastCollectedAt: "2026-01-07T00:00:00+00:00", snapshots: 3, sofaSnapshots: 3, unibetSnapshots: 2, polymarketSnapshots: 1, coverageStatus: "données_locales" }] },
  });
  assert(backtestHtml.includes("Premier League"));
  assert(backtestHtml.includes("Couverture locale par compétition"));
  assert(backtestHtml.includes("Audit des champs et de l’historique"));
  assert(backtestHtml.includes("Exploitables"));
  assert(backtestHtml.includes("Dernière collecte"));
  assert(backtestHtml.includes("Exporter pour analyse externe"));
  assert(backtestHtml.includes("href=\"/api/backtest\""));
  assert(backtestHtml.includes("download=\"analyse_modele.json\""));
  assert(backtestHtml.includes("href=\"/api/predictions/export.csv\""));
  assert(backtestHtml.includes("Audit des prédictions"));
  assert(backtestHtml.includes("enregistrée après le coup d’envoi"));
  assert(backtestHtml.includes("Home vs Away"));
  assert(!backtestHtml.includes("<details open"));
  assert(backtestHtml.includes("full"));
  assert(backtestHtml.includes("Configuration active"));
  assert(backtestHtml.includes("Recommandation"));
  assert(backtestHtml.includes("Activer Poisson"));
  assert(backtestHtml.includes("Gain validé sur le test"));
  assert(pf.state.activeModelConfig === "full");
  assert(backtestHtml.includes("Unibet 2"));
  assert(backtestHtml.includes("Relevés"));
  assert(backtestHtml.includes("IC95 Brier"));
  assert(backtestHtml.includes("Calibration du modèle"));
  assert(backtestHtml.includes("Ablations hors échantillon"));
  assert(backtestHtml.includes("Validation des ajustements"));
  assert(backtestHtml.includes("Saison"));
  assert(backtestHtml.includes("aide"));
  assert(backtestHtml.includes("Absents"));
  assert(backtestHtml.includes("données insuffisantes"));
  assert(backtestHtml.includes("0,0200") || backtestHtml.includes("0.0200"));
  assert(backtestHtml.includes("Test par compétition"));
  assert(backtestHtml.includes("Cotes par bookmaker"));
  assert(backtestHtml.includes("winamax_fr"));
  assert(backtestHtml.includes("Avec books"));
  assert(backtestHtml.includes("Compositions"));
  assert(backtestHtml.includes("licences"));
  const insufficientHtml = pf.backtestHTML({ status: "insufficient_data", reason: "Pas assez de données", validPredictions: 2, predictionAudit: { total: 2, valid: 2, invalid: 0, postKickoff: 0, missingTimestamps: 0, details: [], detailsTruncated: false }, coverage: { competitions: [{ name: "Premier League", predictions: 2, withOdds: 1, withXg: 1, snapshots: 0, coverageStatus: "données_locales" }] } });
  assert(insufficientHtml.includes("Pas assez de données"));
  assert(insufficientHtml.includes("Premier League"));
  assert(insufficientHtml.includes("Audit des prédictions"));
  assert(insufficientHtml.includes("Exporter pour analyse externe"));
  assert(!insufficientHtml.includes("Validation des ajustements"));
  assert(!insufficientHtml.includes("<details open"));
  const dashboardKickoff = (Date.now() + 86400000) / 1000;
  const dashboardPrediction = {
    eventId: 999, kickoff: dashboardKickoff, settled: false, home: "Home", away: "Away",
    consultedAt: new Date().toISOString(), modelConfig: { activeConfig: "full" },
    probs: { full: {
      home: 0.5, draw: 0.2, away: 0.3, over25: 0.6, btts: 0.4,
      ou: { "1.5": { over: 0.8, under: 0.2 }, "2.5": { over: 0.6, under: 0.4 } },
    } },
    dataQuality: { homeXgCoverage: 5, awayXgCoverage: 5, homeMatches: 5, awayMatches: 5 },
    odds: {
      observedAt: new Date().toISOString(), home: 2.0, draw: 3.0, away: 4.0,
      ou25: { Over: 1.8, Under: 2.0 },
      ouLines: { "1.5": { Over: 1.2, Under: 3.0 }, "2.5": { Over: 1.8, Under: 2.0 } },
      btts: { Yes: 1.7, No: 2.1 },
    },
  };
  const dashboardOpportunities = pf.dashboardOpportunities([dashboardPrediction]);
  assert(dashboardOpportunities.length > 0);
  assert(dashboardOpportunities.some(item => item.candidate.key === "ou_2.5_over"));
  const legacyDashboardPrediction = { ...dashboardPrediction, dataQuality: null };
  assert.equal(pf.dashboardOpportunities([legacyDashboardPrediction]).length, 0);
  const lowQualityDashboardPrediction = { ...dashboardPrediction, dataQuality: { homeXgCoverage: 1, awayXgCoverage: 1, homeMatches: 5, awayMatches: 5 } };
  assert.equal(pf.dashboardOpportunities([lowQualityDashboardPrediction]).length, 0);
  const dashboardHtml = pf.globalDashboardHTML([dashboardPrediction], []);
  assert(dashboardHtml.includes("Tableau de bord global local"));
  assert(dashboardHtml.includes("Opportunités potentielles"));
  assert(dashboardHtml.includes("Home vs Away"));
  assert(!dashboardHtml.includes("<details open"));
  const excludedDashboardHtml = pf.globalDashboardHTML([legacyDashboardPrediction], []);
  assert(excludedDashboardHtml.includes("Données insuffisantes"));
  assert(excludedDashboardHtml.includes("exclues automatiquement"));
  assert(!excludedDashboardHtml.includes("À vérifier en priorité"));
  assert(!excludedDashboardHtml.includes("<details open"));
  const lateDashboardPrediction = { ...dashboardPrediction, odds: { ...dashboardPrediction.odds, observedAt: new Date((dashboardKickoff + 1) * 1000).toISOString() } };
  assert.equal(pf.dashboardOpportunities([lateDashboardPrediction]).length, 0);
  const lateConsultationPrediction = { ...dashboardPrediction, consultedAt: new Date((dashboardKickoff + 1) * 1000).toISOString() };
  assert.equal(pf.dashboardOpportunities([lateConsultationPrediction]).length, 0);
  const modelImportHtml = pf.modelImportSectionHTML();
  assert(modelImportHtml.includes("Collecte et import de données"));
  assert(modelImportHtml.includes("import_predictions_template.json"));
  assert(modelImportHtml.includes("IMPORT.md"));
  assert(modelImportHtml.includes("score brut seul"));
  assert(modelImportHtml.includes("CSV"));
  assert(!modelImportHtml.includes("<details open"));
  assert.deepEqual(pf.betsSectionIdsForTab("model"), ["betsModelSection", "modelImportSection", "backtestSection"]);
  assert.deepEqual(pf.betsSectionIdsForTab("history"), ["globalDashboardSection", "betsHistorySection", "exportsSection"]);
  assert(!pf.betsSectionIdsForTab("history").includes("betsBankrollSection"));
  assert.deepEqual(pf.betsSectionIdsForTab("bankroll"), ["betsBankrollSection", "betsOddsConfigSection"]);
  const previousDetailData = pf.state.detailData;
  const detailEv = { ...ev, referee: { id: 7, name: "Arbitre Test", games: 10, yellowCards: 20, redCards: 2 } };
  pf.state.detailData = {
    ...previousDetailData,
    ev: detailEv,
    weather: { temp: 20, precip: 10, code: 0, wind: 5, humidity: 50 },
  };
  const detailHtml = pf.detailSectionsHTML(pf.state.detailData);
  const refereeIndex = detailHtml.indexOf("Arbitre Test");
  const weatherIndex = detailHtml.indexOf("Météo au coup d'envoi");
  assert(refereeIndex >= 0);
  assert(weatherIndex > refereeIndex);
  pf.state.detailData = previousDetailData;
  console.log("multi-line render tests: OK");
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
