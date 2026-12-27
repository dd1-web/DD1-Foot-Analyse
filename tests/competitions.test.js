const assert = require("assert");

require("../app.js");

async function main() {
  const pf = globalThis.__PF;
  const originalCompetitions = pf.COMPETITIONS.slice();
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => ({
      ok: true,
      json: async () => [
        { tid: 1, name: "Compétition active", enabled: true },
        { tid: 2, name: "Compétition désactivée", enabled: false },
      ],
    });
    await pf.loadCompetitionsConfig();
    assert.deepEqual(pf.COMPETITIONS.map(c => c.tid), [1]);
    assert.equal(pf.COMPETITIONS[0].name, "Compétition active");
  } finally {
    pf.COMPETITIONS.splice(0, pf.COMPETITIONS.length, ...originalCompetitions);
    global.fetch = originalFetch;
  }
  console.log("competitions configuration tests: OK");
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
