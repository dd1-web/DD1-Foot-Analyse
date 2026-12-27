const assert = require("assert");

const store = new Map();
global.localStorage = {
  getItem: key => store.has(key) ? store.get(key) : null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
};

const response = (status, value) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => value,
});

const playerEvents = (firstId, minutes = 90) => ({
  events: Array.from({ length: 5 }, (_, index) => ({
    id: firstId + index,
    startTimestamp: 1800000000 - (index + 1) * 86400,
    status: { type: "finished" },
    statistics: { minutesPlayed: minutes },
  })),
});

const fetchCalls = [];
global.fetch = async url => {
  const target = String(url);
  fetchCalls.push(target);
  if (target.includes("/player/101/events/last/0")) return response(200, playerEvents(1001));
  if (target.includes("/player/102/events/last/0")) return response(200, playerEvents(2001));
  if (target.includes("/player/304/events/last/0")) return response(200, { events: playerEvents(7001).events.slice(0, 3) });
  if (target.includes("/team/1/events/last/0")) return response(200, { events: playerEvents(1001).events });
  if (target.includes("/team/2/events/last/0")) return response(200, { events: playerEvents(2001).events });
  if (target.includes("/team/502/events/last/0")) return response(200, { events: playerEvents(7001).events });
  if (target.includes("/player/303/events/last/0")) {
    return response(200, { events: Array.from({ length: 10 }, (_, index) => {
      const rowIndex = index * 2;
      return {
        id: 6000 + rowIndex,
        startTimestamp: 1800000000 - (20 - rowIndex) * 86400,
        status: { type: "finished" },
        statistics: { minutesPlayed: 90 },
      };
    }) });
  }
  if (target.includes("/lineups")) return response(200, { confirmed: true, home: { missingPlayers: [] }, away: { missingPlayers: [] } });
  return response(404, {});
};

require("../app.js");

const pf = globalThis.__PF;

const analysis = {
  rows: [], n: 5, xgCoverage: 5,
  avgXgf: 1.4, avgXga: 1.1, wAvgXgf: 1.5, wAvgXga: 1.2,
  seasonWAvgXgf: 1.3, seasonWAvgXga: 1.0,
  homeVenueN: 3, homeVenueWAvgXgf: 1.6, homeVenueWAvgXga: 1.1,
  awayVenueN: 3, awayVenueWAvgXgf: 1.2, awayVenueWAvgXga: 1.3,
};

function finishedEvent(id, timestamp, minutes) {
  return { id, startTimestamp: timestamp, status: { type: "finished" }, statistics: { minutesPlayed: minutes } };
}

async function main() {
  pf.state.activeModelConfig = "avecAbsents";
  pf.state.backtestReport = null;
  assert.equal(pf.activeModelConfig(), "full");
  pf.state.backtestReport = { deployment: { status: "validated", recommendedConfig: "avecAbsents" } };
  assert.equal(pf.activeModelConfig(), "avecAbsents");
  pf.state.activeModelConfig = "full";
  pf.state.backtestReport = null;

  const kickoff = 1800000000;
  const lowMinutes = [90, 90, 90, 67, 0];
  const highMinutes = [90, 90, 90, 68, 0];
  const lowData = { events: lowMinutes.map((minutes, index) => finishedEvent(3000 + index, kickoff - (index + 1) * 86400, minutes)) };
  const highData = { events: highMinutes.map((minutes, index) => finishedEvent(4000 + index, kickoff - (index + 1) * 86400, minutes)) };
  const lowImpact = pf.playerImpactFromEvents(lowData, 10, kickoff);
  const highImpact = pf.playerImpactFromEvents(highData, 10, kickoff);
  assert.equal(lowImpact.significant, false);
  assert.equal(highImpact.significant, true);
  assert.equal(lowImpact.possibleMinutes, 450);
  assert.equal(pf.playerImpactFromEvents({ events: lowData.events.slice(0, 4) }, 10, kickoff).status, "insufficient_history");
  const teamImpact = await pf.loadPlayerImpact(304, kickoff, 502);
  assert.equal(teamImpact.matches, 5);
  assert.equal(teamImpact.minutes, 270);
  assert.equal(teamImpact.significant, false);

  const rows = Array.from({ length: 20 }, (_, index) => ({
    eventId: index + 1,
    date: (index + 1) * 86400,
    played: index % 2 === 0,
    xgf: index % 2 === 0 ? 2 : 0,
    xga: index % 2 === 0 ? 1 : 2,
  }));
  const trained = pf.trainWoyImpact(rows.slice().reverse(), 20);
  assert.equal(trained.validated, true);
  assert.equal(trained.trainRows, 14);
  assert.equal(trained.testRows, 6);
  assert.equal(trained.modelMaE, 0);
  assert.equal(trained.deltaXgf, 0.5);
  assert.equal(trained.deltaXga, 0.5);
  assert.equal(pf.trainWoyImpact(rows.slice(0, 9), 20).status, "insufficient_data");

  const woyKickoff = 1800000000;
  const woyTeamRows = Array.from({ length: 20 }, (_, index) => ({
    eventId: 6000 + index,
    date: woyKickoff - (20 - index) * 86400,
    xgf: index % 2 === 0 ? 2 : 0,
    xga: index % 2 === 0 ? 1 : 2,
  }));
  pf.state.xgAllByTeam.set(`501_${woyKickoff}`, woyTeamRows);
  const woyImpact = await pf.loadPlayerWoy(303, 501, woyKickoff);
  assert.equal(woyImpact.rows, 20);
  assert.equal(woyImpact.validated, true);
  assert(woyImpact.withXgf > woyImpact.withoutXgf);

  const missing = {
    count: 2,
    names: ["Absent A", "Absent B"],
    confirmed: true,
    players: [
      { id: 101, name: "Absent A", fullName: "Absent A", side: "home", description: "blessure" },
      { id: 102, name: "Absent B", fullName: "Absent B", side: "away", description: "suspension" },
    ],
  };
  const absenceEvent = { id: 77, startTimestamp: kickoff, homeTeam: { id: 1, name: "Home" }, awayTeam: { id: 2, name: "Away" } };
  const impact = await pf.loadAbsenceImpact(absenceEvent, missing);
  assert.equal(impact.significantCount, 2);
  const playerCalls = fetchCalls.filter(url => url.includes("/events/last/0")).length;
  await pf.loadAbsenceImpact(absenceEvent, missing);
  assert.equal(fetchCalls.filter(url => url.includes("/events/last/0")).length, playerCalls);

  pf.state.absenceImpactByEvent.set(77, { significantCount: 2, significant: [{ name: "Absent A" }, { name: "Absent B" }] });
  assert(pf.absenceBadgeHTML(absenceEvent, missing).includes("absent-alert"));
  pf.state.absenceImpactByEvent.set(77, { significantCount: 1, significant: [{ name: "Absent A" }] });
  assert(!pf.absenceBadgeHTML(absenceEvent, missing).includes("absent-alert"));

  pf.state.eventsById.set(77, absenceEvent);
  pf.state.missingByEvent.set(77, missing);
  pf.state.absenceImpactByEvent.set(77, {
    players: missing.players.map(player => ({ ...player, impact: { minutes: 338, possibleMinutes: 450, percentage: 338 / 450 } })),
  });
  const dashboard = pf.absenceDashboardHTML(77);
  assert(dashboard.includes("Home vs Away"));
  assert(dashboard.includes("Absent A"));
  assert(dashboard.includes("338 min / 450"));
  assert(!dashboard.includes("<details open"));

  const beforeSkipped = fetchCalls.length;
  const skipped = await pf.loadAbsenceImpact({ ...absenceEvent, id: 78 }, { ...missing, count: 1, players: missing.players.slice(0, 1) });
  assert.equal(skipped.status, "not_required");
  assert.equal(fetchCalls.length, beforeSkipped);

  const predictionEvent = {
    id: 99,
    startTimestamp: Date.now() / 1000 + 86400,
    status: { type: "notstarted" },
    homeTeam: { id: 1, name: "Home", shortName: "H" },
    awayTeam: { id: 2, name: "Away", shortName: "A" },
  };
  pf.state.missingByEvent.set(99, { count: 0, names: [], players: [], confirmed: true });
  await pf.recordPredictionForEvent({ ev: predictionEvent, homeAnalysis: analysis, awayAnalysis: analysis, lineups: null });
  const saved = JSON.parse(store.get("dd1_predictions_v1"));
  assert.equal(saved.predictions.length, 1);
  assert.equal(typeof saved.predictions[0].probs.full.home, "number");
  assert.equal(saved.predictions[0].absenceImpact.status, "not_required");

  console.log("absence impact/model tests: OK");
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
