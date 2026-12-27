import math
import re
from datetime import datetime, timezone


CONFIGS = ["full", "poisson", "dixon", "sansSaison", "sansPondération"]
BASE_ISSUES = ["home", "draw", "away", "over25", "btts"]


def parse_timestamp(value):
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip()
    try:
        return float(text)
    except ValueError:
        pass
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except (TypeError, ValueError):
        return None


def iso_timestamp(value):
    if value is None:
        return None
    return datetime.fromtimestamp(value, tz=timezone.utc).isoformat()


def parse_score(value):
    if not value:
        return None
    match = re.match(r"^\s*(\d+)\s*[-–—]\s*(\d+)\s*$", str(value))
    if not match:
        return None
    return int(match.group(1)), int(match.group(2))


def parse_ou_issue(issue):
    if not isinstance(issue, str) or not issue.startswith("ou_"):
        return None
    parts = issue.split("_")
    if len(parts) != 3:
        return None
    return parts[1], parts[2]


def is_two_point_five(line):
    try:
        return float(line) == 2.5
    except (TypeError, ValueError):
        return False


def probability_for_issue(probs, issue):
    if not isinstance(probs, dict):
        return None
    ou = parse_ou_issue(issue)
    if ou:
        line, side = ou
        pair = probs.get("ou", {}).get(line)
        value = pair.get(side) if isinstance(pair, dict) else None
    else:
        value = probs.get(issue)
    return float(value) if isinstance(value, (int, float)) and math.isfinite(value) else None


def issues_for_probs(probs):
    if not isinstance(probs, dict):
        return []
    issues = [issue for issue in BASE_ISSUES if probability_for_issue(probs, issue) is not None]
    for line in (probs.get("ou") or {}):
        issues.extend([f"ou_{line}_over", f"ou_{line}_under"])
    return issues


def result_for_issue(record, issue):
    ou = parse_ou_issue(issue)
    if ou:
        line, side = ou
        try:
            line = float(line)
        except (TypeError, ValueError):
            return None
        over = int(record["homeScore"] + record["awayScore"] > line)
        return over if side == "over" else 1 - over
    return record["results"].get(issue)


def normalised_pair(odd_a, odd_b):
    try:
        a, b = float(odd_a), float(odd_b)
    except (TypeError, ValueError):
        return None, None
    if a <= 1 or b <= 1:
        return None, None
    inv_a, inv_b = 1 / a, 1 / b
    total = inv_a + inv_b
    if not total:
        return None, None
    return inv_a / total, inv_b / total


def normalised_probabilities(values):
    try:
        odds = [float(value) for value in values]
    except (TypeError, ValueError):
        return [None for _ in values]
    if any(value <= 1 for value in odds):
        return [None for _ in values]
    inverse = [1 / value for value in odds]
    total = sum(inverse)
    if not total:
        return [None for _ in values]
    return [value / total for value in inverse]


def market_probability(odds, issue, kickoff):
    if not isinstance(odds, dict):
        return None
    observed = parse_timestamp(odds.get("observedAt") or odds.get("collectedAt"))
    if observed is None or observed >= kickoff:
        return None
    ou = parse_ou_issue(issue)
    if ou:
        line, side = ou
        pair = (odds.get("ouLines") or {}).get(line)
        if pair is None and is_two_point_five(line):
            pair = odds.get("ou25")
        if not isinstance(pair, dict):
            return None
        probabilities = normalised_pair(pair.get("Over"), pair.get("Under"))
        return probabilities[0 if side == "over" else 1]
    if issue in ("home", "draw", "away"):
        probabilities = normalised_probabilities([odds.get("home"), odds.get("draw"), odds.get("away")])
        return probabilities[["home", "draw", "away"].index(issue)]
    if issue == "over25":
        pair = (odds.get("ouLines") or {}).get("2.5") or odds.get("ou25")
        if not isinstance(pair, dict):
            return None
        return normalised_pair(pair.get("Over"), pair.get("Under"))[0]
    if issue == "btts":
        pair = odds.get("btts")
        if not isinstance(pair, dict):
            return None
        return normalised_pair(pair.get("Yes"), pair.get("No"))[0]
    return None


def prepare_records(predictions):
    records = []
    invalid = 0
    for prediction in predictions or []:
        if not isinstance(prediction, dict) or not prediction.get("settled"):
            continue
        kickoff = parse_timestamp(prediction.get("kickoff"))
        consulted = parse_timestamp(prediction.get("consultedAt") or prediction.get("recordedAt"))
        score = parse_score(prediction.get("finalScore"))
        probs = prediction.get("probs")
        if kickoff is None or consulted is None or consulted >= kickoff or score is None or not isinstance(probs, dict):
            invalid += 1
            continue
        home_score, away_score = score
        records.append({
            "eventId": prediction.get("eventId"),
            "kickoff": kickoff,
            "consultedAt": consulted,
            "homeScore": home_score,
            "awayScore": away_score,
            "competition": prediction.get("competition") or prediction.get("league") or "",
            "competitionId": prediction.get("competitionId"),
            "probs": probs,
            "odds": prediction.get("odds") or {},
            "results": {
                "home": int(home_score > away_score),
                "draw": int(home_score == away_score),
                "away": int(home_score < away_score),
                "over25": int(home_score + away_score > 2.5),
                "btts": int(home_score > 0 and away_score > 0),
            },
        })
    records.sort(key=lambda record: record["kickoff"])
    return records, invalid


def clamp_probability(value):
    return min(1 - 1e-9, max(1e-9, value))


def metric(records, config=None, issues=None, market=False):
    if issues is None:
        issues = set()
        for record in records:
            issues.update(issues_for_probs(record["probs"].get(config, {})))
    pairs = []
    for record in records:
        for issue in issues:
            outcome = result_for_issue(record, issue)
            if outcome is None:
                continue
            if market:
                probability = market_probability(record["odds"], issue, record["kickoff"])
            else:
                probability = probability_for_issue(record["probs"].get(config, {}), issue)
            if probability is not None and 0 <= probability <= 1:
                pairs.append((clamp_probability(probability), outcome))
    if not pairs:
        return {"n": 0, "brier": None, "logLoss": None, "meanProbability": None, "observedRate": None}
    brier = sum((probability - outcome) ** 2 for probability, outcome in pairs) / len(pairs)
    log_loss = -sum(
        outcome * math.log(probability) + (1 - outcome) * math.log(1 - probability)
        for probability, outcome in pairs
    ) / len(pairs)
    return {
        "n": len(pairs),
        "brier": brier,
        "logLoss": log_loss,
        "meanProbability": sum(probability for probability, _ in pairs) / len(pairs),
        "observedRate": sum(outcome for _, outcome in pairs) / len(pairs),
    }


def _competition_tid(prediction, by_name):
    tid = prediction.get("competitionId")
    if tid is None:
        tid = by_name.get(prediction.get("competition") or prediction.get("league"))
    try:
        return int(tid)
    except (TypeError, ValueError):
        return None


def coverage_report(predictions, competitions, snapshots=None):
    competitions = competitions or []
    by_name = {c.get("name"): int(c["tid"]) for c in competitions if c.get("name") and c.get("tid") is not None}
    rows = {
        int(c["tid"]): {
            "tid": int(c["tid"]), "name": c.get("name", ""), "predictions": 0, "settled": 0,
            "withOdds": 0, "withXg": 0, "snapshots": 0, "sofaSnapshots": 0,
            "unibetSnapshots": 0, "polymarketSnapshots": 0,
            "firstPrediction": None, "lastPrediction": None,
            "firstSnapshot": None, "lastSnapshot": None,
            "licenceStatus": "à_valider_manuellement",
        }
        for c in competitions if c.get("tid") is not None
    }
    prediction_by_event = {}
    unmapped = 0
    for prediction in predictions or []:
        if not isinstance(prediction, dict):
            continue
        kickoff = parse_timestamp(prediction.get("kickoff"))
        if kickoff is None:
            continue
        if prediction.get("eventId") is not None:
            prediction_by_event[str(prediction.get("eventId"))] = prediction
        tid = _competition_tid(prediction, by_name)
        if tid not in rows:
            unmapped += 1
            continue
        row = rows[tid]
        row["predictions"] += 1
        row["settled"] += int(bool(prediction.get("settled")))
        if prediction.get("odds"):
            row["withOdds"] += 1
        quality = prediction.get("dataQuality") or {}
        if (quality.get("homeXgCoverage") or 0) > 0 or (quality.get("awayXgCoverage") or 0) > 0:
            row["withXg"] += 1
        row["firstPrediction"] = kickoff if row["firstPrediction"] is None else min(row["firstPrediction"], kickoff)
        row["lastPrediction"] = kickoff if row["lastPrediction"] is None else max(row["lastPrediction"], kickoff)
    unmapped_snapshots = 0
    for snapshot in snapshots or []:
        if not isinstance(snapshot, dict):
            continue
        tid = snapshot.get("competitionId")
        if tid is None:
            prediction = prediction_by_event.get(str(snapshot.get("eventId")))
            if prediction is not None:
                tid = _competition_tid(prediction, by_name)
        try:
            tid = int(tid)
        except (TypeError, ValueError):
            tid = None
        if tid not in rows:
            unmapped_snapshots += 1
            continue
        row = rows[tid]
        row["snapshots"] += 1
        row["sofaSnapshots"] += int(bool(snapshot.get("odds")))
        row["unibetSnapshots"] += int(bool(snapshot.get("unibet")))
        row["polymarketSnapshots"] += int(bool(snapshot.get("poly")))
        observed = parse_timestamp(snapshot.get("ts") or snapshot.get("collectedAt"))
        if observed is not None:
            row["firstSnapshot"] = observed if row["firstSnapshot"] is None else min(row["firstSnapshot"], observed)
            row["lastSnapshot"] = observed if row["lastSnapshot"] is None else max(row["lastSnapshot"], observed)
    result = []
    for row in rows.values():
        row["firstPrediction"] = iso_timestamp(row["firstPrediction"])
        row["lastPrediction"] = iso_timestamp(row["lastPrediction"])
        row["firstSnapshot"] = iso_timestamp(row["firstSnapshot"])
        row["lastSnapshot"] = iso_timestamp(row["lastSnapshot"])
        row["coverageStatus"] = "données_locales" if row["predictions"] or row["snapshots"] else "aucune_donnée_locale"
        result.append(row)
    return {"competitions": result, "unmapped": unmapped, "unmappedSnapshots": unmapped_snapshots}


def build_backtest_report(predictions, competitions=None, snapshots=None):
    records, invalid = prepare_records(predictions)
    coverage = coverage_report(predictions, competitions, snapshots)
    if len(records) < 4:
        return {
            "status": "insufficient_data",
            "reason": "Au moins 4 prédictions pré-match réglées sont nécessaires.",
            "validPredictions": len(records),
            "invalidPredictions": invalid,
            "coverage": coverage,
        }
    test_count = max(1, round(len(records) * 0.3))
    test_count = min(test_count, len(records) - 2)
    split = len(records) - test_count
    train, test = records[:split], records[split:]
    selection = {}
    for config in CONFIGS:
        values = metric(train, config, issues=BASE_ISSUES)
        if values["n"]:
            selection[config] = values
    if not selection:
        return {
            "status": "insufficient_data",
            "reason": "Les configurations du modèle sont indisponibles sur la période d'apprentissage.",
            "validPredictions": len(records),
            "invalidPredictions": invalid,
            "coverage": coverage,
        }
    selected = min(selection, key=lambda config: (selection[config]["brier"], selection[config]["logLoss"], CONFIGS.index(config)))
    issues = set()
    for record in test:
        issues.update(issues_for_probs(record["probs"].get(selected, {})))
    by_issue = {}
    for issue in sorted(issues):
        model_values = metric(test, selected, issues=[issue])
        market_values = metric(test, selected, issues=[issue], market=True)
        if model_values["n"] or market_values["n"]:
            by_issue[issue] = {"model": model_values, "market": market_values}
    return {
        "status": "ok",
        "method": "chronological_holdout_v1",
        "validPredictions": len(records),
        "invalidPredictions": invalid,
        "train": {
            "count": len(train), "start": iso_timestamp(train[0]["kickoff"]), "end": iso_timestamp(train[-1]["kickoff"]),
        },
        "test": {
            "count": len(test), "start": iso_timestamp(test[0]["kickoff"]), "end": iso_timestamp(test[-1]["kickoff"]),
            "selectedConfig": selected,
            "selectionOnTrain": selection[selected],
            "model": metric(test, selected, issues=sorted(issues)),
            "market": metric(test, selected, issues=sorted(issues), market=True),
            "byIssue": by_issue,
            "configs": {config: metric(test, config) for config in CONFIGS},
        },
        "coverage": coverage,
    }
