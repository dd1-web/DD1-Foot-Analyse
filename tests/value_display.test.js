const assert = require("assert");

require("../app.js");

const pf = globalThis.__PF;
const quality = { coverage: 1, nHome: 5, nAway: 5 };
const candidate = (key, label, p, edge, ev) => ({
  key, label, short: label, p, dec: 2.5, fair: p - edge, edge, ev,
});

const low = candidate("1", "Victoire Casa Pia (1)", 0.44, 0.128, 0.32);
const lowDraw = candidate("N", "Match nul (N)", 0.49, 0.12, 0.3);
const high = candidate("ou_2.5_over", "Plus de 2,5 buts", 0.56, 0.11, 0.4);
const highBtts = candidate("btts", "Les 2 équipes marquent (oui)", 0.56, 0.1, 0.4);
const boundary = candidate("2", "Victoire extérieur (2)", 0.5, 0.1, 0.25);
const html = pf.verdictBanner([low, lowDraw, high, highBtts, boundary], quality);
assert(html.includes("56 %"));
assert(html.includes("50 %"));
assert(html.includes("Plus de 2,5 buts"));
assert(html.includes("Les 2 équipes marquent (oui)"));
assert(html.includes("Victoire extérieur (2)"));
assert(!html.includes("44 %"));
assert(!html.includes("49 %"));
assert(!html.includes("Victoire Casa Pia"));
assert(!html.includes("Match nul (N)"));
assert(html.includes("probabilités modèle ≥ 50 %"));
assert(html.includes("restent enregistrées pour le backtest"));
assert(!html.includes("<details open"));

const lowOnlyHtml = pf.verdictBanner([low], quality);
assert(lowOnlyHtml.includes("aucune n’atteint 50 %"));
assert(lowOnlyHtml.includes("restent enregistrées pour le backtest"));
assert(!lowOnlyHtml.includes("Victoire Casa Pia"));

const now = Date.now();
const observedAt = new Date(now - 1000).toISOString();
const prediction = {
  eventId: 123456,
  kickoff: (now + 86400000) / 1000,
  settled: false,
  home: "Home",
  away: "Away",
  consultedAt: observedAt,
  modelConfig: { activeConfig: "full" },
  probs: { full: {
    home: 0.44, draw: 0.1, away: 0.46, over25: 0.56, btts: 0.4,
    ou: {
      "1.5": { over: 0.8, under: 0.2 },
      "2.5": { over: 0.56, under: 0.44 },
    },
  } },
  dataQuality: { homeXgCoverage: 5, awayXgCoverage: 5, homeMatches: 5, awayMatches: 5 },
  odds: {
    observedAt,
    home: 3, draw: 4, away: 2,
    ou25: { Over: 2.08, Under: 1.8 },
    ouLines: {
      "1.5": { Over: 1.2, Under: 3 },
      "2.5": { Over: 2.08, Under: 1.8 },
    },
    btts: { Yes: 1.7, No: 2.1 },
  },
};
const opportunities = pf.predictionOpportunities(prediction, now);
assert(opportunities.length > 0);
assert(opportunities.every(item => item.p >= 0.5));
assert(!opportunities.some(item => item.key === "1"));
assert(opportunities.some(item => item.key === "ou_2.5_over"));
assert.equal(prediction.probs.full.home, 0.44);

console.log("value display tests: OK");
