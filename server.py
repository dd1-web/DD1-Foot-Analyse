#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""DD1 Foot Analyse — serveur local + relais de l'API SofaScore.

Sert les fichiers de l'application et relaie les requêtes /api/* vers
www.sofascore.com CÔTÉ SERVEUR (le téléphone). Pourquoi : l'API bloque
parfois les appels directs du navigateur (défi anti-robot 403) ; en
passant par ce relais local, les requêtes partent avec un profil d'accès
qui aboutit, et le navigateur ne parle qu'à 127.0.0.1.

Lancement : python3 server.py   (port 8080, comme http.server)
"""
import backtest
import calendar
import csv
import gzip
import io
import json
import math
import os
import re
import shutil
import sys
import threading
import time
import unicodedata
import urllib.request
import urllib.error
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse, parse_qs
try:
    from zoneinfo import ZoneInfo
except Exception:  # pragma: no cover
    ZoneInfo = None
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

HOST = "127.0.0.1"
PORT = int(os.environ.get("PORT", "8080"))
UPSTREAM = "https://www.sofascore.com"

# --- Dossier de données persistant (HORS du dossier de l'app) ----------------
# Les données utilisateur (paris, prédictions, clé API, relevés de cotes) vivent
# ici pour survivre aux mises à jour/réinstallations de l'app : install.sh ne
# touche pas ce dossier. Les paris ne sont supprimés que sur action explicite
# de l'utilisateur. Surchargeable via la variable d'environnement DD1_DATA_DIR.
APP_DIR = Path(__file__).resolve().parent
COMPETITIONS_FILE = APP_DIR / "competitions.json"


def load_competitions_config():
    try:
        data = json.loads(COMPETITIONS_FILE.read_text(encoding="utf-8"))
        if not isinstance(data, list):
            return None
        clean = []
        for competition in data:
            if not isinstance(competition, dict) or not competition.get("name"):
                continue
            try:
                tid = int(competition["tid"])
            except (KeyError, TypeError, ValueError):
                continue
            clean.append({**competition, "tid": tid})
        return clean
    except Exception:
        return None


COMPETITIONS_CONFIG = load_competitions_config()
DATA_DIR = Path(os.environ.get("DD1_DATA_DIR") or (Path.home() / ".dd1-data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)

_DATA_FILES = ["historique_bets.json", "predictions.json", "odds_snapshots.jsonl",
               "odds_api_config.json", "odds_api_cache.json", "bets.json"]

def _migrate_data_files():
    """Copie les fichiers de données présents dans le dossier de l'app mais
    absents du dossier de données (migration depuis une installation ancienne).
    Ne jamais écraser un fichier existant du dossier de données."""
    for name in _DATA_FILES:
        src, dst = APP_DIR / name, DATA_DIR / name
        if src.exists() and not dst.exists():
            try:
                dst.write_bytes(src.read_bytes())
            except Exception:
                pass

_migrate_data_files()

BETS_FILE = DATA_DIR / "historique_bets.json"
PREDICTIONS_FILE = DATA_DIR / "predictions.json"  # prédictions auto par fiche consultée (§13.4, §16 CdC)
LEGACY_BETS_FILE = DATA_DIR / "bets.json"  # ancien nom, migré au démarrage
BETS_DEFAULT = {"settings": {"startBankroll": 1000, "defaultStake": 20, "minEdge": 0.05, "kellyFrac": 0.125, "activeModelConfig": "full", "autoEvolution": True, "modelEvolution": [], "activeModelValidation": None}, "bets": []}

# --- Relevés de cotes (backend) : la dernière cote avant le coup d'envoi sert
# de référence pour le CLV (indicatif, même bookmaker) et les alertes de chute.
SNAPSHOT_FILE = DATA_DIR / "odds_snapshots.jsonl"
SNAPSHOT_MAX_BYTES = 40 * 1024 * 1024
DATA_BUDGET_BYTES = int(os.environ.get("DD1_DATA_BUDGET_BYTES", 70 * 1024 * 1024))
PREDICTIONS_IMPORT_MAX_BYTES = int(os.environ.get("DD1_IMPORT_MAX_BYTES", 200 * 1024 * 1024))
PREDICTIONS_LOCK = threading.Lock()
LEAGUE_IDS = ([int(c["tid"]) for c in COMPETITIONS_CONFIG if c.get("enabled", True)]
              if COMPETITIONS_CONFIG is not None else [17, 8, 35, 23, 34, 37, 18, 238, 52, 7, 679, 17015])
POLL_INTERVAL = 600          # toutes les 10 minutes (réduit de 5 min — lessen SofaScore calls, anti-403)
POLL_HORIZON = 48 * 3600     # matchs dans les prochaines 48 h
SNAP_LOCK = threading.Lock()
LAST_ODDS = {}               # eventId -> dernier relevé combiné {"s": sofa, "u": unibet}
UPSTREAM_BACKOFF_BASE = POLL_INTERVAL
UPSTREAM_BACKOFF_MAX = 60 * 60
_UPSTREAM_BACKOFF = {}
_UPSTREAM_BACKOFF_LOCK = threading.Lock()


class UpstreamBackoffError(RuntimeError):
    pass


def _upstream_key(target):
    return urlparse(target).netloc or target


def _check_upstream_backoff(target):
    key = _upstream_key(target)
    with _UPSTREAM_BACKOFF_LOCK:
        until = _UPSTREAM_BACKOFF.get(key, (0, 0))[0]
    if until > time.time():
        raise UpstreamBackoffError(f"upstream backoff active for {key}")
    return key


def _set_upstream_backoff(key):
    with _UPSTREAM_BACKOFF_LOCK:
        _, count = _UPSTREAM_BACKOFF.get(key, (0, 0))
        delay = min(UPSTREAM_BACKOFF_BASE * (2 ** min(count, 6)), UPSTREAM_BACKOFF_MAX)
        _UPSTREAM_BACKOFF[key] = (time.time() + delay, count + 1)


def _clear_upstream_backoff(key):
    with _UPSTREAM_BACKOFF_LOCK:
        _UPSTREAM_BACKOFF.pop(key, None)


def _refresh_seconds(value):
    try:
        return max(POLL_INTERVAL, int(value or POLL_INTERVAL))
    except (TypeError, ValueError):
        return POLL_INTERVAL


# =============================================================================
# The Odds API — multi-books FR + Pinnacle (clé côté serveur uniquement)
# =============================================================================
ODDS_CFG_FILE = DATA_DIR / "odds_api_config.json"
ODDS_CACHE_FILE = DATA_DIR / "odds_api_cache.json"
ODDS_API_BASE = "https://api.the-odds-api.com/v4"

# SofaScore unique-tournament id -> The Odds API sport key
SOFA_TO_ODDS_SPORT = {
    17: "soccer_epl",                      # Premier League
    8: "soccer_spain_la_liga",             # LaLiga
    35: "soccer_germany_bundesliga",       # Bundesliga
    23: "soccer_italy_serie_a",            # Serie A
    34: "soccer_france_ligue_one",         # Ligue 1
    37: "soccer_netherlands_eredivisie",   # Eredivisie
    238: "soccer_portugal_primeira_liga",  # Liga Portugal
    18: "soccer_efl_champ",                # Championship
    52: "soccer_turkey_super_league",      # Süper Lig
    7: "soccer_uefa_champs_league",        # Ligue des Champions
    679: "soccer_uefa_europa_league",      # Ligue Europa
    17015: "soccer_uefa_europa_conference_league",  # Ligue Conférence
}

BOOK_LABELS = {
    "winamax_fr": "Winamax",
    "unibet_fr": "Unibet",
    "betclic_fr": "Betclic",
    "pmu_fr": "PMU",
    "pinnacle": "Pinnacle",
}

_odds_cfg = None
_odds_mem_cache = {}  # sport_key -> {ts, data, remaining}
_odds_quota = {"remaining": None, "used": None, "last": None}

def load_odds_cfg():
    global _odds_cfg
    if _odds_cfg is not None:
        return _odds_cfg
    try:
        _odds_cfg = json.loads(ODDS_CFG_FILE.read_text(encoding="utf-8"))
    except Exception:
        _odds_cfg = {}
    return _odds_cfg

def _odds_fetch(url):
    """GET The Odds API with gzip; update quota headers."""
    key = _check_upstream_backoff(url)
    req = urllib.request.Request(url, headers={
        "User-Agent": "DD1FootAnalyse/1.0 (local; personal paper trading)",
        "Accept": "application/json",
        "Accept-Encoding": "gzip",
    })
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read()
            encoding = (resp.headers.get("Content-Encoding") or "").lower()
            if encoding == "gzip":
                raw = gzip.decompress(raw)
            remaining = resp.headers.get("x-requests-remaining")
            used = resp.headers.get("x-requests-used")
            last = resp.headers.get("x-requests-last")
            if remaining is not None:
                try:
                    _odds_quota["remaining"] = int(remaining)
                    _odds_quota["used"] = int(used) if used else None
                    _odds_quota["last"] = int(last) if last else None
                except ValueError:
                    pass
            _clear_upstream_backoff(key)
            return json.loads(raw.decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code in (401, 403, 429):
            _set_upstream_backoff(key)
        raise

def fetch_odds_for_sport(sport_key, force=False):
    """Fetch + cache odds for one sport. Costs ~2 credits (h2h+totals) per call.

    Stratégie anti-quota :
    - TTL mémoire par défaut 600s (10 min)
    - Fallback cache disque jusqu'à 6× TTL en cas d'erreur réseau/API
    - Ne jamais appeler l'API si une donnée en cache existe, même ancienne
    """
    cfg = load_odds_cfg()
    key = cfg.get("apiKey") or ""
    if not key:
        return None
    ttl = _refresh_seconds(cfg.get("cacheTtlSec"))
    now = time.time()
    cached = _odds_mem_cache.get(sport_key)
    if not force and cached and now - cached["ts"] < ttl:
        return cached["data"]
    books = ",".join(cfg.get("bookmakers") or ["winamax_fr", "unibet_fr", "betclic_fr", "pmu_fr", "pinnacle"])
    markets = cfg.get("markets") or "h2h,totals"
    url = (
        f"{ODDS_API_BASE}/sports/{sport_key}/odds"
        f"?apiKey={key}&regions=eu&markets={markets}"
        f"&oddsFormat=decimal&bookmakers={books}"
    )
    try:
        data = _odds_fetch(url)
        if not isinstance(data, list):
            return None
        _odds_mem_cache[sport_key] = {"ts": now, "data": data}
        # persist light cache
        try:
            disk = {}
            if ODDS_CACHE_FILE.exists():
                disk = json.loads(ODDS_CACHE_FILE.read_text(encoding="utf-8"))
            disk[sport_key] = {"ts": int(now), "data": data}
            ODDS_CACHE_FILE.write_text(json.dumps(disk), encoding="utf-8")
        except Exception:
            pass
        return data
    except Exception as e:
        sys.stderr.write(f"[odds-api] {sport_key}: {e}\n")
        if cached:
            sys.stderr.write(f"[odds-api] {sport_key}: utilisation cache mémoire (âge {int(now - cached['ts'])}s)\n")
            return cached["data"]
        # try disk — accepte des données jusqu'à 6× TTL pour préserver le quota
        try:
            disk = json.loads(ODDS_CACHE_FILE.read_text(encoding="utf-8"))
            entry = disk.get(sport_key)
            if entry and now - entry.get("ts", 0) < ttl * 6:
                sys.stderr.write(f"[odds-api] {sport_key}: utilisation cache disque (âge {int(now - entry.get('ts', 0))}s)\n")
                return entry.get("data")
        except Exception:
            pass
        return None

def norm_name(s):
    if not s:
        return ""
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]", "", s.lower())

def match_odds_event(home, away, commence_iso, events_list):
    """Match SofaScore team names to Odds API event.

    Utilise une normalisation par tokens (norm_team_tokens) et un score de
    similarité basé sur l'intersection de tokens pour éviter les faux
    positifs avec des noms d'équipes Similar (ex. 'United' vs 'City').
    """
    if not events_list:
        return None
    home_tokens = set(norm_team_tokens(home))
    away_tokens = set(norm_team_tokens(away))
    if not home_tokens or not away_tokens:
        return None

    def token_score(a_tokens, b_tokens):
        if not a_tokens or not b_tokens:
            return 0.0
        intersection = len(a_tokens & b_tokens)
        union = len(a_tokens | b_tokens)
        return intersection / union if union else 0.0

    best, best_score = None, 0.0
    for ev in events_list:
        eh_tokens = set(norm_team_tokens(ev.get("home_team", "")))
        ea_tokens = set(norm_team_tokens(ev.get("away_team", "")))
        # score direct (home↔home, away↔away)
        direct = (token_score(home_tokens, eh_tokens) + token_score(away_tokens, ea_tokens)) / 2
        # score inversé (home↔away, away↔home)
        swapped = (token_score(home_tokens, ea_tokens) + token_score(away_tokens, eh_tokens)) / 2
        score = max(direct, swapped)
        if score > best_score:
            best_score = score
            best = dict(ev)
            if swapped > direct:
                best["_swapped"] = True
    # seuil : similarité moyenne ≥ 0.6 sur les deux équipes
    if best_score >= 0.6:
        return best
    return None

def parse_bookmakers(ev):
    """Normalize bookmakers list into {book_key: {home,draw,away, over, under, line}}."""
    out = {}
    if not ev:
        return out
    swapped = ev.get("_swapped")
    home_name = ev.get("home_team")
    away_name = ev.get("away_team")
    for bm in ev.get("bookmakers") or []:
        key = bm.get("key")
        entry = {"title": bm.get("title") or BOOK_LABELS.get(key, key), "home": None, "draw": None, "away": None,
                 "over": None, "under": None, "line": None, "updated": bm.get("last_update")}
        for mkt in bm.get("markets") or []:
            if mkt.get("key") == "h2h":
                for o in mkt.get("outcomes") or []:
                    name, price = o.get("name"), o.get("price")
                    if name == "Draw":
                        entry["draw"] = price
                    elif name == home_name:
                        entry["home" if not swapped else "away"] = price
                    elif name == away_name:
                        entry["away" if not swapped else "home"] = price
            elif mkt.get("key") == "totals":
                for o in mkt.get("outcomes") or []:
                    if o.get("name") == "Over":
                        entry["over"] = o.get("price")
                        entry["line"] = o.get("point")
                    elif o.get("name") == "Under":
                        entry["under"] = o.get("price")
                        if entry["line"] is None:
                            entry["line"] = o.get("point")
        out[key] = entry
    return out

def best_odds_from_books(books):
    """Highest decimal on each side among FR books (exclude pinnacle for 'best book to bet')."""
    fr_keys = ["winamax_fr", "unibet_fr", "betclic_fr", "pmu_fr"]
    best = {"home": None, "draw": None, "away": None, "over": None, "under": None,
            "homeBook": None, "drawBook": None, "awayBook": None, "overBook": None, "underBook": None}
    for k in fr_keys:
        b = books.get(k)
        if not b:
            continue
        for side in ("home", "draw", "away", "over", "under"):
            v = b.get(side)
            if v and (best[side] is None or v > best[side]):
                best[side] = v
                best[side + "Book"] = BOOK_LABELS.get(k, k)
    return best

def build_odds_payload(home, away, commence_iso, sport_key):
    events = fetch_odds_for_sport(sport_key) if sport_key else None
    matched = match_odds_event(home, away, commence_iso, events) if events else None
    books = parse_bookmakers(matched) if matched else {}
    best = best_odds_from_books(books)
    pin = books.get("pinnacle") or {}
    return {
        "matched": bool(matched),
        "sport_key": sport_key,
        "event_id": matched.get("id") if matched else None,
        "commence": matched.get("commence_time") if matched else None,
        "books": books,
        "best": best,
        "pinnacle": pin,
        "quota": dict(_odds_quota),
        "source": "The Odds API",
        "observed_at": datetime.now(timezone.utc).isoformat(),
    }


# Deuxième bookmaker relevé : Unibet via l'API publique Kambi (sans clé).
# NB : c'est Unibet Belgique (ubbe) — le code .fr n'est pas public ; même plateforme/gamme.
KAMBI_BASE = "https://eu.offering-api.kambicdn.com/offering/v2018/ubbe"
KAMBI_PATHS = {
    17: "football/england/premier_league",
    8: "football/spain/la_liga",
    35: "football/germany/bundesliga",
    23: "football/italy/serie_a",
    34: "football/france/ligue_1",
    37: "football/netherlands/eredivisie",
    18: "football/england/the_championship",
    238: "football/portugal/primeira_liga",
    52: "football/turkey/super_lig",
    7: "football/champions_league",
    679: "football/europa_league",
    17015: "football/conference_league",
}
if COMPETITIONS_CONFIG:
    SOFA_TO_ODDS_SPORT = {int(c["tid"]): c["oddsSport"] for c in COMPETITIONS_CONFIG if c.get("oddsSport")}
    KAMBI_PATHS = {int(c["tid"]): c["kambiPath"] for c in COMPETITIONS_CONFIG if c.get("kambiPath")}
_KAMBI_CACHE = {}            # chemin -> (ts, liste parsée)
_POLY_CACHE = {}             # (date_min, date_max) -> (ts, événements bulk Gamma)

# Profils d'accès essayés dans l'ordre jusqu'à une réponse 200
USER_AGENTS = [
    "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    "Mozilla/5.0 (Linux; Android 14; Mobile)",
    "curl/8.10.1",
]


def fetch_upstream(path):
    """GET https://www.sofascore.com<path> (voir _fetch_url)."""
    return _fetch_url(UPSTREAM + path)


def _fetch_url(target, referer=None):
    """GET <target> en essayant les profils d'accès.
    Retourne (status, content_type, body). Lève la dernière erreur réseau si tout échoue."""
    key = _check_upstream_backoff(target)
    last_error = None
    blocked = False
    for ua in USER_AGENTS:
        headers = {
            "User-Agent": ua,
            "Accept": "application/json, image/*, */*",
            "Accept-Language": "fr-FR,fr;q=0.9",
            "Accept-Encoding": "gzip",
        }
        if referer:
            headers["Referer"] = referer
        req = urllib.request.Request(target, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                body = resp.read()
                if (resp.headers.get("Content-Encoding") or "").lower() == "gzip":
                    body = gzip.decompress(body)
                _clear_upstream_backoff(key)
                return resp.status, resp.headers.get("Content-Type", "application/json"), body
        except urllib.error.HTTPError as e:
            last_error = e
            if e.code in (401, 403, 429):
                blocked = True
                continue  # défi ou limite : profil suivant
            try:
                body = e.read()
                if (e.headers.get("Content-Encoding") or "").lower() == "gzip":
                    body = gzip.decompress(body)
            except Exception:
                body = b""
            return e.code, "application/json", body or b'{"error":"upstream"}'
        except Exception as e:
            last_error = e
            continue
    if blocked:
        _set_upstream_backoff(key)
        raise UpstreamBackoffError(f"upstream blocked for {key}") from last_error
    raise last_error or RuntimeError("upstream inaccessible")


def frac_to_decimal(s):
    """'7/5' -> 2.4 ; '2.40' -> 2.4 ; 'EVS' -> 2.0 ; sinon None."""
    if s is None:
        return None
    txt = str(s).strip().upper()
    if txt in ("EVS", "EV"):
        return 2.0
    if "/" in txt:
        try:
            a, b = txt.split("/", 1)
            return 1 + float(a) / float(b)
        except Exception:
            return None
    try:
        v = float(txt)
        return v if v > 0 else None
    except Exception:
        return None


def parse_odds_snapshot(data):
    """Extrait des marchés utiles un dict {home,draw,away,over,under,bttsYes,bttsNo} décimales."""
    out = {}
    for m in (data or {}).get("markets") or []:
        if m.get("marketPeriod") != "Full-time":
            continue
        grp = m.get("marketGroup")
        for c in m.get("choices") or []:
            v = frac_to_decimal(c.get("fractionalValue"))
            if v is None:
                continue
            name = c.get("name")
            if grp == "1X2":
                if name == "1":
                    out["home"] = round(v, 3)
                elif name == "X":
                    out["draw"] = round(v, 3)
                elif name == "2":
                    out["away"] = round(v, 3)
            elif grp == "Both teams to score":
                if name == "Yes":
                    out["bttsYes"] = round(v, 3)
                elif name == "No":
                    out["bttsNo"] = round(v, 3)
            elif grp == "Match goals" and str(m.get("choiceGroup")) == "2.5":
                if name == "Over":
                    out["over"] = round(v, 3)
                elif name == "Under":
                    out["under"] = round(v, 3)
    return out


def norm_team_tokens(s):
    """Normalisation d'équipes pour le matching (même esprit qu'App-Betting)."""
    s = unicodedata.normalize("NFKD", (s or "").encode("ascii", "ignore").decode())
    s = s.lower().replace("&", " and ")
    s = re.sub(r"\b(fc|afc|cf|sc|fk|sk|cd|ud|sv|ifk|bsc)\b", " ", s)
    return re.sub(r"[^a-z0-9 ]", " ", s).split()


def parse_kambi_list(data):
    """listView Kambi -> [{start16, home, away, odds:{home,draw,away}}] (1X2 décimales)."""
    parsed = []
    for item in (data or {}).get("events") or []:
        evk = item.get("event") or {}
        odds = {}
        for bo in item.get("betOffers") or []:
            if (bo.get("betOfferType") or {}).get("englishName") != "Match":
                continue
            if (bo.get("criterion") or {}).get("occurrenceType") != "GOALS":
                continue
            for o in bo.get("outcomes") or []:
                sel = {"OT_ONE": "home", "OT_CROSS": "draw", "OT_TWO": "away"}.get(o.get("type"))
                if sel and o.get("odds"):
                    odds[sel] = round(o["odds"] / 1000.0, 3)
            if odds:
                break
        if odds:
            parsed.append({
                "start": (evk.get("start") or "")[:16],
                "home": evk.get("homeName", ""),
                "away": evk.get("awayName", ""),
                "odds": odds,
            })
    return parsed


def fetch_kambi_for_league(tid):
    """Cotes Unibet (Kambi) d'une compétition, cache mémoire 10 min."""
    path = KAMBI_PATHS.get(tid)
    if not path:
        return []
    now = time.time()
    if path in _KAMBI_CACHE and now - _KAMBI_CACHE[path][0] < POLL_INTERVAL:
        return _KAMBI_CACHE[path][1]
    url = f"{KAMBI_BASE}/listView/{path}.json?lang=fr_BE&market=BE&channel_id=1"
    _, _, body = _fetch_url(url, referer="https://www.unibet.be/")
    parsed = parse_kambi_list(json.loads(body))
    _KAMBI_CACHE[path] = (now, parsed)
    return parsed


def match_kambi_unibet(home_name, away_name, start16, klist):
    """Retrouve les cotes Unibet du match : même minute de coup d'envoi (UTC)
    + premier mot des équipes concordant (ordre libre). Retourne {} si rien."""
    sh = (norm_team_tokens(home_name) or [""])[0]
    sa = (norm_team_tokens(away_name) or [""])[0]
    for k in klist:
        if k["start"] != start16:
            continue
        kh = (norm_team_tokens(k["home"]) or [""])[0]
        ka = (norm_team_tokens(k["away"]) or [""])[0]
        if kh == sh and ka == sa:
            return dict(k["odds"])
        if kh == sa and ka == sh:
            return {"home": k["odds"].get("away"), "draw": k["odds"].get("draw"), "away": k["odds"].get("home")}
    return {}


def fetch_polymarket_bulk(start_d, end_d):
    """Événements soccer Polymarket (sans clé) sur la fenêtre, paginé, cache 10 min."""
    key = (start_d, end_d)
    now = time.time()
    if key in _POLY_CACHE and now - _POLY_CACHE[key][0] < POLL_INTERVAL and _POLY_CACHE[key][1]:
        return _POLY_CACHE[key][1]
    bulk = []
    for offset in (0, 100, 200, 300, 400):
        url = ("https://gamma-api.polymarket.com/events?active=true&closed=false&tag_slug=soccer"
               f"&end_date_min={start_d}T00:00:00Z&end_date_max={end_d}T23:59:59Z"
               f"&limit=100&offset={offset}&order=volume&ascending=false")
        _, _, body = _fetch_url(url)
        page = json.loads(body)
        if not isinstance(page, list) or not page:
            break
        bulk.extend(page)
        if len(page) < 100:
            break
    if bulk:
        _POLY_CACHE[key] = (now, bulk)
    return bulk


def match_polymarket(home_name, away_name, kick_ts, bulk):
    """Probabilités Polymarket du match principal (1/N/2 normalisées) ou {}.
    Matching strict repris d'App-Betting : les 2 équipes dans le titre, même date,
    pas les sous-marchés (mi-temps, corners...)."""
    home_core = " ".join(norm_team_tokens(home_name))
    away_core = " ".join(norm_team_tokens(away_name))
    if not home_core or not away_core:
        return {}
    kick_d = time.strftime("%Y-%m-%d", time.gmtime(kick_ts))
    sub_words = {"halftime", "exact", "corners", "first", "result", "total", "more", "half", "score", "card", "cards"}
    for cand in bulk or []:
        title_norm = " ".join(norm_team_tokens(cand.get("title", "")))
        if home_core not in title_norm or away_core not in title_norm:
            continue
        if sub_words & set(title_norm.split()):
            continue
        if (cand.get("endDate") or "")[:10] != kick_d:
            continue
        probs = {}
        for mk in cand.get("markets") or []:
            try:
                prices = mk.get("outcomePrices") or []
                if isinstance(prices, str):
                    prices = json.loads(prices)
                p = float(prices[0]) if prices else 0
            except Exception:
                continue
            if p <= 0.01:
                continue
            g = " ".join(norm_team_tokens(mk.get("groupItemTitle", "")))
            if "draw" in g:
                probs["draw"] = p
            elif home_core in g:
                probs["home"] = p
            elif away_core in g:
                probs["away"] = p
        if len(probs) >= 2:
            total = sum(probs.values())
            return {k: round(v / total, 4) for k, v in probs.items() if v > 0}
    return {}


def read_snapshots():
    rows = []
    try:
        with open(SNAPSHOT_FILE, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    rows.append(json.loads(line))
                except Exception:
                    continue
    except Exception:
        pass
    return rows


def prune_snapshots(rows):
    """Limite l'historique dérivé à 45 jours et 40 Mo, sans toucher aux paris."""
    cutoff = time.time() - 45 * 86400
    kept = sorted((r for r in rows if (r.get("ts") or 0) >= cutoff), key=lambda r: r.get("ts") or 0)
    encoded = [json.dumps(r, ensure_ascii=False) + "\n" for r in kept]
    total = sum(len(line.encode("utf-8")) for line in encoded)
    removed_for_size = 0
    while encoded and total > SNAPSHOT_MAX_BYTES:
        total -= len(encoded.pop(0).encode("utf-8"))
        removed_for_size += 1
    kept = kept[removed_for_size:]
    if len(kept) != len(rows):
        try:
            tmp = SNAPSHOT_FILE.with_suffix(".jsonl.tmp")
            with open(tmp, "w", encoding="utf-8") as f:
                f.writelines(encoded)
            os.replace(tmp, SNAPSHOT_FILE)
        except Exception as e:
            sys.stderr.write(f"[snap] nettoyage impossible: {e}\n")
    return kept


def poll_once(season_cache):
    """Un passage : pour les matchs des 48 prochaines heures, relève les cotes
    (flux principal + Unibet/Kambi) qui ont changé depuis le dernier relevé."""
    now = time.time()
    targets = []  # (eventId, kickoff_ts, ligue, domicile, extérieur)
    for tid in LEAGUE_IDS:
        try:
            sid = season_cache.get(tid)
            if not sid:
                _, _, body = fetch_upstream(f"/api/v1/unique-tournament/{tid}/seasons")
                seasons = (json.loads(body) or {}).get("seasons") or []
                if not seasons:
                    continue
                sid = seasons[0]["id"]
                season_cache[tid] = sid
            _, _, body = fetch_upstream(f"/api/v1/unique-tournament/{tid}/season/{sid}/events/next/0")
            for ev in (json.loads(body) or {}).get("events") or []:
                ts = ev.get("startTimestamp") or 0
                if now - 7200 <= ts <= now + POLL_HORIZON and ev.get("id") is not None:
                    targets.append((ev["id"], ts, tid,
                                    (ev.get("homeTeam") or {}).get("name", ""),
                                    (ev.get("awayTeam") or {}).get("name", "")))
        except Exception as e:
            sys.stderr.write(f"[snap] ligue {tid}: {e}\n")
    # Unibet (Kambi) par ligue concernée, une seule requête par compétition et par passage
    kambi_by_league = {}
    for tid in {t[2] for t in targets}:
        try:
            kambi_by_league[tid] = fetch_kambi_for_league(tid)
        except Exception as e:
            sys.stderr.write(f"[snap] kambi ligue {tid}: {e}\n")
            kambi_by_league[tid] = []
    poly_bulk = []
    if targets:
        try:
            dates = [time.strftime("%Y-%m-%d", time.gmtime(t[1])) for t in targets]
            poly_bulk = fetch_polymarket_bulk(min(dates), max(dates))
        except Exception as e:
            sys.stderr.write(f"[snap] polymarket bulk: {e}\n")
    seen = set()
    for eid, kick, tid, home_name, away_name in targets:
        if eid in seen:
            continue
        seen.add(eid)
        try:
            _, _, body = fetch_upstream(f"/api/v1/event/{eid}/odds/1/all")
            odds = parse_odds_snapshot(json.loads(body))
            if not odds:
                continue
            start16 = time.strftime("%Y-%m-%dT%H:%M", time.gmtime(kick))
            unibet = match_kambi_unibet(home_name, away_name, start16, kambi_by_league.get(tid) or [])
            poly = match_polymarket(home_name, away_name, kick, poly_bulk) if poly_bulk else {}
            combined = {"s": odds, "u": unibet, "p": poly}
            with SNAP_LOCK:
                if LAST_ODDS.get(eid) == combined:
                    continue
                row = {
                    "ts": int(now), "eventId": eid, "kickoff": kick, "competitionId": tid,
                    "retrievedAt": datetime.now(timezone.utc).isoformat(), "eventTime": kick,
                    "metricVersion": "sofa-odds-1", "source": "SofaScore", "odds": odds,
                }
                if unibet:
                    row["unibet"] = unibet
                if poly:
                    row["poly"] = poly
                with open(SNAPSHOT_FILE, "a", encoding="utf-8") as f:
                    f.write(json.dumps(row) + "\n")
                LAST_ODDS[eid] = combined
        except Exception as e:
            sys.stderr.write(f"[snap] match {eid}: {e}\n")
    prune_snapshots(read_snapshots())


def snapshot_loop():
    season_cache = {}
    while True:
        try:
            poll_once(season_cache)
        except Exception as e:
            sys.stderr.write(f"[snap] passage en échec: {e}\n")
        time.sleep(POLL_INTERVAL)


def _paris_dt(dt):
    if ZoneInfo is not None:
        try:
            return dt.astimezone(ZoneInfo("Europe/Paris"))
        except Exception:
            pass
    # Repli sans tzdata (cas Termux) : CET/CEST selon la règle européenne
    # (UTC+2 du dernier dimanche de mars 01:00 UTC au dernier dimanche d'octobre 01:00 UTC)
    def last_sunday(year, month):
        d = datetime(year, month, calendar.monthrange(year, month)[1], tzinfo=timezone.utc)
        return d - timedelta(days=(d.weekday() + 1) % 7) + timedelta(hours=1)

    start = last_sunday(dt.year, 3)
    end = last_sunday(dt.year, 10)
    return dt + timedelta(hours=2 if start <= dt < end else 1)


def _ts_to_paris(ts):
    try:
        return _paris_dt(datetime.fromtimestamp(int(ts), tz=timezone.utc)).strftime("%Y-%m-%d %H:%M")
    except Exception:
        return ""


def _iso_to_paris(s):
    try:
        dt = datetime.fromisoformat((s or "").replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return _paris_dt(dt).strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return s or ""


def _fr(x, dec=2):
    if x is None:
        return ""
    try:
        return f"{float(x):.{dec}f}".replace(".", ",")
    except Exception:
        return ""


def _json_cell(value):
    if value is None:
        return ""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _active_model_config(record):
    config = record.get("modelConfig")
    if isinstance(config, dict):
        return config.get("activeConfig") or record.get("modelActive") or ""
    return config or record.get("modelActive") or ""


BETS_CSV_COLUMNS = [
    "date_heure_pari", "date_match", "heure_match", "ligue", "domicile", "exterieur", "match",
    "marche", "selection_libelle", "selection", "cote_pris", "mise_eur", "proba_modele_pct",
    "ecart_modele_pct", "source", "statut", "score_final", "cote_cloture", "clv_pct", "pnl_eur", "event_id",
    "modele_config", "modele_parametres", "modele_version", "source_cote", "cote_observee",
    "sources_donnees", "bookmakers", "bookmakers_observees", "composition", "absence_modele",
]


def bets_to_csv(data):
    """Historique des paris en CSV exploitable tableur (point-virgule, décimales FR).
    Les anciennes lignes sans domicile/exterieur séparés sont déduites du libellé du match."""
    market_labels = {"1x2": "1X2", "over25": "Plus/Moins 2,5 buts", "btts": "Les 2 équipes marquent"}
    bets = sorted((data or {}).get("bets") or [], key=lambda b: b.get("createdAt") or "")
    out = io.StringIO()
    w = csv.writer(out, delimiter=";")
    w.writerow(BETS_CSV_COLUMNS)
    for b in bets:
        match = b.get("match") or ""
        parts = match.split(" vs ")
        home = b.get("homeTeam") or (parts[0] if parts else "")
        away = b.get("awayTeam") or (parts[1] if len(parts) > 1 else "")
        kick = _ts_to_paris(b.get("kickoff") or 0)
        date_m, _, heure_m = kick.partition(" ")
        market = b.get("market")
        if market == "ou":
            line = b.get("line")
            market_label = f"Over/Under {str(line).replace('.', ',')}" if line is not None else "Over/Under"
        else:
            market_label = market_labels.get(market, market or "")
        odds = b.get("odds") if isinstance(b.get("odds"), dict) else {}
        model_config = b.get("modelConfig")
        active_model = _active_model_config(b)
        w.writerow([
            _iso_to_paris(b.get("createdAt") or ""),
            date_m, heure_m,
            b.get("competition") or "",
            home, away, match,
            market_label,
            b.get("label") or "",
            b.get("selection") or "",
            _fr(b.get("odd")), _fr(b.get("stake")),
            _fr((b.get("prob") * 100) if b.get("prob") is not None else None, 1),
            _fr((b.get("edge") * 100) if b.get("edge") is not None else None, 1),
            b.get("source") or "",
            b.get("status") or "",
            b.get("finalScore") or "",
            _fr(b.get("closingOdd")),
            _fr(b.get("clvPct")),
            _fr(b.get("pnl")),
            b.get("eventId") or "",
            active_model,
            _json_cell(model_config),
            b.get("modelVersion") or "",
            b.get("oddSource") or odds.get("source") or "",
            b.get("oddObservedAt") or odds.get("observedAt") or "",
            _json_cell(b.get("dataSources")),
            _json_cell(odds.get("bookmakers")),
            odds.get("bookmakersObservedAt") or "",
            _json_cell(b.get("composition")),
            _json_cell(b.get("absenceImpact")),
        ])
    return out.getvalue()


PREDICTIONS_CSV_COLUMNS = [
    "event_id", "date_match", "heure_match", "domicile", "exterieur", "match", "ligue",
    "coup_envoi_timestamp", "consultee_le", "reglee", "score_final", "modele_config",
    "modele_parametres", "modele_version", "probas_modele", "resultats", "brier",
    "qualite_donnees", "composition", "absence_modele", "cotes", "bookmakers",
    "bookmakers_observees",
]


def predictions_to_csv(data):
    predictions = [p for p in (data or {}).get("predictions") or [] if isinstance(p, dict)]
    predictions.sort(key=lambda p: p.get("consultedAt") or p.get("recordedAt") or p.get("retrievedAt") or "")
    out = io.StringIO()
    writer = csv.writer(out, delimiter=";")
    writer.writerow(PREDICTIONS_CSV_COLUMNS)
    for prediction in predictions:
        home = prediction.get("home") or prediction.get("homeTeam") or ""
        away = prediction.get("away") or prediction.get("awayTeam") or ""
        if isinstance(home, dict):
            home = home.get("name") or ""
        if isinstance(away, dict):
            away = away.get("name") or ""
        match = prediction.get("match") or (f"{home} vs {away}" if home or away else "")
        parts = match.split(" vs ")
        home = home or (parts[0] if parts else "")
        away = away or (parts[1] if len(parts) > 1 else "")
        kickoff = prediction.get("kickoff") or prediction.get("eventTime") or 0
        date_match, _, time_match = _ts_to_paris(kickoff).partition(" ")
        odds = prediction.get("odds") if isinstance(prediction.get("odds"), dict) else {}
        model_config = prediction.get("modelConfig")
        active_model = _active_model_config(prediction)
        odds_without_books = {key: value for key, value in odds.items() if key not in ("bookmakers", "bookmakersObservedAt")}
        writer.writerow([
            prediction.get("eventId") or "",
            date_match, time_match, home, away, match, prediction.get("competition") or "",
            kickoff or "",
            _iso_to_paris(prediction.get("consultedAt") or prediction.get("recordedAt") or prediction.get("retrievedAt") or ""),
            "oui" if prediction.get("settled") else "non",
            prediction.get("finalScore") or "",
            active_model,
            _json_cell(model_config),
            prediction.get("modelVersion") or "",
            _json_cell(prediction.get("probs")),
            _json_cell(prediction.get("results")),
            _json_cell(prediction.get("brier")),
            _json_cell(prediction.get("dataQuality")),
            _json_cell(prediction.get("composition")),
            _json_cell(prediction.get("absenceImpact")),
            _json_cell(odds_without_books),
            _json_cell(odds.get("bookmakers")),
            odds.get("bookmakersObservedAt") or "",
        ])
    return out.getvalue()


def _csv_json_cell(row, key):
    value = (row.get(key) or "").strip()
    if not value:
        return None
    try:
        return json.loads(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{key} doit contenir un JSON valide") from exc


def _csv_paris_timestamp(value):
    text = (value or "").strip()
    if not text:
        return None
    try:
        numeric = float(text)
    except ValueError:
        numeric = None
    if numeric is not None:
        if not math.isfinite(numeric):
            raise ValueError("consultee_le doit être une date valide")
        try:
            return datetime.fromtimestamp(numeric, tz=timezone.utc).isoformat()
        except (OverflowError, OSError, ValueError) as exc:
            raise ValueError("consultee_le doit être une date valide") from exc
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError("consultee_le doit être une date valide") from exc
    if dt.tzinfo is None:
        if ZoneInfo is None:
            raise ValueError("fuseau Europe/Paris indisponible pour le CSV")
        try:
            dt = dt.replace(tzinfo=ZoneInfo("Europe/Paris"))
        except Exception as exc:
            raise ValueError("fuseau Europe/Paris indisponible pour le CSV") from exc
    return dt.astimezone(timezone.utc).isoformat()


def _csv_kickoff(value):
    text = (value or "").strip()
    if not text:
        raise ValueError("coup_envoi_timestamp est obligatoire")
    try:
        number = float(text)
    except ValueError as exc:
        raise ValueError("coup_envoi_timestamp doit être numérique") from exc
    if not math.isfinite(number):
        raise ValueError("coup_envoi_timestamp doit être numérique")
    return int(number) if number.is_integer() else number


def _csv_event_id(value):
    text = (value or "").strip()
    if not text:
        return None
    try:
        return int(text)
    except ValueError:
        return text


def prediction_from_csv_row(row):
    required = ("event_id", "coup_envoi_timestamp", "consultee_le", "probas_modele")
    missing = [key for key in required if not (row.get(key) or "").strip()]
    if missing:
        raise ValueError("champs obligatoires manquants : " + ", ".join(missing))
    status = (row.get("reglee") or "non").strip().lower()
    if status not in ("oui", "non", "yes", "no", "true", "false", "1", "0"):
        raise ValueError("reglee doit être oui ou non")
    odds = _csv_json_cell(row, "cotes") or {}
    if not isinstance(odds, dict):
        raise ValueError("cotes doit contenir un objet JSON")
    bookmakers = _csv_json_cell(row, "bookmakers")
    if bookmakers is not None:
        odds["bookmakers"] = bookmakers
    bookmakers_observed = (row.get("bookmakers_observees") or "").strip()
    if bookmakers_observed:
        odds["bookmakersObservedAt"] = bookmakers_observed
    model_config = _csv_json_cell(row, "modele_parametres")
    if not isinstance(model_config, dict):
        model_config = {}
    active_config = (row.get("modele_config") or "").strip()
    if not model_config.get("activeConfig") and active_config:
        model_config["activeConfig"] = active_config
    if not model_config.get("activeConfig"):
        model_config["activeConfig"] = "full"
    record = {
        "eventId": _csv_event_id(row.get("event_id")),
        "home": row.get("domicile") or "",
        "away": row.get("exterieur") or "",
        "competition": row.get("ligue") or "",
        "kickoff": _csv_kickoff(row.get("coup_envoi_timestamp")),
        "consultedAt": _csv_paris_timestamp(row.get("consultee_le")),
        "settled": status in ("oui", "yes", "true", "1"),
        "finalScore": row.get("score_final") or "",
        "modelConfig": model_config,
        "modelVersion": row.get("modele_version") or "",
        "probs": _csv_json_cell(row, "probas_modele"),
        "dataQuality": _csv_json_cell(row, "qualite_donnees"),
        "composition": _csv_json_cell(row, "composition"),
        "absenceImpact": _csv_json_cell(row, "absence_modele"),
        "odds": odds,
    }
    for key, column in (("results", "resultats"), ("brier", "brier")):
        value = _csv_json_cell(row, column)
        if value is not None:
            record[key] = value
    return record


def predictions_from_csv(text):
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")), delimiter=";")
    if not reader.fieldnames:
        raise ValueError("en-tête CSV manquant")
    required = {"event_id", "coup_envoi_timestamp", "consultee_le", "probas_modele"}
    missing = sorted(required.difference(reader.fieldnames))
    if missing:
        raise ValueError("colonnes CSV manquantes : " + ", ".join(missing))
    records, errors = [], []
    for index, row in enumerate(reader):
        try:
            records.append(prediction_from_csv_row(row))
        except (TypeError, ValueError, csv.Error) as exc:
            errors.append({"index": index, "eventId": row.get("event_id"), "reason": str(exc)})
    return records, errors


def validate_prediction_import(record):
    if not isinstance(record, dict):
        raise ValueError("chaque prédiction doit être un objet JSON")
    if record.get("eventId") is None or not str(record.get("eventId")).strip():
        raise ValueError("eventId est obligatoire")
    kickoff_value = record.get("kickoff") or record.get("eventTime")
    consulted_value = record.get("consultedAt") or record.get("recordedAt")
    try:
        kickoff = backtest.parse_timestamp(kickoff_value)
        consulted = backtest.parse_timestamp(consulted_value)
    except (TypeError, ValueError, OverflowError, OSError) as exc:
        raise ValueError("horodatage invalide") from exc
    if kickoff is None:
        raise ValueError("kickoff est obligatoire et doit être valide")
    if consulted is None:
        raise ValueError("consultedAt ou recordedAt est obligatoire")
    if consulted >= kickoff:
        raise ValueError("la consultation doit être antérieure au coup d’envoi")
    if record.get("settled") and backtest.parse_score(record.get("finalScore")) is None:
        raise ValueError("finalScore est obligatoire et doit être valide pour un match réglé")
    probs = record.get("probs")
    def valid_probability_tree(value):
        if value is None:
            return True
        if isinstance(value, dict):
            return all(valid_probability_tree(item) for item in value.values())
        if isinstance(value, bool):
            return False
        if isinstance(value, (int, float)):
            return backtest.valid_probability(value)
        return False
    try:
        has_probabilities = valid_probability_tree(probs) and any(
            backtest.issues_for_probs(probs.get(config)) for config in backtest.CONFIGS
        )
    except (TypeError, AttributeError):
        has_probabilities = False
    if not has_probabilities:
        raise ValueError("probs doit contenir au moins une configuration avec probabilités valides")
    clean = dict(record)
    clean["kickoff"] = record.get("kickoff", record.get("eventTime"))
    clean["consultedAt"] = consulted_value
    return clean


def merge_prediction_import(existing, incoming):
    merged = list(existing)
    seen = {
        str(item.get("eventId")) for item in existing
        if isinstance(item, dict) and item.get("eventId") is not None
    }
    stats = {"imported": 0, "duplicates": 0, "invalid": 0, "errors": []}
    for index, record in enumerate(incoming):
        event_id = record.get("eventId") if isinstance(record, dict) else None
        try:
            clean = validate_prediction_import(record)
            key = str(clean["eventId"])
            if key in seen:
                stats["duplicates"] += 1
                continue
            seen.add(key)
            merged.append(clean)
            stats["imported"] += 1
        except (TypeError, ValueError, OverflowError, OSError, AttributeError) as exc:
            stats["invalid"] += 1
            if len(stats["errors"]) < 50:
                stats["errors"].append({"index": index, "eventId": event_id, "reason": str(exc)})
    return merged, stats


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/bets/export.csv":
            self.handle_bets_export()
        elif path == "/api/predictions/export.csv":
            self.handle_predictions_export()
        elif path == "/api/bets":
            self.handle_bets_get()
        elif path == "/api/predictions":
            self.handle_predictions_get()
        elif path == "/api/backtest":
            self.handle_backtest_get()
        elif path == "/api/closing":
            self.handle_closing()
        elif path == "/api/moves":
            self.handle_moves()
        elif path == "/api/odds-books":
            self.handle_odds_books()
        elif path == "/api/odds-quota":
            self.handle_odds_quota()
        elif path == "/api/storage":
            self.handle_storage_get()
        elif path == "/api/odds-config":
            self.handle_odds_config_get()
        elif self.path.startswith("/api/"):
            self.proxy()
        else:
            super().do_GET()

    def do_POST(self):
        path = self.path.split("?")[0]
        if path == "/api/bets":
            self.handle_bets_post()
        elif path == "/api/predictions/import":
            self.handle_predictions_import()
        elif path == "/api/predictions":
            self.handle_predictions_post()
        elif path == "/api/odds-config":
            self.handle_odds_config_post()
        else:
            self._send(404, "application/json", b'{"error":"not found"}')

    # ---- Sauvegarde des paris (historique_bets.json, à côté de l'app) ----
    def handle_bets_get(self):
        try:
            data = json.loads(BETS_FILE.read_text(encoding="utf-8"))
            if not isinstance(data, dict) or not isinstance(data.get("bets"), list):
                data = dict(BETS_DEFAULT)
        except Exception:
            data = dict(BETS_DEFAULT)
        self._send(200, "application/json", json.dumps(data).encode("utf-8"))

    def handle_bets_post(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            if not isinstance(data, dict) or not isinstance(data.get("bets"), list):
                raise ValueError("format invalide")
            settings = data.get("settings") or {}
            active_model_config = settings.get("activeModelConfig")
            if active_model_config not in backtest.CONFIGS:
                active_model_config = "full"
            model_evolution = settings.get("modelEvolution")
            if not isinstance(model_evolution, list):
                model_evolution = []
            model_evolution = [item for item in model_evolution if isinstance(item, dict)][-50:]
            active_model_validation = settings.get("activeModelValidation")
            if not isinstance(active_model_validation, dict) or active_model_validation.get("config") not in backtest.CONFIGS or active_model_validation.get("status") != "validated" or not active_model_validation.get("at"):
                active_model_validation = None
            clean = {
                "settings": {
                    "startBankroll": float(settings.get("startBankroll", 1000)),
                    "defaultStake": float(settings.get("defaultStake", 20)),
                    "minEdge": min(0.5, max(0.0, float(settings.get("minEdge", 0.05)))),
                    "kellyFrac": min(1.0, max(0.05, float(settings.get("kellyFrac", 0.125)))),
                    "dcRho": min(0.5, max(-0.5, float(settings.get("dcRho", 0.0)))),
                    "activeModelConfig": active_model_config,
                    "autoEvolution": settings.get("autoEvolution") is not False,
                    "modelEvolution": model_evolution,
                    "activeModelValidation": active_model_validation,
                },
                "bets": data["bets"][:5000],
            }
            tmp = BETS_FILE.with_name(BETS_FILE.name + ".tmp")
            tmp.write_text(json.dumps(clean, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, BETS_FILE)
            self._send(200, "application/json", json.dumps({"ok": True, "count": len(clean["bets"])}).encode("utf-8"))
        except Exception as e:
            self._send(400, "application/json", json.dumps({"error": str(e)}).encode("utf-8"))

    def handle_backtest_get(self):
        try:
            try:
                data = json.loads(PREDICTIONS_FILE.read_text(encoding="utf-8"))
            except Exception:
                data = {}
            predictions = data.get("predictions") if isinstance(data, dict) else []
            if not isinstance(predictions, list):
                predictions = []
            active_config = "full"
            try:
                bets_data = json.loads(BETS_FILE.read_text(encoding="utf-8"))
                candidate = (bets_data.get("settings") or {}).get("activeModelConfig") if isinstance(bets_data, dict) else None
                if candidate in backtest.CONFIGS:
                    active_config = candidate
            except Exception:
                pass
            report = backtest.build_backtest_report(
                predictions, COMPETITIONS_CONFIG, read_snapshots(), active_config=active_config,
            )
            self._send(200, "application/json", json.dumps(report, ensure_ascii=False).encode("utf-8"))
        except Exception as e:
            self._send(500, "application/json", json.dumps({"error": str(e)}).encode("utf-8"))

    # ---- Prédictions automatiques (predictions.json) : une entrée par fiche
    # consultée, avec les probras de chaque configuration du modèle (§13.4,
    # §16 CdC : enregistrer toutes les prédictions, pas seulement les paris).
    def handle_predictions_get(self):
        try:
            data = json.loads(PREDICTIONS_FILE.read_text(encoding="utf-8"))
            if not isinstance(data, dict) or not isinstance(data.get("predictions"), list):
                data = {"predictions": []}
        except Exception:
            data = {"predictions": []}
        self._send(200, "application/json", json.dumps(data).encode("utf-8"))

    def handle_predictions_post(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > PREDICTIONS_IMPORT_MAX_BYTES:
                raise ValueError("taille de requête invalide")
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            if not isinstance(data, dict) or not isinstance(data.get("predictions"), list):
                raise ValueError("format invalide")
            clean = {"predictions": data["predictions"]}
            with PREDICTIONS_LOCK:
                tmp = PREDICTIONS_FILE.with_name(PREDICTIONS_FILE.name + ".tmp")
                tmp.write_text(json.dumps(clean, ensure_ascii=False), encoding="utf-8")
                os.replace(tmp, PREDICTIONS_FILE)
            self._send(200, "application/json", json.dumps({"ok": True, "count": len(clean["predictions"])}).encode("utf-8"))
        except Exception as e:
            self._send(400, "application/json", json.dumps({"error": str(e)}).encode("utf-8"))

    def handle_predictions_import(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length > PREDICTIONS_IMPORT_MAX_BYTES:
                self._send(413, "application/json", json.dumps({"error": "fichier trop volumineux"}).encode("utf-8"))
                return
            if length <= 0:
                raise ValueError("fichier vide")
            raw = self.rfile.read(length)
            content_type = self.headers.get("Content-Type", "").lower()
            is_csv = "csv" in content_type or raw.lstrip().startswith(b"event_id;") or raw.startswith(b"\xef\xbb\xbfevent_id;")
            parse_errors = []
            if is_csv:
                records, parse_errors = predictions_from_csv(raw.decode("utf-8-sig"))
                data = {"predictions": records}
            else:
                data = json.loads(raw.decode("utf-8") or "{}")
            if not isinstance(data, dict) or not isinstance(data.get("predictions"), list):
                raise ValueError("format invalide : predictions doit être une liste")
            with PREDICTIONS_LOCK:
                try:
                    existing_data = json.loads(PREDICTIONS_FILE.read_text(encoding="utf-8"))
                    if not isinstance(existing_data, dict) or not isinstance(existing_data.get("predictions"), list):
                        raise ValueError("fichier predictions existant invalide")
                    existing = existing_data["predictions"]
                except FileNotFoundError:
                    existing = []
                merged, stats = merge_prediction_import(existing, data["predictions"])
                if parse_errors:
                    stats["invalid"] += len(parse_errors)
                    stats["errors"] = (parse_errors + stats["errors"])[:50]
                if stats["imported"]:
                    if PREDICTIONS_FILE.exists():
                        shutil.copy2(PREDICTIONS_FILE, PREDICTIONS_FILE.with_name(PREDICTIONS_FILE.name + ".bak"))
                    tmp = PREDICTIONS_FILE.with_name(PREDICTIONS_FILE.name + ".tmp")
                    tmp.write_text(json.dumps({"predictions": merged}, ensure_ascii=False), encoding="utf-8")
                    os.replace(tmp, PREDICTIONS_FILE)
            self._send(200, "application/json", json.dumps({
                "ok": True, **stats, "count": len(merged),
            }, ensure_ascii=False).encode("utf-8"))
        except Exception as e:
            self._send(400, "application/json", json.dumps({"error": str(e)}).encode("utf-8"))

    def handle_bets_export(self):
        """GET /api/bets/export.csv — historique complet pour tableur (Google Sheets / Excel FR)."""
        try:
            data = json.loads(BETS_FILE.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                data = dict(BETS_DEFAULT)
        except Exception:
            data = dict(BETS_DEFAULT)
        body = bets_to_csv(data).encode("utf-8-sig")
        self.send_response(200)
        self.send_header("Content-Type", "text/csv; charset=utf-8")
        self.send_header("Content-Disposition", 'attachment; filename="historique_bets.csv"')
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_predictions_export(self):
        try:
            data = json.loads(PREDICTIONS_FILE.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                data = {"predictions": []}
        except Exception:
            data = {"predictions": []}
        body = predictions_to_csv(data).encode("utf-8-sig")
        self.send_response(200)
        self.send_header("Content-Type", "text/csv; charset=utf-8")
        self.send_header("Content-Disposition", 'attachment; filename="predictions.csv"')
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    # ---- Relevés de cotes : clôture (CLV indicatif) et mouvements ----
    def handle_closing(self):
        q = parse_qs(urlparse(self.path).query)
        eid = (q.get("eventId") or [""])[0]
        try:
            eid = int(eid)
        except Exception:
            pass
        rows = [r for r in read_snapshots() if str(r.get("eventId")) == str(eid)]
        if not rows:
            self._send(200, "application/json", json.dumps({"eventId": eid, "closingOdds": None}).encode())
            return
        rows.sort(key=lambda r: r.get("ts", 0))
        kick = rows[0].get("kickoff") or 0
        before = [r for r in rows if not kick or (r.get("ts") or 0) < kick]
        chosen = before[-1] if before else rows[-1]
        payload = {"eventId": eid, "closingOdds": chosen.get("odds"), "closingUnibetOdds": chosen.get("unibet"), "closingPolyOdds": chosen.get("poly"), "closingTs": chosen.get("ts"), "kickoff": kick}
        self._send(200, "application/json", json.dumps(payload).encode())

    def handle_moves(self):
        rows = read_snapshots()
        by = {}
        for r in rows:
            by.setdefault(str(r.get("eventId")), []).append(r)
        now = time.time()
        out = {}
        for eid, rs in by.items():
            rs.sort(key=lambda r: r.get("ts", 0))
            latest = rs[-1]
            kick = latest.get("kickoff") or 0
            if kick and kick < now - 6 * 3600:
                continue

            def pcts(a, b):
                o = {}
                for k, v in (b or {}).items():
                    if a and a.get(k):
                        o[k] = round((v / a[k] - 1) * 100, 1)
                return o

            ref30 = None
            for r in rs:
                if (r.get("ts") or 0) <= (latest.get("ts") or 0) - 1500:
                    ref30 = r
            out[eid] = {
                "kickoff": kick,
                "openOdds": rs[0].get("odds"),
                "latestOdds": latest.get("odds"),
                "openUnibet": rs[0].get("unibet"),
                "latestUnibet": latest.get("unibet"),
                "openPoly": rs[0].get("poly"),
                "latestPoly": latest.get("poly"),
                "moveOpenPct": pcts(rs[0].get("odds"), latest.get("odds")),
                "move30Pct": pcts(ref30.get("odds") if ref30 else None, latest.get("odds")),
                "snapshots": len(rs),
            }
        self._send(200, "application/json", json.dumps(out).encode())


    def handle_odds_quota(self):
        cfg = load_odds_cfg()
        body = {
            "remaining": _odds_quota.get("remaining"),
            "used": _odds_quota.get("used"),
            "last": _odds_quota.get("last"),
            "hasKey": bool(cfg.get("apiKey")),
            "bookmakers": cfg.get("bookmakers") or [],
            "cacheTtlSec": _refresh_seconds(cfg.get("cacheTtlSec")),
        }
        self._send(200, "application/json", json.dumps(body).encode("utf-8"))

    def handle_storage_get(self):
        """GET /api/storage — tailles (octets) et compteurs des fichiers de
        données collectées (paris, prédictions auto, relevés de cotes)."""
        def finfo(path, count):
            try:
                size = path.stat().st_size
            except Exception:
                size = 0
            return {"bytes": size, "count": count}
        bets_count = preds_count = 0
        try:
            b = json.loads(BETS_FILE.read_text(encoding="utf-8"))
            if isinstance(b, dict) and isinstance(b.get("bets"), list):
                bets_count = len(b["bets"])
        except Exception:
            pass
        try:
            p = json.loads(PREDICTIONS_FILE.read_text(encoding="utf-8"))
            if isinstance(p, dict) and isinstance(p.get("predictions"), list):
                preds_count = len(p["predictions"])
        except Exception:
            pass
        bet_info = finfo(BETS_FILE, bets_count)
        prediction_info = finfo(PREDICTIONS_FILE, preds_count)
        snapshot_info = finfo(SNAPSHOT_FILE, len(read_snapshots()))
        total_bytes = bet_info["bytes"] + prediction_info["bytes"] + snapshot_info["bytes"]
        payload = {
            "bets": bet_info,
            "predictions": prediction_info,
            "snapshots": snapshot_info,
            "totalBytes": total_bytes,
            "budgetBytes": DATA_BUDGET_BYTES,
            "withinBudget": total_bytes <= DATA_BUDGET_BYTES,
        }
        self._send(200, "application/json", json.dumps(payload).encode("utf-8"))

    def handle_odds_config_get(self):
        """GET /api/odds-config — retourne la config Odds API (clé masquée)."""
        cfg = load_odds_cfg()
        key = cfg.get("apiKey") or ""
        body = {
            "hasKey": bool(key),
            "keyPreview": (key[:4] + "…" + key[-4:]) if len(key) > 8 else ("***" if key else ""),
            "bookmakers": cfg.get("bookmakers") or [],
            "markets": cfg.get("markets") or "h2h,totals",
            "cacheTtlSec": _refresh_seconds(cfg.get("cacheTtlSec")),
            "pollIntervalSec": _refresh_seconds(cfg.get("pollIntervalSec")),
        }
        self._send(200, "application/json", json.dumps(body).encode("utf-8"))

    def handle_odds_config_post(self):
        """POST /api/odds-config — met à jour la clé API Odds API."""
        global _odds_cfg
        try:
            length = int(self.headers.get("Content-Length", "0"))
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            cfg = load_odds_cfg()
            if "apiKey" in data:
                key = str(data["apiKey"]).strip()
                if key:
                    cfg["apiKey"] = key
                else:
                    cfg.pop("apiKey", None)
            if "cacheTtlSec" in data:
                cfg["cacheTtlSec"] = max(POLL_INTERVAL, int(data["cacheTtlSec"]))
            if "pollIntervalSec" in data:
                cfg["pollIntervalSec"] = max(POLL_INTERVAL, int(data["pollIntervalSec"]))
            # réinitialise le cache mémoire pour prendre en compte la nouvelle clé
            _odds_mem_cache.clear()
            _clear_upstream_backoff(ODDS_API_BASE)
            _odds_cfg = cfg
            tmp = ODDS_CFG_FILE.with_name(ODDS_CFG_FILE.name + ".tmp")
            tmp.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
            os.replace(tmp, ODDS_CFG_FILE)
            self._send(200, "application/json", json.dumps({"ok": True}).encode("utf-8"))
        except Exception as e:
            self._send(400, "application/json", json.dumps({"error": str(e)}).encode("utf-8"))

    def handle_odds_books(self):
        """?home=&away=&tid=&kick=ISO  — multi-book odds via The Odds API."""
        try:
            qs = parse_qs(urlparse(self.path).query)
            home = (qs.get("home") or [""])[0]
            away = (qs.get("away") or [""])[0]
            tid = (qs.get("tid") or [""])[0]
            kick = (qs.get("kick") or [""])[0]
            force = (qs.get("force") or [""])[0] in ("1", "true", "yes")
            try:
                tid_i = int(tid) if tid else None
            except ValueError:
                tid_i = None
            sport_key = SOFA_TO_ODDS_SPORT.get(tid_i) if tid_i else None
            if force and sport_key:
                fetch_odds_for_sport(sport_key, force=True)
            payload = build_odds_payload(home, away, kick, sport_key)
            self._send(200, "application/json", json.dumps(payload, ensure_ascii=False).encode("utf-8"))
        except Exception as e:
            self._send(500, "application/json", json.dumps({"error": str(e)}).encode("utf-8"))

    def proxy(self):
        try:
            status, ctype, body = fetch_upstream(self.path)
            self._send(status, ctype, body)
        except UpstreamBackoffError:
            self._send(429, "application/json", b'{"error":"upstream backoff"}')
        except Exception as e:
            sys.stderr.write(f"[proxy] échec pour {self.path} : {e}\n")
            self._send(502, "application/json", b'{"error":"source indisponible"}')

    def _send(self, status, content_type, body):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        # l'app évolue souvent : aucun cache navigateur (ni bfcache), fichiers toujours frais
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):  # journal discret dans parisfoot-server.log
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


if __name__ == "__main__":
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    if LEGACY_BETS_FILE.exists() and not BETS_FILE.exists():
        try:
            os.replace(LEGACY_BETS_FILE, BETS_FILE)
            print("historique: bets.json migré vers historique_bets.json", flush=True)
        except Exception as e:
            sys.stderr.write(f"[bets] migration impossible: {e}\n")
    kept = prune_snapshots(read_snapshots())
    with SNAP_LOCK:
        for r in kept:
            if r.get("eventId") is not None:
                LAST_ODDS[r["eventId"]] = {"s": r.get("odds") or {}, "u": r.get("unibet") or {}, "p": r.get("poly") or {}}
    threading.Thread(target=snapshot_loop, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"DD1 Foot Analyse -> http://{HOST}:{PORT}/ (SofaScore + Odds API multi-books)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.shutdown()
