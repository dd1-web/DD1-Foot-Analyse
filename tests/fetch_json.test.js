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

let calls = 0;
global.fetch = async () => {
  calls += 1;
  return response(200, { value: "fresh" });
};

require("../app.js");

async function main() {
  const pf = globalThis.__PF;
  const url = "https://example.test/cache";

  await pf.fetchJSON(url, { ttl: 600000 });
  await pf.fetchJSON(url, { ttl: 600000 });
  assert.equal(calls, 1, "fresh cache must avoid a second request");

  store.set("pf_v1_" + url, JSON.stringify({
    t: Date.now() - 600001,
    v: { value: "stale" },
  }));
  global.fetch = async () => {
    calls += 1;
    return response(403, {});
  };

  assert.deepEqual(
    await pf.fetchJSON(url, { ttl: 600000 }),
    { value: "stale" },
    "expired cache must survive a 403",
  );
  assert.equal(calls, 2);
  assert.deepEqual(
    await pf.fetchJSON(url, { ttl: 600000 }),
    { value: "stale" },
  );
  assert.equal(calls, 2, "backoff must prevent another request");
  await assert.rejects(
    pf.fetchJSON(url, { ttl: 600000, bypass: true }),
    err => err.code === "backoff",
  );
  assert.equal(calls, 2, "bypass must not override active backoff");

  const limitedUrl = "https://example.test/limited";
  global.fetch = async () => {
    calls += 1;
    return response(429, {});
  };
  await assert.rejects(pf.fetchJSON(limitedUrl), /HTTP 429/);
  const callsAfter429 = calls;
  await assert.rejects(
    pf.fetchJSON(limitedUrl),
    err => err.code === "backoff",
  );
  assert.equal(calls, callsAfter429, "429 must activate backoff");

  const bypassUrl = "https://example.test/bypass";
  global.fetch = async () => {
    calls += 1;
    return response(200, { value: "bypassed" });
  };
  await pf.fetchJSON(bypassUrl, { ttl: 600000, bypass: true });
  global.fetch = async () => {
    calls += 1;
    throw new Error("unexpected request");
  };
  assert.deepEqual(
    await pf.fetchJSON(bypassUrl, { ttl: 600000 }),
    { value: "bypassed" },
  );
  assert.equal(calls, callsAfter429 + 1, "successful bypass must update the cache");

  console.log("fetchJSON cache/backoff tests: OK");
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
