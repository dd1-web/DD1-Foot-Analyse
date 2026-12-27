const assert = require("assert");

const store = new Map();
global.localStorage = {
  getItem: key => store.has(key) ? store.get(key) : null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
};

require("../app.js");

const pf = globalThis.__PF;
const defaultOrder = ["globalDashboardSection", "betsHistorySection", "exportsSection"];
const reorderedOrder = ["betsHistorySection", "globalDashboardSection", "exportsSection"];

try {
  pf.state.historySectionOrder = null;
  assert.deepEqual(pf.readHistorySectionOrder(), defaultOrder);
  assert.deepEqual(
    pf.normalizeHistorySectionOrder(["betsHistorySection", "unknown", "globalDashboardSection", "betsHistorySection"]),
    reorderedOrder,
  );
  assert.deepEqual(pf.moveHistorySection("globalDashboardSection", "up"), defaultOrder);
  assert.deepEqual(pf.moveHistorySection("globalDashboardSection", "down"), reorderedOrder);
  assert.deepEqual(JSON.parse(store.get("pf_history_section_order")), reorderedOrder);

  pf.state.historySectionOrder = null;
  assert.deepEqual(pf.readHistorySectionOrder(), reorderedOrder);
  assert.deepEqual(pf.moveHistorySection("globalDashboardSection", "up"), defaultOrder);
  assert.deepEqual(
    pf.moveHistorySection("exportsSection", "up"),
    ["globalDashboardSection", "exportsSection", "betsHistorySection"],
  );
  assert.deepEqual(pf.moveHistorySection("exportsSection", "down"), defaultOrder);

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
  const exportsHtml = pf.exportsSectionHTML([{ id: "bet" }], [{ eventId: 1 }]);
  assert(exportsHtml.includes("id=\"exportsSection\""));
  assert(exportsHtml.includes("href=\"/api/bets/export.csv\""));
  assert(exportsHtml.includes("href=\"/api/predictions/export.csv\""));
  assert(!exportsHtml.includes("<details open"));
  assert(!pf.exportsSectionHTML([], []).includes("href=\"/api/bets/export.csv\""));

  console.log("history section order tests: OK");
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
