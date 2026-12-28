/* DD1 Foot Analyse — aide à la décision paris sportifs (xG, occasions, absents, cotes live)
   Source : SofaScore API publique (CORS ouvert). Aucune clé requise. */

"use strict";

/* ================= Configuration ================= */
/* En http(s) : relais local /api -> server.py relaie vers SofaScore côté téléphone
   (évite les blocages anti-robot 403 qui touchent les appels directs du navigateur).
   En file:// : accès direct à l'API publique. */
const API = (typeof location !== "undefined" && (location.protocol === "http:" || location.protocol === "https:"))
  ? "/api/v1"
  : "https://www.sofascore.com/api/v1";

/* Championnats domestiques (9) + coupes d'Europe */
const COMPETITIONS = [
  { tid: 17,    name: "Premier League",            short: "PL",   country: "Angleterre", color: "#c026d3" },
  { tid: 8,     name: "LaLiga",                    short: "LL",   country: "Espagne",    color: "#f97316" },
  { tid: 35,    name: "Bundesliga",                short: "BL",   country: "Allemagne",  color: "#ef4444" },
  { tid: 23,    name: "Serie A",                   short: "SA",   country: "Italie",     color: "#3b82f6" },
  { tid: 34,    name: "Ligue 1",                   short: "L1",   country: "France",     color: "#a78bfa" },
  { tid: 37,    name: "Eredivisie",                short: "ERE",  country: "Pays-Bas",   color: "#facc15" },
  { tid: 18,    name: "Championship",              short: "CH",   country: "Angleterre", color: "#a3e635" },
  { tid: 238,   name: "Liga Portugal",             short: "POR",  country: "Portugal",   color: "#10b981" },
  { tid: 52,    name: "Süper Lig",                 short: "TUR",  country: "Turquie",    color: "#f43f5e" },
  { tid: 7,     name: "Ligue des Champions",       short: "UCL",  country: "Europe",     color: "#6366f1" },
  { tid: 679,   name: "Ligue Europa",              short: "UEL",  country: "Europe",     color: "#fb923c" },
  { tid: 17015, name: "Ligue Conférence",          short: "UECL", country: "Europe",     color: "#34d399" },
];

async function loadCompetitionsConfig() {
  try {
    const r = await fetch("competitions.json", { cache: "no-store" });
    if (!r.ok) return;
    const data = await r.json();
    const list = Array.isArray(data) ? data : data && data.competitions;
    if (!Array.isArray(list)) return;
    const valid = list.filter(c => c && Number.isFinite(Number(c.tid)) && Number(c.tid) > 0 && c.name);
    if (!valid.length) return;
    const clean = valid.filter(c => c.enabled !== false).map(c => ({ ...c, tid: Number(c.tid) }));
    COMPETITIONS.splice(0, COMPETITIONS.length, ...clean);
    state.compMeta.clear();
    COMPETITIONS.forEach(c => state.compMeta.set(c.tid, c));
  } catch (_) {}
}

const DAY_COUNT = 5;                 // 5 jours de matchs ; 3 onglets visibles, les 2 autres par slide horizontal
const CACHE_PREFIX = "pf_v1_";
const CACHE_MAX_BYTES = 15 * 1024 * 1024;
const MIRROR_MAX_BYTES = 5 * 1024 * 1024;
const REFRESH_INTERVAL = 10 * 60e3;
const TTL = {
  seasons: 24 * 3600e3,              // statique (saison en cours) — long justifié
  fixtures: REFRESH_INTERVAL,
  teamLast: REFRESH_INTERVAL,
  stats: 30 * 24 * 3600e3,           // match terminé = statique — long justifié
  lineups: REFRESH_INTERVAL,
  odds: REFRESH_INTERVAL,
  standings: 6 * 3600e3,             // classement change lentement — long justifié
  event: REFRESH_INTERVAL,
};

/* ================= État ================= */
const state = {
  eventsById: new Map(),       // id -> événement (depuis les listes)
  compEvents: new Map(),       // tid -> [événements dans la fenêtre 3 j]
  compMeta: new Map(),         // tid -> {name, short, country, color}
  oddsByEvent: new Map(),      // id -> cotes parsées SofaScore (mémoire)
  booksByEvent: new Map(),     // id -> multi-books The Odds API
  formByTeam: new Map(),       // teamId -> "VVNDV" (5 derniers, mémoire)
  xgByTeam: new Map(),         // teamId_window_target -> analyse complète (mémoire)
  xgAllByTeam: new Map(),      // teamId_target -> rows antérieures à la date de référence
  missingByEvent: new Map(),   // eventId -> {count, names} absents certains (mémoire)
  missingByEventAt: new Map(),
  absenceImpactByEvent: new Map(),
  absenceImpactLoading: new Map(),
  playerImpactByPlayer: new Map(),
  playerEventsByPlayer: new Map(),
  playerEventsAt: new Map(),
  playerWoyByPlayer: new Map(),
  playerWoyLoading: new Map(),
  absenceModelByEvent: new Map(),
  absenceModelLoading: new Map(),
  dashboardAbsenceEventId: null,
  dashboardAbsenceOpen: false,
  movesByEvent: new Map(),     // eventId -> mouvements de cotes relevés par le serveur
  oddsViewByEvent: new Map(),
  storageInfo: null,           // tailles + compteurs des fichiers collectés (/api/storage)
  backtestReport: null,
  betsDataLoaded: false,
  activeModelConfig: "full",
  modelNoticeSeen: "",
  dayOffset: 0,
  leagueFilter: "all",
  search: "",
  favOnly: false,
  favorites: new Set(safeLSGet("pf_favs") ? JSON.parse(safeLSGet("pf_favs") || "[]") : []),
  loading: false,
  fixturesState: "loading",    // loading | loaded | error (évite le squelette infini)
  lastFixturesAt: null,
  detailEventId: null,
  bottomTab: "home",
  historySectionOrder: null,
  xgCount: 5,                  // fenêtre active pour affichage xG (5 ou 10)
  modelWindow: "both",         // "5" | "10" | "both" — comparaison des modèles
  detailData: null,
  oddsTimer: null,
  tickTimer: null,
};
COMPETITIONS.forEach(c => state.compMeta.set(c.tid, c));

/* L'API renvoie uniqueTournament=null dans les listes d'événements :
   l'identifiant de compétition est donc étiqueté à l'import (__tid). */
function compIdOf(ev) {
  if (!ev) return null;
  if (ev.__tid) return ev.__tid;
  return (ev.uniqueTournament && ev.uniqueTournament.id) || null;
}
function compMetaOf(ev) {
  const id = compIdOf(ev);
  if (id && state.compMeta.has(id)) return state.compMeta.get(id);
  const n = ev && ev.tournament && ev.tournament.name;
  if (n) for (const c of COMPETITIONS) if (c.name === n) return c;
  return {};
}

function safeLSGet(k) { try { return typeof localStorage !== "undefined" ? localStorage.getItem(k) : null; } catch (_) { return null; } }
function safeLSSet(k, v) { try { if (typeof localStorage !== "undefined") localStorage.setItem(k, v); } catch (_) {} }
function safeLSSetMirror(k, raw) {
  try {
    if (raw.length * 2 > MIRROR_MAX_BYTES) {
      if (typeof localStorage !== "undefined") localStorage.removeItem(k);
      return;
    }
    safeLSSet(k, raw);
  } catch (_) {}
}
function safeLSGetMirror(k) {
  const raw = safeLSGet(k);
  if (raw && raw.length * 2 > MIRROR_MAX_BYTES) {
    try { localStorage.removeItem(k); } catch (_) {}
    return null;
  }
  return raw;
}

/* ================= Utilitaires ================= */
const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
const fmt2 = n => (n === null || n === undefined || !Number.isFinite(n)) ? "—" : n.toFixed(2).replace(".", ",");
const fmt1 = n => (n === null || n === undefined || !Number.isFinite(n)) ? "—" : n.toFixed(1).replace(".", ",");
const pct = n => (n === null || n === undefined || !Number.isFinite(n)) ? "—" : Math.round(n * 100) + " %";

function isPreMatchEvent(ev, now = Date.now()) {
  const kickoff = Number(ev && ev.startTimestamp);
  const status = ev && ev.status && ev.status.type;
  return Number.isFinite(kickoff) && kickoff > 0 && kickoff * 1000 > now && status !== "finished" && status !== "inprogress";
}

function finishedEventsBefore(events, kickoff = null) {
  const limit = Number(kickoff);
  const hasLimit = Number.isFinite(limit) && limit > 0;
  return (Array.isArray(events) ? events : []).filter(ev => {
    const ts = Number(ev && ev.startTimestamp);
    return ev && ev.status && ev.status.type === "finished" && Number.isFinite(ts) && (!hasLimit || ts < limit);
  });
}

function initials(name) {
  return (name || "?").split(/[\s.-]+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("") || "?";
}
function logoHTML(team, sizeClass = "") {
  const tid = team && team.id;
  const label = esc(initials(team && (team.shortName || team.name)));
  if (!tid) return `<span class="logo-fallback ${sizeClass}">${label}</span>`;
  return `<img class="team-logo ${sizeClass}" src="${API}/team/${tid}/image/small" alt="" loading="lazy" onerror="window.__logoFallback(this,'${label}')">`;
}
if (typeof window !== "undefined") {
  window.__logoFallback = (img, label) => {
    const span = document.createElement("span");
    span.className = img.className.replace("team-logo", "logo-fallback");
    span.textContent = label;
    img.replaceWith(span);
  };
}

const startOfDay = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const dayKey = ts => { const d = new Date(ts * 1000); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); };
const fmtTime = ts => new Date(ts * 1000).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const fmtDate = ts => new Date(ts * 1000).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
function fmtDateTime(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "date inconnue" : d.toLocaleString("fr-FR");
}
function countdown(ts) {
  const diff = ts * 1000 - Date.now();
  if (diff <= 0) return null;
  const m = Math.floor(diff / 60000), h = Math.floor(m / 60), j = Math.floor(h / 24);
  if (j > 0) return `dans ${j} j ${h % 24} h`;
  if (h > 0) return `dans ${h} h ${String(m % 60).padStart(2, "0")}`;
  return `dans ${m} min`;
}

/* ---------- Cache localStorage ---------- */
function cacheGet(key, ttlMs) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const { t, v } = JSON.parse(raw);
    if (ttlMs > 0 && Date.now() - t > ttlMs) return null;
    return v;
  } catch (_) { return null; }
}
function enforceCacheBudget() {
  try {
    if (typeof localStorage === "undefined") return;
    const entries = [];
    let total = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(CACHE_PREFIX)) continue;
      const raw = localStorage.getItem(key) || "";
      const size = (key.length + raw.length) * 2;
      let t = 0;
      try { t = JSON.parse(raw).t || 0; } catch (_) {}
      entries.push({ key, t, size });
      total += size;
    }
    entries.sort((a, b) => a.t - b.t);
    for (const entry of entries) {
      if (total <= CACHE_MAX_BYTES) break;
      localStorage.removeItem(entry.key);
      total -= entry.size;
    }
  } catch (_) {}
}
function cacheSet(key, v) {
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ t: Date.now(), v }));
    enforceCacheBudget();
  } catch (_) { /* quota plein : on ignore */ }
}
function cacheTimestamp(key) {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const { t } = JSON.parse(raw);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  } catch (_) { return null; }
}

/* ---------- Concurrence limitée + déduplication ---------- */
const inflight = new Map();
/* Backoff anti-403/429 (§anti-robot) : après un blocage, on évite de refetcher
   cette URL pendant un délai exponentiel (10 min → 20 → 40 → max 1 h) et on
   sert le cache même expiré. Un succès réinitialise le backoff. */
const backoffUntil = new Map();   // key -> timestamp ms
const backoffCount = new Map();   // key -> nombre d'échecs consécutifs
let running = 0; const queue = [];
function schedule(fn) {
  return new Promise((resolve, reject) => {
    const task = () => { running++; fn().then(resolve, reject).finally(() => { running--; pump(); }).catch(() => {}); };
    queue.push(task); pump();
  });
  function pump() { while (running < 6 && queue.length) queue.shift()(); }
}

async function fetchJSON(url, { ttl = 0, cacheKey = null, bypass = false } = {}) {
  const key = cacheKey || url;
  const boUntil = backoffUntil.get(key) || 0;
  if (boUntil > Date.now()) {
    if (!bypass) {
      const hit = cacheGet(key, 0); // sert le cache même expiré pendant le backoff
      if (hit !== null) return hit;
    }
    const err = new Error("HTTP 403 (backoff actif)");
    err.code = "backoff";
    throw err;
  }
  if (!bypass && ttl > 0) {
    const hit = cacheGet(key, ttl);
    if (hit !== null) return hit;
  }
  if (!bypass && inflight.has(key)) return inflight.get(key);
  const doFetch = async () => {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 15000) : null;
    try {
      const res = await fetch(url, { headers: { "Accept": "application/json" }, signal: ctrl ? ctrl.signal : undefined });
      if (res.status === 403 || res.status === 429) {
        const n = backoffCount.get(key) || 0;
        backoffCount.set(key, n + 1);
        const delay = Math.min(REFRESH_INTERVAL * Math.pow(2, n), 60 * 60e3); // 10min → 20 → 40 → max 1h
        backoffUntil.set(key, Date.now() + delay);
        throw new Error("HTTP " + res.status);
      }
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      backoffCount.delete(key); backoffUntil.delete(key); // succès → reset backoff
      if (ttl > 0) cacheSet(key, data);
      return data;
    } catch (err) {
      /* Mode hors-ligne / dégradé : en cas d'échec réseau ou HTTP et si un cache
         existe (même expiré), le servir pour que l'app s'ouvre avec les matchs en
         mémoire même si SofaScore est inaccessible. Les appels forcés (bypass)
         propagent l'erreur pour informer l'utilisateur. */
      if (!bypass) {
        const stale = cacheGet(key, 0);
        if (stale !== null) return stale;
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const p = schedule(doFetch);
  if (!bypass) {
    inflight.set(key, p);
    p.finally(() => { if (inflight.get(key) === p) inflight.delete(key); }).catch(() => {});
  }
  return p;
}

/* ---------- Cotes ---------- */
/* "7/5" -> 2.40 ; "2.40" -> 2.40 ; "EVS" -> 2.00 */
function fracToDecimal(s) {
  if (s === null || s === undefined) return null;
  const str = String(s).trim().toUpperCase();
  if (str === "EVS" || str === "EV") return 2.0;
  const fr = str.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (fr) { const b = parseFloat(fr[2]); return b ? 1 + parseFloat(fr[1]) / b : null; }
  const n = parseFloat(str);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function choiceOdds(c) { return fracToDecimal(c && (c.fractionalValue ?? c.decimalValue ?? c.value)); }

function ouLinesOf(o) {
  if (!o) return {};
  if (o.ouLines && typeof o.ouLines === "object" && Object.keys(o.ouLines).length) return o.ouLines;
  return o.ou25 ? { "2.5": o.ou25 } : {};
}
const VISIBLE_OU_LINES = [1.5, 2.5];
function isVisibleOuLine(line) {
  const value = Number(line);
  return Number.isFinite(value) && VISIBLE_OU_LINES.includes(value);
}
function visibleOuLinesOf(o) {
  return Object.fromEntries(Object.entries(ouLinesOf(o)).filter(([line]) => isVisibleOuLine(String(line).replace(",", "."))));
}
function isRecordableOuMarket(market, line) {
  return !isOuMarket(market) || isVisibleOuLine(line ?? (market === "over25" ? 2.5 : null));
}
function isOuMarket(market) { return market === "ou" || market === "over25"; }
function modelOuProbability(model, line, selection) {
  if (!model || line === null || line === undefined || !Number.isFinite(Number(line)) || selection === null || selection === undefined) return null;
  const key = Number(line).toFixed(1);
  const over = model.over && Object.prototype.hasOwnProperty.call(model.over, key)
    ? model.over[key]
    : key === "2.5" ? model.over25 : null;
  if (typeof over !== "number") return null;
  return selection === "over" ? over : selection === "under" ? 1 - over : null;
}
function ouBetWon(bet, hs, as_) {
  const rawLine = bet.market === "over25" ? 2.5 : bet.line;
  if (rawLine === null || rawLine === undefined || rawLine === "") return null;
  const line = Number(rawLine);
  if (!Number.isFinite(line)) return null;
  const over = hs + as_ > line;
  if (bet.selection === "over") return over;
  if (bet.selection === "under") return !over;
  return null;
}

/* Parse les marchés utiles : 1X2 (FT), Double chance, BTTS, Over/Under */
function parseOdds(data) {
  const markets = (data && data.markets) || [];
  const pick = pred => markets.find(pred) || null;
  const out = { home: null, draw: null, away: null, dc: null, btts: null, ou25: null, ouLines: {}, change: {} };

  const m1x2 = pick(m => m.marketGroup === "1X2" && m.marketPeriod === "Full-time");
  if (m1x2) {
    for (const c of m1x2.choices || []) {
      const v = choiceOdds(c);
      if (c.name === "1") out.home = v;
      else if (c.name === "X") out.draw = v;
      else if (c.name === "2") out.away = v;
      if (v !== null) out.change[`1x2_${c.name}`] = c.change || 0;
    }
  }
  const mdc = pick(m => m.marketGroup === "Double chance" && m.marketPeriod === "Full-time");
  if (mdc) {
    out.dc = {};
    for (const c of mdc.choices || []) out.dc[c.name] = choiceOdds(c);
  }
  const mbtts = pick(m => m.marketGroup === "Both teams to score" && m.marketPeriod === "Full-time");
  if (mbtts) {
    out.btts = {};
    for (const c of mbtts.choices || []) {
      out.btts[c.name] = choiceOdds(c);
      out.change[`btts_${c.name}`] = c.change || 0;
    }
  }
  for (const mou of markets.filter(m => m.marketGroup === "Match goals" && m.marketPeriod === "Full-time")) {
    const line = String(mou.choiceGroup).replace(",", ".");
    if (!Number.isFinite(Number(line))) continue;
    const entry = {};
    for (const c of mou.choices || []) {
      entry[c.name] = choiceOdds(c);
      out.change[`ou_${line}_${c.name}`] = c.change || 0;
      if (line === "2.5") out.change[`ou_${c.name}`] = c.change || 0;
    }
    if (Object.keys(entry).length) out.ouLines[line] = entry;
  }
  if (out.ouLines["2.5"]) out.ou25 = out.ouLines["2.5"];
  return (out.home || out.draw || out.away || out.btts || Object.keys(out.ouLines).length) ? out : null;
}

/* Probabilités implicites normalisées (on retire la marge du bookmaker) */
function impliedProbs(oddsArr) {
  const inv = oddsArr.map(o => (o && o > 0 ? 1 / o : 0));
  const sum = inv.reduce((a, b) => a + b, 0);
  if (!sum) return oddsArr.map(() => null);
  return inv.map(v => (v ? v / sum : null));
}

/* ---------- Modèle de Poisson (xG 5 et/ou 10 matchs, pondéré + avantage domicile) ---------- */
function poissonPMF(k, lambda) {
  let p = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}
function poissonModel(lambdaHome, lambdaAway, rho = 0) {
  const MAX = 10;
  const ph = [], pa = [];
  for (let k = 0; k <= MAX; k++) { ph.push(poissonPMF(k, lambdaHome)); pa.push(poissonPMF(k, lambdaAway)); }
  /* Dixon-Coles (§7.3 CdC) : ajustement de dépendance sur les petits scores
     (0-0, 1-0, 0-1, 1-1) via les facteurs τ. rho = 0 → Poisson pur (défaut).
     Paramètre à estimer/valider par backtesting (§7.4 CdC) ; τ borné ≥ 0
     pour éviter des probabilités négatives avec de grands lambdas. */
  const tau = (i, j) => {
    if (!rho) return 1;
    let t = 1;
    if (i === 0 && j === 0) t = 1 - lambdaHome * lambdaAway * rho;
    else if (i === 1 && j === 0) t = 1 + lambdaAway * rho;
    else if (i === 0 && j === 1) t = 1 + lambdaHome * rho;
    else if (i === 1 && j === 1) t = 1 - rho;
    return Math.max(0, t);
  };
  const over = {};
  for (let line = 0.5; line <= 10.5; line += 1) over[line.toFixed(1)] = 0;
  const overKeys = Object.keys(over);
  let pHome = 0, pDraw = 0, pAway = 0, pBtts = 0, totalExp = 0;
  for (let i = 0; i <= MAX; i++) for (let j = 0; j <= MAX; j++) {
    const p = ph[i] * pa[j] * tau(i, j); totalExp += p;
    if (i > j) pHome += p; else if (i === j) pDraw += p; else pAway += p;
    for (const key of overKeys) if (i + j > Number(key)) over[key] += p;
    if (i > 0 && j > 0) pBtts += p;
  }
  const norm = totalExp || 1;
  for (const key of overKeys) over[key] /= norm;
  return { home: pHome / norm, draw: pDraw / norm, away: pAway / norm, over25: over["2.5"], over, btts: pBtts / norm };
}

/* Paramètre Dixon-Coles courant depuis les réglages (défaut 0 = Poisson pur).
   Hypothèse à valider par backtesting avant usage en conditions réelles (§7.4 CdC). */
function currentRho() {
  const r = betsData.settings && betsData.settings.dcRho;
  return typeof r === "number" ? r : 0;
}

/* Mise de Kelly prudente : fraction configurable (défaut 1/8), plafonnée à 8 % de bankroll ; divisée par 2 si la cote est supérieure à 3 */
function kellyQuarter(p, dec, frac = 0.125) {
  if (!p || !dec || dec <= 1) return null;
  const b = dec - 1;
  const f = (p * b - (1 - p)) / b;
  return f > 0 ? Math.min(f * frac, 0.08) / (dec > 3 ? 2 : 1) : null;
}

/* Candidats "valeur" : probabilité modèle vs probabilité implicite de la cote (marge retirée) */
function modelCandidates(ev, model, o) {
  if (!model || !o) return [];
  const hs = ev.homeTeam.shortName || ev.homeTeam.name;
  const as = ev.awayTeam.shortName || ev.awayTeam.name;
  const fair = impliedProbs([o.home, o.draw, o.away]);
  const fairB = o.btts ? impliedProbs([o.btts.Yes, o.btts.No]) : [null, null];
  const mk = (key, label, short, p, dec, f) => ({
    key, label, short, p, dec: dec || null,
    fair: (f === null || f === undefined) ? null : f,
    edge: (p !== null && p !== undefined && dec && f !== null && f !== undefined) ? p - f : null,
    /* Espérance de rendement (§8.3 CdC) : EV = (p × c) − 1 */
    ev: (dec && p !== null && p !== undefined) ? (p * dec - 1) : null,
  });
  const candidates = [
    mk("1", `Victoire ${hs} (1)`, "1", model.home, o.home, fair[0]),
    mk("N", "Match nul (N)", "N", model.draw, o.draw, fair[1]),
    mk("2", `Victoire ${as} (2)`, "2", model.away, o.away, fair[2]),
    mk("btts", "Les 2 équipes marquent (oui)", "BTTS", model.btts, o.btts && o.btts.Yes, fairB[0]),
  ];
  for (const [line, odds] of Object.entries(visibleOuLinesOf(o))) {
    const fairOu = impliedProbs([odds.Over, odds.Under]);
    const label = line.replace(".", ",");
    for (const side of ["over", "under"]) {
      const isOver = side === "over";
      candidates.push(mk(
        `ou_${line}_${side}`,
        `${isOver ? "Plus" : "Moins"} de ${label} buts`,
        `${isOver ? "+" : "-"}${label}`,
        modelOuProbability(model, line, side),
        isOver ? odds.Over : odds.Under,
        fairOu[isOver ? 0 : 1],
      ));
    }
  }
  return candidates.filter(c => c.dec && c.edge !== null);
}

function bestCandidate(cands) {
  if (!cands || !cands.length) return null;
  return cands.reduce((a, b) => (b.edge > a.edge ? b : a), cands[0]);
}

function hasSufficientData(quality) {
  if (!quality) return false;
  return (quality.coverage || 0) >= 0.5 && Math.min(quality.nHome || 0, quality.nAway || 0) >= 5;
}

const MIN_DISPLAY_PROBABILITY = 0.5;

function isDisplayableValue(candidate) {
  return !!candidate && typeof candidate.p === "number" && candidate.p >= MIN_DISPLAY_PROBABILITY;
}

function verdictBanner(cands, quality = null) {
  const sub = "Estimation probabiliste à partir des xG SofaScore et d'hypothèses de pondération (fenêtre 5/10/20 selon disponibilité), à valider par backtesting. Ce n'est pas une garantie : revérifiez les cotes avant de parier.";
  if (!hasSufficientData(quality)) {
    return `<div class="verdict neutral"><b class="v-title">Données insuffisantes</b><br>Aucune value n’est affichée : la couverture xG ou la taille des échantillons est trop faible pour une estimation fiable.</div>`;
  }
  const minEdge = (betsData.settings && betsData.settings.minEdge !== undefined) ? betsData.settings.minEdge : 0.05;
  const kFrac = (betsData.settings && betsData.settings.kellyFrac) || 0.125;
  const kLabel = ({ "0.125": "1/8", "0.25": "1/4", "0.5": "1/2" })[String(kFrac)] || "1/8";
  if (!cands || !cands.length) {
    return `<div class="verdict neutral"><b class="v-title">Verdict du modèle : cotes indisponibles</b><br>
      Impossible de comparer le modèle xG au marché sur ce match pour le moment.
      <span class="v-sub">${sub}</span></div>`;
  }
  /* Values retenues : edge >= seuil ET EV > 0 (rentable en théorie, §8.3-8.4 CdC) */
  const aboveEdge = cands.filter(c => c.edge >= minEdge);
  const positiveEV = aboveEdge.filter(c => c.ev !== null && c.ev !== undefined && c.ev > 0);
  const values = positiveEV.filter(isDisplayableValue).sort((a, b) => b.edge - a.edge);
  if (!values.length) {
    const hasBelowDisplayProbability = positiveEV.some(c => !isDisplayableValue(c));
    const hasEdgeButNegativeEV = aboveEdge.some(c => c.ev === null || c.ev === undefined || c.ev <= 0);
    const reason = hasBelowDisplayProbability
      ? `Des valeurs avec edge ≥ ${Math.round(minEdge * 100)} % et EV > 0 sont détectées, mais aucune n’atteint 50 % de probabilité modèle. Elles restent enregistrées pour le backtest.`
      : hasEdgeButNegativeEV
        ? `Des écarts ≥ ${Math.round(minEdge * 100)} % sont détectés mais l'espérance de rendement (EV) est nulle ou négative : la cote est insuffisante pour rentabiliser l'écart.`
        : "Les probabilités issues des xG sont alignées ou inférieures aux cotes sur les marchés vérifiés (1X2, Over/Under 1,5 et 2,5 buts, les deux équipes marquent).";
    return `<div class="verdict neutral"><b class="v-title">Verdict du modèle : pas de valeur nette</b><br>
      ${reason}
      <span class="v-sub">${sub}</span></div>`;
  }
  const blocks = values.map((best, idx) => {
    const fav = best.edge >= minEdge + 0.05;
    const k = kellyQuarter(best.p, best.dec, kFrac);
    const evPct = best.ev !== null && best.ev !== undefined ? (best.ev * 100) : null;
    return `<div class="verdict ${fav ? "fav" : "slight"}" style="${idx > 0 ? "margin-top:10px" : ""}">
      <b class="v-title">${values.length > 1 ? `Value ${idx + 1}/${values.length} · ` : ""}${fav ? "Paris favorable selon le modèle" : "Légère valeur détectée selon le modèle"}</b><br>
      Le modèle donne <b>${pct(best.p)}</b> de probabilité à « ${esc(best.label)} » (cote ${best.dec.toFixed(2)}),
      contre ${pct(best.fair)} dans le prix du marché — écart de <b>+${(best.edge * 100).toFixed(1).replace(".", ",")} points</b>.
      ${evPct !== null ? `<br>Espérance de rendement (EV) : <b class="${evPct >= 0 ? "pnl-pos" : "pnl-neg"}">${evPct >= 0 ? "+" : ""}${evPct.toFixed(1).replace(".", ",")} %</b> <span class="sub">(EV = p × cote − 1, sur la base du modèle)</span>` : ""}
      ${k ? `<span class="kelly">Mise prudente indicative (Kelly ${kLabel})${best.dec > 3 ? " · cote > 3 : mise ÷ 2" : ""} : ≈ ${(k * 100).toFixed(1).replace(".", ",")} % de votre bankroll</span>` : ""}
      <br><button class="btn mini primary" style="margin-top:9px" ${recAttrs(candToRecord(best).market, candToRecord(best).sel, best.label, best.dec, best.p, best.edge, candToRecord(best).line)}>Enregistrer ce pari</button>
      <span class="v-sub">${sub}</span></div>`;
  });
  const header = `<div class="verdict neutral" style="margin-bottom:8px"><b class="v-title">${values.length} value${values.length > 1 ? "s" : ""} détectée${values.length > 1 ? "s" : ""} selon le modèle</b><br><span class="v-sub">Affichage limité aux probabilités modèle ≥ 50 %, avec edge ≥ ${Math.round(minEdge * 100)} % et EV > 0, triées par edge décroissant. Les prédictions < 50 % restent enregistrées pour le backtest.</span></div>`;
  return header + blocks.join("");
}

/* Valeur calculable sans réseau (analyses déjà en cache, ex. après une visite du détail) */
function cachedValueFor(ev) {
  if (!isPreMatchEvent(ev)) return null;
  const targetKey = String(ev.startTimestamp);
  const ha = state.xgByTeam.get(`${ev.homeTeam.id}_5_${targetKey}`) || state.xgByTeam.get(`${ev.homeTeam.id}_5_current`);
  const aa = state.xgByTeam.get(`${ev.awayTeam.id}_5_${targetKey}`) || state.xgByTeam.get(`${ev.awayTeam.id}_5_current`);
  const o = state.oddsByEvent.get(ev.id);
  if (!ha || !aa || !o) return null;
  const quality = {
    coverage: Math.min(
      (ha.xgCoverage || 0) / Math.max(1, ha.n || (ha.rows || []).length),
      (aa.xgCoverage || 0) / Math.max(1, aa.n || (aa.rows || []).length),
    ),
    nHome: ha.n || 0,
    nAway: aa.n || 0,
  };
  if (!hasSufficientData(quality)) return null;
  const model = activeModelFor(ha, aa, { useWeighted: true, ev });
  if (!model) return null;
  const minEdge = (betsData.settings && betsData.settings.minEdge !== undefined) ? betsData.settings.minEdge : 0.05;
  const cands = modelCandidates(ev, model, o)
    .filter(c => c.edge >= minEdge && c.ev !== null && c.ev !== undefined && c.ev > 0 && isDisplayableValue(c))
    .sort((a, b) => b.edge - a.edge);
  return cands.length ? cands[0] : null;
}

/* ================= Mes paris & bankroll (mémoire durable) =================
   Sauvegarde : historique_bets.json via le relais local (server.py) + miroir localStorage.
   Les paris sont réglés automatiquement dès que le match est terminé. */
const BETS_URL = (typeof location !== "undefined" && (location.protocol === "http:" || location.protocol === "https:")) ? "/api/bets" : null;
const MOVES_URL = BETS_URL ? "/api/moves" : null;       // mouvements de cotes relevés par le serveur
const CLOSING_URL = BETS_URL ? "/api/closing" : null;   // dernière cote avant le coup d'envoi (CLV)
let betsData = { settings: { startBankroll: 1000, defaultStake: 20, minEdge: 0.05, kellyFrac: 0.125, dcRho: 0, autoEvolution: true, modelEvolution: [], activeModelValidation: null }, bets: [] };
let recordDraft = null;

function normalizeBetsData(d) {
  const st = (d && d.settings) || {};
  return {
    settings: {
      startBankroll: num(st.startBankroll) ?? 1000,
      defaultStake: num(st.defaultStake) ?? 20,
      minEdge: Math.min(0.5, Math.max(0, num(st.minEdge) ?? 0.05)),
      kellyFrac: Math.min(1, Math.max(0.05, num(st.kellyFrac) ?? 0.125)),
      dcRho: Math.min(0.5, Math.max(-0.5, num(st.dcRho) ?? 0)),
      activeModelConfig: PRED_CONFIGS.includes(st.activeModelConfig) ? st.activeModelConfig : "full",
      autoEvolution: st.autoEvolution !== false,
      modelEvolution: Array.isArray(st.modelEvolution) ? st.modelEvolution.filter(item => item && typeof item === "object").slice(-50) : [],
      activeModelValidation: st.activeModelValidation && typeof st.activeModelValidation === "object" && PRED_CONFIGS.includes(st.activeModelValidation.config) && st.activeModelValidation.status === "validated" && st.activeModelValidation.at ? {
        config: st.activeModelValidation.config,
        status: "validated",
        at: st.activeModelValidation.at || null,
      } : null,
    },
    bets: (d && Array.isArray(d.bets)) ? d.bets.filter(b => b && typeof b === "object") : [],
  };
}
async function loadBetsData() {
  if (BETS_URL) {
    try {
      const r = await fetch(BETS_URL, { cache: "no-store" });
      if (r.ok) {
        betsData = normalizeBetsData(await r.json());
        state.activeModelConfig = betsData.settings.activeModelConfig;
        state.betsDataLoaded = true;
        safeLSSetMirror("dd1_bets_v1", JSON.stringify(betsData));
        return betsData;
      }
    } catch (_) { /* repli localStorage ci-dessous */ }
  }
  const ls = safeLSGetMirror("dd1_bets_v1");
  if (ls) { try { betsData = normalizeBetsData(JSON.parse(ls)); } catch (_) {} }
  state.activeModelConfig = betsData.settings.activeModelConfig;
  state.betsDataLoaded = true;
  return betsData;
}
async function saveBetsData() {
  safeLSSetMirror("dd1_bets_v1", JSON.stringify(betsData));
  if (BETS_URL) {
    try { await fetch(BETS_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(betsData) }); } catch (_) {}
  }
  if (typeof document !== "undefined") {
    updateBetsBadge();
    updateBottomBar();
  }
}

async function activateModelConfig(config) {
  if (!PRED_CONFIGS.includes(config)) return;
  if (modelRequiresValidation(config) && !hasValidatedModelConfig(config)) {
    showToast("Ce modèle doit être validé par le backtest avant activation.");
    return;
  }
  betsData.settings.activeModelConfig = config;
  betsData.settings.activeModelValidation = modelRequiresValidation(config) ? {
    config,
    status: "validated",
    at: new Date().toISOString(),
  } : null;
  state.activeModelConfig = config;
  await saveBetsData();
  if (state.detailData) renderDetail();
  if (!$("#betsView").hidden) renderBetsView();
  showToast(`Configuration ${config} activée`);
}

async function applyAutomaticEvolution(report) {
  const decision = report && report.autoEvolution;
  if (!decision || betsData.settings.autoEvolution === false) return false;
  if (decision.status !== "validated" || !["activate", "rollback"].includes(decision.action)) return false;
  const next = decision.toConfig;
  if (!PRED_CONFIGS.includes(next)) return false;
  if (modelRequiresValidation(next)) {
    const minimum = next === "avecAbsents" ? MIN_ABSENCE_VALIDATION_MATCHES : MIN_DEPLOY_TEST;
    if (!Number.isFinite(decision.candidateTestMatches) || decision.candidateTestMatches < minimum) return false;
  }
  if (decision.fromConfig !== state.activeModelConfig || next === state.activeModelConfig) return false;
  const previous = state.activeModelConfig;
  const changedAt = new Date().toISOString();
  state.activeModelConfig = next;
  betsData.settings.activeModelConfig = next;
  betsData.settings.activeModelValidation = modelRequiresValidation(next) ? {
    config: next,
    status: "validated",
    at: changedAt,
  } : null;
  const history = Array.isArray(betsData.settings.modelEvolution) ? betsData.settings.modelEvolution : [];
  history.push({
    at: changedAt,
    from: previous,
    to: next,
    action: decision.action,
    reason: decision.reason || "",
    totalMatches: report.validPredictions ?? decision.totalMatches ?? null,
    testMatches: (report.test && report.test.count) ?? decision.testMatches ?? null,
    deltaBrier: Number.isFinite(decision.deltaBrier) ? decision.deltaBrier : null,
    deltaLogLoss: Number.isFinite(decision.deltaLogLoss) ? decision.deltaLogLoss : null,
  });
  betsData.settings.modelEvolution = history.slice(-50);
  await saveBetsData();
  return true;
}

/* ================= Prédictions automatiques (§13.4, §16 CdC) =================
   Une entrée par fiche de match consultée, avec les probras de chaque
   configuration du modèle. Permet de mesurer la calibration et l'ablation sur
   TOUTES les prédictions, pas seulement les paris joués — accélère drastique-
   ment la collecte de données (§10 CdC). Stockage : predictions.json via le
   serveur + miroir localStorage. ~1 Ko par match consulté. */
const PREDICTIONS_URL = BETS_URL ? "/api/predictions" : null;
let predictionsData = { predictions: [] };
const PRED_CONFIGS = ["full", "poisson", "dixon", "sansSaison", "sansPondération", "avecAbsents", "fenetre20"];
const MIN_ABSENCE_VALIDATION_MATCHES = 150;
const MIN_DEPLOY_BRIER_IMPROVEMENT = 0.01;
const MIN_DEPLOY_TEST = 150;
const MODEL_VERSION = "xg-poisson-1.2-fenetre20";

function modelRequiresValidation(config) {
  return config === "avecAbsents" || config === "fenetre20";
}

function hasValidatedModelConfig(config) {
  const report = state.backtestReport;
  const deployment = report && report.deployment;
  if (deployment && deployment.status === "validated" && deployment.recommendedConfig === config) return true;
  const automatic = report && report.autoEvolution;
  const minimum = config === "avecAbsents" ? MIN_ABSENCE_VALIDATION_MATCHES : MIN_DEPLOY_TEST;
  if (automatic && automatic.status === "validated" && automatic.toConfig === config && automatic.candidateTestMatches >= minimum) return true;
  const validation = betsData.settings.activeModelValidation;
  return !!(validation && validation.config === config && validation.status === "validated" && validation.at);
}

function activeModelConfig() {
  const config = PRED_CONFIGS.includes(state.activeModelConfig) ? state.activeModelConfig : "full";
  if (modelRequiresValidation(config) && !hasValidatedModelConfig(config)) return "full";
  return config;
}

function modelConfigLabel(config) {
  return ({ full: "complet", poisson: "Poisson", dixon: "Dixon-Coles", sansSaison: "sans saison", sansPondération: "sans pondération", avecAbsents: "avec absents", fenetre20: "20 matchs pondérés" })[config] || config;
}

function modelRecommendation() {
  const deployment = state.backtestReport && state.backtestReport.deployment;
  return deployment && PRED_CONFIGS.includes(deployment.recommendedConfig) ? deployment.recommendedConfig : "full";
}

function modelNoticeKey() {
  return `${activeModelConfig()}|${modelRecommendation()}`;
}

function modelNoticeUnread(key) {
  if (betsData.settings.autoEvolution !== false && state.backtestReport && state.backtestReport.autoEvolution) return false;
  const seen = state.modelNoticeSeen || safeLSGet("pf_model_notice_seen") || "";
  if (!seen) {
    state.modelNoticeSeen = key;
    safeLSSet("pf_model_notice_seen", key);
    return false;
  }
  return seen !== key;
}

function markModelNoticeRead(key) {
  state.modelNoticeSeen = key;
  safeLSSet("pf_model_notice_seen", key);
}

function modelSettingsForConfig(config) {
  const rho = currentRho();
  if (config === "poisson") return { lambda: { useWeighted: true }, rho: 0 };
  if (config === "dixon") return { lambda: { useWeighted: true }, rho: rho || -0.1 };
  if (config === "sansSaison") return { lambda: { useWeighted: true, seasonWeight: 0 }, rho };
  if (config === "sansPondération") return { lambda: { useWeighted: false }, rho };
  if (config === "avecAbsents") return { lambda: { useWeighted: true }, rho };
  if (config === "fenetre20") return { lambda: { useWeighted: true, window: 20, recentBoost: true, recentWeight: 0.65 }, rho };
  return { lambda: { useWeighted: true }, rho };
}

function activeModelSettings() {
  return modelSettingsForConfig(activeModelConfig());
}

function analysisForConfig(ev, side, fallback) {
  if (activeModelConfig() !== "fenetre20" || !ev) return fallback;
  const d = state.detailData;
  if (d && d.ev && String(d.ev.id) === String(ev.id)) {
    const candidate = side === "home" ? d.homeAnalysis20 : d.awayAnalysis20;
    if (candidate) return candidate;
  }
  const team = side === "home" ? ev.homeTeam : ev.awayTeam;
  if (!team) return fallback;
  const targetKey = String(ev.startTimestamp);
  return state.xgByTeam.get(`${team.id}_20_${targetKey}`) || state.xgByTeam.get(`${team.id}_20_current`) || fallback;
}

function activeModelFor(homeA, awayA, opts = {}) {
  const config = activeModelConfig();
  if (config === "fenetre20" && opts.ev) {
    homeA = analysisForConfig(opts.ev, "home", homeA);
    awayA = analysisForConfig(opts.ev, "away", awayA);
  }
  const settings = modelSettingsForConfig(config);
  const lam = lambdasFor(homeA, awayA, { ...opts, ...settings.lambda });
  if (!lam) return null;
  const adjusted = config === "avecAbsents" ? absenceAdjustLambdas(opts.ev, lam, true) : lam;
  return poissonModel(adjusted.home, adjusted.away, settings.rho);
}

function modelConfigForRecord() {
  const rho = currentRho();
  const settings = activeModelSettings();
  const lambda = settings.lambda;
  return {
    activeConfig: activeModelConfig(),
    window: lambda.window || 5,
    weighted: lambda.useWeighted !== false,
    seasonWeight: lambda.seasonWeight ?? (lambda.useWeighted === false ? 0 : 0.25),
    homeAdv: 1.08,
    recentDecay: 0.85,
    recentWeight: lambda.recentWeight ?? null,
    opponentStrength: true,
    venueMin: 3,
    dixonRho: settings.rho,
    duelDixonRho: rho || -0.1,
    ablations: {
      sansSaison: { seasonWeight: 0 },
      sansPondération: { weighted: false },
    },
  };
}

function dataSourcesForRecord() {
  return { statistics: "SofaScore", standings: "SofaScore", odds: "SofaScore" };
}

function bookmakerSnapshotForEvent(eventId) {
  const payload = state.booksByEvent.get(eventId);
  if (!payload || !payload.books || typeof payload.books !== "object") return null;
  const books = {};
  for (const [key, value] of Object.entries(payload.books)) {
    if (!value || typeof value !== "object") continue;
    books[key] = {
      title: value.title || key,
      home: value.home ?? null,
      draw: value.draw ?? null,
      away: value.away ?? null,
      over: value.over ?? null,
      under: value.under ?? null,
      line: value.line ?? null,
      updated: value.updated || null,
    };
  }
  return Object.keys(books).length ? books : null;
}

function oddsSnapshotForEvent(eventId, observedAt = new Date().toISOString()) {
  const o = state.oddsByEvent.get(eventId);
  if (!o) return null;
  return {
    source: o.source || "SofaScore",
    collectedAt: o.collectedAt || null,
    observedAt,
    home: o.home,
    draw: o.draw,
    away: o.away,
    ou25: o.ou25 ? { Over: o.ou25.Over ?? null, Under: o.ou25.Under ?? null } : null,
    ouLines: ouLinesOf(o),
    btts: o.btts ? { Yes: o.btts.Yes ?? null, No: o.btts.No ?? null } : null,
    bookmakers: bookmakerSnapshotForEvent(eventId),
    bookmakersObservedAt: (state.booksByEvent.get(eventId) || {}).observed_at || null,
  };
}

function normalizePredictionsData(d) {
  return { predictions: (d && Array.isArray(d.predictions)) ? d.predictions.filter(p => p && typeof p === "object") : [] };
}
async function loadPredictions() {
  if (PREDICTIONS_URL) {
    try {
      const r = await fetch(PREDICTIONS_URL, { cache: "no-store" });
      if (r.ok) {
        predictionsData = normalizePredictionsData(await r.json());
        safeLSSetMirror("dd1_predictions_v1", JSON.stringify(predictionsData));
        return predictionsData;
      }
    } catch (_) { /* repli localStorage ci-dessous */ }
  }
  const ls = safeLSGetMirror("dd1_predictions_v1");
  if (ls) { try { predictionsData = normalizePredictionsData(JSON.parse(ls)); } catch (_) {} }
  return predictionsData;
}
async function savePredictions() {
  safeLSSetMirror("dd1_predictions_v1", JSON.stringify(predictionsData));
  if (PREDICTIONS_URL) {
    try { await fetch(PREDICTIONS_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(predictionsData) }); } catch (_) {}
  }
}

function parseOuIssue(issue) {
  if (typeof issue !== "string" || !issue.startsWith("ou_")) return null;
  const parts = issue.split("_");
  return parts.length === 3 ? { line: parts[1], side: parts[2] } : null;
}
function predictionIssues(probs) {
  const issues = ["home", "draw", "away"];
  if (probs && typeof probs.over25 === "number") issues.push("over25");
  issues.push("btts");
  if (probs && probs.ou) {
    for (const line of Object.keys(probs.ou)) issues.push(`ou_${line}_over`, `ou_${line}_under`);
  }
  return issues;
}
function predictionProbabilityForIssue(probs, issue) {
  const ou = parseOuIssue(issue);
  if (ou) return probs.ou && probs.ou[ou.line] ? probs.ou[ou.line][ou.side] ?? null : null;
  return probs && probs[issue] !== undefined ? probs[issue] : null;
}
function predictionResultForIssue(results, issue, totalGoals) {
  const ou = parseOuIssue(issue);
  if (ou) {
    const line = Number(ou.line);
    if (!Number.isFinite(line)) return null;
    const over = totalGoals > line ? 1 : 0;
    return ou.side === "over" ? over : 1 - over;
  }
  return results && typeof results[issue] === "number" ? results[issue] : null;
}

/* Probras des issues du modèle pour chaque configuration, à partir des analyses en cache. */
async function predictionProbsFor(d) {
  if (!d || !d.homeAnalysis || !d.awayAnalysis) return null;
  const pickAll = m => ({
    home: m.home,
    draw: m.draw,
    away: m.away,
    over25: m.over25,
    btts: m.btts,
    ou: m.over ? Object.fromEntries(Object.entries(m.over).map(([line, p]) => [line, { over: p, under: 1 - p }])) : {},
  });
  const rhoActif = currentRho();
  const rhoDuel = rhoActif || -0.1;
  const lamFull = lambdasFor(d.homeAnalysis, d.awayAnalysis, { useWeighted: true });
  if (!lamFull) return null;
  const lamNoSeason = lambdasFor(d.homeAnalysis, d.awayAnalysis, { useWeighted: true, seasonWeight: 0 });
  const lamSimple = lambdasFor(d.homeAnalysis, d.awayAnalysis, { useWeighted: false });
  const lam20 = d.homeAnalysis20 && d.awayAnalysis20
    ? lambdasFor(d.homeAnalysis20, d.awayAnalysis20, { useWeighted: true, window: 20, recentBoost: true, recentWeight: 0.65 })
    : null;
  const absenceModel = await prepareAbsenceModel(d.ev);
  const absenceLam = absenceModel && absenceModel.status === "validated" ? absenceAdjustLambdas(d.ev, lamFull, true) : null;
  return {
    full: pickAll(poissonModel(lamFull.home, lamFull.away, rhoActif)),
    poisson: pickAll(poissonModel(lamFull.home, lamFull.away, 0)),
    dixon: pickAll(poissonModel(lamFull.home, lamFull.away, rhoDuel)),
    sansSaison: lamNoSeason ? pickAll(poissonModel(lamNoSeason.home, lamNoSeason.away, rhoActif)) : null,
    sansPondération: lamSimple ? pickAll(poissonModel(lamSimple.home, lamSimple.away, rhoActif)) : null,
    avecAbsents: absenceLam ? pickAll(poissonModel(absenceLam.home, absenceLam.away, rhoActif)) : null,
    fenetre20: lam20 ? pickAll(poissonModel(lam20.home, lam20.away, rhoActif)) : null,
  };
}

/* Enregistre automatiquement une prédiction pré-match lorsqu'une fiche est
   consultée, si pas déjà enregistrée. Fire-and-forget. */
async function recordPredictionForEvent(d) {
  try {
    if (!d || !d.ev || !d.homeAnalysis || !d.awayAnalysis) return;
    const ev = d.ev;
    if (!isPreMatchEvent(ev)) return;
    const alreadyRecorded = predictionsData.predictions.some(p => String(p.eventId) === String(ev.id));
    if (alreadyRecorded) {
      await prepareAbsenceModel(ev);
      return;
    }
    const probs = await predictionProbsFor(d);
    if (!probs) return;
    const recordedAt = new Date().toISOString();
    predictionsData.predictions.push({
      eventId: ev.id, kickoff: ev.startTimestamp, consultedAt: recordedAt, recordedAt,
      retrievedAt: recordedAt, eventTime: ev.startTimestamp, metricVersion: MODEL_VERSION,
      home: ev.homeTeam.name, away: ev.awayTeam.name,
      competition: compMetaOf(ev).name || "", competitionId: compIdOf(ev) || null,
      probs, settled: false,
      modelVersion: MODEL_VERSION,
      modelConfig: modelConfigForRecord(),
      dataSources: dataSourcesForRecord(),
      dataQuality: {
        homeXgCoverage: d.homeAnalysis.xgCoverage || 0,
        awayXgCoverage: d.awayAnalysis.xgCoverage || 0,
        homeMatches: d.homeAnalysis.n || 0,
        awayMatches: d.awayAnalysis.n || 0,
      },
      composition: compositionSnapshotForEvent(d.lineups),
      absenceImpact: absenceSnapshotForEvent(ev),
      odds: oddsSnapshotForEvent(ev.id, recordedAt),
    });
    await savePredictions();
  } catch (_) { /* silencieux */ }
}

/* Régule les prédictions dont le match est terminé : résultat réel par issue
   et score de Brier par configuration (§10 CdC). */
async function settlePredictions() {
  let changed = false;
  for (const p of predictionsData.predictions.filter(x => !x.settled)) {
    try {
      const data = await fetchJSON(`${API}/event/${p.eventId}`, { ttl: 0 });
      const ev = data && data.event;
      if (!ev || !ev.status || ev.status.type !== "finished") continue;
      const hs = ev.homeScore && ev.homeScore.current, as_ = ev.awayScore && ev.awayScore.current;
      if (typeof hs !== "number" || typeof as_ !== "number") continue;
      const results = {
        home: hs > as_ ? 1 : 0, draw: hs === as_ ? 1 : 0, away: hs < as_ ? 1 : 0,
        over25: (hs + as_) > 2.5 ? 1 : 0, btts: (hs > 0 && as_ > 0) ? 1 : 0,
      };
      p.settled = true; p.finalScore = hs + "–" + as_; p.results = results;
      p.brier = {};
      for (const cfg of PRED_CONFIGS) {
        const probs = p.probs && p.probs[cfg];
        if (!probs) continue;
        p.brier[cfg] = {};
        for (const issue of predictionIssues(probs)) {
          const probability = predictionProbabilityForIssue(probs, issue);
          const result = predictionResultForIssue(results, issue, hs + as_);
          if (typeof probability === "number" && typeof result === "number") {
            p.brier[cfg][issue] = (probability - result) ** 2;
          }
        }
      }
      changed = true;
    } catch (_) { /* on réessaiera au prochain passage */ }
  }
  if (changed) {
    await savePredictions();
    loadBacktestReport().catch(() => {});
  }
}

/* Stats de calibration + ablation sur TOUTES les prédictions réglées (§7.5,
   §10 CdC). Brier moyen par configuration sur toutes les issues, et par axe
   d'ablation « avec / sans ». */
function computePredictionStats() {
  const settled = predictionsData.predictions.filter(p => p.settled && p.brier);
  const avgBrier = cfg => {
    let sum = 0, n = 0;
    for (const p of settled) {
      const b = p.brier[cfg];
      if (!b) continue;
      for (const issue of Object.keys(b)) {
        if (typeof b[issue] === "number") { sum += b[issue]; n++; }
      }
    }
    return n ? sum / n : null;
  };
  const axes = [];
  for (const [key, sansCfg] of [["saison", "sansSaison"], ["pondération", "sansPondération"], ["modèle (Dixon)", "dixon"]]) {
    const full = avgBrier("full"), sans = avgBrier(sansCfg);
    if (full != null && sans != null) axes.push({ key, brierFull: full, brierSans: sans });
  }
  return {
    count: settled.length,
    brierFull: avgBrier("full"),
    brierPoisson: avgBrier("poisson"),
    brierDixon: avgBrier("dixon"),
    axes,
  };
}
function updateBetsBadge() {
  const el = $("#betsCount");
  if (!el) return;
  const n = betsData.bets.filter(b => b.status === "open").length;
  el.textContent = n;
  el.hidden = n === 0;
}
const round2 = n => Math.round(n * 100) / 100;

/* Issue d'un pari selon le score final : {status:'win'|'loss', pnl} */
function betOutcome(bet, hs, as_) {
  let won;
  if (bet.market === "1x2") won = bet.selection === "1" ? hs > as_ : bet.selection === "X" ? hs === as_ : hs < as_;
  else if (isOuMarket(bet.market)) {
    const ouWon = ouBetWon(bet, hs, as_);
    if (ouWon === null) return null;
    won = ouWon;
  }
  else if (bet.market === "btts") won = bet.selection === "yes" ? (hs > 0 && as_ > 0) : !(hs > 0 && as_ > 0);
  else return null;
  return { status: won ? "win" : "loss", pnl: won ? round2(bet.stake * (bet.odd - 1)) : -round2(bet.stake) };
}

function computeBetStats(bets) {
  const settled = bets.filter(b => b.status === "win" || b.status === "loss");
  const pnl = round2(settled.reduce((a, b) => a + (num(b.pnl) || 0), 0));
  const staked = settled.reduce((a, b) => a + (num(b.stake) || 0), 0);
  const wins = settled.filter(b => b.status === "win").length;
  const modelSettled = settled.filter(b => b.prob !== null && b.prob !== undefined);
  const avgProb = modelSettled.length ? modelSettled.reduce((a, b) => a + b.prob, 0) / modelSettled.length : null;
  const group = keyFn => {
    const map = {};
    for (const b of settled) {
      const k = keyFn(b);
      map[k] = map[k] || { n: 0, wins: 0, pnl: 0 };
      map[k].n++; if (b.status === "win") map[k].wins++; map[k].pnl += num(b.pnl) || 0;
    }
    return map;
  };
  const clvBets = settled.filter(b => b.clvPct !== null && b.clvPct !== undefined);
  /* Duel de modèles (§10 CdC) : Brier moyen de chaque version sur les paris
     ayant les deux probras enregistrées, et nombre de paris où chacun était
     plus proche de la réalité. */
  const duelBets = settled.filter(b => typeof b.brierPoisson === "number" && typeof b.brierDixon === "number");
  const avgOf = arr => arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : null;
  /* Ablation fine (§10.4 CdC) : pour chaque axe d'ajustement, Brier moyen
     « avec » (prob actif full) vs « sans » l'ajustement, sur les paris ayant
     les deux probras. sansWins = nombre de paris où le « sans » est plus juste. */
  const ablationAxes = [];
  for (const [key, sansKey] of [["saison", "brierSansSaison"], ["pondération", "brierSansPondération"]]) {
    let n = 0, sumFull = 0, sumSans = 0, sansWins = 0;
    for (const b of settled) {
      if (typeof b.prob !== "number" || typeof b[sansKey] !== "number") continue;
      const R = b.status === "win" ? 1 : 0;
      const full = (b.prob - R) ** 2;
      sumFull += full; sumSans += b[sansKey]; n++;
      if (b[sansKey] < full) sansWins++;
    }
    if (n > 0) ablationAxes.push({ key, n, brierFull: sumFull / n, brierSans: sumSans / n, sansWins });
  }
  /* Métriques de calibration formelles (§7.5, §10 CdC) : Brier et Log Loss du
     modèle sur les paris réglés, comparés au marché (proba implicite sans
     marge, reconstruite fair = prob − edge). R = 1 si gagné, 0 si perdu.
     Brier plus bas = mieux calibré ; le modèle doit faire mieux que le marché. */
  const clampP = p => Math.min(1 - 1e-6, Math.max(1e-6, p));
  let brierModelSum = 0, logLossSum = 0, brierMarketSum = 0, calN = 0, calMarketN = 0;
  for (const b of settled) {
    if (typeof b.prob !== "number") continue;
    const R = b.status === "win" ? 1 : 0;
    const p = clampP(b.prob);
    brierModelSum += (p - R) ** 2;
    logLossSum += -(R * Math.log(p) + (1 - R) * Math.log(1 - p));
    calN++;
    if (typeof b.edge === "number") {
      const fair = clampP(b.prob - b.edge);
      brierMarketSum += (fair - R) ** 2;
      calMarketN++;
    }
  }
  return {
    settledCount: settled.length, wins, losses: settled.length - wins, pnl, staked,
    calCount: calN,
    brierModel: calN ? brierModelSum / calN : null,
    logLossModel: calN ? logLossSum / calN : null,
    brierMarket: calMarketN ? brierMarketSum / calMarketN : null,
    ablation: ablationAxes,
    duelCount: duelBets.length,
    brierPoisson: avgOf(duelBets.map(b => b.brierPoisson)),
    brierDixon: avgOf(duelBets.map(b => b.brierDixon)),
    duelDixonWins: duelBets.filter(b => duelVerdict(b) === "dixon").length,
    duelPoissonWins: duelBets.filter(b => duelVerdict(b) === "poisson").length,
    duelTies: duelBets.filter(b => duelVerdict(b) === "tie").length,
    clvCount: clvBets.length,
    avgClv: clvBets.length ? clvBets.reduce((a, b) => a + b.clvPct, 0) / clvBets.length : null,
    pctClvPos: clvBets.length ? clvBets.filter(b => b.clvPct > 0).length / clvBets.length : null,
    roi: staked > 0 ? pnl / staked : null,
    winrate: settled.length ? wins / settled.length : null,
    modelCount: modelSettled.length, avgProb,
    modelWinrate: modelSettled.length ? modelSettled.filter(b => b.status === "win").length / modelSettled.length : null,
    byMarket: group(b => isOuMarket(b.market) ? `ou_${b.market === "over25" ? "2.5" : b.line}` : b.market),
    byEdge: group(b => (b.edge === null || b.edge === undefined) ? "Sans modèle" : b.edge >= 0.10 ? "Écart ≥ 10 %" : b.edge >= 0.05 ? "Écart 5–10 %" : "Écart < 5 %"),
    byProb: group(b => (b.prob === null || b.prob === undefined) ? "Sans modèle" : b.prob < 0.30 ? "Proba < 30 %" : b.prob < 0.45 ? "Proba 30–45 %" : b.prob < 0.60 ? "Proba 45–60 %" : "Proba > 60 %"),
    byOdds: group(b => !b.odd ? "—" : b.odd < 1.8 ? "Cote < 1,80" : b.odd <= 2.5 ? "Cote 1,80–2,50" : "Cote > 2,50"),
    byCompetition: group(b => b.competition || "Autre"),
  };
}
function currentBankroll(bets = betsData.bets, startBankroll = betsData.settings.startBankroll) {
  const pnl = bets.filter(b => b.pnl !== null && b.pnl !== undefined).reduce((a, b) => a + (num(b.pnl) || 0), 0);
  const openStakes = bets.filter(b => b.status === "open").reduce((a, b) => a + (num(b.stake) || 0), 0);
  return startBankroll + pnl - openStakes;
}

/* Diagnostics automatiques : où le modèle se trompe, calculé sur les paris réglés.
   Volontairement sans auto-ajustement des paramètres : l'app diagnostique, l'utilisateur
   ajuste les seuils (réglages) — ajuster automatiquement sur de petits échantillons =
   sur-apprentissage. */
function modelDiagnostics(bets) {
  const settled = bets.filter(b => b.status === "win" || b.status === "loss");
  const model = settled.filter(b => b.prob !== null && b.prob !== undefined);
  const out = [];
  if (model.length < 15) {
    out.push({ level: "info", text: `Pas encore assez de paris modèle réglés pour diagnostiquer (${model.length} / 30 visés). En dessous, les résultats sont surtout du bruit : ne changez pas les seuils trop vite.` });
    return out;
  }
  const wins = model.filter(b => b.status === "win").length;
  const wr = wins / model.length;
  const ap = model.reduce((a, b) => a + b.prob, 0) / model.length;
  const gapPts = Math.round((wr - ap) * 100);
  if (gapPts <= -10) out.push({ level: "warn", text: `Modèle surconfiant de ${Math.abs(gapPts)} pts : il annonce des probabilités trop élevées. Envisagez de relever le seuil d'écart ou de baisser la fraction de Kelly.` });
  else if (gapPts >= 10) out.push({ level: "good", text: `Modèle plutôt prudent (+${gapPts} pts) : il réussit plus souvent que ses probabilités annoncées.` });
  else out.push({ level: "good", text: `Calibration globale correcte (${gapPts >= 0 ? "+" : ""}${gapPts} pts d'écart) sur ${model.length} paris modèle.` });

  const big = model.filter(b => b.edge !== null && b.edge !== undefined && b.edge >= 0.10);
  if (big.length >= 8) {
    const bw = big.filter(b => b.status === "win").length / big.length;
    const bp = big.reduce((a, b) => a + b.prob, 0) / big.length;
    const pnlB = round2(big.reduce((a, b) => a + (num(b.pnl) || 0), 0));
    if (bw < bp - 0.15) out.push({ level: "warn", text: `Tranche écart ≥ 10 % (${big.length} paris) : réussite réelle très inférieure à la proba annoncée — ce sont souvent des cotes « pièges » ou des nouvelles déjà intégrées par le marché. Exigez un contexte fort avant de miser dessus.` });
    else if (pnlB < 0) out.push({ level: "warn", text: `Tranche écart ≥ 10 % en perte (${pnlB} € sur ${big.length} paris) malgré le modèle.` });
  }
  const favs = model.filter(b => b.prob > 0.60);
  if (favs.length >= 10) {
    const fw = favs.filter(b => b.status === "win").length / favs.length;
    if (fw < 0.55) out.push({ level: "warn", text: `Favoris annoncés > 60 % (${favs.length} paris) : seulement ${Math.round(fw * 100)} % de réussite réelle — le modèle surestime les gros favoris.` });
  }
  for (const [mk, g] of Object.entries(computeBetStats(bets).byMarket)) {
    if (g.n >= 10 && g.pnl < 0) out.push({ level: "warn", text: `Marché « ${marketLabel(mk)} » en perte (${round2(g.pnl)} € sur ${g.n} paris) : à surveiller ou à éviter.` });
  }
  const clvB = settled.filter(b => b.clvPct !== null && b.clvPct !== undefined);
  if (clvB.length >= 15) {
    const avg = clvB.reduce((a, b) => a + b.clvPct, 0) / clvB.length;
    if (avg <= -3) out.push({ level: "warn", text: `CLV moyen ${avg.toFixed(1).replace(".", ",")} % sur ${clvB.length} paris : la cote de clôture vous juge régulièrement trop optimiste — vos signaux sont souvent déjà dans les cotes.` });
    else if (avg >= 3) out.push({ level: "good", text: `CLV moyen +${avg.toFixed(1).replace(".", ",")} % : vous battez régulièrement la cote de clôture, bon signe à long terme.` });
  }
  if (!out.length) out.push({ level: "info", text: "Aucune anomalie nette détectée sur vos paris réglés." });
  return out;
}

/* Règle les paris ouverts dont le match est terminé (score officiel) */
async function settleOpenBets() {
  let changed = false;
  for (const bet of betsData.bets.filter(b => b.status === "open")) {
    try {
      const data = await fetchJSON(`${API}/event/${bet.eventId}`, { ttl: 0 });
      const ev = data && data.event;
      if (!ev || !ev.status || ev.status.type !== "finished") continue;
      const hs = ev.homeScore && ev.homeScore.current, as_ = ev.awayScore && ev.awayScore.current;
      if (typeof hs !== "number" || typeof as_ !== "number") continue;
      const out = betOutcome(bet, hs, as_);
      if (!out) continue;
      /* CLV indicatif : dernière cote relevée par le serveur avant le coup d'envoi (même bookmaker) */
      bet.closingOdd = null; bet.clvPct = null;
      if (CLOSING_URL) {
        try {
          const cj = await fetchJSON(`${CLOSING_URL}?eventId=${bet.eventId}`, { ttl: 0, bypass: true });
          const co = cj && cj.closingOdds;
          if (co) {
            const ouLine = bet.market === "over25" ? 2.5 : Number(bet.line);
            const key = bet.market === "1x2" ? (bet.selection === "1" ? "home" : bet.selection === "X" ? "draw" : "away")
              : isOuMarket(bet.market) ? (ouLine === 2.5 ? (bet.selection === "over" ? "over" : "under") : null)
              : (bet.selection === "yes" ? "bttsYes" : "bttsNo");
            if (key && co[key]) { bet.closingOdd = co[key]; bet.clvPct = round2((bet.odd / co[key] - 1) * 100); }
          }
        } catch (_) {}
      }
      bet.status = out.status; bet.pnl = out.pnl;
      bet.finalScore = hs + "–" + as_;
      /* Duel de modèles (§10 CdC) : score de Brier par pari pour chaque version
         — (proba prédite − résultat réel)². Plus petit = plus proche de la réalité. */
      const R = out.status === "win" ? 1 : 0;
      bet.brierPoisson = typeof bet.probPoisson === "number" ? (bet.probPoisson - R) ** 2 : null;
      bet.brierDixon = typeof bet.probDixon === "number" ? (bet.probDixon - R) ** 2 : null;
      /* Ablation fine (§10.4 CdC) : Brier des configurations « sans » pour
         comparer avec/sans chaque ajustement (même rho actif que prob). */
      bet.brierSansSaison = typeof bet.probSansSaison === "number" ? (bet.probSansSaison - R) ** 2 : null;
      bet.brierSansPondération = typeof bet.probSansPondération === "number" ? (bet.probSansPondération - R) ** 2 : null;
      bet.brierAvecAbsents = typeof bet.probAvecAbsents === "number" ? (bet.probAvecAbsents - R) ** 2 : null;
      bet.settledAt = new Date().toISOString();
      changed = true;
    } catch (_) { /* on réessaiera au prochain passage */ }
  }
  if (changed) { await saveBetsData(); showToast("Paris réglés automatiquement à jour"); }
}

/* Relevés de cotes du serveur : mouvements depuis l'ouverture / chute rapide */
async function refreshMoves() {
  if (!MOVES_URL) return false;
  try {
    const data = await fetchJSON(MOVES_URL, { ttl: 0, bypass: true });
    if (!data || typeof data !== "object") return false;
    let changed = false;
    for (const [eid, m] of Object.entries(data)) {
      const key = JSON.stringify([m.latestOdds || {}, m.latestUnibet || {}, m.latestPoly || {}]);
      const prev = state.movesByEvent.get(Number(eid));
      if (!prev || prev._k !== key) { m._k = key; state.movesByEvent.set(Number(eid), m); changed = true; }
    }
    return changed;
  } catch (_) { return false; }
}

/* Correspondance candidat du modèle -> enregistrement de pari */
function candToRecord(c) {
  if (String(c.key).startsWith("ou_")) {
    const [, line, sel] = c.key.split("_");
    return { market: "ou", sel, line };
  }
  if (c.key === "over25") return { market: "over25", sel: "over" };
  if (c.key === "btts") return { market: "btts", sel: "yes" };
  return { market: "1x2", sel: c.key === "N" ? "X" : c.key };
}
function recAttrs(market, sel, label, odd, prob, edge, line = null) {
  if (!isRecordableOuMarket(market, line)) return "";
  const n = v => (v === null || v === undefined ? "" : v);
  const lineAttr = line === null || line === undefined ? "" : ` data-line="${esc(line)}"`;
  return `data-record="1" data-market="${market}" data-sel="${sel}" data-label="${esc(label)}" data-odd="${n(odd)}" data-prob="${n(prob)}" data-edge="${n(edge)}"${lineAttr}`;
}

/* ================= Chargement des matchs (5 jours, 3 onglets visibles + slide) ================= */
async function compSeasonId(tid, bypass = false) {
  const cacheKey = `seasons_${tid}`;
  const cached = bypass ? null : cacheGet(cacheKey, TTL.seasons);
  if (cached && cached.seasons && cached.seasons[0] && cached.seasons[0].id) return cached.seasons[0].id;
  const data = await fetchJSON(`${API}/unique-tournament/${tid}/seasons`, { ttl: TTL.seasons, cacheKey, bypass });
  const seasons = (data && data.seasons) || [];
  return seasons.length ? seasons[0].id : null;
}

async function loadCompetitionFixtures(comp, bypass = false) {
  const sid = await compSeasonId(comp.tid, bypass);
  if (!sid) return [];
  const windowStart = startOfDay(Date.now()).getTime() / 1000;
  const windowEnd = windowStart + DAY_COUNT * 86400;
  const seen = new Map();
  const pages = { next: DAY_COUNT > 3 ? [0, 1] : [0], last: [0] }; // 2 pages "next" pour couvrir 5 jours
  for (const kind of ["next", "last"]) {
    for (const pg of pages[kind]) {
      try {
        const data = await fetchJSON(`${API}/unique-tournament/${comp.tid}/season/${sid}/events/${kind}/${pg}`, { ttl: TTL.fixtures, bypass });
        for (const ev of data.events || []) {
          if (ev.startTimestamp >= windowStart && ev.startTimestamp < windowEnd) seen.set(ev.id, ev);
        }
      } catch (e) {
        /* certaines compétitions (ex. Ligue Conférence) n'exposent pas "next" */
        if (bypass && !String(e.message).startsWith("HTTP 404")) throw e;
      }
    }
  }
  const list = [...seen.values()].sort((a, b) => a.startTimestamp - b.startTimestamp);
  list.forEach(ev => { ev.__tid = comp.tid; }); // étiquette compétition (voir compIdOf)
  state.compEvents.set(comp.tid, list);
  list.forEach(ev => state.eventsById.set(ev.id, ev));
  return list;
}

async function loadAllFixtures(bypass = false) {
  state.fixturesState = "loading";
  if (!COMPETITIONS.length) {
    state.fixturesState = "loaded";
    state.compEvents.clear();
    setStatus("Aucune compétition activée dans competitions.json.");
    renderDayTabs();
    renderLeagueChips();
    renderList();
    return;
  }
  setStatus(`Chargement des matchs des ${DAY_COUNT} prochains jours…`);
  const results = await Promise.allSettled(COMPETITIONS.map(c => loadCompetitionFixtures(c, bypass)));
  const failures = results.filter(r => r.status === "rejected").length;
  if (failures < COMPETITIONS.length) state.lastFixturesAt = new Date().toISOString();
  renderDayTabs();
  renderLeagueChips();
  renderList();
  const total = [...state.compEvents.values()].reduce((a, l) => a + l.length, 0);
  const now = new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  setStatus(total
    ? `Mise à jour ${now} · ${total} match${total > 1 ? "s" : ""} sur ${DAY_COUNT} jours${failures ? ` · ${failures} compétition(s) indisponible(s)` : ""}`
    : `Aucun match dans les ${DAY_COUNT} prochains jours sur les compétitions suivies (trêve ?).`);
  state.fixturesState = (total === 0 && failures === COMPETITIONS.length) ? "error" : "loaded";
  if (state.fixturesState === "error") renderList();
  queueLazyLoads();
  refreshMoves().then(changed => { if (changed) renderList(); }).catch(() => {});
  if (bypass && failures) throw new Error(`${failures} compétition(s) indisponible(s)`);
}

/* ================= Rendu de la liste ================= */
function setStatus(msg, isError = false) {
  const el = $("#statusBar");
  el.innerHTML = isError ? esc(msg) : msg;
  el.classList.toggle("error", isError);
}

function renderDayTabs() {
  const wrap = $("#dayTabs");
  wrap.innerHTML = "";
  for (let i = 0; i < DAY_COUNT; i++) {
    const d = new Date(Date.now() + i * 86400000);
    const label = i === 0 ? "Aujourd'hui" : i === 1 ? "Demain" : d.toLocaleDateString("fr-FR", { weekday: "long" });
    const sub = d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
    const count = countForDay(i);
    const btn = document.createElement("button");
    btn.className = "day-tab";
    btn.setAttribute("aria-selected", state.dayOffset === i ? "true" : "false");
    btn.innerHTML = `<b>${esc(label)}</b><span>${esc(sub)} · ${count} match${count > 1 ? "s" : ""}</span>`;
    btn.onclick = () => { leaveOverlayViews(); state.dayOffset = i; renderDayTabs(); renderLeagueChips(); renderList(); queueLazyLoads(); };
    wrap.appendChild(btn);
  }
}
function eventsForOffset(offset) {
  const start = startOfDay(Date.now()).getTime() / 1000 + offset * 86400;
  const end = start + 86400;
  let all = [];
  for (const list of state.compEvents.values()) all = all.concat(list);
  return all.filter(ev => ev.startTimestamp >= start && ev.startTimestamp < end);
}
function countForDay(offset) { return eventsForOffset(offset).length; }

function renderLeagueChips() {
  const wrap = $("#leagueChips");
  const dayEvents = eventsForOffset(state.dayOffset);
  const counts = {};
  dayEvents.forEach(ev => { const t = compIdOf(ev); counts[t] = (counts[t] || 0) + 1; });
  wrap.innerHTML = "";
  const mkChip = (value, label, count, color) => {
    const b = document.createElement("button");
    b.className = "chip";
    b.setAttribute("aria-pressed", state.leagueFilter === value ? "true" : "false");
    b.innerHTML = `${color ? `<span class="dot" style="background:${color}"></span>` : ""}${esc(label)}${count !== null ? `<span class="count">${count}</span>` : ""}`;
    b.onclick = () => { leaveOverlayViews(); state.leagueFilter = value; renderLeagueChips(); renderList(); queueLazyLoads(); };
    wrap.appendChild(b);
  };
  mkChip("all", "Tous les championnats", dayEvents.length, null);
  for (const c of COMPETITIONS) {
    if (!counts[c.tid]) continue;
    mkChip(String(c.tid), c.name, counts[c.tid], c.color);
  }
}

function filteredEvents() {
  let list = eventsForOffset(state.dayOffset);
  if (state.leagueFilter !== "all") list = list.filter(ev => String(compIdOf(ev)) === state.leagueFilter);
  if (state.favOnly) list = list.filter(ev => state.favorites.has(ev.id));
  if (state.search) {
    const q = state.search.trim().toLowerCase();
    list = list.filter(ev =>
      (ev.homeTeam.name || "").toLowerCase().includes(q) ||
      (ev.awayTeam.name || "").toLowerCase().includes(q) ||
      (ev.homeTeam.shortName || "").toLowerCase().includes(q) ||
      (ev.awayTeam.shortName || "").toLowerCase().includes(q));
  }
  return list.sort((a, b) => a.startTimestamp - b.startTimestamp);
}

function statusOf(ev) { return ev.status && ev.status.type; }
function isLive(ev) { return statusOf(ev) === "inprogress"; }
function isFinished(ev) { return statusOf(ev) === "finished"; }
function liveLabel(ev) {
  if (!isLive(ev)) return null;
  const st = ev.status || {};
  if (st.description) return st.description;
  if (typeof st.minute === "number") return st.minute + "'";
  return "LIVE";
}

function moveArrow(change) {
  if (!change) return "";
  /* change < 0 : cote raccourcie (probabilité en hausse) · change > 0 : cote allongée */
  return change < 0 ? `<span class="mv down">▼</span>` : `<span class="mv up">▲</span>`;
}

function oddsChipsHTML(ev) {
  const o = state.oddsByEvent.get(ev.id);
  const chip = (lbl, val, ch) => {
    if (val === null || val === undefined) return `<div class="odd-chip empty"><div class="lbl">${lbl}</div><div class="val">—</div></div>`;
    return `<div class="odd-chip" data-odd="${lbl}"><div class="lbl">${lbl}</div><div class="val">${val.toFixed(2)}${moveArrow(ch)}</div></div>`;
  };
  if (!o) return `<div class="card-odds">${["1", "N", "2"].map(c => `<div class="odd-chip empty"><div class="lbl">${c}</div><div class="val">…</div></div>`).join("")}</div>`;
  return `<div class="card-odds">${chip("1", o.home, o.change["1x2_1"])}${chip("N", o.draw, o.change["1x2_X"])}${chip("2", o.away, o.change["1x2_2"])}</div>`;
}

function scoreHTML(ev, side) {
  if (isLive(ev) || isFinished(ev)) {
    const s = side === "home" ? ev.homeScore : ev.awayScore;
    return `<span class="team-score">${s && typeof s.current === "number" ? s.current : "—"}</span>`;
  }
  return `<span class="form-dots" data-form-for="${side === "home" ? ev.homeTeam.id : ev.awayTeam.id}"><span class="fdot none">·</span></span>`;
}

function matchCardHTML(ev) {
  const meta = compMetaOf(ev) || {};
  const live = isLive(ev), finished = isFinished(ev);
  const timeLbl = live ? liveLabel(ev) : finished ? "Terminé" : fmtTime(ev.startTimestamp);
  const cd = !live && !finished ? countdown(ev.startTimestamp) : null;
  const fav = state.favorites.has(ev.id);
  const hs = ev.homeScore && ev.homeScore.current, as = ev.awayScore && ev.awayScore.current;
  const homeWin = finished && hs > as, awayWin = finished && as > hs;
  const venue = ev.venue && ev.venue.name;
  const cv = cachedValueFor(ev); // badge valeur si le modèle est déjà calculé (cache)
  let moveBadge = "";
  const mv = state.movesByEvent.get(ev.id);
  if (mv && !isFinished(ev)) {
    const worstOf = obj => {
      const moves = [["home", "1"], ["draw", "N"], ["away", "2"]]
        .map(([key, label]) => ({ key, label, value: obj && obj[key] }))
        .filter(move => typeof move.value === "number" && Number.isFinite(move.value));
      return moves.length ? moves.reduce((worst, move) => move.value < worst.value ? move : worst) : null;
    };
    const mOpen = worstOf(mv.moveOpenPct), m30 = worstOf(mv.move30Pct);
    if (mOpen && mOpen.value <= -10) moveBadge = `<span class="move-chip" title="Cote ${mOpen.label} en baisse de ${Math.abs(mOpen.value).toFixed(0)} % depuis le premier relevé du serveur (relevés toutes les 10 min) — prix dégradé, tu paierais après la nouvelle"><b class="move-odd">${mOpen.label}</b> ▼ ${mOpen.value.toFixed(0).replace(".", ",")} % depuis l'ouverture</span> `;
    else if (m30 && m30.value <= -5) moveBadge = `<span class="move-chip rapid" title="Chute rapide de la cote ${m30.label} relevée par le serveur sur les ~30 dernières minutes — probable nouvelle (composition, blessure…) déjà intégrée au prix"><b class="move-odd">${m30.label}</b> ▼ ${m30.value.toFixed(0).replace(".", ",")} % en ~30 min</span> `;
  }
  let polyBadge = "";
  if (mv && mv.latestPoly && mv.latestOdds && !isFinished(ev)) {
    let bestPoly = null;
    for (const [k, lbl] of [["home", "1"], ["draw", "N"], ["away", "2"]]) {
      const p = mv.latestPoly[k], s = mv.latestOdds[k];
      if (p && s) { const d = s / (1 / p) - 1; if (!bestPoly || d > bestPoly.d) bestPoly = { lbl, d }; }
    }
    if (bestPoly && bestPoly.d >= 0.07) polyBadge = `<span class="poly-chip" title="La cote affichée dépasse d'au moins 7 % la cote juste estimée par le marché Polymarket">Marché +${Math.round(bestPoly.d * 100)} % sur le ${bestPoly.lbl}</span> `;
  }
  return `
  <button class="match-card ${live ? "live" : ""}" data-event-id="${ev.id}" aria-label="${esc(ev.homeTeam.name)} contre ${esc(ev.awayTeam.name)}">
    ${live ? `<span class="live-bar"></span>` : ""}
    <span class="card-top">
      <span class="card-time ${live ? "live" : ""}">${esc(timeLbl || "")}</span>
      ${cd ? `<span class="card-count">${esc(cd)}</span>` : ""}
      <span class="card-venue">${esc(venue || meta.name || "")}</span>
      <span class="fav-star ${fav ? "on" : ""}" data-fav="${ev.id}" role="button" aria-label="Ajouter aux favoris" title="Favori">
        <svg viewBox="0 0 24 24"><path d="M12 2.6l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.5l-5.9 3.1 1.2-6.5L2.5 9.5l6.6-.9z" fill="currentColor"/></svg>
      </span>
    </span>
    <span class="team-row">${logoHTML(ev.homeTeam)}<span class="team-name ${homeWin ? "winner" : ""}">${esc(ev.homeTeam.name)}</span><span data-pos-for="${ev.homeTeam.id}"></span>${scoreHTML(ev, "home")}</span>
    <span class="team-row">${logoHTML(ev.awayTeam)}<span class="team-name ${awayWin ? "winner" : ""}">${esc(ev.awayTeam.name)}</span><span data-pos-for="${ev.awayTeam.id}"></span>${scoreHTML(ev, "away")}</span>
    ${oddsChipsHTML(ev)}
    <span class="card-note">${polyBadge}${moveBadge}<span data-value-for="${ev.id}">${cv ? `<span class="value-badge" title="Écart modèle xG vs cote (edge) et espérance de rendement (EV)">Valeur ${esc(cv.short)} ${cv.dec.toFixed(2)} (edge +${Math.round(cv.edge * 100)} %${cv.ev !== null && cv.ev !== undefined ? ` · EV ${cv.ev >= 0 ? "+" : ""}${(cv.ev * 100).toFixed(0)} %` : ""})</span>` : ""}</span><span data-note-for="${ev.id}"></span></span>
  </button>`;
}

function dashboardTimestampMs(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function predictionModelForDashboard(probs) {
  if (!probs) return null;
  const over = { ...(probs.over || {}) };
  for (const [line, pair] of Object.entries(probs.ou || {})) {
    if (pair && typeof pair.over === "number") over[line] = pair.over;
  }
  return {
    home: probs.home, draw: probs.draw, away: probs.away,
    over25: probs.over25, btts: probs.btts,
    over: Object.keys(over).length ? over : null,
  };
}

function predictionQualityForDashboard(prediction) {
  const quality = prediction && prediction.dataQuality;
  if (!quality || (quality.homeXgCoverage === undefined && quality.awayXgCoverage === undefined && quality.homeMatches === undefined && quality.awayMatches === undefined)) return null;
  const coverageRatio = (covered, matches) => {
    const coveredCount = Number(covered) || 0;
    const matchCount = Number(matches) || 0;
    if (matchCount <= 0 || coveredCount < 0 || coveredCount > matchCount) return 0;
    return coveredCount / matchCount;
  };
  return {
    coverage: Math.min(
      coverageRatio(quality.homeXgCoverage, quality.homeMatches),
      coverageRatio(quality.awayXgCoverage, quality.awayMatches),
    ),
    nHome: Number(quality.homeMatches) || 0,
    nAway: Number(quality.awayMatches) || 0,
  };
}

function predictionOpportunities(prediction, now = Date.now()) {
  if (!prediction || prediction.settled) return [];
  const kickoffMs = dashboardTimestampMs(prediction.kickoff || prediction.eventTime);
  if (kickoffMs === null || kickoffMs <= now) return [];
  const consultedMs = dashboardTimestampMs(prediction.consultedAt || prediction.recordedAt || prediction.retrievedAt);
  if (consultedMs === null || consultedMs >= kickoffMs) return [];
  const recordedConfig = prediction.modelConfig && typeof prediction.modelConfig === "object" ? prediction.modelConfig.activeConfig : prediction.modelConfig;
  const config = PRED_CONFIGS.includes(recordedConfig) ? recordedConfig : "full";
  const probs = prediction.probs && prediction.probs[config];
  const odds = prediction.odds;
  if (!probs || !odds) return [];
  const observedMs = dashboardTimestampMs(odds.observedAt || odds.collectedAt);
  if (observedMs === null || observedMs >= kickoffMs) return [];
  const event = state.eventsById.get(Number(prediction.eventId)) || {
    id: prediction.eventId,
    homeTeam: { name: prediction.home || "Domicile", shortName: prediction.home || "D" },
    awayTeam: { name: prediction.away || "Extérieur", shortName: prediction.away || "E" },
  };
  if (state.eventsById.has(Number(prediction.eventId)) && !isPreMatchEvent(event, now)) return [];
  const model = predictionModelForDashboard(probs);
  if (!model || !hasSufficientData(predictionQualityForDashboard(prediction))) return [];
  const minEdge = betsData.settings && betsData.settings.minEdge !== undefined ? betsData.settings.minEdge : 0.05;
  return modelCandidates(event, model, odds).filter(candidate => candidate.edge >= minEdge && candidate.ev !== null && candidate.ev > 0 && isDisplayableValue(candidate));
}

function dashboardOpportunities(predictions = predictionsData.predictions, now = Date.now()) {
  const output = [];
  for (const prediction of Array.isArray(predictions) ? predictions : []) {
    for (const candidate of predictionOpportunities(prediction, now)) output.push({ prediction, candidate });
  }
  return output.sort((a, b) => b.candidate.edge - a.candidate.edge);
}

const HISTORY_SECTION_IDS = ["globalDashboardSection", "betsHistorySection", "exportsSection"];
const HISTORY_ORDER_KEY = "pf_history_section_order";

function normalizeHistorySectionOrder(value) {
  const requested = Array.isArray(value) ? value : [];
  const order = [];
  for (const id of [...requested, ...HISTORY_SECTION_IDS]) {
    if (HISTORY_SECTION_IDS.includes(id) && !order.includes(id)) order.push(id);
  }
  return order;
}

function readHistorySectionOrder() {
  if (state.historySectionOrder) return normalizeHistorySectionOrder(state.historySectionOrder);
  let saved = null;
  try { saved = JSON.parse(safeLSGet(HISTORY_ORDER_KEY) || "null"); } catch (_) {}
  state.historySectionOrder = normalizeHistorySectionOrder(saved);
  return state.historySectionOrder;
}

function saveHistorySectionOrder(value) {
  state.historySectionOrder = normalizeHistorySectionOrder(value);
  safeLSSet(HISTORY_ORDER_KEY, JSON.stringify(state.historySectionOrder));
  return state.historySectionOrder;
}

function moveHistorySection(sectionId, direction) {
  const order = readHistorySectionOrder();
  const index = order.indexOf(sectionId);
  const target = index + (direction === "up" ? -1 : 1);
  if (index < 0 || target < 0 || target >= order.length) return order;
  [order[index], order[target]] = [order[target], order[index]];
  return saveHistorySectionOrder(order);
}

function historyReorderControlsHTML(sectionId, label) {
  const order = readHistorySectionOrder();
  const index = order.indexOf(sectionId);
  const button = (direction, symbol, text) => {
    const disabled = (direction === "up" && index <= 0) || (direction === "down" && index === order.length - 1);
    return `<button type="button" class="btn mini ghost history-reorder-button" data-move-history-section="${esc(sectionId)}" data-direction="${direction}" title="${esc(text)} ${esc(label)}" aria-label="${esc(text)} ${esc(label)}" ${disabled ? "disabled" : ""}>${symbol}</button>`;
  };
  return `<span class="history-reorder-controls">${button("up", "↑", "Monter")}${button("down", "↓", "Descendre")}</span>`;
}

function globalDashboardHTML(predictions = predictionsData.predictions, bets = betsData.bets) {
  const predictionList = Array.isArray(predictions) ? predictions : [];
  const betList = Array.isArray(bets) ? bets : [];
  const upcoming = new Map();
  for (const list of state.compEvents.values()) {
    for (const event of list || []) if (isPreMatchEvent(event)) upcoming.set(event.id, event);
  }
  const opportunities = dashboardOpportunities(predictionList);
  const openBets = betList.filter(bet => bet && bet.status === "open").length;
  const compositionAlerts = [...state.missingByEvent.values()].filter(item => item && item.count > 0).length;
  const insufficient = predictionList.filter(prediction => prediction && !prediction.settled && !hasSufficientData(predictionQualityForDashboard(prediction))).length;
  const kpi = (value, label) => `<div class="kpi"><div class="k-val">${value}</div><div class="k-lbl">${label}</div></div>`;
  const top = opportunities.slice(0, 3).map(({ prediction, candidate }) => {
    const match = prediction.home && prediction.away ? `${prediction.home} vs ${prediction.away}` : `Match ${prediction.eventId}`;
    return `<div>${esc(match)} · ${esc(candidate.label)} <span class="sub">edge +${(candidate.edge * 100).toFixed(1).replace(".", ",")} %</span></div>`;
  }).join("");
  const freshness = state.lastFixturesAt ? fmtDateTime(state.lastFixturesAt) : "pas encore actualisée";
  return `<details class="section global-dashboard" id="globalDashboardSection"><summary><b>Tableau de bord global local</b>${historyReorderControlsHTML("globalDashboardSection", "tableau de bord")}</summary>
    <p class="hint">Synthèse des données déjà collectées sur cet appareil ; aucune analyse massive. Les prédictions sans couverture xG ou avec historique insuffisant sont exclues automatiquement des opportunités, mais leur historique reste conservé pour le backtest.</p>
    ${state.dashboardAbsenceEventId ? absenceDashboardHTML(state.dashboardAbsenceEventId) : ""}
    <div class="kpi-row">${kpi(upcoming.size, "Matchs à venir chargés")}${kpi(predictionList.length, "Prédictions locales")}${kpi(opportunities.length, "Opportunités potentielles")}${kpi(openBets, "Paris ouverts")}${kpi(compositionAlerts, "Matchs avec absents connus")}${kpi(insufficient, "Données insuffisantes")}</div>
    <p class="hint"><b>Fraîcheur :</b> ${esc(freshness)}</p>
    ${top ? `<div class="hint"><b>À vérifier en priorité :</b>${top}</div>` : `<p class="hint">Aucune opportunité potentielle sur les prédictions pré-match valides.</p>`}
  </details>`;
}

function renderList() {
  const list = filteredEvents();
  const wrap = $("#matchList");
  if (!state.compEvents.size && state.fixturesState === "loading") {
    wrap.innerHTML = `<div class="skeleton">${"<div class='skel-card'></div>".repeat(4)}</div>`;
    return;
  }
  if (!state.compEvents.size && state.fixturesState === "error") {
    wrap.innerHTML = `<div class="empty-state"><h3>Source de données injoignable</h3><p>Impossible de récupérer les matchs pour le moment (l'API SofaScore bloque ou limite temporairement les accès). Vérifiez votre connexion, attendez quelques minutes, puis touchez « Actualiser ».</p></div>`;
    return;
  }
  if (!list.length) {
    const msg = state.favOnly
      ? `<h3>Aucun favori ce jour-là</h3><p>Touchez l'étoile d'un match pour l'ajouter à vos favoris et le retrouver ici.</p>`
      : state.search
        ? `<h3>Aucun match trouvé</h3><p>Aucune équipe ne correspond à « ${esc(state.search)} » sur la journée sélectionnée.</p>`
        : `<h3>Pas de match ce jour-là</h3><p>Aucune rencontre des championnats suivis sur cette journée (trêve, ou matchs des Coupes d'Europe programmés un autre jour). Essayez le lendemain.</p>`;
    wrap.innerHTML = `<div class="empty-state">${msg}</div>`;
    return;
  }
  /* Groupement par compétition, trié par compétition puis horaire */
  const groups = new Map();
  for (const ev of list) {
    const tid = compIdOf(ev);
    if (!groups.has(tid)) groups.set(tid, []);
    groups.get(tid).push(ev);
  }
  const ordered = COMPETITIONS.map(c => c.tid).filter(tid => groups.has(tid));
  for (const tid of groups.keys()) if (!ordered.includes(tid)) ordered.push(tid);

  wrap.innerHTML = ordered.map(tid => {
    const meta = state.compMeta.get(tid) || { name: "Compétition", short: "?", country: "", color: "#64748b" };
    const evs = groups.get(tid).sort((a, b) => a.startTimestamp - b.startTimestamp);
    return `<section class="league-group">
      <div class="league-head">
        <span class="lg-badge" style="background:${meta.color}">${esc(meta.short)}</span>
        <h2>${esc(meta.name)}</h2><span class="country">${esc(meta.country || "")}</span>
        <span class="n-matches">${evs.length} match${evs.length > 1 ? "s" : ""}</span>
      </div>
      <div class="match-grid">${evs.map(matchCardHTML).join("")}</div>
    </section>`;
  }).join("");

  wrap.querySelectorAll(".match-card").forEach(card => {
    card.addEventListener("click", e => {
      const absenceEl = e.target.closest("[data-absence-event]");
      const favEl = e.target.closest("[data-fav]");
      const id = Number(card.dataset.eventId);
      if (absenceEl) { e.stopPropagation(); openAbsenceDashboard(Number(absenceEl.dataset.absenceEvent)).catch(() => {}); return; }
      if (favEl) { e.stopPropagation(); toggleFavorite(id); return; }
      openDetail(id);
    });
    card.addEventListener("keydown", e => {
      const absenceEl = e.target.closest("[data-absence-event]");
      if (!absenceEl || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      e.stopPropagation();
      openAbsenceDashboard(Number(absenceEl.dataset.absenceEvent)).catch(() => {});
    });
  });
}

function toggleFavorite(id) {
  if (state.favorites.has(id)) state.favorites.delete(id); else state.favorites.add(id);
  safeLSSet("pf_favs", JSON.stringify([...state.favorites]));
  renderList();
  if (state.detailEventId === id) renderDetailHero();
  queueLazyLoads();
}

/* ---------- Chargement paresseux : cotes + forme + positions des cartes visibles ---------- */
let lazyObserver = null;
function queueLazyLoads() {
  if (!("IntersectionObserver" in window)) { lazyLoadVisible(); return; }
  if (lazyObserver) lazyObserver.disconnect();
  lazyObserver = new IntersectionObserver(entries => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const card = en.target;
      lazyObserver.unobserve(card);
      const id = Number(card.dataset.eventId);
      const ev = state.eventsById.get(id);
      if (!ev) continue;
      loadCardExtras(ev);
    }
  }, { rootMargin: "200px" });
  document.querySelectorAll(".match-card").forEach(c => lazyObserver.observe(c));
}
function lazyLoadVisible() {
  document.querySelectorAll(".match-card").forEach(card => {
    const ev = state.eventsById.get(Number(card.dataset.eventId));
    if (ev) loadCardExtras(ev);
  });
}

/* Compte les absents certains (blessés + suspendus) depuis les compositions */
function countMissingPlayers(lineups) {
  const players = [];
  if (lineups) {
    for (const [side, sideData] of [["home", lineups.home], ["away", lineups.away]]) {
      for (const mp of (sideData && sideData.missingPlayers) || []) {
        const player = mp.player || {};
        players.push({
          id: player.id ?? null,
          name: player.shortName || player.name || "?",
          fullName: player.name || player.shortName || "?",
          side,
          position: mp.position || player.position || "",
          description: mp.description || mp.type || "",
          expectedEndDate: mp.expectedEndDate || null,
        });
      }
    }
  }
  return { count: players.length, names: players.map(player => player.name), players, confirmed: !!(lineups && lineups.confirmed) };
}

function playerMinutesFromEvent(event) {
  if (!event) return null;
  const statistics = event.statistics || event.playerStatistics || event.stats || {};
  const values = [statistics.minutesPlayed, statistics.minutes, event.minutesPlayed, event.minutes];
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const minutes = Number(value);
    if (Number.isFinite(minutes) && minutes >= 0) return minutes;
  }
  return null;
}

function playerEventEntries(data) {
  const events = Array.isArray(data) ? data : data && Array.isArray(data.events) ? data.events : [];
  return events.map(entry => {
    let event = entry;
    if (entry && entry.event) {
      const nested = entry.event;
      const rest = { ...entry };
      delete rest.event;
      event = { ...nested, ...rest, id: nested.id ?? rest.eventId ?? nested.eventId ?? rest.id };
    }
    if (!event) return null;
    const status = event.status && (event.status.type || event.status);
    const timestamp = dashboardTimestampMs(event.startTimestamp ?? event.timestamp ?? event.kickoff ?? event.date ?? event.startDate);
    return { event, timestamp, minutes: playerMinutesFromEvent(event), finished: status === "finished" };
  }).filter(Boolean);
}

function playerImpactFromEvents(data, playerId, kickoff) {
  const target = dashboardTimestampMs(kickoff);
  const finished = playerEventEntries(data).filter(entry => entry.finished && entry.timestamp !== null && entry.minutes !== null && (target === null || entry.timestamp < target))
    .sort((a, b) => b.timestamp - a.timestamp).slice(0, 5);
  if (!target || finished.length < 5) {
    return { playerId, minutes: null, matches: finished.length, possibleMinutes: 450, percentage: null, significant: false, status: "insufficient_history" };
  }
  const minutes = finished.reduce((sum, event) => sum + event.minutes, 0);
  const possibleMinutes = finished.length * 90;
  const percentage = Math.min(1, minutes / possibleMinutes);
  return { playerId, minutes, matches: finished.length, possibleMinutes, percentage, significant: percentage > 0.75, status: "ok" };
}

async function loadPlayerEvents(playerId) {
  const loadedAt = state.playerEventsAt.get(playerId);
  if (state.playerEventsByPlayer.has(playerId) && (!loadedAt || Date.now() - loadedAt < 24 * 3600e3)) {
    return state.playerEventsByPlayer.get(playerId);
  }
  const promise = fetchJSON(`${API}/player/${playerId}/events/last/0`, { ttl: 24 * 3600e3 }).catch(() => null);
  state.playerEventsByPlayer.set(playerId, promise);
  state.playerEventsAt.set(playerId, Date.now());
  const result = await promise;
  if (!result && state.playerEventsByPlayer.get(playerId) === promise) {
    state.playerEventsByPlayer.delete(playerId);
    state.playerEventsAt.delete(playerId);
  }
  return result;
}

async function loadPlayerImpact(playerId, kickoff, teamId = null) {
  const kickoffMs = dashboardTimestampMs(kickoff);
  if (playerId === null || playerId === undefined || kickoffMs === null) return null;
  const key = `${playerId}:${teamId ?? "unknown"}:${kickoffMs}`;
  if (state.playerImpactByPlayer.has(key)) return state.playerImpactByPlayer.get(key);
  const data = await loadPlayerEvents(playerId);
  if (!data) return null;
  let impactData = data;
  if (teamId !== null && teamId !== undefined) {
    try {
      const teamData = await fetchJSON(`${API}/team/${teamId}/events/last/0`, { ttl: TTL.teamLast });
      const events = finishedEventsBefore(teamData && teamData.events, kickoffMs / 1000)
        .sort((a, b) => b.startTimestamp - a.startTimestamp).slice(0, 5);
      const minutesByEvent = new Map();
      for (const entry of playerEventEntries(data)) {
        const event = entry.event;
        const eventId = event && (event.id ?? event.eventId);
        if (eventId !== null && eventId !== undefined) minutesByEvent.set(String(eventId), entry.minutes);
      }
      impactData = {
        events: events.map(event => {
          const eventId = event.id ?? event.eventId;
          const hasEntry = minutesByEvent.has(String(eventId));
          const minutes = hasEntry ? minutesByEvent.get(String(eventId)) : 0;
          return { ...event, statistics: { ...(event.statistics || {}), minutesPlayed: minutes } };
        }),
      };
    } catch (_) { return null; }
  }
  const impact = playerImpactFromEvents(impactData, playerId, kickoff);
  state.playerImpactByPlayer.set(key, impact);
  return impact;
}

function meanWoy(rows, key, played = null) {
  const values = rows.filter(row => Number.isFinite(row[key]) && (played === null || row.played === played)).map(row => row[key]);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function trainWoyImpact(rows, playerId) {
  const sorted = (Array.isArray(rows) ? rows : []).filter(row => row && Number.isFinite(row.date) && typeof row.played === "boolean" && Number.isFinite(row.xgf) && Number.isFinite(row.xga))
    .sort((a, b) => a.date - b.date);
  const base = { playerId, validated: false, rows: sorted.length, trainRows: 0, testRows: 0, modelMaE: null, baselineMaE: null, deltaXgf: 0, deltaXga: 0, reliability: 0 };
  if (sorted.length < 10) return { ...base, status: "insufficient_data" };
  const testCount = Math.min(Math.max(2, Math.round(sorted.length * 0.3)), sorted.length - 4);
  const split = sorted.length - testCount;
  const train = sorted.slice(0, split);
  const test = sorted.slice(split);
  const withXgf = meanWoy(train, "xgf", true);
  const withoutXgf = meanWoy(train, "xgf", false);
  const withXga = meanWoy(train, "xga", true);
  const withoutXga = meanWoy(train, "xga", false);
  const testPlayed = test.filter(row => row.played).length;
  const testWithout = test.length - testPlayed;
  if ([withXgf, withoutXgf, withXga, withoutXga].some(value => value === null) || testPlayed < 1 || testWithout < 1) {
    return { ...base, status: "insufficient_data", trainRows: train.length, testRows: test.length };
  }
  const overallXgf = meanWoy(train, "xgf");
  const overallXga = meanWoy(train, "xga");
  const mae = (key, valueFor) => test.reduce((sum, row) => sum + Math.abs(row[key] - valueFor(row)), 0) / test.length;
  const modelMaE = (mae("xgf", row => row.played ? withXgf : withoutXgf) + mae("xga", row => row.played ? withXga : withoutXga)) / 2;
  const baselineMaE = (mae("xgf", () => overallXgf) + mae("xga", () => overallXga)) / 2;
  const validated = modelMaE < baselineMaE;
  const allWithXgf = meanWoy(sorted, "xgf", true);
  const allWithoutXgf = meanWoy(sorted, "xgf", false);
  const allWithXga = meanWoy(sorted, "xga", true);
  const allWithoutXga = meanWoy(sorted, "xga", false);
  if ([allWithXgf, allWithoutXgf, allWithXga, allWithoutXga].some(value => value === null)) return { ...base, status: "insufficient_data", trainRows: train.length, testRows: test.length };
  const reliability = validated ? Math.min(1, sorted.length / 20) : 0;
  const clamp = value => Math.max(-0.5, Math.min(0.5, value));
  return {
    ...base,
    status: validated ? "validated" : "not_validated",
    validated,
    trainRows: train.length,
    testRows: test.length,
    modelMaE,
    baselineMaE,
    deltaXgf: clamp((allWithXgf - allWithoutXgf) * reliability),
    deltaXga: clamp((allWithoutXga - allWithXga) * reliability),
    reliability,
    withXgf: allWithXgf,
    withoutXgf: allWithoutXgf,
    withXga: allWithXga,
    withoutXga: allWithoutXga,
  };
}

async function loadPlayerWoy(playerId, teamId, kickoff) {
  const kickoffMs = dashboardTimestampMs(kickoff);
  if (playerId === null || playerId === undefined || teamId === null || teamId === undefined || kickoffMs === null) return null;
  const key = `${playerId}:${teamId}:${kickoffMs}`;
  if (state.playerWoyByPlayer.has(key)) return state.playerWoyByPlayer.get(key);
  if (state.playerWoyLoading.has(key)) return state.playerWoyLoading.get(key);
  const promise = (async () => {
    const data = await loadPlayerEvents(playerId);
    if (!data) return null;
    const minutesByEvent = new Map();
    for (const entry of playerEventEntries(data)) {
      const event = entry.event;
      const eventId = event && (event.id ?? event.eventId);
      if (eventId !== null && eventId !== undefined) minutesByEvent.set(String(eventId), entry.minutes);
    }
    const targetKey = String(kickoffMs / 1000);
    let teamRows = state.xgAllByTeam.get(`${teamId}_${targetKey}`) || [];
    if (!teamRows.length) {
      try {
        const teamData = await fetchJSON(`${API}/team/${teamId}/events/last/0`, { ttl: TTL.teamLast });
        const events = finishedEventsBefore(teamData && teamData.events, kickoffMs / 1000)
          .sort((a, b) => b.startTimestamp - a.startTimestamp).slice(0, 20);
        teamRows = await Promise.all(events.map(async event => {
          try {
            const statsData = await fetchJSON(`${API}/event/${event.id}/statistics`, { ttl: TTL.stats });
            const stats = statsPeriod(statsData);
            const isHome = event.homeTeam && Number(event.homeTeam.id) === Number(teamId);
            const side = isHome ? "home" : "away";
            const other = isHome ? "away" : "home";
            const xgf = stats && stats.expectedGoals ? stats.expectedGoals[side] : null;
            const xga = stats && stats.expectedGoals ? stats.expectedGoals[other] : null;
            if (!Number.isFinite(xgf) || !Number.isFinite(xga)) return null;
            return { eventId: event.id, date: event.startTimestamp, xgf, xga };
          } catch (_) { return null; }
        }));
      } catch (_) { teamRows = []; }
    }
    const rows = teamRows.filter(Boolean).map(row => {
      const eventId = row.eventId ?? row.id;
      const date = dashboardTimestampMs(row.date);
      const minutes = minutesByEvent.has(String(eventId)) ? minutesByEvent.get(String(eventId)) : 0;
      return {
        eventId,
        date,
        played: Number.isFinite(minutes) && minutes > 0,
        xgf: row.xgf,
        xga: row.xga,
      };
    }).filter(row => row.date !== null && row.date < kickoffMs && Number.isFinite(row.xgf) && Number.isFinite(row.xga))
      .sort((a, b) => b.date - a.date).slice(0, 20);
    const impact = trainWoyImpact(rows, playerId);
    state.playerWoyByPlayer.set(key, impact);
    return impact;
  })();
  state.playerWoyLoading.set(key, promise);
  try { return await promise; } finally { state.playerWoyLoading.delete(key); }
}

function absenceCacheIsFresh(eventId) {
  const loadedAt = state.missingByEventAt.get(eventId);
  return !loadedAt || Date.now() - loadedAt < TTL.lineups;
}

async function loadAbsenceImpact(ev, missing) {
  if (!ev) return null;
  const eventId = Number(ev.id);
  if (!absenceCacheIsFresh(eventId)) {
    const freshMissing = await loadLineupsCount(eventId);
    if (!freshMissing) return null;
    missing = freshMissing;
  }
  if (state.absenceImpactByEvent.has(eventId)) return state.absenceImpactByEvent.get(eventId);
  if (state.absenceImpactLoading.has(eventId)) return state.absenceImpactLoading.get(eventId);
  const empty = { players: [], significant: [], significantCount: 0 };
  if (!missing || !missing.confirmed || !Array.isArray(missing.players) || missing.players.length < 2) {
    const result = { ...empty, status: "not_required" };
    state.absenceImpactByEvent.set(eventId, result);
    return result;
  }
  const players = missing.players.filter(player => player.id !== null && player.id !== undefined);
  if (players.length < 2) {
    const result = { ...empty, status: "unavailable" };
    state.absenceImpactByEvent.set(eventId, result);
    return result;
  }
  const promise = (async () => {
    const impacts = await Promise.all(players.map(player => {
      const teamId = player.side === "home" ? ev.homeTeam && ev.homeTeam.id : ev.awayTeam && ev.awayTeam.id;
      return loadPlayerImpact(player.id, ev.startTimestamp, teamId);
    }));
    const detailed = players.map((player, index) => ({ ...player, impact: impacts[index] }));
    const significant = detailed.filter(player => player.impact && player.impact.significant);
    return { ...empty, players: detailed, significant, significantCount: significant.length, status: "ok" };
  })();
  state.absenceImpactLoading.set(eventId, promise);
  try {
    const result = await promise;
    state.absenceImpactByEvent.set(eventId, result);
    return result;
  } catch (_) {
    const result = { ...empty, status: "unavailable" };
    state.absenceImpactByEvent.set(eventId, result);
    return result;
  } finally {
    state.absenceImpactLoading.delete(eventId);
  }
}

function absenceAdjustLambdas(ev, lam, enabled) {
  if (!enabled || !ev || !lam) return lam;
  const adjustment = state.absenceModelByEvent.get(Number(ev.id));
  if (!adjustment || adjustment.status !== "validated") return lam;
  const clamp = value => Math.min(3.6, Math.max(0.15, value));
  return {
    ...lam,
    home: clamp(lam.home - adjustment.homeAttack + adjustment.awayDefense),
    away: clamp(lam.away - adjustment.awayAttack + adjustment.homeDefense),
  };
}

async function prepareAbsenceModel(ev) {
  if (!ev) return null;
  const eventId = Number(ev.id);
  if (!absenceCacheIsFresh(eventId)) state.absenceModelByEvent.delete(eventId);
  if (state.absenceModelByEvent.has(eventId)) return state.absenceModelByEvent.get(eventId);
  if (state.absenceModelLoading.has(eventId)) return state.absenceModelLoading.get(eventId);
  const empty = { status: "not_required", players: [], homeAttack: 0, awayAttack: 0, homeDefense: 0, awayDefense: 0 };
  const promise = (async () => {
    const missing = await loadLineupsCount(eventId);
    if (!missing) return null;
    if (!missing.confirmed || missing.count < 2) return empty;
    const players = missing.players.filter(player => player.id !== null && player.id !== undefined);
    if (!players.length) return empty;
    const detailed = await Promise.all(players.map(async player => {
      const teamId = player.side === "home" ? ev.homeTeam && ev.homeTeam.id : ev.awayTeam && ev.awayTeam.id;
      const minutes = await loadPlayerImpact(player.id, ev.startTimestamp, teamId);
      if (!minutes || !minutes.significant) return { ...player, minutes, woy: null };
      const woy = await loadPlayerWoy(player.id, teamId, ev.startTimestamp);
      return { ...player, minutes, woy };
    }));
    const validated = detailed.filter(player => player.woy && player.woy.validated);
    const sum = (side, key) => validated.filter(player => player.side === side).reduce((total, player) => total + (player.woy[key] || 0), 0);
    return {
      status: validated.length ? "validated" : "unavailable",
      players: detailed,
      homeAttack: sum("home", "deltaXgf"),
      awayAttack: sum("away", "deltaXgf"),
      homeDefense: sum("home", "deltaXga"),
      awayDefense: sum("away", "deltaXga"),
    };
  })();
  state.absenceModelLoading.set(eventId, promise);
  try {
    const result = await promise;
    if (result) state.absenceModelByEvent.set(eventId, result);
    return result;
  } catch (_) {
    return { ...empty, status: "unavailable" };
  } finally {
    state.absenceModelLoading.delete(eventId);
  }
}

function absenceSnapshotForEvent(ev) {
  const model = ev && state.absenceModelByEvent.get(Number(ev.id));
  if (!model) return null;
  return {
    status: model.status,
    homeAttack: model.homeAttack,
    awayAttack: model.awayAttack,
    homeDefense: model.homeDefense,
    awayDefense: model.awayDefense,
    players: (Array.isArray(model.players) ? model.players : []).map(player => ({
      id: player.id,
      name: player.name,
      side: player.side,
      minutes: player.minutes,
      woy: player.woy ? {
        validated: player.woy.validated,
        rows: player.woy.rows,
        trainRows: player.woy.trainRows,
        testRows: player.woy.testRows,
        modelMaE: player.woy.modelMaE,
        baselineMaE: player.woy.baselineMaE,
        deltaXgf: player.woy.deltaXgf,
        deltaXga: player.woy.deltaXga,
        reliability: player.woy.reliability,
      } : null,
    })),
  };
}

function compositionSnapshotForEvent(lineups) {
  if (!lineups) return null;
  const missing = countMissingPlayers(lineups);
  return {
    confirmed: !!lineups.confirmed,
    missingCount: missing.count,
    missingNames: missing.names,
    homeFormation: (lineups.home && lineups.home.formation) || null,
    awayFormation: (lineups.away && lineups.away.formation) || null,
  };
}

function compositionAlertHTML(lineups) {
  if (!lineups) return "";
  const missing = countMissingPlayers(lineups);
  if (!missing.count) return "";
  const label = lineups.confirmed ? "Absents confirmés" : "Absents signalés";
  const names = missing.names.map(name => esc(name)).join(", ");
  return `<details class="composition-alert"><summary><b>${label} :</b> ${missing.count} · ${names}</summary><p class="hint">Vérifie leur impact avant de retenir une value. Compositions ${lineups.confirmed ? "officielles" : "probables"}.</p></details>`;
}

async function loadLineupsCount(eventId) {
  const loadedAt = state.missingByEventAt.get(eventId);
  if (state.missingByEvent.has(eventId) && (!loadedAt || Date.now() - loadedAt < TTL.lineups)) return state.missingByEvent.get(eventId);
  try {
    const data = await fetchJSON(`${API}/event/${eventId}/lineups`, { ttl: TTL.lineups });
    const res = countMissingPlayers(data);
    state.missingByEvent.set(eventId, res);
    state.missingByEventAt.set(eventId, Date.now());
    state.absenceImpactByEvent.delete(eventId);
    state.absenceModelByEvent.delete(eventId);
    return res;
  } catch (_) { return null; }
}

function absenceBadgeHTML(ev, missing) {
  if (!missing || !missing.count) return "";
  const eventId = Number(ev.id);
  const impact = state.absenceImpactByEvent.get(eventId);
  const suffix = missing.count > 1 ? "s" : "";
  const label = `${missing.count} absent${suffix} ${missing.confirmed ? `certain${suffix}` : `signalé${suffix}`}`;
  const names = missing.names.join(", ");
  const significant = impact && Array.isArray(impact.significant) ? impact.significant : [];
  const title = impact && impact.significantCount >= 2
    ? `Absents : ${names}. ${significant.map(player => player.name).join(", ")} ont dépassé 75 % des minutes sur les 5 derniers matchs de leur équipe.`
    : names;
  if (impact && impact.significantCount >= 2) {
    return `<span class="absent-chip absent-alert" role="button" tabindex="0" data-absence-event="${eventId}" title="${esc(title)}">⚠ ${label}</span>`;
  }
  return `<span class="absent-chip" role="button" tabindex="0" data-absence-event="${eventId}" title="${esc(title)}">${label}</span>`;
}

function updateAbsenceBadge(ev, missing) {
  if (typeof document === "undefined") return;
  document.querySelectorAll(`[data-note-for="${ev.id}"]`).forEach(element => {
    element.innerHTML = absenceBadgeHTML(ev, missing);
  });
}

function absenceDashboardHTML(eventId) {
  const id = Number(eventId);
  const ev = state.eventsById.get(id);
  const missing = state.missingByEvent.get(id);
  if (!missing) return `<p class="hint">Compositions indisponibles pour ce match.</p>`;
  const impact = state.absenceImpactByEvent.get(id);
  const impactPlayers = impact && Array.isArray(impact.players) ? impact.players : [];
  const missingPlayers = missing && Array.isArray(missing.players) ? missing.players : [];
  const players = (impactPlayers.length ? impactPlayers : missingPlayers).map(player => {
    const team = ev ? (player.side === "home" ? ev.homeTeam.name : ev.awayTeam.name) : player.side;
    const playerImpact = player.impact || null;
    const minutes = playerImpact && playerImpact.minutes !== null && playerImpact.minutes !== undefined
      ? `${playerImpact.minutes} min / ${playerImpact.possibleMinutes} · ${pct(playerImpact.percentage)}`
      : "minutes indisponibles";
    const reason = reasonLabel({ description: player.description, type: player.description });
    return `<div class="m-line"><span><b>${esc(team)} · ${esc(player.fullName || player.name)}</b><br><span class="sub">${esc(reason)} · ${esc(minutes)}</span></span></div>`;
  }).join("");
  const match = ev ? `${ev.homeTeam.name} vs ${ev.awayTeam.name}` : `Match ${id}`;
  return `<div class="absence-dashboard-detail"><p class="hint"><b>${esc(match)}</b> · ${missing.confirmed ? "compositions officielles" : "compositions probables"}</p>${players || `<p class="hint">Aucun absent renseigné.</p>`}<p class="hint">Seuil d’alerte : au moins 2 absents confirmés, chacun avec plus de 75 % des 450 minutes possibles sur les 5 derniers matchs de leur équipe.</p></div>`;
}

async function openAbsenceDashboard(eventId) {
  const id = Number(eventId);
  let ev = state.eventsById.get(id);
  if (!ev) {
    try {
      const data = await fetchJSON(`${API}/event/${id}`, { ttl: TTL.event });
      ev = data && data.event;
      if (ev) state.eventsById.set(id, ev);
    } catch (_) {}
  }
  const missing = await loadLineupsCount(id);
  if (!ev || !missing || !missing.count) return;
  await loadAbsenceImpact(ev, missing);
  state.dashboardAbsenceEventId = id;
  state.dashboardAbsenceOpen = true;
  state.bottomTab = "history";
  if ($("#betsView").hidden) openBetsView(); else renderBetsView();
  const dashboard = $("#globalDashboardSection");
  if (dashboard) {
    dashboard.open = true;
    dashboard.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  updateBottomBar();
}

async function loadCardExtras(ev) {
  /* Badge absents certains (matchs à venir uniquement) */
  if (!isFinished(ev)) {
    loadLineupsCount(ev.id).then(miss => {
      updateAbsenceBadge(ev, miss || { count: 0, names: [], players: [], confirmed: false });
      if (!miss || !miss.count) return;
      loadAbsenceImpact(ev, miss).then(() => updateAbsenceBadge(ev, miss)).catch(() => {});
    });
  }
  /* Cotes 1X2 */
  if (!state.oddsByEvent.has(ev.id)) {
    refreshOddsFor(ev.id, false).then(() => updateCardOdds(ev.id));
  }
  /* Forme sur 5 matchs (résultats uniquement, rapide) */
  [ev.homeTeam, ev.awayTeam].forEach(async team => {
    const form = await loadRecentForm(team.id);
    document.querySelectorAll(`[data-form-for="${team.id}"]`).forEach(el => {
      el.innerHTML = form ? [...form].map(r => `<span class="fdot ${r === "V" ? "win" : r === "N" ? "draw" : "loss"}" title="${r === "V" ? "Victoire" : r === "N" ? "Nul" : "Défaite"}">${r}</span>`).join("") : "";
    });
  });
  /* Position au classement */
  const tid = compIdOf(ev);
  if (tid) {
    loadStandingsPositions(tid).then(posMap => {
      if (!posMap) return;
      [ev.homeTeam, ev.awayTeam].forEach(team => {
        const p = posMap.get(team.id);
        document.querySelectorAll(`[data-pos-for="${team.id}"]`).forEach(el => {
          el.innerHTML = p ? `<span class="team-pos">${p}${p === 1 ? "er" : "e"}</span>` : "";
        });
      });
    });
  }
}

function updateCardOdds(eventId) {
  const card = document.querySelector(`.match-card[data-event-id="${eventId}"]`);
  const ev = state.eventsById.get(eventId);
  if (!card || !ev) return;
  const holder = card.querySelector(".card-odds");
  if (holder) {
    const tmp = document.createElement("div");
    tmp.innerHTML = oddsChipsHTML(ev);
    holder.replaceWith(tmp.firstElementChild);
  }
}

/* ================= Données équipes : 5 derniers matchs & forme ================= */
async function loadRecentForm(teamId) {
  if (state.formByTeam.has(teamId)) return state.formByTeam.get(teamId);
  try {
    const data = await fetchJSON(`${API}/team/${teamId}/events/last/0`, { ttl: TTL.teamLast });
    const finished = (data.events || []).filter(e => e.status && e.status.type === "finished").sort((a, b) => b.startTimestamp - a.startTimestamp).slice(0, 5); // l'API renvoie les 30 derniers par ordre croissant : on inverse avant de prendre les 5 plus récents
    const form = finished.map(e => {
      const gf = e.homeTeam.id === teamId ? e.homeScore.current : e.awayScore.current;
      const ga = e.homeTeam.id === teamId ? e.awayScore.current : e.homeScore.current;
      return gf > ga ? "V" : gf === ga ? "N" : "D";
    }).join("");
    state.formByTeam.set(teamId, form);
    return form;
  } catch (_) { return null; }
}

function statsPeriod(data) {
  const periods = (data && data.statistics) || [];
  const all = periods.find(p => p.period === "ALL") || periods[0];
  if (!all) return null;
  const map = {};
  for (const g of all.groups || []) {
    for (const it of g.statisticsItems || []) {
      if (!(it.key in map)) map[it.key] = { home: num(it.homeValue), away: num(it.awayValue) };
    }
  }
  return map;
}

/* Année de début de la saison européenne (août → juillet következő). Ex: mars 2026 → saison 2025. */
function seasonStartYear(ts) {
  const d = new Date(ts * 1000);
  const m = d.getUTCMonth();
  const y = d.getUTCFullYear();
  return m >= 6 ? y : y - 1;
}

async function analyzeTeamLast5(teamId, count, beforeTs = null) {
  const n = count ?? state.xgCount;
  const target = Number(beforeTs);
  const hasTarget = Number.isFinite(target) && target > 0;
  const targetKey = hasTarget ? String(target) : "current";
  const cacheKey = `${teamId}_${n}_${targetKey}`;
  const allKey = `${teamId}_${targetKey}`;
  if (state.xgByTeam.has(cacheKey)) return state.xgByTeam.get(cacheKey);
  const data = await fetchJSON(`${API}/team/${teamId}/events/last/0`, { ttl: TTL.teamLast });
  const allFinished = finishedEventsBefore(data.events, hasTarget ? target : null).sort((a, b) => b.startTimestamp - a.startTimestamp);
  const historical = hasTarget && target * 1000 <= Date.now();
  const finished = allFinished.slice(0, n);
  /* Rows complètes (jusqu'à ~30 matchs) mises en cache par équipe et par date de référence. */
  if (!state.xgAllByTeam.has(allKey)) {
    const allRows = [];
    await Promise.all(allFinished.map(async ev => {
      const isHome = ev.homeTeam.id === teamId;
      const side = isHome ? "home" : "away", other = isHome ? "away" : "home";
      const gf = isHome ? ev.homeScore.current : ev.awayScore.current;
      const ga = isHome ? ev.awayScore.current : ev.homeScore.current;
      let st = null;
      try {
        const sdata = await fetchJSON(`${API}/event/${ev.id}/statistics`, { ttl: TTL.stats });
        st = statsPeriod(sdata);
      } catch (_) { st = null; }
      const get = k => (st && st[k] ? st[k][side] : null);
      const getA = k => (st && st[k] ? st[k][other] : null);
      allRows.push({
        eventId: ev.id,
        date: ev.startTimestamp,
        comp: (ev.uniqueTournament && ev.uniqueTournament.name) || (ev.tournament && ev.tournament.name) || "",
        opp: isHome ? ev.awayTeam.name : ev.homeTeam.name,
        oppShort: (isHome ? ev.awayTeam.shortName : ev.homeTeam.shortName) || "",
        oppId: isHome ? ev.awayTeam.id : ev.homeTeam.id,
        oppTid: (ev.uniqueTournament && ev.uniqueTournament.id) || null,
        venue: isHome ? "D" : "E",
        gf, ga,
        form: gf > ga ? "V" : gf === ga ? "N" : "D",
        xgf: get("expectedGoals"), xga: getA("expectedGoals"),
        xgotFor: get("expectedGoalsOnTarget"), xgotAgainst: getA("expectedGoalsOnTarget"),
        bigCreated: get("bigChanceCreated"), bigCreatedAgainst: getA("bigChanceCreated"),
        bigMissed: get("bigChanceMissed"),
        shots: get("totalShotsOnGoal"), shotsAgainst: getA("totalShotsOnGoal"),
        onTarget: get("shotsOnGoal"), onTargetAgainst: getA("shotsOnGoal"),
        boxTouches: get("touchesInOppBox"), boxTouchesAgainst: getA("touchesInOppBox"),
        possession: get("ballPossession"),
        woodwork: get("hitWoodwork"),
        errorsLeadShot: get("errorsLeadToShot"),
        hasStats: !!st,
      });
    }));
    allRows.sort((a, b) => b.date - a.date); // plus récent d'abord
    state.xgAllByTeam.set(allKey, allRows);
  }
  const allRows = state.xgAllByTeam.get(allKey) || [];
  const rows = allRows.slice(0, n);

  /* Force adverse : position au classement de l'adversaire, convertie en facteur
     autour de 1.0 (1.5 = adversaire très fort, 0.5 = adversaire faible).
     Sert à contextualiser les stats récentes selon la qualité des adversaires (§5 CdC). */
  await Promise.all(allRows.map(async r => {
    r.oppStrength = null;
    if (historical || !r.oppId || !r.oppTid) return;
    try {
      const posMap = await loadStandingsPositions(r.oppTid);
      if (!posMap) return;
      const pos = posMap.get(r.oppId);
      if (!pos) return;
      const teamCount = posMap.size;
      if (!teamCount) return;
      r.oppPosition = pos;
      /* Force adverse progressive : 0.5 (dernier) → ~1.0 (médian) → ~1.5 (premier).
         Formule : 0.5 + (teamCount - pos) / teamCount, bornée à [0.5, 1.5]. */
      r.oppStrength = Math.min(1.5, Math.max(0.5, 0.5 + (teamCount - pos) / teamCount));
    } catch (_) { /* force adverse inconnue */ }
  }));

  const avg = key => {
    const vals = rows.map(r => r[key]).filter(v => v !== null && v !== undefined);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  /* Moyenne pondérée : combine la récence (décroissance exponentielle ~0.85)
     et la force de l'adversaire (contextualisation §5 CdC).
     rows[0] = plus récent. */
  const weightedAvg = key => {
    const pairs = rows.map((r, i) => {
      const timeW = Math.pow(0.85, i);
      const oppW = r.oppStrength != null ? r.oppStrength : 1.0;
      return { v: r[key], w: timeW * oppW };
    }).filter(p => p.v !== null && p.v !== undefined);
    if (!pairs.length) return null;
    const sw = pairs.reduce((s, p) => s + p.w, 0);
    return pairs.reduce((s, p) => s + p.v * p.w, 0) / sw;
  };
  /* Référence saison en cours (§5 CdC) : moyennes sur les matchs de la saison
     en cours parmi ceux récupérés (jusqu'à ~30). La pondération saisonnière
     est une hypothèse de départ à valider par backtesting (§5 CdC). */
  const refSeason = seasonStartYear(hasTarget ? target : Math.floor(Date.now() / 1000));
  const seasonRows = allRows.filter(r => seasonStartYear(r.date) === refSeason);
  const seasonAvg = key => {
    const vals = seasonRows.map(r => r[key]).filter(v => v !== null && v !== undefined);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  const seasonWeightedAvg = key => {
    const pairs = seasonRows.map((r, i) => {
      const timeW = Math.pow(0.92, i); // décroissance plus douce sur la saison
      const oppW = r.oppStrength != null ? r.oppStrength : 1.0;
      return { v: r[key], w: timeW * oppW };
    }).filter(p => p.v !== null && p.v !== undefined);
    if (!pairs.length) return null;
    const sw = pairs.reduce((s, p) => s + p.w, 0);
    return pairs.reduce((s, p) => s + p.v * p.w, 0) / sw;
  };
  /* Stats séparées domicile / extérieur (§5 CdC) : une équipe utilise ses stats
     du lieu où elle joue. Moyennes simples + pondérées (temps × adversaire),
     avec compteurs pour signaler les petits échantillons. */
  const homeVenueRows = allRows.filter(r => r.venue === "D");
  const awayVenueRows = allRows.filter(r => r.venue === "E");
  const venueAvg = (vRows, key) => {
    const vals = vRows.map(r => r[key]).filter(v => v !== null && v !== undefined);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  const venueWeightedAvg = (vRows, key) => {
    const pairs = vRows.map((r, i) => {
      const timeW = Math.pow(0.85, i);
      const oppW = r.oppStrength != null ? r.oppStrength : 1.0;
      return { v: r[key], w: timeW * oppW };
    }).filter(p => p.v !== null && p.v !== undefined);
    if (!pairs.length) return null;
    const sw = pairs.reduce((s, p) => s + p.w, 0);
    return pairs.reduce((s, p) => s + p.v * p.w, 0) / sw;
  };
  const analysis = {
    rows,
    n: rows.length,
    targetKickoff: hasTarget ? target : null,
    historical,
    seasonN: seasonRows.length,
    seasonAvgXgf: seasonAvg("xgf"), seasonAvgXga: seasonAvg("xga"),
    seasonWAvgXgf: seasonWeightedAvg("xgf"), seasonWAvgXga: seasonWeightedAvg("xga"),
    homeVenueN: homeVenueRows.length, awayVenueN: awayVenueRows.length,
    homeVenueAvgXgf: venueAvg(homeVenueRows, "xgf"), homeVenueAvgXga: venueAvg(homeVenueRows, "xga"),
    awayVenueAvgXgf: venueAvg(awayVenueRows, "xgf"), awayVenueAvgXga: venueAvg(awayVenueRows, "xga"),
    homeVenueWAvgXgf: venueWeightedAvg(homeVenueRows, "xgf"), homeVenueWAvgXga: venueWeightedAvg(homeVenueRows, "xga"),
    awayVenueWAvgXgf: venueWeightedAvg(awayVenueRows, "xgf"), awayVenueWAvgXga: venueWeightedAvg(awayVenueRows, "xga"),
    avgXgf: avg("xgf"), avgXga: avg("xga"),
    wAvgXgf: weightedAvg("xgf"), wAvgXga: weightedAvg("xga"),
    avgXgotFor: avg("xgotFor"), avgXgotAgainst: avg("xgotAgainst"),
    avgBigCreated: avg("bigCreated"), avgBigCreatedAgainst: avg("bigCreatedAgainst"),
    avgBigMissed: avg("bigMissed"),
    avgShots: avg("shots"), avgShotsAgainst: avg("shotsAgainst"),
    avgOnTarget: avg("onTarget"), avgOnTargetAgainst: avg("onTargetAgainst"),
    avgBoxTouches: avg("boxTouches"), avgBoxTouchesAgainst: avg("boxTouchesAgainst"),
    avgPossession: avg("possession"),
    avgWoodwork: avg("woodwork"),
    avgErrors: avg("errorsLeadShot"),
    xgCoverage: rows.filter(r => r.xgf !== null).length,
    pctBtts: rows.length ? rows.filter(r => r.gf > 0 && r.ga > 0).length / rows.length : null,
    pctOver25: rows.length ? rows.filter(r => r.gf + r.ga > 2.5).length / rows.length : null,
    pctCleanSheet: rows.length ? rows.filter(r => r.ga === 0).length / rows.length : null,
    avgGoalsFor: avg("gf"), avgGoalsAgainst: avg("ga"),
  };
  state.xgByTeam.set(cacheKey, analysis);
  return analysis;
}

const standingsCache = new Map();
async function loadStandingsPositions(tid) {
  if (standingsCache.has(tid)) return standingsCache.get(tid);
  const promise = (async () => {
    try {
      const sid = await compSeasonId(tid);
      if (!sid) return null;
      const data = await fetchJSON(`${API}/unique-tournament/${tid}/season/${sid}/standings/total`, { ttl: TTL.standings });
      const rows = data && data.standings && data.standings[0] && data.standings[0].rows;
      if (!rows) return null;
      const map = new Map();
      rows.forEach(r => { if (r.team && r.team.id) map.set(r.team.id, r.position); });
      return map;
    } catch (_) { return null; }
  })();
  standingsCache.set(tid, promise);
  return promise;
}

/* Tendance cartons de l'arbitre : jaunes/rouges donnés aux équipes À DOMICILE
   vs À L'EXTÉRIEUR sur ses derniers matchs arbitrés (certains arbitres
   sanctionnent nettement plus l'équipe extérieure). */
async function loadRefereeCardSplit(refId, beforeTs = null) {
  const data = await fetchJSON(`${API}/referee/${refId}/events/last/0`, { ttl: TTL.standings });
  const evs = finishedEventsBefore(data && data.events, beforeTs).sort((a, b) => b.startTimestamp - a.startTimestamp).slice(0, 15);
  const res = { home: { yellow: 0, red: 0, matches: 0 }, away: { yellow: 0, red: 0, matches: 0 } };
  await Promise.all(evs.map(async e => {
    try {
      const inc = await fetchJSON(`${API}/event/${e.id}/incidents`, { ttl: TTL.stats });
      res.home.matches++; res.away.matches++;
      for (const c of ((inc && inc.incidents) || []).filter(i => i.incidentType === "card")) {
        const b = c.isHome ? res.home : res.away;
        if (c.incidentClass === "yellow") b.yellow++;
        else if (c.incidentClass === "red" || c.incidentClass === "yellowred") b.red++;
      }
    } catch (_) { /* match ignoré */ }
  }));
  res.matches = res.home.matches;
  return res;
}

/* ================= Météo au coup d'envoi (Open-Meteo, sans clé) ================= */
const WX_CODES = {
  0: "Dégagé", 1: "Peu nuageux", 2: "Partiellement nuageux", 3: "Couvert",
  45: "Brouillard", 48: "Brouillard givrant",
  51: "Bruine légère", 53: "Bruine", 55: "Bruine dense", 56: "Bruine verglaçante", 57: "Bruine verglaçante",
  61: "Pluie faible", 63: "Pluie", 65: "Pluie forte", 66: "Pluie verglaçante", 67: "Pluie verglaçante",
  71: "Neige faible", 73: "Neige", 75: "Neige forte", 77: "Granules de neige",
  80: "Averses légères", 81: "Averses", 82: "Averses fortes",
  85: "Averses de neige", 86: "Averses de neige fortes",
  95: "Orage", 96: "Orage avec grêle", 99: "Orage fort avec grêle",
};
function weatherLabel(code) { return WX_CODES[code] || "Conditions variables"; }

/* Conditions susceptibles d'influer sur le jeu (constat factuel, pas une prédiction) */
function weatherImpact(w) {
  if (!w) return null;
  const notes = [];
  if (w.wind !== null && w.wind >= 40) notes.push("vent fort : longs ballons, coups de pied arrêtés et erreurs défensives favorisés");
  else if (w.wind !== null && w.wind >= 30) notes.push("vent modéré à fort : jeu court perturbé");
  if ([75, 82, 86, 99].includes(w.code) || (w.precip !== null && w.precip >= 80)) notes.push("pluie/neige marquée : terrain glissant ou lourd, match souvent plus direct");
  else if (w.precip !== null && w.precip >= 60) notes.push("pluie probable : terrain glissant en fin de match");
  if (w.temp !== null && w.temp <= 0) notes.push("froid glacial : terrain dur, rythme d'abord prudent");
  if (w.temp !== null && w.temp >= 32) notes.push("forte chaleur : pressing et rythme peuvent baisser en fin de match");
  return notes.length ? notes.join(" · ") : null;
}

async function venueCoords(ev) {
  const c = ev.venue && ev.venue.venueCoordinates;
  if (c && num(c.latitude) !== null && num(c.longitude) !== null) return { lat: num(c.latitude), lon: num(c.longitude) };
  const city = ev.venue && ev.venue.city && ev.venue.city.name;
  if (!city) return null;
  try {
    const g = await fetchJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=fr`, { ttl: 30 * 24 * 3600e3, cacheKey: "geo_" + city });
    const r = g && g.results && g.results[0];
    return r ? { lat: r.latitude, lon: r.longitude } : null;
  } catch (_) { return null; }
}

async function loadWeather(ev) {
  const coords = await venueCoords(ev);
  if (!coords) return null;
  const d = new Date(ev.startTimestamp * 1000);
  const dateStr = d.toISOString().slice(0, 10); // UTC
  const hourKey = `${dateStr}T${String(d.getUTCHours()).padStart(2, "0")}:00`;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}` +
    `&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m,relative_humidity_2m` +
    `&timezone=GMT&start_date=${dateStr}&end_date=${dateStr}`;
  const data = await fetchJSON(url, { ttl: 3 * 3600e3, cacheKey: `wx_${coords.lat.toFixed(2)}_${coords.lon.toFixed(2)}_${dateStr}` });
  const h = (data && data.hourly) || {};
  const idx = (h.time || []).indexOf(hourKey);
  if (idx < 0) return null;
  return {
    temp: num(h.temperature_2m && h.temperature_2m[idx]),
    precip: num(h.precipitation_probability && h.precipitation_probability[idx]),
    code: h.weather_code ? h.weather_code[idx] : null,
    wind: num(h.wind_speed_10m && h.wind_speed_10m[idx]),
    humidity: num(h.relative_humidity_2m && h.relative_humidity_2m[idx]),
  };
}

function weatherSectionHTML(ev, w) {
  if (isFinished(ev)) return "";
  if (!w) {
    return `<section class="section"><h3>Météo au coup d'envoi</h3>
      <div class="err">Prévisions indisponibles pour le lieu du match (coordonnées du stade non renseignées par la source).</div></section>`;
  }
  const place = [ev.venue && ev.venue.name, ev.venue && ev.venue.city && ev.venue.city.name].filter(Boolean).join(" · ");
  const impact = weatherImpact(w);
  const cell = (l, v) => `<div class="info-cell"><div class="il">${l}</div><div class="iv">${v}</div></div>`;
  return `<section class="section">
    <h3>Météo au coup d'envoi <span class="sub">prévisions Open-Meteo</span></h3>
    <p class="hint">Conditions attendues à l'heure du coup d'envoi au stade${place ? ` (${esc(place)})` : ""}.</p>
    <div class="wx-big">
      <span class="wx-temp">${w.temp !== null ? Math.round(w.temp) + "°" : "—"}</span>
      <span><span class="wx-cond">${esc(weatherLabel(w.code))}</span><div class="wx-place">${esc(fmtDate(ev.startTimestamp))} · ${fmtTime(ev.startTimestamp)} (heure locale du stade)</div></span>
    </div>
    <div class="info-grid">
      ${cell("Température", w.temp !== null ? fmt1(w.temp) + " °C" : "—")}
      ${cell("Vent", w.wind !== null ? fmt1(w.wind) + " km/h" : "—")}
      ${cell("Pluie (probabilité)", w.precip !== null ? Math.round(w.precip) + " %" : "—")}
      ${cell("Humidité", w.humidity !== null ? Math.round(w.humidity) + " %" : "—")}
    </div>
    ${impact ? `<p class="hint" style="margin:10px 0 0"><b style="color:var(--amber)">Impact possible :</b> ${esc(impact)}.</p>` : `<p class="hint" style="margin:10px 0 0">Conditions classiques : pas d'impact particulier attendu sur le jeu.</p>`}
  </section>`;
}

/* ================= Cotes du marché (actualisation périodique) ================= */
async function refreshOddsFor(eventId, bypassCache = false) {
  try {
    const url = `${API}/event/${eventId}/odds/1/all`;
    const data = await fetchJSON(url, { ttl: TTL.odds, bypass: bypassCache });
    const parsed = parseOdds(data);
    if (parsed) {
      parsed.source = "SofaScore";
      parsed.collectedAt = cacheTimestamp(url) || new Date().toISOString();
      state.oddsByEvent.set(eventId, parsed);
    }
    return parsed;
  } catch (_) { return null; }
}

async function fetchBooksOdds(ev, force = false) {
  if (!ev || !ev.id) return null;
  try {
    const tid = compIdOf(ev) || "";
    const home = encodeURIComponent((ev.homeTeam && (ev.homeTeam.name || ev.homeTeam.shortName)) || "");
    const away = encodeURIComponent((ev.awayTeam && (ev.awayTeam.name || ev.awayTeam.shortName)) || "");
    const kick = ev.startTimestamp ? new Date(ev.startTimestamp * 1000).toISOString() : "";
    const q = `home=${home}&away=${away}&tid=${tid}&kick=${encodeURIComponent(kick)}${force ? "&force=1" : ""}`;
    const r = await fetch(`/api/odds-books?${q}`, { cache: "no-store" });
    if (!r.ok) return null;
    const data = await r.json();
    state.booksByEvent.set(ev.id, data);
    return data;
  } catch (_) { return null; }
}

function booksSectionHTML(ev) {
  const b = state.booksByEvent.get(ev.id);
  if (!b) {
    return `<section class="section" data-books-box>
      <h3>Comparateur multi-books <span class="sub">Winamax · Unibet · Betclic · PMU · Pinnacle</span></h3>
      <p class="hint">Chargement des cotes The Odds API…</p>
    </section>`;
  }
  if (!b.matched || !b.books || !Object.keys(b.books).length) {
    const q = b.quota || {};
    return `<section class="section" data-books-box>
      <h3>Comparateur multi-books <span class="sub">The Odds API</span></h3>
      <p class="hint">Pas de correspondance trouvée pour ce match (ou quota/cache). Crédits restants : ${q.remaining != null ? q.remaining : "?"}.</p>
    </section>`;
  }
  const order = ["pinnacle", "winamax_fr", "unibet_fr", "betclic_fr", "pmu_fr"];
  const labels = { pinnacle: "Pinnacle", winamax_fr: "Winamax", unibet_fr: "Unibet", betclic_fr: "Betclic", pmu_fr: "PMU" };
  const best = b.best || {};
  const pin = b.pinnacle || {};
  const fmt = v => (v != null && Number.isFinite(v)) ? v.toFixed(2) : "—";
  const rows = order.filter(k => b.books[k]).map(k => {
    const x = b.books[k];
    const isPin = k === "pinnacle";
    const cell = (side) => {
      const v = x[side];
      const isBest = !isPin && best[side] != null && v === best[side];
      return `<td class="${isBest ? "best-odd" : ""}">${fmt(v)}${isBest ? " ★" : ""}</td>`;
    };
    return `<tr class="${isPin ? "pin-row" : ""}">
      <td style="font-weight:650">${labels[k] || x.title || k}${isPin ? " <span class=\"sub\">sharp</span>" : ""}</td>
      ${cell("home")}${cell("draw")}${cell("away")}
      <td>${fmt(x.over)}${x.line != null ? ` <span class="sub">(${x.line})</span>` : ""}</td>
      <td>${fmt(x.under)}</td>
    </tr>`;
  }).join("");

  /* Edge vs Pinnacle (fair-ish) : meilleure cote FR vs Pin */
  const edgeLines = [];
  for (const [side, lbl] of [["home", "1"], ["draw", "N"], ["away", "2"]]) {
    const pinOdd = pin[side];
    const frOdd = best[side];
    const frBook = best[side + "Book"];
    if (pinOdd && frOdd && pinOdd > 1) {
      const pinImpl = 1 / pinOdd;
      const frImpl = 1 / frOdd;
      // Écart de prix uniquement ; ce n'est pas une value du modèle.
      const edge = frOdd / pinOdd - 1;
      if (edge >= 0.03) {
        edgeLines.push(`<div class="edge-vs-pin">Écart de cotes vs Pinnacle (hors modèle) sur <b>${lbl}</b> : ${frBook} ${fmt(frOdd)} vs Pin ${fmt(pinOdd)} (+${(edge * 100).toFixed(1)} %)</div>`);
      }
    }
  }
  const quota = b.quota || {};
  const observed = b.observed_at ? ` · observée ${esc(fmtDateTime(b.observed_at))}` : "";
  return `<section class="section" data-books-box>
    <h3>Comparateur multi-books <span class="sub">Winamax · Unibet · Betclic · PMU · Pinnacle</span></h3>
    <p class="hint">Meilleure cote FR marquée ★. Pinnacle = référence sharp. Cache serveur 10 min pour préserver le quota${observed}.</p>
    ${edgeLines.join("")}
    <div class="table-wrap"><table class="books-table">
      <thead><tr><th>Book</th><th>1</th><th>N</th><th>2</th><th>Over</th><th>Under</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="hint">Crédits Odds API restants : <b>${quota.remaining != null ? quota.remaining : "—"}</b>${best.homeBook ? ` · Meilleur 1 chez ${esc(best.homeBook)}` : ""}${best.drawBook ? ` · N chez ${esc(best.drawBook)}` : ""}${best.awayBook ? ` · 2 chez ${esc(best.awayBook)}` : ""}</p>
  </section>`;
}


/* ================= Vue détail ================= */
function findEvent(id) {
  if (state.eventsById.has(id)) return state.eventsById.get(id);
  if (state.detailData && state.detailData.event && state.detailData.event.id === id) return state.detailData.event;
  return null;
}

function openDetail(id) {
  stopDetailTimers();
  state.detailEventId = id;
  $("#homeView").hidden = true;
  const dv = $("#detailView");
  dv.hidden = false;
  window.scrollTo({ top: 0 });
  const ev = findEvent(id);
  $("#detailContent").innerHTML = `<div class="section"><div class="loading-note"><span class="spinner"></span>Chargement du match…</div></div>`;
  loadDetail(id, ev);
}

function closeDetail() {
  stopDetailTimers();
  state.detailEventId = null;
  state.detailData = null;
  $("#detailView").hidden = true;
  $("#homeView").hidden = false;
  window.scrollTo({ top: 0 });
}

function stopDetailTimers() {
  if (state.oddsTimer) { clearInterval(state.oddsTimer); state.oddsTimer = null; }
  if (state.tickTimer) { clearInterval(state.tickTimer); state.tickTimer = null; }
}

async function loadDetail(id, baseEvent) {
  if (!baseEvent) {
    const content = $("#detailContent");
    if (content) content.innerHTML = `<div class="section"><div class="err">Match introuvable.</div></div>`;
    return;
  }
  const targetKickoff = Number(baseEvent.startTimestamp);
  const isPast = Number.isFinite(targetKickoff) && targetKickoff * 1000 <= Date.now();
  const tid = compIdOf(baseEvent);
  const [eventRes, lineupsRes, h2hRes, home5Res, away5Res, home10Res, away10Res, home20Res, away20Res, oddsRes, booksRes, posRes] = await Promise.allSettled([
    fetchJSON(`${API}/event/${id}`, { ttl: TTL.event }),
    fetchJSON(`${API}/event/${id}/lineups`, { ttl: TTL.lineups }),
    fetchJSON(`${API}/event/${id}/h2h`, { ttl: 6 * 3600e3 }),
    (async () => analyzeTeamLast5(baseEvent.homeTeam.id, 5, targetKickoff))(),
    (async () => analyzeTeamLast5(baseEvent.awayTeam.id, 5, targetKickoff))(),
    (async () => analyzeTeamLast5(baseEvent.homeTeam.id, 10, targetKickoff))(),
    (async () => analyzeTeamLast5(baseEvent.awayTeam.id, 10, targetKickoff))(),
    (async () => analyzeTeamLast5(baseEvent.homeTeam.id, 20, targetKickoff))(),
    (async () => analyzeTeamLast5(baseEvent.awayTeam.id, 20, targetKickoff))(),
    refreshOddsFor(id, false),
    (async () => { try { return await fetchBooksOdds(baseEvent, false); } catch (_) { return null; } })(),
    tid && !isPast ? loadStandingsPositions(tid) : Promise.resolve(null),
  ]);

  const eventData = eventRes.status === "fulfilled" ? eventRes.value : null;
  const ev = (eventData && eventData.event) || baseEvent;
  state.eventsById.set(ev.id, ev);
  let weather = null;
  if (!isFinished(ev)) { try { weather = await loadWeather(ev); } catch (_) { weather = null; } }
  const home5 = home5Res.status === "fulfilled" ? home5Res.value : null;
  const away5 = away5Res.status === "fulfilled" ? away5Res.value : null;
  const home10 = home10Res.status === "fulfilled" ? home10Res.value : null;
  const away10 = away10Res.status === "fulfilled" ? away10Res.value : null;
  const home20 = home20Res.status === "fulfilled" ? home20Res.value : null;
  const away20 = away20Res.status === "fulfilled" ? away20Res.value : null;
  state.detailData = {
    weather,
    ev,
    lineups: lineupsRes.status === "fulfilled" ? lineupsRes.value : null,
    h2h: h2hRes.status === "fulfilled" ? h2hRes.value : null,
    homeAnalysis: home5,   // rétrocompat : 5 matchs par défaut
    awayAnalysis: away5,
    homeAnalysis5: home5,
    awayAnalysis5: away5,
    homeAnalysis10: home10,
    awayAnalysis10: away10,
    homeAnalysis20: home20,
    awayAnalysis20: away20,
    positions: posRes.status === "fulfilled" ? posRes.value : null,
  };
  state.detailData.refCards = null;
  if (lineupsRes.status === "fulfilled" && lineupsRes.value) {
    state.missingByEvent.set(id, countMissingPlayers(lineupsRes.value));
    state.missingByEventAt.set(id, Date.now());
    state.absenceImpactByEvent.delete(id);
    state.absenceModelByEvent.delete(id);
  }
  if (ev.referee && ev.referee.id) {
    try { state.detailData.refCards = await loadRefereeCardSplit(ev.referee.id, ev.startTimestamp); } catch (_) {}
  }
  if (state.detailEventId !== id) return; // l'utilisateur a fermé entre-temps
  renderDetail();
  /* Enregistrement automatique de la prédiction pour cette fiche consultée
     (§13.4, §16 CdC) — accélère la collecte sans action utilisateur. */
  recordPredictionForEvent(state.detailData).then(() => {
    if (state.detailEventId === id) renderDetail();
  }).catch(() => {});
  refreshMoves().then(changed => { if (changed && state.detailData && state.detailEventId === id) renderDetail(); }).catch(() => {});
  startDetailTimers();
}

function detailSectionsHTML(d) {
  const { ev } = d;
  return heroHTML(ev, d.positions) +
    oddsSectionHTML(ev, d.homeAnalysis, d.awayAnalysis) +
    booksSectionHTML(ev) +
    modelSectionHTML(ev, d.homeAnalysis, d.awayAnalysis) +
    xgSectionHTML(ev, d.homeAnalysis, d.awayAnalysis) +
    lineupsSectionHTML(ev, d.lineups) +
    h2hSectionHTML(ev, d.h2h) +
    infoSectionHTML(ev, d.refCards) +
    weatherSectionHTML(ev, d.weather);
}

function renderDetail() {
  const d = state.detailData;
  if (!d) return;
  $("#detailContent").innerHTML = detailSectionsHTML(d);
  bindFavStars($("#detailView"));
}

function renderDetailHero() {
  const d = state.detailData;
  if (!d) return;
  const hero = document.querySelector(".hero");
  if (hero) {
    const tmp = document.createElement("div");
    tmp.innerHTML = heroHTML(d.ev, d.positions);
    hero.replaceWith(tmp.firstElementChild);
    bindFavStars($("#detailView"));
  }
}

function bindFavStars(root) {
  root.querySelectorAll("[data-fav]").forEach(el => {
    el.addEventListener("click", e => { e.stopPropagation(); toggleFavorite(Number(el.dataset.fav)); });
  });
}

function heroHTML(ev, positions) {
  const meta = compMetaOf(ev) || {};
  const live = isLive(ev), finished = isFinished(ev);
  const posOf = t => (positions && positions.get(t.id)) || null;
  const fav = state.favorites.has(ev.id);
  let middle;
  if (live || finished) {
    const hs = ev.homeScore && typeof ev.homeScore.current === "number" ? ev.homeScore.current : "–";
    const as = ev.awayScore && typeof ev.awayScore.current === "number" ? ev.awayScore.current : "–";
    middle = `<div><div class="hero-score">${hs} - ${as}</div><div class="hero-vs">${live ? esc(liveLabel(ev) || "LIVE") : "TERMINÉ"}</div></div>`;
  } else {
    middle = `<div class="hero-vs">VS</div>`;
  }
  const cd = !live && !finished ? countdown(ev.startTimestamp) : null;
  return `<div class="hero">
    <span class="fav-star ${fav ? "on" : ""}" data-fav="${ev.id}" role="button" aria-label="Favori" title="Ajouter aux favoris">
      <svg viewBox="0 0 24 24"><path d="M12 2.6l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.5l-5.9 3.1 1.2-6.5L2.5 9.5l6.6-.9z" fill="currentColor"/></svg>
    </span>
    <div class="comp">${esc((meta.name || (ev.tournament && ev.tournament.name) || "Football"))}${ev.roundInfo && ev.roundInfo.round ? ` · Journée ${ev.roundInfo.round}` : ""}</div>
    <div class="hero-teams">
      <div class="hero-team">${logoHTML(ev.homeTeam, "xl")}<span class="tname">${esc(ev.homeTeam.name)}</span><span class="tpos">${posOf(ev.homeTeam) ? posOf(ev.homeTeam) + (posOf(ev.homeTeam) === 1 ? "er" : "e") + " au classement" : ""}</span></div>
      ${middle}
      <div class="hero-team">${logoHTML(ev.awayTeam, "xl")}<span class="tname">${esc(ev.awayTeam.name)}</span><span class="tpos">${posOf(ev.awayTeam) ? posOf(ev.awayTeam) + (posOf(ev.awayTeam) === 1 ? "er" : "e") + " au classement" : ""}</span></div>
    </div>
    <div class="hero-meta">
      ${finished ? `Terminé · ` : live ? `En cours · ` : `<b style="color:#38bdf8">${esc(fmtDate(ev.startTimestamp))} à ${fmtTime(ev.startTimestamp)}</b> · `}
      ${esc(ev.venue ? ev.venue.name + (ev.venue.city ? ", " + ev.venue.city.name : "") : "")}
      ${ev.referee ? `<br>Arbitre : <b style="color:#38bdf8">${esc(ev.referee.name)}</b>` : ""}
    </div>
    ${cd ? `<span class="countdown" data-countdown="${ev.startTimestamp}">Coup d'envoi ${esc(cd)}</span>` : live ? `<span class="countdown live" data-live-clock>MATCH EN DIRECT</span>` : ""}
  </div>`;
}

function startDetailTimers() {
  stopDetailTimers();
  const id = state.detailEventId;
  /* Compte à rebours / horloge temps réel */
  state.tickTimer = setInterval(() => {
    const el = document.querySelector("[data-countdown]");
    if (el) {
      const cd = countdown(Number(el.dataset.countdown));
      el.textContent = cd ? `Coup d'envoi ${cd}` : "Le match commence…";
    }
  }, 1000);
  /* Rafraîchissement automatique des cotes — uniformisé à 10 min pour
     limiter les appels SofaScore ; les cotes bougent peu en quelques minutes.
     Le cache TTL.odds (10 min) évite les refetch inutiles ; le bouton
     d'actualisation manuel force toujours le refresh (bypass). */
  const maybeRefresh = async () => {
    if (!$("#autoRefresh").checked || state.detailEventId !== id) return;
    const before = state.oddsByEvent.get(id);
    const after = await refreshOddsFor(id, false);
    if (!after || state.detailEventId !== id) return;
    updateOddsSections(before, after);
    const stamp = document.querySelector("[data-odds-updated]");
    if (stamp && state.oddsViewByEvent.get(id) !== "open") stamp.textContent = `SofaScore · relevée ${fmtDateTime(after.collectedAt)} · actualisation 10 min`;
  };
  state.oddsTimer = setInterval(maybeRefresh, REFRESH_INTERVAL);
}

function replaceOddsBox() {
  const box = document.querySelector("[data-odds-box]");
  if (!box || !state.detailData) return false;
  const tmp = document.createElement("div");
  tmp.innerHTML = oddsSectionHTML(state.detailData.ev, state.detailData.homeAnalysis, state.detailData.awayAnalysis);
  box.parentElement.replaceChild(tmp.firstElementChild, box);
  return true;
}

function updateOddsSections(before, after) {
  const box = document.querySelector("[data-odds-box]");
  if (box) {
    replaceOddsBox();
    /* flash des cotes modifiées */
    if (before) {
      document.querySelectorAll("[data-odds-box] .odd-big, [data-odds-box] .m-line").forEach(() => {});
      const keys = [["1x2_1", "[data-odd-key='1x2_1']"], ["1x2_X", "[data-odd-key='1x2_X']"], ["1x2_2", "[data-odd-key='1x2_2']"]];
      for (const [k, sel] of keys) {
        if ((before.change[k] || 0) !== (after.change[k] || 0)) {
          const el = document.querySelector(sel);
          if (el) el.classList.add("flash-change");
        }
      }
    }
    const d = state.detailData;
    if (d) {
      const mbox = document.querySelector("[data-model-box]");
      if (mbox) {
        const tmp2 = document.createElement("div");
        tmp2.innerHTML = modelSectionHTML(d.ev, d.homeAnalysis, d.awayAnalysis);
        mbox.parentElement.replaceChild(tmp2.firstElementChild, mbox);
      }
    }
  }
  updateCardOdds(state.detailEventId);
}

/* ---------- Sections détail ---------- */
function oddValueClass(edge, minEdge) {
  if (edge === null || edge === undefined) return "";
  const threshold = minEdge || 0.05;
  if (edge >= threshold + 0.05) return "odd-value-fav";
  if (edge >= threshold) return "odd-value-slight";
  if (edge <= -threshold) return "odd-value-avoid";
  return "";
}

function openingOddsForEvent(eventId) {
  const mv = state.movesByEvent.get(Number(eventId));
  const open = mv && mv.openOdds;
  if (!open) return null;
  const ou25 = { Over: num(open.over), Under: num(open.under) };
  return {
    home: num(open.home), draw: num(open.draw), away: num(open.away),
    dc: null,
    btts: { Yes: num(open.bttsYes), No: num(open.bttsNo) },
    ou25,
    ouLines: ou25.Over || ou25.Under ? { "2.5": ou25 } : {},
    change: {},
  };
}

function oddsSectionHTML(ev, homeA, awayA) {
  const current = state.oddsByEvent.get(ev.id);
  const opening = openingOddsForEvent(ev.id);
  const isOpening = !!opening && state.oddsViewByEvent.get(ev.id) === "open";
  const o = isOpening ? opening : current;
  const stamp = `<span class="sub" data-odds-updated>${!current ? "" : isOpening ? "Premier relevé serveur · comparaison" : `SofaScore · relevée ${esc(fmtDateTime(current.collectedAt))} · actualisation 10 min`}</span>`;
  if (!current) {
    return `<div class="section" data-odds-box><h3>Cotes <span class="sub">source unique indicative</span></h3>
      <p class="hint">Les cotes de ce match ne sont pas encore disponibles dans le flux.</p></div>`;
  }
  const probs = impliedProbs([o.home, o.draw, o.away]);
  /* Code couleur : compare le modèle xG aux cotes du marché.
     Vert = value (modèle > marché), Rouge = à éviter (modèle < marché). */
  let modelEdges = { home: null, draw: null, away: null };
  if (isPreMatchEvent(ev) && homeA && awayA) {
    try {
      const model = activeModelFor(homeA, awayA, { ev });
      if (model) {
        const fair = impliedProbs([current.home, current.draw, current.away]);
        if (fair[0] !== null) modelEdges.home = model.home - fair[0];
        if (fair[1] !== null) modelEdges.draw = model.draw - fair[1];
        if (fair[2] !== null) modelEdges.away = model.away - fair[2];
      }
    } catch (_) { /* modèle indisponible */ }
  }
  const minEdge = (betsData.settings && betsData.settings.minEdge !== undefined) ? betsData.settings.minEdge : 0.05;
  const viewSwitch = opening ? `<div class="odds-view-switch" role="group" aria-label="Cotes affichées">
    <button type="button" class="odds-view-btn${!isOpening ? " active" : ""}" data-odds-view="current" data-odds-event="${ev.id}" aria-pressed="${!isOpening}">Actuelles</button>
    <button type="button" class="odds-view-btn${isOpening ? " active" : ""}" data-odds-view="open" data-odds-event="${ev.id}" aria-pressed="${isOpening}" title="Premier relevé enregistré par le serveur, pas l’ouverture officielle du bookmaker">Ouverture*</button>
  </div>` : "";
  const openingNote = isOpening ? `<p class="hint odds-opening-note">* Premier relevé serveur, pas l’ouverture officielle du bookmaker. Le modèle reste sur les cotes actuelles.</p>` : "";
  const changeFor = (currentValue, openValue, sourceKey) => {
    if (!isOpening) return (current.change && current.change[sourceKey]) || 0;
    if (typeof currentValue === "number" && typeof openValue === "number" && currentValue > 0 && openValue > 0) return (currentValue / openValue - 1) * 100;
    return 0;
  };
  const big = (key, lbl, val, ch, pr, recAttr, valueClass) => `
    <div class="odd-big${recAttr ? " recordable" : ""}${valueClass ? " " + valueClass : ""}" data-odd-key="${key}" ${recAttr || ""} ${recAttr ? 'title="Cliquer pour enregistrer un pari"' : ""}>
      <div class="lbl">${lbl}</div><div class="val">${val !== null && val !== undefined ? val.toFixed(2) : "—"}</div>
      <span class="mv ${ch < 0 ? "down" : ch > 0 ? "up" : ""}">${ch < 0 ? `▼ ${isOpening ? "depuis l’ouverture" : "en baisse"}` : ch > 0 ? `▲ ${isOpening ? "depuis l’ouverture" : "en hausse"}` : ""}</span>
      ${pr !== null && pr !== undefined ? `<div class="prob">${pct(pr)} implicite</div>` : ""}
    </div>`;
  const mline = (lbl, val, ch, recAttr) => `<div class="m-line${recAttr ? " recordable" : ""}" ${recAttr || ""} ${recAttr ? 'title="Cliquer pour enregistrer un pari"' : ""}><span>${lbl}</span><span><b>${val !== null && val !== undefined ? val.toFixed(2) : "—"}</b><span class="mv ${ch < 0 ? "down" : ch > 0 ? "up" : ""}">${ch < 0 ? "▼" : ch > 0 ? "▲" : ""}</span></span></div>`;

  const mvU = state.movesByEvent.get(ev.id);
  const poly = mvU && mvU.latestPoly;
  const polyHTML = poly && !isOpening ? `<div class="market-box poly-box"><div class="m-title">Référence marché — Polymarket <span>(probabilités tradées, pas un bookmaker)</span></div><div class="prob-legend" style="font-size:12.5px;margin-top:2px"><span>1 : ${poly.home ? pct(poly.home) : "—"}</span><span>N : ${poly.draw ? pct(poly.draw) : "—"}</span><span>2 : ${poly.away ? pct(poly.away) : "—"}</span></div><div class="prob-note">Cotes justes estimées par le marché : ${[poly.home, poly.draw, poly.away].map(p => p ? (1 / p).toFixed(2) : "—").join(" / ")}</div></div>` : "";
  const probBar = (probs[0] !== null && probs[0] !== undefined)
    ? `<div class="prob-bar">
         <i style="width:${(probs[0] || 0) * 100}%;background:linear-gradient(90deg,#16a34a,#84cc16)"></i>
         <i style="width:${(probs[1] || 0) * 100}%;background:#64748b"></i>
         <i style="width:${(probs[2] || 0) * 100}%;background:linear-gradient(90deg,#f43f5e,#fb923c)"></i>
       </div>
       <div class="prob-legend"><span>1 : ${pct(probs[0])}</span><span>N : ${pct(probs[1])}</span><span>2 : ${pct(probs[2])}</span></div>`
    : "";

  return `<section class="section" data-odds-box>
    <h3>Cotes du marché ${stamp}</h3>
    ${viewSwitch}
    <p class="hint">▼ cote en baisse (probabilité en hausse) · ▲ cote en hausse. <span style="color:#4ade80">● vert</span> = value selon le modèle · <span style="color:#f87171">● rouge</span> = à éviter. Rafraîchissement auto toutes les 10 min si « Cotes live » activé.</p>
    ${openingNote}
    <details style="margin-bottom:12px"><summary style="cursor:pointer;color:var(--muted);font-size:13px;font-weight:600">ℹ️ Comment lire les cotes ?</summary>
      <div style="font-size:13px;color:var(--muted);line-height:1.6;margin-top:8px;padding:10px;background:var(--bg2);border-radius:10px;border:1px solid var(--line-soft)">
        <p style="margin-bottom:8px"><b style="color:var(--txt)">1, N et 2</b> = victoire à domicile, match nul, victoire à l’extérieur. La cote indique le gain total pour 1 € misé : avec 5,00, un gain te rapporte 5 € au total, mise comprise.</p>
        <p style="margin-bottom:8px"><b style="color:var(--txt)">Probabilité implicite</b> = 1 ÷ cote, puis normalisée pour retirer la marge du bookmaker et obtenir un total de 100 %. Avec 5,00 / 4,00 / 1,56, le calcul brut donne environ 20 % / 25 % / 64 %, puis l’affichage normalisé donne environ <b>18 % / 23 % / 59 %</b>. Ce sont les estimations du marché, pas celles du modèle.</p>
        <p style="margin-bottom:8px"><b style="color:var(--txt)">▼ / ▲</b> = cote en baisse ou en hausse depuis le relevé de référence. ▼ signifie que la probabilité implicite monte ; ▲ signifie qu’elle descend. Ce n’est pas une prédiction du résultat.</p>
        <p style="margin-bottom:8px"><b style="color:var(--txt)">Référence Polymarket</b> = probabilités tradées par des parieurs avec argent réel. Elle sert de référence de marché, pas de garantie de profit.</p>
        <p style="margin-bottom:0"><b style="color:var(--txt)">Value</b> = quand le modèle xG donne une proba supérieure au marché. Cote verte = le bookmaker paie plus que la vraie probabilité.</p>
      </div>
    </details>
    <div class="odds-grid">
      ${big("1x2_1", "1 — DOMICILE", o.home, changeFor(current.home, opening && opening.home, "1x2_1"), probs[0], !isOpening && o.home && isPreMatchEvent(ev) ? recAttrs("1x2", "1", `Victoire ${ev.homeTeam.shortName || ev.homeTeam.name} (1)`, o.home, null, null) : null, isOpening ? null : oddValueClass(modelEdges.home, minEdge))}
      ${big("1x2_X", "N — NUL", o.draw, changeFor(current.draw, opening && opening.draw, "1x2_X"), probs[1], !isOpening && o.draw && isPreMatchEvent(ev) ? recAttrs("1x2", "X", "Match nul (N)", o.draw, null, null) : null, isOpening ? null : oddValueClass(modelEdges.draw, minEdge))}
      ${big("1x2_2", "2 — EXTÉRIEUR", o.away, changeFor(current.away, opening && opening.away, "1x2_2"), probs[2], !isOpening && o.away && isPreMatchEvent(ev) ? recAttrs("1x2", "2", `Victoire ${ev.awayTeam.shortName || ev.awayTeam.name} (2)`, o.away, null, null) : null, isOpening ? null : oddValueClass(modelEdges.away, minEdge))}
    </div>
    ${polyHTML}
    ${probBar}
    <div class="odds-row2">
      <div class="market-box"><div class="m-title">Over/Under buts</div>
        ${Object.entries(visibleOuLinesOf(current)).map(([line, currentLine]) => {
          const label = line.replace(".", ",");
          const odds = isOpening ? (ouLinesOf(o)[line] || {}) : currentLine;
          const change = side => changeFor(currentLine[side], odds[side], `ou_${line}_${side}`);
          const record = (side, odd) => !isOpening && odd && isPreMatchEvent(ev) ? recAttrs("ou", side, `${side === "over" ? "Plus" : "Moins"} de ${label} buts`, odd, null, null, line) : null;
          return `${mline(`Plus de ${label}`, odds.Over, change("Over"), record("over", odds.Over))}
          ${mline(`Moins de ${label}`, odds.Under, change("Under"), record("under", odds.Under))}`;
        }).join("")}
      </div>
      <div class="market-box"><div class="m-title">Les deux équipes marquent</div>
        ${mline("Oui", o.btts && o.btts["Yes"], changeFor(current.btts && current.btts.Yes, o.btts && o.btts.Yes, "btts_Yes"), !isOpening && o.btts && o.btts.Yes && isPreMatchEvent(ev) ? recAttrs("btts", "yes", "Les 2 équipes marquent (oui)", o.btts.Yes, null, null) : null)}
        ${mline("Non", o.btts && o.btts["No"], changeFor(current.btts && current.btts.No, o.btts && o.btts.No, "btts_No"), !isOpening && o.btts && o.btts.No && isPreMatchEvent(ev) ? recAttrs("btts", "no", "Les 2 équipes marquent (non)", o.btts.No, null, null) : null)}
      </div>
    </div>
    ${o.dc ? `<div class="market-box" style="margin-top:8px"><div class="m-title">Double chance</div>
      <div class="m-line"><span>1X (domicile ou nul)</span><b>${o.dc["1X"] ? o.dc["1X"].toFixed(2) : "—"}</b></div>
      <div class="m-line"><span>X2 (nul ou extérieur)</span><b>${o.dc["X2"] ? o.dc["X2"].toFixed(2) : "—"}</b></div>
      <div class="m-line"><span>12 (pas de nul)</span><b>${o.dc["12"] ? o.dc["12"].toFixed(2) : "—"}</b></div>
    </div>` : ""}
  </section>`;
}

function recentWeightedAverage(analysis, key, count = 5) {
  const rows = analysis && Array.isArray(analysis.rows) ? analysis.rows.slice(0, count) : [];
  const pairs = rows.map((row, index) => ({
    value: row && row[key],
    weight: Math.pow(0.85, index) * (row && row.oppStrength != null ? row.oppStrength : 1),
  })).filter(item => Number.isFinite(item.value) && Number.isFinite(item.weight) && item.weight > 0);
  if (!pairs.length) return null;
  const totalWeight = pairs.reduce((sum, item) => sum + item.weight, 0);
  return pairs.reduce((sum, item) => sum + item.value * item.weight, 0) / totalWeight;
}

function lambdasFor(homeA, awayA, opts = {}) {
  /* opts.useWeighted : moyennes pondérées (récent > ancien)
     opts.homeAdv : multiplicateur d'avantage domicile (défaut 1.08 ≈ +8 %)
     opts.seasonWeight : poids de la référence saison en cours dans le blend
       (défaut 0.25 quand useWeighted ; hypothèse §5 CdC à valider par backtesting).
       Mis à 0 pour désactiver le blend saisonnier. */
  if (!homeA || !awayA) return null;
  if (opts.window === 20 && (
    !Array.isArray(homeA.rows) || !Array.isArray(awayA.rows)
    || homeA.rows.length < 20 || awayA.rows.length < 20
  )) return null;
  const useW = !!opts.useWeighted;
  let hAtt = useW && homeA.wAvgXgf != null ? homeA.wAvgXgf : homeA.avgXgf;
  let hDef = useW && homeA.wAvgXga != null ? homeA.wAvgXga : homeA.avgXga;
  let aAtt = useW && awayA.wAvgXgf != null ? awayA.wAvgXgf : awayA.avgXgf;
  let aDef = useW && awayA.wAvgXga != null ? awayA.wAvgXga : awayA.avgXga;
  /* Séparation domicile / extérieur (§5 CdC) : homeA joue à domicile du match
     analysé, awayA à l'extérieur. On utilise leurs stats du lieu si l'échantillon
     est suffisant (≥ 3 matchs), sinon fallback sur la moyenne globale pondérée.
     Les xG sont des estimations SofaScore (source tierce non certifiée). */
  const MIN_VENUE_N = 3;
  if (useW) {
    if (homeA.homeVenueN >= MIN_VENUE_N && homeA.homeVenueWAvgXgf != null) hAtt = homeA.homeVenueWAvgXgf;
    if (homeA.homeVenueN >= MIN_VENUE_N && homeA.homeVenueWAvgXga != null) hDef = homeA.homeVenueWAvgXga;
    if (awayA.awayVenueN >= MIN_VENUE_N && awayA.awayVenueWAvgXgf != null) aAtt = awayA.awayVenueWAvgXgf;
    if (awayA.awayVenueN >= MIN_VENUE_N && awayA.awayVenueWAvgXga != null) aDef = awayA.awayVenueWAvgXga;
  }
  const seasonWeight = useW ? (opts.seasonWeight != null ? opts.seasonWeight : 0.25) : 0;
  if (seasonWeight > 0) {
    /* Blend avec la moyenne pondérée saison en cours, si disponible */
    if (homeA.seasonWAvgXgf != null) hAtt = (1 - seasonWeight) * hAtt + seasonWeight * homeA.seasonWAvgXgf;
    if (homeA.seasonWAvgXga != null) hDef = (1 - seasonWeight) * hDef + seasonWeight * homeA.seasonWAvgXga;
    if (awayA.seasonWAvgXgf != null) aAtt = (1 - seasonWeight) * aAtt + seasonWeight * awayA.seasonWAvgXgf;
    if (awayA.seasonWAvgXga != null) aDef = (1 - seasonWeight) * aDef + seasonWeight * awayA.seasonWAvgXga;
  }
  if (opts.recentBoost) {
    const recentWeight = Math.min(1, Math.max(0, opts.recentWeight ?? 0.65));
    const boost = (analysis, key, base) => {
      if (base == null) return base;
      const recent = recentWeightedAverage(analysis, key, 5);
      return recent == null ? base : (1 - recentWeight) * base + recentWeight * recent;
    };
    hAtt = boost(homeA, "xgf", hAtt);
    hDef = boost(homeA, "xga", hDef);
    aAtt = boost(awayA, "xgf", aAtt);
    aDef = boost(awayA, "xga", aDef);
  }
  if (hAtt == null || hDef == null || aAtt == null || aDef == null) return null;
  const clamp = v => Math.min(3.6, Math.max(0.15, v));
  const homeAdv = opts.homeAdv != null ? opts.homeAdv : 1.08;
  /* Blend attack/defense + léger avantage domicile pour l'équipe à domicile */
  const home = clamp(((hAtt + aDef) / 2) * homeAdv);
  const away = clamp(((aAtt + hDef) / 2) / Math.sqrt(homeAdv));
  return { home, away, usedWeighted: useW, homeAdv, seasonWeight };
}

function buildOneModel(ev, homeA, awayA, label, opts) {
  const config = opts.config || activeModelConfig();
  const settings = modelSettingsForConfig(config);
  const lam = lambdasFor(homeA, awayA, { ...opts, ...settings.lambda });
  if (!lam) return null;
  const adjustedLam = config === "avecAbsents" ? absenceAdjustLambdas(ev, lam, true) : lam;
  const model = poissonModel(adjustedLam.home, adjustedLam.away, settings.rho);
  const coverage = Math.min(
    homeA ? (homeA.xgCoverage || 0) / Math.max(1, homeA.n || homeA.rows.length) : 0,
    awayA ? (awayA.xgCoverage || 0) / Math.max(1, awayA.n || awayA.rows.length) : 0
  );
  return { label, lam: adjustedLam, model, coverage, nHome: homeA && (homeA.n || homeA.rows.length), nAway: awayA && (awayA.n || awayA.rows.length) };
}

function modelSectionHTML(ev, homeA, awayA) {
  const preMatch = isPreMatchEvent(ev);
  /* Rétrocompat : homeA/awayA = 5 matchs. On utilise aussi les analyses 10 et 20 si présentes. */
  const d = state.detailData || {};
  const h5 = d.homeAnalysis5 || homeA;
  const a5 = d.awayAnalysis5 || awayA;
  const h10 = d.homeAnalysis10 || null;
  const a10 = d.awayAnalysis10 || null;
  const h20 = d.homeAnalysis20 || null;
  const a20 = d.awayAnalysis20 || null;

  const activeConfig = activeModelConfig();
  const displayConfig = activeConfig === "fenetre20" ? "full" : activeConfig;
  const m5 = buildOneModel(ev, h5, a5, "5 matchs", { useWeighted: true, homeAdv: 1.08, config: displayConfig });
  const m10 = buildOneModel(ev, h10, a10, "10 matchs", { useWeighted: true, homeAdv: 1.08, config: displayConfig });
  const m20 = activeConfig === "fenetre20" ? null : buildOneModel(ev, h20, a20, "20 matchs", { useWeighted: true, homeAdv: 1.08, config: displayConfig });
  const mWeighted20 = activeConfig === "fenetre20"
    ? buildOneModel(ev, h20, a20, "20 matchs pondérés", { useWeighted: true, homeAdv: 1.08, config: "fenetre20" })
    : null;
  if (activeConfig === "fenetre20" && !mWeighted20) {
    return `<section class="section" data-model-box><h3>Modèle xG</h3>
      <div class="err">Données xG ou historique de 20 matchs insuffisant pour la configuration 20 matchs pondérés.</div></section>`;
  }

  const models = activeConfig === "fenetre20" ? [m5, m10, mWeighted20].filter(Boolean) : [m5, m10, m20].filter(Boolean);
  const primary = activeConfig === "fenetre20" ? mWeighted20 : models[0] || null;
  const primaryQuality = primary ? { coverage: primary.coverage, nHome: primary.nHome, nAway: primary.nAway } : null;
  if (!models.length) {
    return `<section class="section" data-model-box><h3>Modèle de probabilités</h3>
      <div class="err">xG insuffisants pour construire le modèle (données non disponibles pour ces équipes).</div></section>`;
  }

  const o = state.oddsByEvent.get(ev.id);
  const fair = o ? impliedProbs([o.home, o.draw, o.away]) : [null, null, null];
  const fairBtts = o && o.btts ? impliedProbs([o.btts["Yes"], o.btts["No"]]) : [null, null];

  const edgeCell = (m, f) => {
    if (m === null || f === null || f === undefined) return "—";
    const e = m - f;
    const cls = e >= 0.15 ? "edge-big-pos" : e <= -0.15 ? "edge-big-neg" : e >= 0.05 ? "edge-pos" : "edge-neg";
    return `<span class="${cls}">${e >= 0 ? "+" : ""}${(e * 100).toFixed(1).replace(".", ",")} %</span>`;
  };
  const bar = p => typeof p === "number" ? `<div class="mini-bar"><i style="width:${Math.round(p * 100)}%"></i></div>` : "";
  const rec = (market, sel, label, dec, p, f, line = null) => dec && preMatch && hasSufficientData(primaryQuality) ? recAttrs(market, sel, label, dec, p, (f !== null && f !== undefined) ? p - f : null, line) : null;

  /* Accord / désaccord entre les fenêtres disponibles */
  let agreeNote = "";
  if (models.length >= 2) {
    const base = models[0];
    const diffs = [];
    for (let i = 1; i < models.length; i++) {
      diffs.push(
        Math.abs(base.model.home - models[i].model.home),
        Math.abs(base.model.draw - models[i].model.draw),
        Math.abs(base.model.away - models[i].model.away),
      );
    }
    const maxDiff = Math.max(...diffs);
    const labels = models.map(m => m.label).join(" / ");
    if (maxDiff >= 0.08) {
      agreeNote = `<div class="model-disagree">⚠ Les fenêtres (${labels}) divergent nettement (écart max ${(maxDiff * 100).toFixed(0)} pts). La forme récente et la tendance de fond ne disent pas la même chose — prudence.</div>`;
    } else if (maxDiff <= 0.03) {
      agreeNote = `<div class="model-agree">✓ Les fenêtres sont cohérentes (écart max ${(maxDiff * 100).toFixed(0)} pts). Signal plus fiable.</div>`;
    } else {
      agreeNote = `<div class="model-neutral">Écart modéré entre les fenêtres (max ${(maxDiff * 100).toFixed(0)} pts).</div>`;
    }
  }

  /* Verdict : on privilégie le modèle 5 (récent), sinon 10, sinon 20 */
  const verdict = preMatch
    ? verdictBanner(modelCandidates(ev, primary.model, o), primaryQuality)
    : `<div class="verdict neutral"><b class="v-title">Analyse rétrospective</b><br>Ce match est passé ou en cours : aucune prédiction pré-match n’est enregistrée et aucune value n’est affichée.</div>`;

  const covLabel = (m) => {
    if (!m) return "";
    const pctC = Math.round((m.coverage || 0) * 100);
    const conf = pctC >= 80 ? "bonne" : pctC >= 50 ? "moyenne" : "faible";
    return `couverture xG ${pctC}% (${conf}) · n=${m.nHome || "?"}/${m.nAway || "?"}`;
  };

  const valueFor = (m, key) => typeof key === "function" ? key(m.model) : m.model[key];
  const modelCol = (m, key) => {
    if (!m) return "—";
    const value = valueFor(m, key);
    return pct(value) + bar(value);
  };
  const edgeCol = (m, key, f) => m ? edgeCell(valueFor(m, key), f) : "—";

  const hasMulti = models.length >= 2;
  const rowMulti = (lbl, key, f, recAttr) => {
    if (hasMulti) {
      const cells = models.map(m => `<td>${modelCol(m, key)}</td>`).join("");
      return `<tr>
        <td style="font-weight:650">${lbl}</td>
        ${cells}
        <td>${f !== null && f !== undefined ? pct(f) : "—"}</td>
        <td>${edgeCol(primary, key, f)}</td>
        <td style="text-align:right">${recAttr ? `<button class="btn mini primary" ${recAttr}>+ Paris</button>` : ""}</td>
      </tr>`;
    }
    const m = primary;
    return `<tr>
      <td style="font-weight:650">${lbl}</td>
      <td>${modelCol(m, key)}</td>
      <td>${f !== null && f !== undefined ? pct(f) : "—"}</td>
      <td>${edgeCol(m, key, f)}</td>
      <td style="text-align:right">${recAttr ? `<button class="btn mini primary" ${recAttr}>+ Paris</button>` : ""}</td>
    </tr>`;
  };

  const thead = hasMulti
    ? `<thead><tr><th>Marché</th>${models.map(m => `<th>Modèle ${m.label.replace(" matchs", "")}</th>`).join("")}<th>Cote (implicite)</th><th>Edge (${primary.label.replace(" matchs", "")})</th><th></th></tr></thead>`
    : `<thead><tr><th>Marché</th><th>Modèle</th><th>Cote (implicite)</th><th>Edge</th><th></th></tr></thead>`;

  const lambdaChips = [];
  for (const m of models) {
    const muted = m !== m5 ? " muted" : "";
    lambdaChips.push(`<span class="lambda-chip${muted}">${m.label.replace(" matchs", "")} · ${esc(ev.homeTeam.shortName || ev.homeTeam.name)} λ <b>${m.lam.home.toFixed(2)}</b></span>`);
    lambdaChips.push(`<span class="lambda-chip${muted}">${m.label.replace(" matchs", "")} · ${esc(ev.awayTeam.shortName || ev.awayTeam.name)} λ <b>${m.lam.away.toFixed(2)}</b></span>`);
  }

  const activeLabel = modelConfigLabel(activeConfig);
  const weightingNote = activeConfig === "fenetre20" ? "20 matchs avec un poids renforcé pour les 5 derniers" : activeConfig === "sansPondération" ? "moyennes non pondérées" : "pondération des matchs récents et force des adversaires";
  const seasonNote = activeConfig === "sansSaison" ? "blend saisonnier désactivé" : "blend avec la référence saison en cours (25 %)";
  const rhoNote = activeConfig === "poisson" ? "Poisson sans Dixon-Coles" : activeConfig === "dixon" ? `Dixon-Coles ρ = ${currentRho() || -0.1}` : currentRho() ? `Dixon-Coles ρ = ${currentRho()}` : "Poisson/Dixon-Coles selon les réglages";
  const recommended = modelRecommendation();
  const noticeKey = modelNoticeKey();
  const unreadNotice = modelNoticeUnread(noticeKey);
  const deployment = state.backtestReport && state.backtestReport.deployment;
  const recommendationText = deployment ? `Recommandation : ${modelConfigLabel(recommended)}${deployment.reason ? ` — ${deployment.reason}` : ""}` : "Recommandation en cours de chargement.";
  const configDetails = `<details class="model-config-details"><summary>Configuration active : ${esc(activeLabel)}</summary><p class="hint">${esc(recommendationText)}</p></details>`;
  const noticeHtml = unreadNotice ? `<div class="verdict slight model-change-alert"><b>Modèle à consulter</b><br>${esc(`Configuration active : ${activeLabel}. ${recommendationText}`)} <button class="btn mini primary" data-model-notice-read="${esc(noticeKey)}">Voir</button></div>` : "";
  const winLabels = models.map(m => m.label.replace(" matchs", "")).join(" / ");
  const sub = `Fenêtres ${hasMulti ? winLabels : primary.label}`;

  const covParts = models.map(m => `${m.label} : ${covLabel(m)}`);

  /* Badge de confiance (§14 CdC) : synthétique, basé sur la couverture xG et la
     taille d'échantillon du modèle principal. Une value avec confiance faible
     est fragile — le title détaille les signaux. Sobre : un seul badge. */
  const trustBadge = (() => {
    const m = primary;
    if (!m) return "";
    const cov = m.coverage || 0;
    const nMin = Math.min(m.nHome || 0, m.nAway || 0);
    let level, cls;
    if (cov >= 0.8 && nMin >= 10) { level = "haute"; cls = "pnl-pos"; }
    else if (cov >= 0.5 && nMin >= 5) { level = "moyenne"; cls = ""; }
    else { level = "insuffisante"; cls = "pnl-neg"; }
    return ` <span class="sub" title="Qualité des données (§14 CdC) : couverture xG ${Math.round(cov * 100)} %, échantillon min. ${nMin} matchs — aucune value si les données sont insuffisantes">· Données <b class="${cls}">${level}</b></span>`;
  })();

  const ouRows = o ? Object.entries(visibleOuLinesOf(o)).map(([line, odds]) => {
    const label = line.replace(".", ",");
    const fairOu = impliedProbs([odds.Over, odds.Under]);
    return ["over", "under"].map(side => {
      const isOver = side === "over";
      const probability = modelOuProbability(primary.model, line, side);
      const recAttr = rec("ou", side, `${isOver ? "Plus" : "Moins"} de ${label} buts`, isOver ? odds.Over : odds.Under, probability, fairOu[isOver ? 0 : 1], line);
      return rowMulti(`${isOver ? "Plus" : "Moins"} de ${label} buts`, m => modelOuProbability(m, line, side), fairOu[isOver ? 0 : 1], recAttr);
    }).join("");
  }).join("") : "";

  return `<section class="section" data-model-box>
    <h3${unreadNotice ? ' class="model-title-alert"' : ""}>Modèle xG <span class="sub">${sub}</span>${trustBadge}</h3>
    ${noticeHtml}
    ${configDetails}
    ${compositionAlertHTML(d.lineups)}
    <p class="hint">La recommandation du backtest ne change rien sans ton activation ; la configuration full reste le choix par défaut.</p>
    <p class="hint">Probabilités estimées à partir des xG créés/encaissés (estimations SofaScore), avec ${weightingNote}, <b>stats séparées domicile/extérieur</b> si disponibles, <b>${seasonNote}</b> et ${rhoNote}. Comparées aux probabilités implicites des cotes ; une value reste à confirmer avec ton analyse.</p>
    ${verdict}
    ${agreeNote}
    <div class="lambdas">${lambdaChips.join("")}</div>
    <p class="hint" style="margin-top:4px">${covParts.join(" · ")}</p>
    <div class="table-wrap"><table class="model-table">
      ${thead}
      <tbody>
        ${rowMulti("1 · Domicile", "home", fair[0], rec("1x2", "1", `Victoire ${ev.homeTeam.shortName || ev.homeTeam.name} (1)`, o && o.home, primary.model.home, fair[0]))}
        ${rowMulti("N · Nul", "draw", fair[1], rec("1x2", "X", "Match nul (N)", o && o.draw, primary.model.draw, fair[1]))}
        ${rowMulti("2 · Extérieur", "away", fair[2], rec("1x2", "2", `Victoire ${ev.awayTeam.shortName || ev.awayTeam.name} (2)`, o && o.away, primary.model.away, fair[2]))}
        ${ouRows}
        ${rowMulti("Les 2 équipes marquent (oui)", "btts", fairBtts[0], rec("btts", "yes", "Les 2 équipes marquent (oui)", o && o.btts && o.btts.Yes, primary.model.btts, fairBtts[0]))}
      </tbody>
    </table></div>
  </section>`;
}

/* ---------- xG des 5 derniers matchs ---------- */
function sparkline(values, color) {
  const vals = values.filter(v => v !== null && v !== undefined);
  if (vals.length < 2) return "";
  const max = Math.max(...vals, 1) * 1.15;
  const min = 0;
  const w = 300, h = 52, pad = 6;
  const pts = values.map((v, i) => {
    if (v === null || v === undefined) return null;
    const x = pad + (i * (w - 2 * pad)) / (values.length - 1);
    const y = h - pad - ((v - min) / (max - min)) * (h - 2 * pad);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).filter(Boolean).join(" ");
  const area = pts.split(" ").map((p, i) => (i === 0 ? `M${p.replace(",", " ")}` : `L${p.replace(",", " ")}`)).join(" ") + ` L${(w - pad)},${h} L${pad},${h} Z`;
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <path d="${area}" fill="${color}" opacity="0.14"/>
    <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
  </svg>`;
}

function cmpRow(label, vHome, vAway, suffix = "", invert = false, homeShort = "", awayShort = "") {
  const h = vHome === null || vHome === undefined ? null : vHome;
  const a = vAway === null || vAway === undefined ? null : vAway;
  if (h === null && a === null) return "";
  const max = Math.max(h || 0, a || 0, 0.001);
  const hp = h === null ? 0 : (h / max) * 50;
  const ap = a === null ? 0 : (a / max) * 50;
  const fmt = v => v === null ? "—" : (suffix === "%" ? Math.round(v) + " %" : v.toFixed(2).replace(".", ",") + suffix);
  return `<div class="cmp-block">
    <div class="cmp-head"><span class="cmp-team">${esc(homeShort)} ${fmt(h)}</span><span class="lab">${esc(label)}</span><span class="cmp-team away">${fmt(a)} ${esc(awayShort)}</span></div>
    <div class="cmp-track ${invert ? "flip" : ""}"><i class="fh" style="width:${hp}%"></i><i class="fa" style="width:${ap}%"></i></div>
  </div>`;
}

function teamXgBlock(team, A, color) {
  if (!A || !A.rows.length) {
    return `<div class="xg-team-head">${logoHTML(team, "lg")}<span class="tn">${esc(team.name)}</span></div>
      <div class="err">Historique récent indisponible pour cette équipe.</div>`;
  }
  const rows = A.rows.map(r => `<tr>
      <td class="opp">${esc(fmtDate(r.date))} · ${r.venue} vs ${esc(r.opp)}</td>
      <td class="dim">${esc(r.comp.split(" ").slice(0, 2).join(" "))}</td>
      <td><span class="fdot ${r.form === "V" ? "win" : r.form === "N" ? "draw" : "loss"}" style="width:17px;height:17px">${r.form}</span> ${r.gf}–${r.ga}</td>
      <td class="xg-for">${fmt2(r.xgf)}</td>
      <td class="xg-against">${fmt2(r.xga)}</td>
      <td>${fmt2(r.xgotFor)}</td>
      <td>${r.bigCreated !== null ? r.bigCreated : "—"}</td>
      <td>${r.bigMissed !== null ? r.bigMissed : "—"}</td>
      <td>${r.shots !== null ? r.shots : "—"}</td>
      <td>${r.onTarget !== null ? r.onTarget : "—"}</td>
      <td>${r.boxTouches !== null ? Math.round(r.boxTouches) : "—"}</td>
      <td class="dim">${r.possession !== null ? Math.round(r.possession) + " %" : "—"}</td>
    </tr>`).join("");

  const chronological = [...A.rows].reverse(); // ancien -> récent pour la courbe
  const spark = sparkline(chronological.map(r => r.xgf), color);
  const sparkAgainst = sparkline(chronological.map(r => r.xga), "#fb7185");

  return `<div class="xg-team-head">
      ${logoHTML(team, "lg")}
      <span class="tn">${esc(team.name)}</span>
      <span class="avg">xG créé <b>${fmt2(A.avgXgf)}</b> / match<br>xG encaissé <b>${fmt2(A.avgXga)}</b></span>
    </div>
    ${spark ? `<div style="font-size:13px;color:var(--muted);font-weight:650">xG créés (du plus ancien au plus récent)</div>${spark}` : ""}
    ${sparkAgainst ? `<div style="font-size:13px;color:var(--muted);font-weight:650;margin-top:2px">xG concédés</div>${sparkAgainst}` : ""}
    <div class="table-wrap"><table class="xg-table">
      <thead><tr><th>Match</th><th>Compétition</th><th>Résultat</th><th>xG +</th><th>xG −</th><th>xGOT</th><th>Gros. occ.</th><th>Occ. ratées</th><th>Tirs</th><th>Cadrés</th><th>Touches surface</th><th>Poss.</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
}

function xgSectionHTML(ev, homeA, awayA) {
  const both = homeA && awayA;
  const d = state.detailData || {};
  const h10 = d.homeAnalysis10, a10 = d.awayAnalysis10;
  const h20 = d.homeAnalysis20, a20 = d.awayAnalysis20;
  const hSeason = homeA && homeA.seasonN > 0 ? homeA : null, aSeason = awayA && awayA.seasonN > 0 ? awayA : null;
  const dualNote = (h10 && a10 && h10.avgXgf != null && a10.avgXgf != null && homeA && awayA)
    ? `<div class="kpi-row" style="margin-bottom:10px">
        <div class="kpi"><div class="k-lbl">xG créés · 5 matchs</div><div class="k-val">${fmt2(homeA.avgXgf)} / ${fmt2(awayA.avgXgf)}</div></div>
        <div class="kpi"><div class="k-lbl">xG créés · 10 matchs</div><div class="k-val">${fmt2(h10.avgXgf)} / ${fmt2(a10.avgXgf)}</div></div>
        ${h20 && a20 && h20.avgXgf != null && a20.avgXgf != null ? `<div class="kpi"><div class="k-lbl">xG créés · 20 matchs</div><div class="k-val">${fmt2(h20.avgXgf)} / ${fmt2(a20.avgXgf)}</div></div>` : ""}
        ${hSeason && aSeason && hSeason.seasonAvgXgf != null && aSeason.seasonAvgXgf != null ? `<div class="kpi"><div class="k-lbl">xG créés · saison (${hSeason.seasonN}/${aSeason.seasonN} matchs)</div><div class="k-val">${fmt2(hSeason.seasonAvgXgf)} / ${fmt2(aSeason.seasonAvgXgf)}</div></div>` : ""}
        ${homeA.homeVenueN >= 3 && awayA.awayVenueN >= 3 && homeA.homeVenueAvgXgf != null && awayA.awayVenueAvgXgf != null ? `<div class="kpi"><div class="k-lbl">xG créés · lieu du match (D/${awayA.awayVenueN} E)</div><div class="k-val">${fmt2(homeA.homeVenueAvgXgf)} / ${fmt2(awayA.awayVenueAvgXgf)}</div></div>` : ""}
        <div class="kpi"><div class="k-lbl">xG encaissés · 5</div><div class="k-val">${fmt2(homeA.avgXga)} / ${fmt2(awayA.avgXga)}</div></div>
        <div class="kpi"><div class="k-lbl">xG encaissés · 10</div><div class="k-val">${fmt2(h10.avgXga)} / ${fmt2(a10.avgXga)}</div></div>
        ${h20 && a20 && h20.avgXga != null && a20.avgXga != null ? `<div class="kpi"><div class="k-lbl">xG encaissés · 20</div><div class="k-val">${fmt2(h20.avgXga)} / ${fmt2(a20.avgXga)}</div></div>` : ""}
        ${hSeason && aSeason && hSeason.seasonAvgXga != null && aSeason.seasonAvgXga != null ? `<div class="kpi"><div class="k-lbl">xG encaissés · saison</div><div class="k-val">${fmt2(hSeason.seasonAvgXga)} / ${fmt2(aSeason.seasonAvgXga)}</div></div>` : ""}
        ${homeA.homeVenueN >= 3 && awayA.awayVenueN >= 3 && homeA.homeVenueAvgXga != null && awayA.awayVenueAvgXga != null ? `<div class="kpi"><div class="k-lbl">xG encaissés · lieu du match</div><div class="k-val">${fmt2(homeA.homeVenueAvgXga)} / ${fmt2(awayA.awayVenueAvgXga)}</div></div>` : ""}
      </div>
      <p class="hint">Tableau détaillé ci-dessous = 5 derniers matchs (forme récente). Les moyennes 10, 20 matchs, saison en cours et lieu du match servent au modèle de comparaison (stats domicile/extérieur utilisées si ≥ 3 matchs au lieu, référence saisonnière blendée à 25 %, hypothèses §5 CdC à valider par backtesting).</p>`
    : "";
  const coverageNote = both && homeA.xgCoverage + awayA.xgCoverage === 0
    ? `<div class="err">Les xG ne sont pas publiés pour les derniers matchs de ces équipes (couverture statistique limitée). Les moyennes ci-dessous reposent uniquement sur les buts marqués/encaissés.</div>`
    : "";
  const kpi2 = (A, cond, lbl) => {
    const n = A.rows.length;
    const c = A.rows.filter(cond).length;
    return `<div class="kpi"><div class="k-lbl">${lbl}</div><div class="k-val">${n ? pct(c / n) : "—"} <em>(${c}/${n} matchs)</em></div></div>`;
  };
  const kpis = both ? `<div class="kpi-row">
      ${kpi2(homeA, r => r.gf > 0 && r.ga > 0, `${esc(ev.homeTeam.shortName || ev.homeTeam.name)} — les 2 équipes marquent`)}
      ${kpi2(awayA, r => r.gf > 0 && r.ga > 0, `${esc(ev.awayTeam.shortName || ev.awayTeam.name)} — les 2 équipes marquent`)}
      ${kpi2(homeA, r => r.gf + r.ga > 2.5, `${esc(ev.homeTeam.shortName || ev.homeTeam.name)} — plus de 2,5 buts`)}
      ${kpi2(awayA, r => r.gf + r.ga > 2.5, `${esc(ev.awayTeam.shortName || ev.awayTeam.name)} — plus de 2,5 buts`)}
    </div>
    <p class="hint" style="margin-top:8px">Lecture : « 100 % (5/5 matchs) » signifie que les 2 équipes ont marqué (ou qu'il y a eu au moins 3 buts au total) dans chacun des 5 derniers matchs de l'équipe.</p>` : "";

  const hShort = ev.homeTeam.shortName || ev.homeTeam.name;
  const aShort = ev.awayTeam.shortName || ev.awayTeam.name;
  const cmp = both ? `<div class="cmp-bars" style="margin-top:16px">
      <p class="hint" style="margin-bottom:10px">Comparaison des moyennes sur les 5 derniers matchs — <b>${esc(hShort)}</b> à gauche (orange), <b>${esc(aShort)}</b> à droite (rouge).</p>
      ${cmpRow("xG créés / match", homeA.avgXgf, awayA.avgXgf, "", false, hShort, aShort)}
      ${cmpRow("xG encaissés / match (plus bas = mieux)", homeA.avgXga, awayA.avgXga, "", true, hShort, aShort)}
      ${cmpRow("Grosses occasions créées / match", homeA.avgBigCreated, awayA.avgBigCreated, "", false, hShort, aShort)}
      ${cmpRow("Tirs / match", homeA.avgShots, awayA.avgShots, "", false, hShort, aShort)}
      ${cmpRow("Touches dans la surface / match", homeA.avgBoxTouches, awayA.avgBoxTouches, "", false, hShort, aShort)}
      ${cmpRow("Possession moyenne", homeA.avgPossession, awayA.avgPossession, "%", false, hShort, aShort)}
    </div>` : "";

  return `<section class="section">
    <h3>Analyse xG récente <span class="sub">performance, indépendante du résultat</span></h3>
    <p class="hint">xG = buts attendus (qualité des occasions). Une équipe qui crée régulièrement plus de xG qu'elle n'en encaisse est dominante, même si ses résultats récents sont trompeurs. « Gros. occ. » = grosses occasions créées.</p>
    ${dualNote}
    ${coverageNote}
    ${teamXgBlock(ev.homeTeam, homeA, "#fb923c")}
    ${teamXgBlock(ev.awayTeam, awayA, "#a78bfa")}
    ${cmp}
    ${kpis}
  </section>`;
}

/* ---------- Compositions & absents ---------- */
const REASON_LABELS = [
  [/yellow_card_accumulation|accumulation/i, "Suspendu — accumulation de cartons"],
  [/yellow_or_red_card|red_card_suspension/i, "Suspendu — carton rouge"],
  [/suspension|suspend/i, "Suspendu"],
  [/injury|injured|bless/i, "Blessé"],
  [/illness|malad|ill/i, "Malade / indisponible"],
  [/international_duty|national_team/i, "Sélection nationale"],
  [/doubt|uncertain|incertain/i, "Incertain"],
  [/rest|repos/i, "Repos / choix"],
];
function reasonLabel(mp) {
  const d = (mp.description || "").toLowerCase();
  for (const [re, lbl] of REASON_LABELS) if (re.test(d)) return lbl;
  if (mp.type === "missing") return "Absent";
  return d ? d.replace(/_/g, " ") : "Absent";
}
function ratingClass(r) { return r >= 7 ? "" : r >= 6.5 ? "mid" : "low"; }

function squadHTML(team, sideData, confirmed) {
  if (!sideData || !sideData.players || !sideData.players.length) return "";
  const players = sideData.players.map(p => {
    const pl = p.player || {};
    const rating = typeof p.avgRating === "number" ? p.avgRating : null;
    return `<div class="player-row">
      <span class="p-num">${p.jerseyNumber || pl.jerseyNumber || "—"}</span>
      <span class="p-pos">${esc(p.position || pl.position || "")}</span>
      <span class="p-name">${esc(pl.shortName || pl.name || "")}</span>
      ${rating !== null ? `<span class="p-rating ${ratingClass(rating)}">${rating.toFixed(1)}</span>` : ""}
    </div>`;
  }).join("");
  return `<div>
    <div class="squad-head">${logoHTML(team)}<span>${esc(team.name)}</span>
      ${sideData.formation ? `<span class="formation">${esc(sideData.formation)}</span>` : ""}
    </div>${players}
  </div>`;
}

function missingHTML(team, sideData) {
  const miss = (sideData && sideData.missingPlayers) || [];
  const items = miss.map(mp => {
    const pl = mp.player || {};
    let back = "";
    if (mp.expectedEndDate) {
      const endD = new Date(mp.expectedEndDate);
      const days = Math.ceil((endD - Date.now()) / 86400000);
      const full = endD.toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
      const rel = days < 0 ? endD.toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) : days + "j";
      back = `<span class="back" title="Retour prévu le ${esc(full)}">${rel}</span>`;
    }
    return `<div class="missing-item">
      <span class="p-num">${pl.jerseyNumber || "—"}</span>
      <span class="p-pos">${esc(pl.position || "")}</span>
      <span style="font-weight:650;min-width:0">${esc(pl.shortName || pl.name || "")}</span>
      <span class="reason">${esc(reasonLabel(mp))}</span>
      ${back}
    </div>`;
  }).join("");
  return `<div>
    <div class="squad-head">${logoHTML(team)}<span>${esc(team.name)} — absents certains</span></div>
    ${miss.length ? `<div class="missing-list">${items}</div>` : `<div class="no-missing">Aucun absent confirmé (blessure / suspension) côté ${esc(team.shortName || team.name)}.</div>`}
  </div>`;
}

function lineupsSectionHTML(ev, lineups) {
  let inner;
  if (!lineups || (!lineups.home && !lineups.away)) {
    inner = `<div class="err">Compositions non encore disponibles pour ce match.</div>`;
  } else {
    const status = lineups.confirmed
      ? `<span class="sub">compositions officielles</span>`
      : `<span class="sub">compositions probables (avant le coup d'envoi)</span>`;
    inner = `<h3>Compositions & absents ${status}</h3>
      <p class="hint">Le onze ${lineups.confirmed ? "officiel" : "probable"} et, surtout, les joueurs absents à coup sûr (blessure ou suspension) avec le motif — une absence en défense ou au poste de gardien peut changer l'évaluation d'un match.</p>
      <div class="lineup-grid">
        ${squadHTML(ev.homeTeam, lineups.home, lineups.confirmed)}
        ${squadHTML(ev.awayTeam, lineups.away, lineups.confirmed)}
      </div>
      <div class="lineup-grid" style="margin-top:16px">
        ${missingHTML(ev.homeTeam, lineups.home)}
        ${missingHTML(ev.awayTeam, lineups.away)}
      </div>`;
  }
  return `<section class="section">${inner}</section>`;
}

/* ---------- Confrontations directes ---------- */
function h2hSectionHTML(ev, h2h) {
  if (!h2h) return `<section class="section"><h3>Confrontations directes</h3><div class="err">Historique des confrontations indisponible.</div></section>`;
  const duel = h2h.teamDuel || {};
  const events = (h2h.events || []).slice(0, 5);
  const evRows = events.map(e => {
    const d = new Date(e.startTimestamp * 1000).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
    return `<div class="m-line"><span class="dim" style="color:var(--muted2)">${esc(d)} · ${esc(e.tournament ? e.tournament.name : "")}</span><span><b>${esc(e.homeTeam.shortName || e.homeTeam.name)} ${e.homeScore && e.homeScore.current}–${e.awayScore && e.awayScore.current} ${esc(e.awayTeam.shortName || e.awayTeam.name)}</b></span></div>`;
  }).join("");
  if (!events.length && duel.homeWins === undefined) {
    return `<section class="section"><h3>Confrontations directes</h3><p class="hint">Aucune confrontation récente entre ces deux équipes.</p></section>`;
  }
  return `<section class="section"><h3>Confrontations directes</h3>
    <div class="h2h-score">
      <div><b>${duel.homeWins ?? "—"}</b><span>victoires ${esc(ev.homeTeam.shortName || ev.homeTeam.name)}</span></div>
      <div><b>${duel.draws ?? "—"}</b><span>nuls</span></div>
      <div><b>${duel.awayWins ?? "—"}</b><span>victoires ${esc(ev.awayTeam.shortName || ev.awayTeam.name)}</span></div>
    </div>
    ${evRows ? `<div style="border-top:1px solid var(--line-soft);padding-top:8px">${evRows}</div>` : `<p class="hint">Bilan sur l'ensemble des confrontations connues (détail des matchs non fourni par la source).</p>`}
  </section>`;
}

/* ---------- Informations du match ---------- */
function infoSectionHTML(ev, refCards) {
  const cells = [];
  const cell = (l, v, cls = "") => v ? `<div class="info-cell ${cls}"><div class="il">${l}</div><div class="iv">${v}</div></div>` : "";
  const Y = n => `<span class="card-y">${n}</span>`;
  const R = n => `<span class="card-r">${n}</span>`;
  cells.push(cell("Coup d'envoi", `<span class="info-sky">${esc(fmtDate(ev.startTimestamp))} · ${fmtTime(ev.startTimestamp)}</span>`));
  if (ev.venue) cells.push(cell("Stade", `<span class="info-sky">${esc(ev.venue.name || "")}${ev.venue.city ? " — " + esc(ev.venue.city.name) : ""}</span>${ev.venue.capacity ? `<br><span style="color:var(--muted2)">capacité ${ev.venue.capacity.toLocaleString("fr-FR")} places</span>` : ""}`));
  if (ev.referee) {
    const r = ev.referee;
    const perMatch = r.games ? ` (${Y(fmt1(r.yellowCards / r.games))} jaunes/match, ${R(fmt1(r.redCards / r.games))} rouges/match)` : "";
    let splitTxt = "";
    if (refCards && refCards.matches) {
      const sideTxt = (side, label) => refCards[side].matches
        ? `${label} : ${Y(fmt1(refCards[side].yellow / refCards[side].matches))} jaunes/match, ${R(fmt1(refCards[side].red / refCards[side].matches))} rouges/match`
        : "";
      splitTxt = `<br>${sideTxt("home", "À domicile")}<br>${sideTxt("away", "À l'extérieur")} <span style="color:var(--muted2)">(sur ses ${refCards.matches} derniers matchs arbitrés)</span>`;
    }
    cells.push(cell("Arbitre", `<span class="info-sky">${esc(r.name)}</span>${r.yellowCards ? `<br>${Y(r.yellowCards)} jaunes, ${R(r.redCards)} rouges en ${r.games || "?"} matchs${perMatch}` : ""}${splitTxt}`, "wide"));
  }
  if (ev.roundInfo && ev.roundInfo.name) cells.push(cell("Tour", esc(ev.roundInfo.name)));
  const meta = compMetaOf(ev);
  const compBadge = meta.short
    ? ` <span style="background:${meta.color || "#64748b"};color:#04120a;font-size:10px;font-weight:800;letter-spacing:.4px;padding:3px 8px;border-radius:6px;vertical-align:middle">${esc(meta.short)}</span>`
    : "";
  return `<section class="section"><h3>Informations${compBadge}<span class="sub">${esc((ev.tournament && ev.tournament.name) || meta.name || "")}</span></h3><div class="info-grid">${cells.join("")}</div></section>`;
}

/* ================= Enregistrement des paris & vue bankroll ================= */
function fmtEUR(n) {
  const v = Math.round((n || 0) * 100) / 100;
  return v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}
function showToast(msg) {
  const t = $("#toast");
  if (!t) return;
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { t.hidden = true; }, 2600);
}
function modelProbFor(market, sel, line = null) {
  const d = state.detailData;
  if (!d || !d.homeAnalysis || !d.awayAnalysis) return null;
  const m = activeModelFor(d.homeAnalysis, d.awayAnalysis, { ev: d.ev });
  if (!m) return null;
  if (market === "1x2") return sel === "1" ? m.home : sel === "X" ? m.draw : m.away;
  if (isOuMarket(market)) return modelOuProbability(m, line ?? (market === "over25" ? 2.5 : null), sel);
  if (market === "btts") return sel === "yes" ? m.btts : 1 - m.btts;
  return null;
}
/* Probas des versions du modèle pour un pari (§10-12 CdC : versionner les
   modèles et les paramètres pour l'ablation au règlement, sans doubler les
   paris). Figé à la date d'enregistrement.
   - poisson / dixon : duel de modèles (rho = 0 vs rho duel) sur lambdas full
   - sansSaison : lambdas sans blend saisonnier, rho actif (axe « saison »)
   - sansPondération : lambdas sur moyennes simples (useWeighted false),
     rho actif (axe « pondération globale : recent+adversaire+lieu+saison ») */
function dualModelProbsFor(d, market, sel, line = null) {
  const empty = { poisson: null, dixon: null, sansSaison: null, sansPondération: null, avecAbsents: null };
  if (!d || !d.homeAnalysis || !d.awayAnalysis) return empty;
  const pick = m => {
    if (market === "1x2") return sel === "1" ? m.home : sel === "X" ? m.draw : m.away;
    if (isOuMarket(market)) return modelOuProbability(m, line ?? (market === "over25" ? 2.5 : null), sel);
    if (market === "btts") return sel === "yes" ? m.btts : 1 - m.btts;
    return null;
  };
  const rhoActif = currentRho();
  const rhoDuel = rhoActif || -0.1;
  const lamFull = lambdasFor(d.homeAnalysis, d.awayAnalysis, { useWeighted: true });
  const lamNoSeason = lambdasFor(d.homeAnalysis, d.awayAnalysis, { useWeighted: true, seasonWeight: 0 });
  const lamSimple = lambdasFor(d.homeAnalysis, d.awayAnalysis, { useWeighted: false });
  const absenceModel = d.ev ? state.absenceModelByEvent.get(Number(d.ev.id)) : null;
  const lamAbsents = absenceModel && absenceModel.status === "validated" ? absenceAdjustLambdas(d.ev, lamFull, true) : null;
  if (!lamFull) return empty;
  return {
    poisson: pick(poissonModel(lamFull.home, lamFull.away, 0)),
    dixon: pick(poissonModel(lamFull.home, lamFull.away, rhoDuel)),
    sansSaison: lamNoSeason ? pick(poissonModel(lamNoSeason.home, lamNoSeason.away, rhoActif)) : null,
    sansPondération: lamSimple ? pick(poissonModel(lamSimple.home, lamSimple.away, rhoActif)) : null,
    avecAbsents: lamAbsents ? pick(poissonModel(lamAbsents.home, lamAbsents.away, rhoActif)) : null,
  };
}
function openRecordModal(ds) {
  const d = state.detailData;
  if (!d) return;
  const ev = d.ev;
  if (!isPreMatchEvent(ev)) {
    recordDraft = null;
    showToast("Les paris pré-match ne sont plus modifiables après le coup d’envoi");
    return;
  }
  const line = ds.market === "over25" ? 2.5 : ds.line !== undefined && ds.line !== null ? Number(ds.line) : null;
  if (!isRecordableOuMarket(ds.market, line)) {
    recordDraft = null;
    showToast("Seuls Over/Under 1,5 et 2,5 buts peuvent être enregistrés.");
    return;
  }
  let prob = num(ds.prob);
  if (prob === null) prob = modelProbFor(ds.market, ds.sel, line);
  const edge = num(ds.edge);
  const dual = dualModelProbsFor(d, ds.market, ds.sel, line);
  recordDraft = { market: ds.market, selection: ds.sel, label: ds.label || ds.sel, prob, edge, line,
    probPoisson: dual.poisson, probDixon: dual.dixon, modelActive: activeModelConfig(),
    probSansSaison: dual.sansSaison, probSansPondération: dual.sansPondération, probAvecAbsents: dual.avecAbsents,
    modelVersion: MODEL_VERSION, modelConfig: modelConfigForRecord(),
    dataSources: dataSourcesForRecord(), odds: oddsSnapshotForEvent(ev.id), initialOdd: num(ds.odd) };
  $("#betModalMatch").textContent = `${ev.homeTeam.name} vs ${ev.awayTeam.name} · ${fmtDate(ev.startTimestamp)} ${fmtTime(ev.startTimestamp)}`;
  $("#betSelLabel").textContent = ds.label || ds.sel;
  const fairP = (prob !== null && edge !== null) ? prob - edge : null;
  $("#betProbInfo").textContent = prob !== null
    ? pct(prob) + (fairP !== null ? ` (marché ${pct(fairP)})` : "")
    : "non disponible";
  $("#betAlignInfo").textContent = prob === null ? "Modèle indisponible pour ce pari"
    : edge === null ? "Proba du modèle pour cette sélection"
    : edge >= 0.02 ? "Pour le modèle (au-dessus du marché)"
    : edge <= -0.02 ? "Contre le modèle (en dessous du marché)"
    : "Modèle ≈ marché";
  $("#betOddInput").value = ds.odd || "";
  const oddN = num(ds.odd);
  const kFrac = betsData.settings.kellyFrac || 0.125;
  const k = (prob !== null && oddN) ? kellyQuarter(prob, oddN, kFrac) : null;
  const bankroll = currentBankroll();
  const stake = k ? Math.max(1, Math.round(k * bankroll)) : betsData.settings.defaultStake;
  $("#betStakeInput").value = stake;
  $("#betStakeHint").textContent = k
    ? `Mise par défaut : Kelly ${({ "0.125": "1/8", "0.25": "1/4", "0.5": "1/2" })[String(kFrac)] || "1/8"}${oddN > 3 ? " · cote > 3 : mise divisée par 2" : ""} (bankroll ${fmtEUR(bankroll)}). Vous pouvez la modifier.`
    : "Mise par défaut de vos réglages — modifiable. Le pari sera réglé automatiquement au coup de sifflet final.";
  $("#betModal").hidden = false;
  const inp = $("#betOddInput");
  if (inp) { try { inp.focus({ preventScroll: true }); } catch (_) { inp.focus(); } }
}
async function saveRecordedBet() {
  const d = state.detailData;
  if (!d || !recordDraft) return;
  if (!isRecordableOuMarket(recordDraft.market, recordDraft.line)) {
    showToast("Seuls Over/Under 1,5 et 2,5 buts peuvent être enregistrés.");
    return;
  }
  const odd = num($("#betOddInput").value), stake = num($("#betStakeInput").value);
  if (!odd || odd <= 1 || !stake || stake <= 0) { showToast("Cote et mise invalides"); return; }
  const ev = d.ev;
  if (!isPreMatchEvent(ev)) { showToast("Impossible d’enregistrer un pari après le coup d’envoi"); return; }
  const meta = compMetaOf(ev);
  const createdAt = new Date().toISOString();
  const oddFromSource = recordDraft.initialOdd === odd && recordDraft.odds;
  betsData.bets.push({
    id: "b" + Date.now(), eventId: ev.id,
    match: `${ev.homeTeam.name} vs ${ev.awayTeam.name}`,
    homeTeam: ev.homeTeam.name, awayTeam: ev.awayTeam.name,
    competition: meta.name || "", kickoff: ev.startTimestamp,
    market: recordDraft.market, selection: recordDraft.selection, label: recordDraft.label,
    line: recordDraft.line ?? null,
    odd: round2(odd), stake: round2(stake), prob: recordDraft.prob, edge: recordDraft.edge,
    probPoisson: recordDraft.probPoisson ?? null, probDixon: recordDraft.probDixon ?? null,
    probSansSaison: recordDraft.probSansSaison ?? null, probSansPondération: recordDraft.probSansPondération ?? null,
    probAvecAbsents: recordDraft.probAvecAbsents ?? null,
    modelActive: recordDraft.modelActive || (recordDraft.prob !== null ? activeModelConfig() : null),
    modelVersion: recordDraft.modelVersion || MODEL_VERSION,
    modelConfig: recordDraft.modelConfig || null,
    dataSources: recordDraft.dataSources || dataSourcesForRecord(),
    composition: compositionSnapshotForEvent(d.lineups),
    absenceImpact: absenceSnapshotForEvent(ev),
    odds: oddFromSource ? recordDraft.odds : null,
    oddSource: oddFromSource ? (recordDraft.odds.source || "SofaScore") : "manual",
    oddObservedAt: oddFromSource ? recordDraft.odds.observedAt : createdAt,
    source: recordDraft.prob !== null ? "model" : "manual",
    retrievedAt: createdAt, eventTime: ev.startTimestamp, metricVersion: recordDraft.modelVersion || MODEL_VERSION,
    status: "open", pnl: null, finalScore: null,
    createdAt,
  });
  await saveBetsData();
  $("#betModal").hidden = true;
  showToast("Pari enregistré — il sera réglé automatiquement après le match");
}
async function deleteBet(id) {
  betsData.bets = betsData.bets.filter(b => b.id !== id);
  await saveBetsData();
  if (!$("#betsView").hidden) renderBetsView();
  showToast("Pari supprimé");
}
function saveSettingsFromUI() {
  const start = num($("#setStartBankroll") && $("#setStartBankroll").value);
  const stake = num($("#setDefaultStake") && $("#setDefaultStake").value);
  if (start === null || start < 0 || stake === null || stake <= 0) { showToast("Réglages invalides"); return; }
  betsData.settings.startBankroll = start;
  betsData.settings.defaultStake = stake;
  const minEdgePct = num($("#setMinEdge") && $("#setMinEdge").value);
  if (minEdgePct !== null) betsData.settings.minEdge = Math.min(0.5, Math.max(0, minEdgePct / 100));
  const kellyFrac = num($("#setKellyFrac") && $("#setKellyFrac").value);
  if (kellyFrac) betsData.settings.kellyFrac = kellyFrac;
  const dcRho = num($("#setDcRho") && $("#setDcRho").value);
  if (dcRho !== null) betsData.settings.dcRho = Math.min(0.5, Math.max(-0.5, dcRho));
  saveBetsData().then(() => { renderBetsView(); showToast("Réglages enregistrés"); });
}
function openBetsView() {
  if (!$("#betsView").hidden) { closeBetsView(); return; } // re-clic sur le logo / Mes paris : retour aux matchs
  stopDetailTimers();
  state.detailEventId = null;
  if (state.bottomTab === "home") state.bottomTab = "bankroll";
  $("#homeView").hidden = true;
  $("#detailView").hidden = true;
  $("#betsView").hidden = false;
  window.scrollTo({ top: 0 });
  renderBetsView();
  updateBottomBar();
  settleOpenBets().then(() => { renderBetsView(); updateBottomBar(); }).catch(() => {});
  loadStorageInfo().then(() => { if (!$("#betsView").hidden) renderBetsView(); }).catch(() => {});
  loadBacktestReport();
}
function closeBetsView() {
  stopDetailTimers();
  state.detailEventId = null;
  state.bottomTab = "home";
  $("#betsView").hidden = true;
  $("#detailView").hidden = true;
  $("#homeView").hidden = false;
  renderList();
  queueLazyLoads();
  window.scrollTo({ top: 0 });
  updateBottomBar();
}
function leaveOverlayViews() {
  if (!$("#betsView").hidden || !$("#detailView").hidden) closeBetsView();
}
function updateBottomBar() {
  const betsOpen = !$("#betsView").hidden;
  document.querySelectorAll("[data-bb]").forEach(b => {
    const t = b.dataset.bb;
    b.classList.toggle("active", t === "home" ? !betsOpen : (betsOpen && state.bottomTab === t));
  });
  const c = $("#bbOpenCount");
  if (c) { const n = betsData.bets.filter(b => b.status === "open").length; c.textContent = n; c.hidden = n === 0; }
  const br = $("#bbBankroll");
  if (br) { const v = currentBankroll(); br.textContent = Math.abs(v) >= 1000 ? (v / 1000).toFixed(2).replace(".", ",") + " k€" : fmtEUR(v); }
}
function betsSectionIdsForTab(tab) {
  return {
    open: ["betsOpenSection"],
    bankroll: ["betsBankrollSection", "betsOddsConfigSection"],
    history: [...HISTORY_SECTION_IDS],
    model: ["betsModelSection", "modelImportSection", "backtestSection"],
  }[tab] || [];
}

function goToBottomTab(tab) {
  state.bottomTab = tab;
  if (tab === "home") {
    if (!$("#betsView").hidden || !$("#detailView").hidden) closeBetsView();
    else window.scrollTo({ top: 0, behavior: "smooth" });
    updateBottomBar();
    return;
  }
  if ($("#betsView").hidden) openBetsView();
  else renderBetsView();
  const target = tab === "history" ? `#${readHistorySectionOrder()[0]}` : ({ open: "#betsOpenSection", bankroll: "#betsBankrollSection", model: "#betsModelSection" })[tab];
  requestAnimationFrame(() => {
    const el = target && document.querySelector(target);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  updateBottomBar();
}
function marketLabel(m, line = null) {
  if (m === "ou") return `Over/Under${line !== null && line !== undefined ? ` ${String(line).replace(".", ",")}` : ""}`;
  if (typeof m === "string" && m.startsWith("ou_")) return `Over/Under ${m.slice(3).replace(".", ",")}`;
  return { "1x2": "1X2", over25: "Plus de 2,5 buts", btts: "Les 2 équipes marquent" }[m] || m;
}
/* Verdict du duel Poisson vs Dixon-Coles pour un pari réglé (§10 CdC) :
   compare les scores de Brier (proba prédite − résultat réel)².
   Le plus petit = modèle le plus proche de la réalité pour ce pari. */
function duelVerdict(b) {
  if (typeof b.brierPoisson !== "number" || typeof b.brierDixon !== "number") return null;
  if (Math.abs(b.brierPoisson - b.brierDixon) < 1e-6) return "tie";
  return b.brierDixon < b.brierPoisson ? "dixon" : "poisson";
}
function betItemHTML(b) {
  const settled = b.status === "win" || b.status === "loss";
  const probTxt = (b.prob !== null && b.prob !== undefined) ? ` · modèle ${pct(b.prob)}` : "";
  const edgeTxt = (b.edge !== null && b.edge !== undefined) ? ` · écart ${b.edge >= 0 ? "+" : ""}${(b.edge * 100).toFixed(1).replace(".", ",")} pts` : "";
  const dateTxt = b.kickoff ? `${fmtDate(b.kickoff)} ${fmtTime(b.kickoff)}` : "";
  const clvTxt = b.closingOdd ? ` · clôture ${fmt2(b.closingOdd)}${(b.clvPct !== null && b.clvPct !== undefined) ? ` · CLV ${b.clvPct >= 0 ? "+" : ""}${b.clvPct.toFixed(1).replace(".", ",")} %` : ""}` : "";
  const dv = settled ? duelVerdict(b) : null;
  const duelTxt = dv === "dixon" ? ` · <span class="pnl-pos" title="Score de Brier Dixon plus faible que Poisson pour ce pari">Dixon plus proche</span>`
    : dv === "poisson" ? ` · <span class="pnl-neg" title="Score de Brier Poisson plus faible que Dixon pour ce pari">Poisson plus proche</span>`
    : dv === "tie" ? ` · <span class="sub" title="Scores de Brier identiques">modèles à égalité</span>` : "";
  return `<div class="bet-item">
    <div class="bet-main">
      <div class="bet-match">${esc(b.match)}${b.finalScore ? `<span class="bet-score">${esc(b.finalScore)}</span>` : ""}</div>
      <div class="bet-sub">${esc(dateTxt)}${b.competition ? " · " + esc(b.competition) : ""} · ${esc(marketLabel(b.market, b.line))}</div>
      <div class="bet-sel"><b>${esc(b.label)}</b> — cote ${fmt2(b.odd)} · mise ${fmtEUR(b.stake)}${probTxt}${edgeTxt}${clvTxt}${duelTxt}</div>
    </div>
    <div class="bet-side">
      ${settled
        ? `<span class="bet-result ${b.status}">${b.status === "win" ? "Gagné" : "Perdu"}</span><span class="bet-pnl ${b.pnl >= 0 ? "pos" : "neg"}">${b.pnl >= 0 ? "+" : ""}${fmtEUR(b.pnl)}</span>`
        : `<button class="btn mini ghost" data-del-bet="${esc(b.id)}" title="Supprimer ce pari" aria-label="Supprimer ce pari">✕</button>`}
    </div>
  </div>`;
}
function pnlSparkline(betsAsc) {
  if (betsAsc.length < 1) return "";
  let cum = [0];
  for (const b of betsAsc) cum.push(cum[cum.length - 1] + (num(b.pnl) || 0));
  if (cum.length < 2) return "";
  const min = Math.min(...cum), max = Math.max(...cum), range = (max - min) || 1;
  const w = 600, h = 90, pad = 8;
  const pts = cum.map((v, i) => {
    const x = pad + i * (w - 2 * pad) / (cum.length - 1);
    const y = h - pad - ((v - min) / range) * (h - 2 * pad);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  const zeroY = h - pad - ((0 - min) / range) * (h - 2 * pad);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <line x1="0" y1="${zeroY.toFixed(1)}" x2="${w}" y2="${zeroY.toFixed(1)}" stroke="#45597a" stroke-width="1" stroke-dasharray="4 4"/>
    <polyline points="${pts}" fill="none" stroke="#fb923c" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
  </svg>`;
}
function modelImportSectionHTML() {
  const controls = BETS_URL ? `<label class="modal-field" style="margin-top:10px">Fichier JSON ou CSV à importer
      <input id="importPredictionsFile" type="file" accept=".json,.csv,application/json,text/csv"></label>
    <button class="btn mini primary" data-import-predictions="1" style="margin-top:8px">Importer le fichier</button>
    <p id="importPredictionsStatus" class="hint"></p>` : `<p class="hint">L’import nécessite le serveur local actif.</p>`;
  return `<details class="section model-import-section" id="modelImportSection">
    <summary><b>Collecte et import de données</b></summary>
    <div class="history-section-body">
      <p class="hint">Pour enrichir le backtest, conserve pour chaque match son identifiant, ses équipes, sa compétition, son coup d’envoi, son score et ses sources. Un score brut seul ne suffit pas : ajoute les probabilités du modèle et une consultation antérieure au coup d’envoi.</p>
      <p class="hint">Le template explique les configurations, les compteurs de qualité xG et les cotes horodatées. Tu peux importer un JSON ou le CSV des prédictions exporté par l’application. L’import fusionne les matchs par identifiant sans réécrire l’existant ; les doublons et les entrées invalides sont signalés.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <a class="btn mini primary" href="import_predictions_template.json" download="import_predictions_template.json">Télécharger le template JSON</a>
        <a class="btn mini ghost" href="IMPORT.md" target="_blank" rel="noopener">Guide complet</a>
      </div>
      ${controls}
      <p class="hint">Le cache du téléphone reste borné ; le serveur local peut conserver un grand historique pour ton usage personnel.</p>
    </div>
  </details>`;
}

async function importPredictionsFromUI() {
  if (!BETS_URL) { showToast("L’import nécessite le serveur local actif"); return; }
  const input = $("#importPredictionsFile");
  const file = input && input.files && input.files[0];
  if (!file) { showToast("Choisis d’abord un fichier JSON"); return; }
  const status = $("#importPredictionsStatus");
  if (status) status.textContent = "Import en cours…";
  try {
    const body = await file.text();
    const isCsv = file.name.toLowerCase().endsWith(".csv");
    const response = await fetch("/api/predictions/import", {
      method: "POST",
      headers: { "Content-Type": isCsv ? "text/csv; charset=utf-8" : "application/json; charset=utf-8" },
      body,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    await loadPredictions();
    await loadBacktestReport();
    loadStorageInfo().catch(() => {});
    if (!$("#betsView").hidden) renderBetsView();
    const message = `Import : ${result.imported || 0} ajoutée(s), ${result.duplicates || 0} doublon(s), ${result.invalid || 0} invalide(s).`;
    const currentStatus = $("#importPredictionsStatus");
    if (currentStatus) currentStatus.textContent = message;
    showToast(message);
  } catch (error) {
    const currentStatus = $("#importPredictionsStatus");
    if (currentStatus) currentStatus.textContent = error.message || "Import impossible";
    showToast(error.message || "Import impossible");
  }
}

function exportsSectionHTML(bets = betsData.bets, predictions = predictionsData.predictions) {
  return `<details class="section" id="exportsSection">
    <summary><b>Exports et traçabilité</b>${historyReorderControlsHTML("exportsSection", "exports")}</summary>
    <div class="history-section-body">
      <p class="hint">Les CSV conservent le modèle, les sources, les bookmakers, les lignes et leurs horodatages, ainsi que les snapshots de compositions et d’absences disponibles.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${bets.length ? `<a class="btn mini primary" href="/api/bets/export.csv" download="historique_bets.csv">Exporter les paris (CSV)</a>` : ""}
        ${predictions.length ? `<a class="btn mini primary" href="/api/predictions/export.csv" download="predictions.csv">Exporter les prédictions (CSV)</a>` : ""}
        ${!bets.length && !predictions.length ? `<p class="hint">Aucun pari ou prédiction à exporter pour le moment.</p>` : ""}
      </div>
    </div>
  </details>`;
}

function renderBetsView() {
  const wrap = $("#betsContent");
  if (!wrap) return;
  const bets = betsData.bets;
  const stats = computeBetStats(bets);
  const predStats = computePredictionStats();
  const openBets = bets.filter(b => b.status === "open").sort((a, b) => (a.kickoff || 0) - (b.kickoff || 0));
  const settledAsc = bets.filter(b => b.status === "win" || b.status === "loss")
    .slice().sort((a, b) => String(a.settledAt || a.createdAt || "").localeCompare(String(b.settledAt || b.createdAt || "")));
  const openExposure = openBets.reduce((a, b) => a + (num(b.stake) || 0), 0);
  const modelSettled = bets.filter(b => (b.status === "win" || b.status === "loss") && b.prob !== null && b.prob !== undefined);
  const modelPnl = round2(modelSettled.reduce((a, b) => a + (num(b.pnl) || 0), 0));
  const pct1 = f => (f === null || f === undefined) ? "—" : (f * 100).toFixed(1).replace(".", ",") + " %";
  const pnlFmt = n => `${n > 0 ? "+" : ""}${fmtEUR(n)}`;
  const kpi = (v, l) => `<div class="kpi"><div class="k-val">${v}</div><div class="k-lbl">${l}</div></div>`;

  const groupTable = (title, by, labelFn) => {
    const keys = Object.keys(by);
    if (!keys.length) return "";
    const rows = keys.map(k => {
      const g = by[k];
      return `<tr><td style="font-weight:650">${esc(labelFn(k))}</td><td>${g.n}</td><td>${pct1(g.n ? g.wins / g.n : null)}</td><td class="${g.pnl >= 0 ? "pnl-pos" : "pnl-neg"}">${pnlFmt(round2(g.pnl))}</td></tr>`;
    }).join("");
    return `<div style="font-size:12.5px;color:var(--muted);font-weight:700;margin:12px 0 4px">${esc(title)}</div>
      <div class="table-wrap"><table class="model-table"><thead><tr><th>Catégorie</th><th>Paris</th><th>Réussite</th><th>PnL</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  };

  let calibrationTxt = "";
  if (stats.modelCount > 0 && stats.modelWinrate !== null && stats.avgProb !== null) {
    const gap = stats.modelWinrate - stats.avgProb;
    calibrationTxt = Math.abs(gap) < 0.07
      ? "Le modèle est bien calibré pour l'instant : sa réussite réelle est proche des probabilités annoncées."
      : gap < 0
        ? "Le modèle est surconfiant pour l'instant : il réussit moins souvent que ses probabilités annoncées — prudence sur les gros écarts."
        : "Le modèle est prudent pour l'instant : il réussit plus souvent que ses probabilités annoncées.";
  }

  wrap.innerHTML = `
  <section class="section" id="betsBankrollSection">
    <h3>Bankroll <span class="sub">réglage auto au coup de sifflet final</span></h3>
    <p class="hint">Cliquez sur une cote (ou « + Paris » dans le modèle d'un match) pour enregistrer un pari : il sera réglé automatiquement dès le résultat connu, et la bankroll se met à jour toute seule. Les mises des paris ouverts sont déduites de la bankroll ; supprimer un pari ouvert rembourse sa mise. Vos données restent sur l'appareil (${BETS_URL ? "historique_bets.json dans le dossier de l'app" : "stockage du navigateur"}) — pensez à garder une copie du dossier si vous changez de téléphone.</p>
    <div class="kpi-row">
      ${kpi(fmtEUR(currentBankroll()), "Bankroll")}
      ${kpi(`<span class="${stats.pnl >= 0 ? "pnl-pos" : "pnl-neg"}">${pnlFmt(stats.pnl)}</span>`, "PnL net réglé")}
      ${kpi(pct1(stats.roi), "ROI (sur mises réglées)")}
      ${kpi(fmtEUR(openExposure), `En jeu · ${openBets.length} pari(s) ouvert(s)`)}
    </div>
    ${settledAsc.length ? `<div style="font-size:12px;color:var(--muted2);margin-top:14px">Évolution du PnL cumulé (${settledAsc.length} pari(s) réglé(s))</div>${pnlSparkline(settledAsc)}` : ""}
    <div class="settings-grid">
      <label class="modal-field" style="margin-top:6px">Capital de départ (€)
        <input id="setStartBankroll" class="num-input" type="number" step="1" min="0" inputmode="decimal" value="${betsData.settings.startBankroll}"></label>
      <label class="modal-field" style="margin-top:6px">Mise par défaut (€)
        <input id="setDefaultStake" class="num-input" type="number" step="1" min="1" inputmode="decimal" value="${betsData.settings.defaultStake}"></label>
      <label class="modal-field" style="margin-top:6px">Seuil d'écart min. (%)
        <input id="setMinEdge" class="num-input" type="number" step="1" min="0" max="50" inputmode="decimal" value="${Math.round((betsData.settings.minEdge ?? 0.05) * 100)}"></label>
      <label class="modal-field" style="margin-top:6px">Fraction de Kelly
        <select id="setKellyFrac" class="num-input">
          <option value="0.125" ${String(betsData.settings.kellyFrac ?? 0.125) === "0.125" ? "selected" : ""}>1/8 — très prudent</option>
          <option value="0.25" ${String(betsData.settings.kellyFrac ?? 0.125) === "0.25" ? "selected" : ""}>1/4 — prudent</option>
          <option value="0.5" ${String(betsData.settings.kellyFrac ?? 0.125) === "0.5" ? "selected" : ""}>1/2 — agressif</option>
        </select></label>
      <label class="modal-field" style="margin-top:6px">Modèle de scores (Dixon-Coles §7.3)
        <select id="setDcRho" class="num-input">
          <option value="0" ${Number(betsData.settings.dcRho ?? 0) === 0 ? "selected" : ""}>Poisson pur (défaut)</option>
          <option value="-0.1" ${Number(betsData.settings.dcRho ?? 0) === -0.1 ? "selected" : ""}>Dixon-Coles ρ = −0.10</option>
          <option value="-0.2" ${Number(betsData.settings.dcRho ?? 0) === -0.2 ? "selected" : ""}>Dixon-Coles ρ = −0.20</option>
          <option value="0.1" ${Number(betsData.settings.dcRho ?? 0) === 0.1 ? "selected" : ""}>Dixon-Coles ρ = +0.10</option>
        </select></label>
    </div>
    <p class="hint" style="margin-top:0">Le seuil d'écart pilote le verdict « favorable » et le badge Valeur ; la fraction de Kelly pilote la mise par défaut proposée dans la fenêtre d'enregistrement. Dixon-Coles ajuste les probabilités des petits scores (0-0, 1-0, 0-1, 1-1) : hypothèse à valider par backtesting (§7.4 CdC) — laisser à « Poisson pur » pour ne pas changer le modèle sans mesure. Ajustez selon les diagnostics ci-dessous (pas trop vite : en dessous de ~30 paris modèle réglés, le bruit domine).</p>
    <button class="btn primary" data-save-settings="1">Enregistrer les réglages</button>
  </section>

  <section class="section" id="betsOddsConfigSection">
    <h3>Comparateur de cotes <span class="sub">The Odds API</span></h3>
    <p class="hint">Compare les cotes de Winamax, Unibet, Betclic, PMU et Pinnacle. La clé API est stockée côté serveur uniquement. Si votre clé expire, collez-en une nouvelle ci-dessous.</p>
    <div id="oddsConfigStatus" class="hint"></div>
    <label class="modal-field" style="margin-top:6px">Clé API The Odds API
      <input id="setOddsApiKey" class="num-input" type="password" placeholder="Coller une nouvelle clé…" autocomplete="off"></label>
    <div class="settings-grid" style="grid-template-columns:1fr 1fr">
      <label class="modal-field" style="margin-top:6px">Cache (secondes, minimum 600)
        <input id="setOddsCacheTtl" class="num-input" type="number" step="60" min="600" inputmode="numeric" value="600"></label>
      <label class="modal-field" style="margin-top:6px">Intervalle poll (secondes, minimum 600)
        <input id="setOddsPollInterval" class="num-input" type="number" step="60" min="600" inputmode="numeric" value="600"></label>
    </div>
    <div style="display:flex;gap:8px;margin-top:12px">
      <button class="btn primary" data-save-odds-config="1" style="flex:1">Enregistrer la configuration</button>
      <button class="btn ghost" data-clear-odds-key="1">Supprimer la clé</button>
    </div>
    <p class="hint" style="margin-top:10px">Quota indicatif : <span id="oddsQuotaInfo">—</span></p>
  </section>

  <section class="section" id="betsModelSection">
    <h3>Le modèle a-t-il eu raison ? <span class="sub">fiabilité mesurée sur vos paris réglés</span></h3>
    ${stats.modelCount === 0
      ? `<p class="hint">Aucun pari lié au modèle n'est encore réglé. Enregistrez des paris depuis le verdict ou les cotes d'un match : après le coup de sifflet final, cette section mesurera si les probabilités du modèle étaient justes (calibration), marché par marché et selon l'écart annoncé par rapport à la cote.</p>`
      : `<p class="hint">${esc(calibrationTxt)}</p>
      <div class="kpi-row">
        ${kpi(stats.modelCount, "Paris modèle réglés")}
        ${kpi(pct1(stats.modelWinrate), "Réussite réelle")}
        ${kpi(pct1(stats.avgProb), "Proba modèle moyenne")}
        ${kpi(`<span class="${modelPnl >= 0 ? "pnl-pos" : "pnl-neg"}">${pnlFmt(modelPnl)}</span>`, "PnL des paris modèle")}
      </div>
      ${stats.clvCount
        ? `<p class="hint" style="margin-top:10px"><b>CLV moyen (indicatif) : <span class="${stats.avgClv >= 0 ? "pnl-pos" : "pnl-neg"}">${stats.avgClv >= 0 ? "+" : ""}${stats.avgClv.toFixed(1).replace(".", ",")} %</span></b> sur ${stats.clvCount} pari(s) — ${pct1(stats.pctClvPos)} ont battu la dernière cote relevée avant le coup d'envoi. Référence : même bookmaker (relevés du serveur toutes les 10 min), donc indicatif — pas la clôture « sharp ».</p>`
        : `<p class="hint" style="margin-top:10px">CLV : le serveur relève les cotes toutes les 10 minutes ; la dernière cote avant chaque coup d'envoi sera comparée à la cote prise (indicatif, même bookmaker).</p>`}
      ${stats.duelCount > 0 ? `<div class="kpi-row" style="margin-top:10px">
        <div class="kpi"><div class="k-lbl">Duel Poisson vs Dixon · Brier moyen</div><div class="k-val">P ${stats.brierPoisson.toFixed(3)} / D <span class="${stats.brierDixon <= stats.brierPoisson ? "pnl-pos" : "pnl-neg"}">${stats.brierDixon.toFixed(3)}</span></div></div>
        <div class="kpi"><div class="k-lbl">Paris où le modèle était plus proche</div><div class="k-val">Poisson ${stats.duelPoissonWins} · Dixon ${stats.duelDixonWins}${stats.duelTies ? ` · égalité ${stats.duelTies}` : ""}</div></div>
      </div>
      <p class="hint">Duel de modèles (§10 CdC) sur ${stats.duelCount} pari(s) réglé(s) avec les deux probras enregistrées : score de Brier = (proba − résultat)², plus petit = plus proche de la réalité. Compare les versions pour valider laquelle garder (§7.4 CdC).</p>` : ""}
      ${stats.calCount > 0 ? `<p class="hint" style="margin-top:8px"><b>Calibration (§7.5 CdC)</b> : Brier modèle <b>${stats.brierModel.toFixed(3)}</b>${stats.brierMarket != null ? ` vs marché <b class="${stats.brierModel <= stats.brierMarket ? "pnl-pos" : "pnl-neg"}">${stats.brierMarket.toFixed(3)}</b> ${stats.brierModel <= stats.brierMarket ? "— le modèle bat le marché" : "— le marché bat le modèle"}` : ""} · Log Loss <b>${stats.logLossModel.toFixed(3)}</b> <span class="sub">(sur ${stats.calCount} paris réglés ; Brier plus bas = mieux calibré, le modèle doit faire mieux que le marché)</span></p>` : ""}
      ${stats.ablation && stats.ablation.length ? `<p class="hint" style="margin-top:6px"><b>Ablation (§10.4 CdC)</b> : ${stats.ablation.map(a => {
        const helps = a.sansWins < a.n / 2;
        const verdict = helps ? `<span class="pnl-pos">l'ajustement aide</span>` : a.sansWins > a.n / 2 ? `<span class="pnl-neg">l'ajustement nuit</span>` : `<span class="sub">neutre</span>`;
        return `axe « ${a.key} » : Brier avec ${a.brierFull.toFixed(3)} / sans ${a.brierSans.toFixed(3)} → ${verdict} <span class="sub">(${a.n} paris)</span>`;
      }).join(" · ")}</p>` : ""}
      ${predStats.count > 0 ? `<p class="hint" style="margin-top:6px"><b>Prédictions auto (§13.4 CdC)</b> : ${predStats.count} match(s) consulté(s) et réglé(s) · Brier modèle actif <b>${predStats.brierFull.toFixed(3)}</b> · Poisson ${predStats.brierPoisson.toFixed(3)} / Dixon ${predStats.brierDixon.toFixed(3)} ${predStats.axes.length ? `· ablation : ${predStats.axes.map(a => `« ${a.key} » ${a.brierFull <= a.brierSans ? "aide" : "nuit"} (${a.brierFull.toFixed(3)}/${a.brierSans.toFixed(3)})`).join(" · ")}` : ""} <span class="sub">(toutes les fiches consultées, pas seulement les paris — collection accélérée)</span></p>` : ""}
      ${groupTable("Par probabilité annoncée par le modèle", stats.byProb, k => k)}
      ${groupTable("Par marché", stats.byMarket, marketLabel)}
      ${groupTable("Par écart modèle / cote à la prise du pari", stats.byEdge, k => k)}
      ${groupTable("Par cote prise", stats.byOdds, k => k)}
      ${groupTable("Par ligue", stats.byCompetition, k => k)}
      <div style="margin-top:14px">
        <div style="font-size:12.5px;color:var(--muted);font-weight:700">Où le modèle se trompe (diagnostics automatiques)</div>
        ${modelDiagnostics(bets).map(dg => `<p class="diag-line diag-${dg.level}">${esc(dg.text)}</p>`).join("")}
      </div>`}
  </section>

  ${modelImportSectionHTML()}

  <section class="section" id="backtestSection">
    <h3>Backtest chronologique <span class="sub">validation hors échantillon</span></h3>
    ${backtestHTML(state.backtestReport)}
  </section>

  <section class="section" id="betsOpenSection">
    <h3>Paris en cours <span class="sub">${openBets.length} ouvert(s) · ${fmtEUR(openExposure)} en jeu</span></h3>
    ${openBets.length ? openBets.map(betItemHTML).join("") : `<p class="hint">Aucun pari en cours. Ouvrez un match, cliquez sur une cote (par exemple 2,15) ou sur « + Paris » dans le modèle pour l'enregistrer ici.</p>`}
  </section>

  ${globalDashboardHTML()}

  <details class="section" id="betsHistorySection">
    <summary><b>Historique <span class="sub">${settledAsc.length} pari(s) réglé(s) · ${stats.wins} gagné(s) / ${stats.losses} perdu(s)</span></b>${historyReorderControlsHTML("betsHistorySection", "historique")}</summary>
    <div class="history-section-body">
    <p class="hint">Réorganisez les sections avec les flèches ↑/↓ ; votre ordre est mémorisé sur cet appareil.</p>
    ${storageInfoHTML()}
    ${settledAsc.length ? [...settledAsc].reverse().map(betItemHTML).join("") : `<p class="hint">Aucun pari réglé pour le moment — les résultats apparaîtront ici automatiquement après les matchs.</p>`}
    </div>
  </details>

  ${exportsSectionHTML()}`;
  for (const id of readHistorySectionOrder()) {
    const section = wrap.querySelector(`#${id}`);
    if (section) wrap.appendChild(section);
  }
  const visibleSections = betsSectionIdsForTab(state.bottomTab);
  for (const section of wrap.children) section.hidden = !visibleSections.includes(section.id);
  if (state.dashboardAbsenceEventId) {
    const dashboard = wrap.querySelector("#globalDashboardSection");
    if (dashboard) {
      dashboard.open = state.dashboardAbsenceOpen;
      dashboard.addEventListener("toggle", () => { state.dashboardAbsenceOpen = dashboard.open; });
    }
  }
  if (BETS_URL) loadOddsConfigIntoUI();
}

/* ================= Config The Odds API (clé côté serveur) ================= */
const ODDS_CONFIG_URL = BETS_URL ? "/api/odds-config" : null;
const ODDS_QUOTA_URL = BETS_URL ? "/api/odds-quota" : null;
const STORAGE_URL = BETS_URL ? "/api/storage" : null;
const BACKTEST_URL = BETS_URL ? "/api/backtest" : null;
let backtestReportLoading = false;
let backtestReportQueued = false;

async function loadBacktestReport() {
  if (!BACKTEST_URL || !state.betsDataLoaded) return;
  if (backtestReportLoading) {
    backtestReportQueued = true;
    return;
  }
  backtestReportLoading = true;
  try {
    const r = await fetch(BACKTEST_URL, { cache: "no-store" });
    if (r.ok) {
      const report = await r.json();
      state.backtestReport = report;
      await applyAutomaticEvolution(report);
      if (state.detailData) renderDetail();
      if (!$("#betsView").hidden) renderBetsView();
    }
  } catch (_) {} finally {
    backtestReportLoading = false;
    if (backtestReportQueued) {
      backtestReportQueued = false;
      loadBacktestReport().catch(() => {});
    }
  }
}

function backtestCalibrationHTML(bins) {
  const rows = (bins || []).filter(b => b && b.n).map(b => `<tr><td>${(100 * b.lower).toFixed(0)}–${(100 * b.upper).toFixed(0)} %</td><td>${b.n}</td><td>${(100 * b.meanProbability).toFixed(1)} %</td><td>${(100 * b.observedRate).toFixed(1)} %</td></tr>`).join("");
  return rows ? `<details><summary>Calibration du modèle — 5 tranches</summary><div class="table-wrap"><table class="model-table"><thead><tr><th>Probabilité</th><th>n</th><th>Moyenne prédite</th><th>Résultats observés</th></tr></thead><tbody>${rows}</tbody></table></div></details>` : "";
}

function backtestAblationHTML(ablation) {
  const rows = Object.entries(ablation || {}).filter(([, values]) => values && values.n).map(([config, values]) => {
    const delta = Number(values.deltaBrier);
    const deltaText = Number.isFinite(delta) ? `${delta >= 0 ? "+" : ""}${delta.toFixed(3)}` : "—";
    return `<tr><td>${esc(config)}</td><td>${values.n}</td><td>${values.selected.brier.toFixed(3)}</td><td>${values.config.brier.toFixed(3)}</td><td>${deltaText}</td></tr>`;
  }).join("");
  return rows ? `<details><summary>Ablations hors échantillon</summary><p class="hint">Δ Brier = configuration − sélection ; un positif favorise la sélection.</p><div class="table-wrap"><table class="model-table"><thead><tr><th>Configuration</th><th>n</th><th>Brier sélection</th><th>Brier config.</th><th>Δ Brier</th></tr></thead><tbody>${rows}</tbody></table></div></details>` : "";
}

function backtestCompetitionHTML(groups) {
  const rows = Object.values(groups || {}).filter(group => group && group.count).map(group => {
    const modelN = group.model ? group.model.n : 0;
    const marketN = group.market ? group.market.n : 0;
    const modelBrier = modelN ? group.model.brier.toFixed(3) : "—";
    const marketBrier = marketN ? group.market.brier.toFixed(3) : "—";
    return `<tr><td>${esc(group.name)}</td><td>${group.count}</td><td>${modelN} / ${marketN}</td><td>${modelBrier}</td><td>${marketBrier}</td></tr>`;
  }).join("");
  return rows ? `<details><summary>Test par compétition</summary><div class="table-wrap"><table class="model-table"><thead><tr><th>Compétition</th><th>Matchs</th><th>n modèle / marché</th><th>Brier modèle</th><th>Brier marché</th></tr></thead><tbody>${rows}</tbody></table></div></details>` : "";
}

function backtestBookmakerHTML(groups) {
  const rows = Object.entries(groups || {}).filter(([, group]) => group && group.model && group.model.n).map(([key, group]) => `<tr><td>${esc(key)}</td><td>${group.model.n}</td><td>${group.model.brier.toFixed(3)}</td><td>${group.market.brier.toFixed(3)}</td></tr>`).join("");
  return rows ? `<details><summary>Cotes par bookmaker — test</summary><div class="table-wrap"><table class="model-table"><thead><tr><th>Bookmaker</th><th>n</th><th>Brier modèle</th><th>Brier marché</th></tr></thead><tbody>${rows}</tbody></table></div></details>` : "";
}

function backtestAuditHTML(audit) {
  if (!audit) return "";
  const reasonLabels = {
    kickoff_manquant: "coup d’envoi manquant",
    consultation_manquante: "consultation manquante",
    apres_coup_envoi: "enregistrée après le coup d’envoi",
    entree_invalide: "entrée invalide",
  };
  const details = (audit.details || []).map((item, index) => {
    const entry = item || {};
    const reasons = (Array.isArray(entry.reasons) ? entry.reasons : [entry.reason]).filter(Boolean)
      .map(reason => reasonLabels[reason] || reason).join(", ");
    const label = entry.match || (entry.eventId !== null && entry.eventId !== undefined ? `Match ${entry.eventId}` : `Entrée ${(entry.index ?? index) + 1}`);
    return `<tr><td>${esc(label)}</td><td>${esc(reasons)}</td><td>${esc(entry.kickoff || "—")}</td><td>${esc(entry.consultedAt || "—")}</td></tr>`;
  }).join("");
  const note = `<p class="hint">${audit.valid || 0} valide(s) sur ${audit.total || 0} · ${audit.postKickoff || 0} après le coup d’envoi · ${audit.missingTimestamps || 0} avec horodatage manquant.</p>`;
  const table = details
    ? `<div class="table-wrap"><table class="model-table"><thead><tr><th>Match</th><th>Anomalie</th><th>Coup d’envoi</th><th>Consultation</th></tr></thead><tbody>${details}</tbody></table></div>`
    : `<p class="hint">Aucun enregistrement post-coup d’envoi ou horodatage manquant détecté.</p>`;
  const truncated = audit.detailsTruncated ? `<p class="hint">Seules les 100 premières anomalies sont affichées.</p>` : "";
  return `<details class="prediction-audit"><summary>Audit des prédictions — ${audit.invalid || 0} anomalie(s)</summary>${note}${table}${truncated}</details>`;
}

function backtestAdjustmentsHTML(items) {
  if (!Array.isArray(items) || !items.length) return "";
  const statusLabels = {
    ameliore: "aide",
    non_retenu: "pas de gain confirmé",
    indetermine: "données insuffisantes",
  };
  const deltaText = value => Number.isFinite(value) ? value.toFixed(4) : "—";
  const rows = items.map(item => {
    const status = statusLabels[item.status] || item.status || "—";
    return `<tr><td>${esc(item.label || item.key)}</td><td>${item.matches || 0}</td><td>${deltaText(item.deltaBrier)}</td><td>${deltaText(item.deltaLogLoss)}</td><td>${esc(status)}</td><td>${esc(item.reason || "")}</td></tr>`;
  }).join("");
  return `<details class="backtest-adjustments"><summary>Validation des ajustements</summary><p class="hint">Comparaison appariée sur les matchs du test chronologique : la configuration avec ajustement contre la configuration sans ajustement. Un gain Brier d’au moins ${MIN_DEPLOY_BRIER_IMPROVEMENT.toFixed(2)} et un Log Loss non dégradé sont requis ; ${MIN_DEPLOY_TEST} matchs appariés minimum pour conclure.</p><div class="table-wrap"><table class="model-table"><thead><tr><th>Axe</th><th>Matchs</th><th>Δ Brier</th><th>Δ Log Loss</th><th>Verdict</th><th>Détail</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
}

function backtestReliabilityHTML(items) {
  if (!Array.isArray(items) || !items.length) return "";
  const preferenceLabels = { full: "full", fenetre20: "20 pondéré", egalite: "égalité", indetermine: "données insuffisantes" };
  const metricText = (metrics, accuracy) => metrics && metrics.n && Number.isFinite(metrics.brier) && Number.isFinite(metrics.logLoss)
    ? `${pct(accuracy)} · Brier ${metrics.brier.toFixed(3)} · Log Loss ${metrics.logLoss.toFixed(3)}`
    : "données insuffisantes";
  const calibrationText = bins => {
    const rows = (bins || []).filter(bin => bin && bin.n).map(bin => `${Math.round(bin.lower * 100)}–${Math.round(bin.upper * 100)} % : n=${bin.n} · observé ${pct(bin.observedRate)}`);
    return rows.length ? rows.join("<br>") : "données insuffisantes";
  };
  const rows = items.map(item => {
    const preference = preferenceLabels[item.preferred] || item.preferred || "—";
    const note = item.status === "ok" ? "" : " <span class=\"sub\">(échantillon indicatif)</span>";
    return `<tr><td>${esc(item.label || item.key)}</td><td>${esc(item.matches || 0)}${note}</td><td>${metricText(item.full, item.fullVerdictAccuracy)}</td><td>${metricText(item.fenetre20, item.fenetre20VerdictAccuracy)}</td><td>${esc(preference)}</td><td><details><summary>Calibration</summary><p class="hint"><b>Full :</b><br>${calibrationText(item.fullCalibration)}<br><b>20 pondéré :</b><br>${calibrationText(item.fenetre20Calibration)}</p></details></td></tr>`;
  }).join("");
  return `<details class="model-reliability"><summary>Fiabilité par marché</summary><p class="hint">Sur les matchs appariés du test chronologique. La précision correspond au verdict le plus probable ; Brier et Log Loss sont plus bas quand le modèle est meilleur. Les petits échantillons restent indicatifs.</p><div class="table-wrap"><table class="model-table"><thead><tr><th>Marché</th><th>Matchs</th><th>Full : précision / Brier / Log Loss</th><th>20 pondéré : précision / Brier / Log Loss</th><th>Meilleur score</th><th>Calibration</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
}

function backtestHTML(report) {
  if (!report) return `<p class="hint">${BETS_URL ? "Chargement du backtest chronologique…" : "Le backtest chronologique nécessite le serveur local actif."}</p>`;
  const coverage = report.coverage && Array.isArray(report.coverage.competitions) ? report.coverage.competitions : [];
  const sourceText = c => [
    c.sofaSnapshots ? `Sofa ${c.sofaSnapshots}` : "",
    c.unibetSnapshots ? `Unibet ${c.unibetSnapshots}` : "",
    c.polymarketSnapshots ? `Poly ${c.polymarketSnapshots}` : "",
  ].filter(Boolean).join(" · ") || "—";
  const rows = coverage.filter(c => c.predictions > 0 || c.snapshots > 0).map(c => `<tr><td>${esc(c.name)}</td><td>${c.predictions}</td><td>${c.withOdds}</td><td>${c.withXg}</td><td>${c.withBookmakers || 0}</td><td>${c.withComposition || 0}</td><td>${c.snapshots || 0}</td><td>${esc(sourceText(c))}</td><td>${esc(c.coverageStatus)}</td></tr>`).join("");
  const coverageHtml = rows ? `<details class="backtest-coverage"><summary>Couverture locale par compétition</summary><div class="table-wrap"><table class="model-table"><thead><tr><th>Compétition</th><th>Prédictions</th><th>Avec cotes</th><th>Avec xG</th><th>Avec books</th><th>Compositions</th><th>Relevés</th><th>Sources</th><th>Couverture</th></tr></thead><tbody>${rows}</tbody></table></div></details>` : `<p class="hint">Aucune couverture locale renseignée pour le moment.</p>`;
  const fieldRows = coverage.filter(c => c.predictions > 0 || c.snapshots > 0).map(c => `<tr><td>${esc(c.name)}</td><td>${c.withAbsences || 0}</td><td>${c.with1X2 || 0}</td><td>${c.withBtts || 0}</td><td>${c.withOverUnder || 0}</td><td>${c.exploitable || 0}</td><td>${esc(c.historicalStatus || "à_analyser")}</td><td>${c.lastCollectedAt ? esc(fmtDateTime(c.lastCollectedAt)) : "—"}</td></tr>`).join("");
  const fieldAuditHtml = fieldRows ? `<details class="backtest-field-audit"><summary>Audit des champs et de l’historique</summary><p class="hint">Compteurs locaux : absents, 1X2, BTTS, Over/Under, historique exploitable et dernière collecte. Ils ne valident ni la couverture externe ni les licences.</p><div class="table-wrap"><table class="model-table"><thead><tr><th>Compétition</th><th>Absents</th><th>1X2</th><th>BTTS</th><th>O/U</th><th>Exploitables</th><th>Historique</th><th>Dernière collecte</th></tr></thead><tbody>${fieldRows}</tbody></table></div></details>` : "";
  const modelExportHtml = `<details class="model-ai-export"><summary>Exporter pour analyse externe</summary><p class="hint">Télécharge le rapport JSON et, si utile, les prédictions CSV pour les donner à une IA de ton choix. Aucune donnée n’est envoyée automatiquement.</p><div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn mini primary" href="/api/backtest" download="analyse_modele.json">Rapport JSON pour IA</a><a class="btn mini ghost" href="/api/predictions/export.csv" download="predictions.csv">Prédictions CSV</a></div></details>`;
  const licenceNote = `<p class="hint">Les licences et les droits de redistribution restent à valider manuellement par compétition ; ce rapport ne les valide pas automatiquement.</p>`;
  const auditHtml = backtestAuditHTML(report.predictionAudit);
  const deployment = report.deployment;
  const recommended = deployment && PRED_CONFIGS.includes(deployment.recommendedConfig) ? deployment.recommendedConfig : "full";
  const autoEvolution = betsData.settings.autoEvolution !== false && report.autoEvolution;
  const canChangeModel = !autoEvolution && deployment && recommended !== activeModelConfig();
  const deploymentHtml = deployment ? `<p class="hint"><b>Configuration active :</b> ${esc(activeModelConfig())} · <b>Recommandation :</b> ${esc(modelConfigLabel(recommended))} — ${esc(deployment.reason || "")}</p>${canChangeModel ? `<button class="btn mini primary" data-activate-model="${esc(recommended)}">Activer ${esc(modelConfigLabel(recommended))}</button>` : ""}` : "";
  if (report.status !== "ok") {
    return `<p class="hint">${esc(report.reason || "Données insuffisantes pour un backtest chronologique.")} ${report.validPredictions || 0} prédiction(s) exploitable(s).</p>${deploymentHtml}${auditHtml}${coverageHtml}${fieldAuditHtml}${backtestAdjustmentsHTML(report.adjustmentAnalysis)}${backtestReliabilityHTML(report.marketReliability)}${modelExportHtml}${licenceNote}`;
  }
  const test = report.test;
  const ciText = (values, key) => values && values[key] && values[key][0] !== null
    ? ` · IC95 Brier ${values[key][0].toFixed(3)}–${values[key][1].toFixed(3)}`
    : "";
  const metricText = values => values && values.n
    ? `Brier ${values.brier.toFixed(3)} · Log Loss ${values.logLoss.toFixed(3)} · n=${values.n}${ciText(values, "brierCi95")}`
    : "données insuffisantes";
  return `<p class="hint">Sélection de la configuration sur la période d'apprentissage, puis évaluation sur une période postérieure. Aucun résultat du test n'est utilisé pour choisir le modèle.</p>
    <div class="kpi-row">
      <div class="kpi"><div class="k-lbl">Apprentissage</div><div class="k-val">${report.train.count}</div></div>
      <div class="kpi"><div class="k-lbl">Test chronologique</div><div class="k-val">${test.count}</div></div>
      <div class="kpi"><div class="k-lbl">Configuration choisie</div><div class="k-val">${esc(test.selectedConfig)}</div></div>
    </div>
    <p class="hint"><b>Modèle sur le test :</b> ${metricText(test.model)}<br><b>Marché sur les mêmes issues :</b> ${metricText(test.market)}</p>
    <p class="hint">${esc(report.uncertaintyMethod || "Intervalles approximatifs à 95 %")} ; les petits échantillons restent indicatifs.</p>
    ${deploymentHtml}
    ${auditHtml}
    ${coverageHtml}
    ${fieldAuditHtml}
    ${modelExportHtml}
    ${backtestCalibrationHTML(test.calibration)}
    ${backtestAblationHTML(test.ablation)}
    ${backtestAdjustmentsHTML(report.adjustmentAnalysis)}
    ${backtestReliabilityHTML(report.marketReliability)}
    ${backtestCompetitionHTML(test.byCompetition)}
    ${backtestBookmakerHTML(test.byBookmaker)}
    ${licenceNote}`;
}

async function loadStorageInfo() {
  if (!STORAGE_URL) return;
  try {
    const r = await fetch(STORAGE_URL, { cache: "no-store" });
    if (r.ok) state.storageInfo = await r.json();
  } catch (_) { /* silencieux */ }
}

/* Ligne sobre avant le bouton d'export : taille et nombre d'entrées de chaque
   fichier de données collecté (paris, prédictions auto, relevés de cotes). */
function storageInfoHTML() {
  const s = state.storageInfo;
  if (!s) return "";
  const fmtSize = b => b >= 1048576 ? (b / 1048576).toFixed(1).replace(".", ",") + " Mo" : Math.max(1, Math.round(b / 1024)) + " Ko";
  const parts = [];
  if (s.bets) parts.push(`paris ${s.bets.count} (${fmtSize(s.bets.bytes)})`);
  if (s.predictions) parts.push(`prédictions ${s.predictions.count} matchs (${fmtSize(s.predictions.bytes)})`);
  if (s.snapshots) parts.push(`cotes ${s.snapshots.count} relevés (${fmtSize(s.snapshots.bytes)})`);
  const total = s.totalBytes ?? (s.bets?.bytes || 0) + (s.predictions?.bytes || 0) + (s.snapshots?.bytes || 0);
  const budget = s.budgetBytes || 70 * 1024 * 1024;
  const warning = s.withinBudget === false ? ` <span style="color:var(--amber)">Dépassement du budget serveur ; les paris et prédictions sont conservés.</span>` : "";
  return parts.length ? `<p class="hint" style="margin:2px 0 6px">Fichiers collectés : ${parts.join(" · ")} · Total ${fmtSize(total)} / ${fmtSize(budget)}${warning}</p>` : "";
}

async function loadOddsConfigIntoUI() {
  if (!ODDS_CONFIG_URL) return;
  try {
    const [cfgRes, quotaRes] = await Promise.all([
      fetch(ODDS_CONFIG_URL, { cache: "no-store" }),
      ODDS_QUOTA_URL ? fetch(ODDS_QUOTA_URL, { cache: "no-store" }) : Promise.resolve(null),
    ]);
    if (cfgRes.ok) {
      const cfg = await cfgRes.json();
      const statusEl = $("#oddsConfigStatus");
      if (statusEl) {
        statusEl.innerHTML = cfg.hasKey
          ? `Clé configurée (${esc(cfg.keyPreview)}). Cache ${cfg.cacheTtlSec}s · poll ${cfg.pollIntervalSec}s.`
          : `<span style="color:var(--amber)">Aucune clé configurée — le comparateur multi-books est désactivé.</span>`;
      }
      const ttlInput = $("#setOddsCacheTtl");
      const pollInput = $("#setOddsPollInterval");
      if (ttlInput) ttlInput.value = cfg.cacheTtlSec;
      if (pollInput) pollInput.value = cfg.pollIntervalSec;
    }
    if (quotaRes && quotaRes.ok) {
      const quota = await quotaRes.json();
      const quotaEl = $("#oddsQuotaInfo");
      if (quotaEl) {
        quotaEl.textContent = quota.remaining != null
          ? `${quota.remaining} crédits restants (utilisés : ${quota.used ?? "?"})`
          : (quota.hasKey ? "Quota inconnu — première requête à venir" : "Aucune clé");
      }
    }
  } catch (_) { /* silencieux */ }
}

async function saveOddsConfigFromUI() {
  if (!ODDS_CONFIG_URL) { showToast("Configuration serveur indisponible"); return; }
  const keyInput = $("#setOddsApiKey");
  const ttlInput = $("#setOddsCacheTtl");
  const pollInput = $("#setOddsPollInterval");
  const payload = {};
  if (keyInput && keyInput.value.trim()) payload.apiKey = keyInput.value.trim();
  if (ttlInput && ttlInput.value) payload.cacheTtlSec = parseInt(ttlInput.value, 10);
  if (pollInput && pollInput.value) payload.pollIntervalSec = parseInt(pollInput.value, 10);
  try {
    const r = await fetch(ODDS_CONFIG_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (r.ok) {
      if (keyInput) keyInput.value = "";
      showToast("Configuration Odds API enregistrée");
      loadOddsConfigIntoUI();
    } else {
      const d = await r.json().catch(() => ({}));
      showToast("Erreur : " + (d.error || r.status));
    }
  } catch (_) { showToast("Erreur réseau"); }
}

async function clearOddsApiKey() {
  if (!ODDS_CONFIG_URL) return;
  try {
    const r = await fetch(ODDS_CONFIG_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: "" }),
    });
    if (r.ok) {
      showToast("Clé API supprimée");
      loadOddsConfigIntoUI();
    }
  } catch (_) { showToast("Erreur réseau"); }
}

/* ================= Événements globaux ================= */
async function init() {
  await loadCompetitionsConfig();
  if ("serviceWorker" in navigator && (location.protocol === "http:" || location.protocol === "https:")) {
    /* Enregistrement du SW avec updateViaCache: none + reg.update() forcé à
       chaque chargement : le navigateur re-vérifie sw.js à chaque visite et
       met à jour le cache applicatif, pour toujours servir le code à jour. */
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(reg => {
      reg.update().catch(() => {});
    }).catch(() => {});
  }
  $("#backBtn").addEventListener("click", () => { closeDetail(); renderList(); });
  $("#logoBtn").addEventListener("click", openBetsView);
  $("#betsBtn").addEventListener("click", openBetsView);
  document.querySelectorAll("[data-bb]").forEach(b => b.addEventListener("click", () => goToBottomTab(b.dataset.bb)));
  let deferredInstall = null;
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault();
    deferredInstall = e;
    const b = $("#installBtn");
    if (b) b.hidden = false;
  });
  $("#installBtn").addEventListener("click", async () => {
    if (deferredInstall) {
      deferredInstall.prompt();
      try { await deferredInstall.userChoice; } catch (_) {}
      deferredInstall = null;
      $("#installBtn").hidden = true;
    } else {
      showToast("Menu ⋮ du navigateur → « Installer l'application »");
    }
  });
  $("#backBetsBtn").addEventListener("click", closeBetsView);
  $("#betCancelBtn").addEventListener("click", () => { $("#betModal").hidden = true; });
  $("#betSaveBtn").addEventListener("click", saveRecordedBet);
  document.addEventListener("click", e => {
    const oddsView = e.target.closest("[data-odds-view]");
    if (oddsView) {
      e.preventDefault();
      e.stopPropagation();
      const eventId = Number(oddsView.dataset.oddsEvent);
      state.oddsViewByEvent.set(eventId, oddsView.dataset.oddsView === "open" ? "open" : "current");
      if (state.detailData && state.detailData.ev.id === eventId) replaceOddsBox();
      return;
    }
    const moveHistory = e.target.closest("[data-move-history-section]");
    if (moveHistory) {
      e.preventDefault();
      e.stopPropagation();
      const sectionId = moveHistory.dataset.moveHistorySection;
      moveHistorySection(sectionId, moveHistory.dataset.direction);
      renderBetsView();
      const section = document.querySelector(`#${sectionId}`);
      if (section) section.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    const rec = e.target.closest("[data-record]");
    if (rec) { openRecordModal(rec.dataset); return; }
    const notice = e.target.closest("[data-model-notice-read]");
    if (notice) { markModelNoticeRead(notice.dataset.modelNoticeRead); if (state.detailData) renderDetail(); return; }
    const activate = e.target.closest("[data-activate-model]");
    if (activate) { activateModelConfig(activate.dataset.activateModel).catch(() => {}); return; }
    const del = e.target.closest("[data-del-bet]");
    if (del) { deleteBet(del.dataset.delBet); return; }
    if (e.target.closest("[data-import-predictions]")) { importPredictionsFromUI(); return; }
    if (e.target.closest("[data-save-settings]")) { saveSettingsFromUI(); return; }
    if (e.target.closest("[data-save-odds-config]")) { saveOddsConfigFromUI(); return; }
    if (e.target.closest("[data-clear-odds-key]")) { clearOddsApiKey(); return; }
  });
  $("#refreshBtn").addEventListener("click", async () => {
    $("#refreshBtn").disabled = true;
    try {
      await loadAllFixtures(true);
      setStatus("Données rechargées à " + new Date().toLocaleTimeString("fr-FR"));
    } catch (e) {
      setStatus("Impossible de joindre la source de données (réseau ou limite d'accès). Vérifiez votre connexion puis réessayez.", true);
    } finally { $("#refreshBtn").disabled = false; }
  });
  $("#favToggle").addEventListener("click", e => {
    leaveOverlayViews();
    state.favOnly = !state.favOnly;
    e.currentTarget.setAttribute("aria-pressed", state.favOnly ? "true" : "false");
    renderLeagueChips();
    renderList();
    queueLazyLoads();
  });
  const searchInput = $("#searchInput");
  let deb;
  searchInput.addEventListener("input", () => {
    clearTimeout(deb);
    deb = setTimeout(() => { leaveOverlayViews(); state.search = searchInput.value; renderList(); queueLazyLoads(); }, 160);
  });
  $("#autoRefresh").addEventListener("change", e => { safeLSSet("pf_autorefresh", e.target.checked ? "1" : "0"); });
  const savedAuto = safeLSGet("pf_autorefresh");
  if (savedAuto !== null) $("#autoRefresh").checked = savedAuto === "1";

  /* tic compte à rebours sur les cartes */
  setInterval(() => {
    document.querySelectorAll(".match-card").forEach(card => {
      const id = Number(card.dataset.eventId);
      const ev = state.eventsById.get(id);
      if (!ev || isLive(ev) || isFinished(ev)) return;
      const el = card.querySelector(".card-count");
      if (el) el.textContent = countdown(ev.startTimestamp) || "";
    });
  }, 60000);

  renderDayTabs();
  renderLeagueChips();
  renderList();
  loadBetsData().then(() => settleOpenBets()).then(() => {
    updateBetsBadge(); updateBottomBar(); if (!$("#betsView").hidden) renderBetsView();
  }).catch(() => {}).finally(() => loadBacktestReport().catch(() => {}));
  loadPredictions().then(() => settlePredictions()).then(() => { if (!$("#betsView").hidden) renderBetsView(); }).catch(() => {});
  loadStorageInfo().catch(() => {});
  loadAllFixtures().catch(() => {
    state.fixturesState = "error";
    setStatus("Aucune donnée reçue de la source (SofaScore). Vérifiez votre connexion internet, puis touchez « Actualiser ».", true);
    $("#matchList").innerHTML = `<div class="empty-state"><h3>Connexion à la source impossible</h3><p>L'application récupère matchs, xG et cotes depuis SofaScore en temps réel. Sans connexion (ou si la source bloque temporairement les requêtes), les données ne peuvent pas s'afficher. Réessayez dans un instant.</p></div>`;
  });
}

/* Exposé pour les tests automatisés (Node, sans DOM) */
if (typeof globalThis !== "undefined") {
  globalThis.__PF = { fracToDecimal, parseOdds, poissonModel, poissonPMF, impliedProbs, statsPeriod, fetchJSON, compIdOf, countMissingPlayers, COMPETITIONS, kellyQuarter, currentBankroll, weatherImpact, weatherLabel, modelCandidates, bestCandidate, betOutcome, computeBetStats, modelDiagnostics, loadRefereeCardSplit, isPreMatchEvent, finishedEventsBefore, hasSufficientData, loadCompetitionsConfig, enforceCacheBudget, safeLSSetMirror, safeLSGetMirror, CACHE_MAX_BYTES, MIRROR_MAX_BYTES, ouLinesOf, visibleOuLinesOf, isVisibleOuLine, isRecordableOuMarket, modelOuProbability, ouBetWon, isOuMarket, candToRecord, marketLabel, predictionIssues, predictionProbabilityForIssue, predictionResultForIssue };
}
if (typeof document === "undefined") {
  Object.assign(globalThis.__PF, { state, activeModelConfig, applyAutomaticEvolution, loadBetsData, modelSectionHTML, lambdasFor, modelSettingsForConfig, activeModelFor, backtestReliabilityHTML, oddsSectionHTML, backtestHTML, oddsSnapshotForEvent, compositionSnapshotForEvent, compositionAlertHTML, globalDashboardHTML, dashboardOpportunities, predictionOpportunities, verdictBanner, exportsSectionHTML, modelImportSectionHTML, betsSectionIdsForTab, normalizeHistorySectionOrder, readHistorySectionOrder, saveHistorySectionOrder, moveHistorySection, historyReorderControlsHTML, playerImpactFromEvents, loadPlayerImpact, loadAbsenceImpact, absenceBadgeHTML, absenceDashboardHTML, trainWoyImpact, loadPlayerWoy, prepareAbsenceModel, predictionProbsFor, recordPredictionForEvent, absenceAdjustLambdas, matchCardHTML, openingOddsForEvent, detailSectionsHTML });
}
if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
}
