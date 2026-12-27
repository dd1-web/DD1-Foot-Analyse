const assert = require("assert");

const store = new Map();
global.localStorage = {
  get length() { return store.size; },
  key: index => [...store.keys()][index] || null,
  getItem: key => store.has(key) ? store.get(key) : null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
};

require("../app.js");

const pf = globalThis.__PF;
const mib = 1024 * 1024;

try {
  for (let i = 0; i < 4; i++) {
    store.set("pf_v1_" + i, JSON.stringify({ t: i, v: "x".repeat(5 * mib) }));
  }
  store.set("dd1_bets_v1", "keep");
  pf.enforceCacheBudget();
  let total = 0;
  for (const [key, raw] of store) {
    if (key.startsWith("pf_v1_")) total += (key.length + raw.length) * 2;
  }
  assert(total <= pf.CACHE_MAX_BYTES, "cache must stay below its budget");
  assert(!store.has("pf_v1_0"), "oldest cache entry must be evicted first");
  assert.equal(store.get("dd1_bets_v1"), "keep", "user data must not be evicted");

  store.set("dd1_bets_v1", "old");
  pf.safeLSSetMirror("dd1_bets_v1", "x".repeat(pf.MIRROR_MAX_BYTES / 2 + 1));
  assert(!store.has("dd1_bets_v1"), "oversized mirror must be removed");
  pf.safeLSSetMirror("dd1_bets_v1", "ok");
  assert.equal(pf.safeLSGetMirror("dd1_bets_v1"), "ok");
  store.set("dd1_bets_v1", "x".repeat(pf.MIRROR_MAX_BYTES / 2 + 1));
  assert.equal(pf.safeLSGetMirror("dd1_bets_v1"), null);
  assert(!store.has("dd1_bets_v1"), "oversized existing mirror must be ignored");

  console.log("storage budget tests: OK");
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
