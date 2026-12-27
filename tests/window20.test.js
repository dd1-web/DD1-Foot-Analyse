const assert = require("assert");

require("../app.js");

const { lambdasFor, modelSettingsForConfig, activeModelFor, state } = globalThis.__PF;

function analysis(recentXgf, olderXgf) {
  return {
    rows: Array.from({ length: 20 }, (_, index) => ({
      xgf: index < 5 ? recentXgf : olderXgf,
      xga: 1,
      oppStrength: 1,
    })),
    n: 20,
    xgCoverage: 20,
    avgXgf: 1,
    avgXga: 1,
    wAvgXgf: 1,
    wAvgXga: 1,
    seasonWAvgXgf: null,
    seasonWAvgXga: null,
    homeVenueN: 0,
    homeVenueWAvgXgf: null,
    homeVenueWAvgXga: null,
    awayVenueN: 0,
    awayVenueWAvgXgf: null,
    awayVenueWAvgXga: null,
  };
}

const home = analysis(3, 0.5);
const away = analysis(1, 1);
const base = lambdasFor(home, away, { useWeighted: true, window: 20 });
const boosted = lambdasFor(home, away, { useWeighted: true, window: 20, recentBoost: true, recentWeight: 0.65 });
assert(base && boosted);
assert(boosted.home > base.home);

const shortAnalysis = { ...home, rows: home.rows.slice(0, 5), n: 5 };
assert.equal(lambdasFor(shortAnalysis, away, { useWeighted: true, window: 20, recentBoost: true }), null);

const settings = modelSettingsForConfig("fenetre20");
assert.equal(settings.lambda.window, 20);
assert.equal(settings.lambda.recentBoost, true);
assert.equal(settings.lambda.recentWeight, 0.65);

const ev = { id: 1, startTimestamp: 2000, homeTeam: { id: 1 }, awayTeam: { id: 2 } };
state.activeModelConfig = "fenetre20";
state.backtestReport = { deployment: { status: "validated", recommendedConfig: "fenetre20" } };
state.detailData = { ev, homeAnalysis20: home, awayAnalysis20: away };
assert(activeModelFor(shortAnalysis, away, { ev }));
state.detailData = { ev, homeAnalysis20: shortAnalysis, awayAnalysis20: away };
assert.equal(activeModelFor(shortAnalysis, away, { ev }), null);

console.log("window 20 tests: OK");
