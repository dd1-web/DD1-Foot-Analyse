const assert = require("assert");

const store = new Map();
global.localStorage = {
  getItem: key => store.has(key) ? store.get(key) : null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
};

require("../app.js");

const pf = globalThis.__PF;
const defaultOrder = ["globalDashboardSection", "betsHistorySection"];
const reversedOrder = ["betsHistorySection", "globalDashboardSection"];

try {
  pf.state.historySectionOrder = null;
  assert.deepEqual(pf.readHistorySectionOrder(), defaultOrder);
  assert.deepEqual(
    pf.normalizeHistorySectionOrder(["betsHistorySection", "unknown", "globalDashboardSection", "betsHistorySection"]),
    reversedOrder,
  );
  assert.deepEqual(pf.moveHistorySection("globalDashboardSection", "up"), defaultOrder);
  assert.deepEqual(pf.moveHistorySection("globalDashboardSection", "down"), reversedOrder);
  assert.deepEqual(JSON.parse(store.get("pf_history_section_order")), reversedOrder);

  pf.state.historySectionOrder = null;
  assert.deepEqual(pf.readHistorySectionOrder(), reversedOrder);
  assert.deepEqual(pf.moveHistorySection("globalDashboardSection", "up"), defaultOrder);

  store.set("pf_history_section_order", "{invalid");
  pf.state.historySectionOrder = null;
  assert.deepEqual(pf.readHistorySectionOrder(), defaultOrder);

  const controls = pf.historyReorderControlsHTML("globalDashboardSection", "tableau de bord");
  assert(controls.includes("data-move-history-section=\"globalDashboardSection\""));
  assert(controls.includes("data-direction=\"up\""));
  assert(controls.includes("disabled"));
  const dashboard = pf.globalDashboardHTML([], []);
  assert(dashboard.includes("history-reorder-controls"));
  assert(!dashboard.includes("<details open"));

  console.log("history section order tests: OK");
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
