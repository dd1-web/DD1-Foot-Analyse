const assert = require("assert");

const store = new Map();
global.localStorage = {
  getItem: key => store.has(key) ? store.get(key) : null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
};

require("../app.js");

const pf = globalThis.__PF;

function decision(overrides = {}) {
  return {
    status: "validated",
    action: "activate",
    fromConfig: "full",
    toConfig: "poisson",
    reason: "gain validé",
    totalMatches: 500,
    testMatches: 150,
    deltaBrier: -0.02,
    deltaLogLoss: -0.01,
    ...overrides,
  };
}

function report(autoEvolution) {
  return { validPredictions: 500, test: { count: 150 }, autoEvolution };
}

async function useSettings(settings) {
  store.set("dd1_bets_v1", JSON.stringify({ settings, bets: [] }));
  await pf.loadBetsData();
}

async function main() {
  await useSettings({ activeModelConfig: "full", autoEvolution: true, modelEvolution: [] });
  const activation = decision();
  assert.equal(await pf.applyAutomaticEvolution(report(activation)), true);
  assert.equal(pf.state.activeModelConfig, "poisson");
  let saved = JSON.parse(store.get("dd1_bets_v1"));
  assert.equal(saved.settings.activeModelConfig, "poisson");
  assert.equal(saved.settings.modelEvolution.length, 1);
  assert.equal(saved.settings.modelEvolution[0].from, "full");
  assert.equal(saved.settings.modelEvolution[0].to, "poisson");

  assert.equal(await pf.applyAutomaticEvolution(report(activation)), false);
  assert.equal(JSON.parse(store.get("dd1_bets_v1")).settings.modelEvolution.length, 1);

  const rollback = decision({ action: "rollback", fromConfig: "poisson", toConfig: "full" });
  assert.equal(await pf.applyAutomaticEvolution(report(rollback)), true);
  assert.equal(pf.state.activeModelConfig, "full");
  saved = JSON.parse(store.get("dd1_bets_v1"));
  assert.equal(saved.settings.modelEvolution.length, 2);
  assert.equal(saved.settings.modelEvolution[1].action, "rollback");

  await useSettings({ activeModelConfig: "full", autoEvolution: true, modelEvolution: [] });
  const absenceActivation = decision({ toConfig: "avecAbsents", candidateTestMatches: 150 });
  assert.equal(await pf.applyAutomaticEvolution(report(absenceActivation)), true);
  assert.equal(pf.state.activeModelConfig, "avecAbsents");
  assert.equal(pf.activeModelConfig(), "avecAbsents");
  saved = JSON.parse(store.get("dd1_bets_v1"));
  assert.equal(saved.settings.activeModelValidation.config, "avecAbsents");
  const absenceRollback = decision({ action: "rollback", fromConfig: "avecAbsents", toConfig: "full" });
  assert.equal(await pf.applyAutomaticEvolution(report(absenceRollback)), true);
  assert.equal(pf.state.activeModelConfig, "full");
  assert.equal(JSON.parse(store.get("dd1_bets_v1")).settings.activeModelValidation, null);

  await useSettings({ activeModelConfig: "full", autoEvolution: true, modelEvolution: [] });
  assert.equal(await pf.applyAutomaticEvolution(report(decision({ toConfig: "avecAbsents", candidateTestMatches: 149 }))), false);
  assert.equal(pf.state.activeModelConfig, "full");
  assert.equal(await pf.applyAutomaticEvolution(report(decision({ toConfig: "avecAbsents", candidateTestMatches: undefined }))), false);
  assert.equal(pf.state.activeModelConfig, "full");

  await useSettings({ activeModelConfig: "full", autoEvolution: false, modelEvolution: [] });
  assert.equal(await pf.applyAutomaticEvolution(report(activation)), false);
  assert.equal(pf.state.activeModelConfig, "full");

  await useSettings({ activeModelConfig: "full", autoEvolution: true, modelEvolution: [] });
  assert.equal(await pf.applyAutomaticEvolution(report(decision({ status: "insufficient_data", action: "none" }))), false);
  assert.equal(pf.state.activeModelConfig, "full");

  await useSettings({ activeModelConfig: "full", autoEvolution: true, modelEvolution: [] });
  const windowActivation = decision({ toConfig: "fenetre20", candidateTestMatches: 150 });
  assert.equal(await pf.applyAutomaticEvolution(report(windowActivation)), true);
  assert.equal(pf.state.activeModelConfig, "fenetre20");
  assert.equal(pf.activeModelConfig(), "fenetre20");
  saved = JSON.parse(store.get("dd1_bets_v1"));
  assert.equal(saved.settings.activeModelValidation.config, "fenetre20");

  await useSettings({ activeModelConfig: "full", autoEvolution: true, modelEvolution: [] });
  assert.equal(await pf.applyAutomaticEvolution(report(decision({ toConfig: "fenetre20", candidateTestMatches: 149 }))), false);
  assert.equal(pf.state.activeModelConfig, "full");

  const automaticHtml = pf.backtestHTML({
    status: "insufficient_data",
    reason: "test",
    validPredictions: 0,
    predictionAudit: { total: 0, valid: 0, invalid: 0, postKickoff: 0, missingTimestamps: 0, details: [], detailsTruncated: false },
    coverage: { competitions: [] },
    deployment: { status: "insufficient_data", recommendedConfig: "poisson", reason: "test" },
    autoEvolution: { status: "insufficient_data" },
  });
  assert(!automaticHtml.includes("data-activate-model"));

  console.log("automatic evolution tests: OK");
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
