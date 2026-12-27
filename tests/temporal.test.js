const assert = require("assert");

require("../app.js");

const { finishedEventsBefore, hasSufficientData, isPreMatchEvent } = globalThis.__PF;
const now = Date.now();
const future = {
  id: 1,
  startTimestamp: (now + 3600000) / 1000,
  status: { type: "notstarted" },
};

assert.equal(isPreMatchEvent(future, now), true);
assert.equal(isPreMatchEvent({ ...future, startTimestamp: (now - 1000) / 1000 }, now), false);
assert.equal(isPreMatchEvent({ ...future, status: { type: "finished" } }, now), false);
assert.equal(isPreMatchEvent({ ...future, startTimestamp: null }, now), false);

const events = [
  { id: 1, startTimestamp: 100, status: { type: "finished" } },
  { id: 2, startTimestamp: 200, status: { type: "finished" } },
  { id: 3, startTimestamp: 300, status: { type: "finished" } },
  { id: 4, startTimestamp: 400, status: { type: "notstarted" } },
  { id: 5, startTimestamp: 150, status: { type: "inprogress" } },
];
assert.deepEqual(finishedEventsBefore(events, 250).map(ev => ev.id), [1, 2]);
assert.deepEqual(finishedEventsBefore(events).map(ev => ev.id), [1, 2, 3]);
assert.deepEqual(finishedEventsBefore(null, 250), []);
assert.equal(hasSufficientData(null), false);
assert.equal(hasSufficientData(undefined), false);
assert.equal(hasSufficientData({ coverage: 0.4, nHome: 10, nAway: 10 }), false);
assert.equal(hasSufficientData({ coverage: 0.8, nHome: 4, nAway: 10 }), false);
assert.equal(hasSufficientData({ coverage: 0.5, nHome: 5, nAway: 5 }), true);

console.log("temporal integrity tests: OK");
