const assert = require("assert");

require("../app.js");

const pf = globalThis.__PF;
const html = pf.backtestReliabilityHTML([{
  key: "1x2",
  label: "1X2",
  matches: 150,
  verdictMatches: 150,
  status: "ok",
  full: { n: 450, brier: 0.2, logLoss: 0.5 },
  fenetre20: { n: 450, brier: 0.3, logLoss: 0.6 },
  fullVerdictAccuracy: 0.8,
  fenetre20VerdictAccuracy: 0.6,
  preferred: "full",
  fullCalibration: [{ lower: 0, upper: 0.2, n: 10, observedRate: 0.1 }],
  fenetre20Calibration: [],
}]);

assert(html.includes("Fiabilité par marché"));
assert(html.includes("1X2"));
assert(html.includes("150"));
assert(html.includes("80 %"));
assert(html.includes("60 %"));
assert(html.includes("Brier 0.200"));
assert(html.includes("Calibration"));
assert(!html.includes("<details open"));
assert.equal(pf.backtestReliabilityHTML([]), "");
assert.equal(pf.backtestReliabilityHTML(null), "");

console.log("market reliability tests: OK");
