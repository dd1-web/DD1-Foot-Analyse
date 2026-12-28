const assert = require("assert");

require("../app.js");

const pf = globalThis.__PF;
const model = pf.poissonModel(1.5, 1.2);

for (const line of ["1.5", "2.5", "3.5"]) {
  assert.equal(typeof model.over[line], "number");
  assert(model.over[line] >= 0 && model.over[line] <= 1);
}
assert(model.over["1.5"] >= model.over["2.5"]);
assert(model.over["2.5"] >= model.over["3.5"]);
assert.equal(model.over25, model.over["2.5"]);
assert.equal(pf.modelOuProbability(model, "1.5", "under"), 1 - model.over["1.5"]);
assert.equal(pf.modelOuProbability(model, null, "over"), null);
assert(Math.abs(pf.kellyQuarter(0.4, 5, 0.125) - 0.015625) < 1e-12);
assert(Math.abs(pf.kellyQuarter(0.4, 3, 0.125) - 0.0125) < 1e-12);
assert(Math.abs(pf.kellyQuarter(0.9, 10, 0.125) - 0.04) < 1e-12);
assert.equal(Math.round(pf.kellyQuarter(0.4, 5, 0.125) * 766.34), 12);
assert.equal(pf.kellyQuarter(0.4, 2, 0.125), null);
const openBet = { status: "open", stake: 24, pnl: null };
assert.equal(pf.currentBankroll([openBet], 1000), 976);
assert.equal(Math.round(pf.kellyQuarter(0.4, 5, 0.125) * pf.currentBankroll([openBet], 1000)), 15);
assert.equal(pf.currentBankroll([], 1000), 1000);
assert.equal(pf.currentBankroll([{ ...openBet, status: "win", pnl: 96 }], 1000), 1096);
assert.equal(pf.currentBankroll([{ ...openBet, status: "loss", pnl: -24 }], 1000), 976);
assert.equal(pf.currentBankroll([
  { status: "win", stake: 10, pnl: 40 },
  { status: "loss", stake: 20, pnl: -20 },
  openBet,
], 1000), 996);

const parsed = pf.parseOdds({
  markets: [
    { marketGroup: "1X2", marketPeriod: "Full-time", choices: [
      { name: "1", decimalValue: "2.0" },
      { name: "X", decimalValue: "3.0" },
      { name: "2", decimalValue: "4.0" },
    ] },
    ...["1.5", "2.5", "3.5"].map(line => ({
      marketGroup: "Match goals",
      marketPeriod: "Full-time",
      choiceGroup: line,
      choices: [
        { name: "Over", decimalValue: "1.8", change: -1 },
        { name: "Under", decimalValue: "2.1", change: 2 },
      ],
    })),
  ],
});
assert.deepEqual(Object.keys(parsed.ouLines), ["1.5", "2.5", "3.5"]);
assert.deepEqual(Object.keys(pf.visibleOuLinesOf(parsed)), ["1.5", "2.5"]);
assert(pf.isRecordableOuMarket("ou", 1.5));
assert(pf.isRecordableOuMarket("ou", 2.5));
assert(!pf.isRecordableOuMarket("ou", 3.5));
assert(pf.isRecordableOuMarket("over25", null));
assert.equal(parsed.ou25, parsed.ouLines["2.5"]);
assert.equal(parsed.change.ou_Over, -1);
assert.equal(parsed.change["ou_3.5_Under"], 2);

const candidates = pf.modelCandidates({
  homeTeam: { name: "Home", shortName: "H" },
  awayTeam: { name: "Away", shortName: "A" },
}, model, parsed);
assert(candidates.some(c => c.key === "ou_1.5_over"));
assert(candidates.some(c => c.key === "ou_1.5_under"));
assert(candidates.some(c => c.key === "ou_2.5_over"));
assert(candidates.some(c => c.key === "ou_2.5_under"));
assert(!candidates.some(c => c.key === "ou_3.5_over"));
assert.deepEqual(pf.candToRecord(candidates.find(c => c.key === "ou_2.5_over")), {
  market: "ou", sel: "over", line: "2.5",
});

const bet = { market: "ou", line: 1.5, selection: "over", stake: 10, odd: 2 };
assert.equal(pf.betOutcome(bet, 2, 0).status, "win");
assert.equal(pf.betOutcome(bet, 1, 0).status, "loss");
assert.equal(pf.betOutcome({ ...bet, selection: "under" }, 1, 0).status, "win");
assert.equal(pf.betOutcome({ ...bet, line: 2.5 }, 2, 0).status, "loss");
assert.equal(pf.betOutcome({ market: "over25", selection: "over", stake: 10, odd: 2 }, 2, 1).status, "win");
assert.equal(pf.betOutcome({ ...bet, line: null }, 2, 0), null);
assert.equal(pf.marketLabel("ou", 1.5), "Over/Under 1,5");
assert.equal(pf.marketLabel("ou_3.5"), "Over/Under 3,5");

const predictionProbs = {
  home: 0.4, draw: 0.3, away: 0.3, over25: 0.5, btts: 0.4,
  ou: { "1.5": { over: 0.8, under: 0.2 }, "2.5": { over: 0.5, under: 0.5 } },
};
assert(pf.predictionIssues(predictionProbs).includes("ou_1.5_over"));
assert.equal(pf.predictionProbabilityForIssue(predictionProbs, "ou_1.5_under"), 0.2);
assert.equal(pf.predictionResultForIssue({}, "ou_1.5_over", 2), 1);
assert.equal(pf.predictionResultForIssue({}, "ou_1.5_under", 2), 0);
assert.equal(pf.predictionResultForIssue({ over25: 1 }, "over25", 3), 1);

console.log("over/under tests: OK");
