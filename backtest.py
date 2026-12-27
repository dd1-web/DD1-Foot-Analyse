import math
import re
from datetime import datetime, timezone


CONFIGS = ["full", "poisson", "dixon", "sansSaison", "sansPondération", "avecAbsents", "fenetre20"]
AUTO_EVOLUTION_CONFIGS = list(CONFIGS)
BASE_ISSUES = ["home", "draw", "away", "over25", "btts"]
RELIABILITY_MARKETS = [
    {"key": "1x2", "label": "1X2", "type": "1x2", "issues": ["home", "draw", "away"]},
    {"key": "btts", "label": "BTTS", "type": "btts", "issues": ["btts"]},
    {"key": "ou_1.5", "label": "Over/Under 1,5", "type": "ou", "line": "1.5", "issues": ["ou_1.5_over", "ou_1.5_under"]},
    {"key": "ou_2.5", "label": "Over/Under 2,5", "type": "ou", "line": "2.5", "issues": ["ou_2.5_over", "ou_2.5_under"]},
]
MIN_DEPLOY_TOTAL = 500
MIN_DEPLOY_TEST = 150
MIN_DEPLOY_BRIER_IMPROVEMENT = 0.01
AUDIT_DETAIL_LIMIT = 100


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


def market_probability(odds, issue, kickoff, bookmaker=None):
    if not isinstance(odds, dict):
        return None
    if bookmaker:
        books = odds.get("bookmakers") or {}
        entry = books.get(bookmaker) if isinstance(books, dict) else None
        if not isinstance(entry, dict):
            return None
        observed_value = entry.get("updated") or odds.get("bookmakersObservedAt")
        observed = parse_timestamp(observed_value)
        if observed is None:
            return None
        line = entry.get("line")
        ou_lines = {}
        if line is not None:
            ou_lines[str(line).replace(",", ".")] = {"Over": entry.get("over"), "Under": entry.get("under")}
        odds = {
            "home": entry.get("home"), "draw": entry.get("draw"), "away": entry.get("away"),
            "ouLines": ou_lines,
            "ou25": {"Over": entry.get("over"), "Under": entry.get("under")} if is_two_point_five(line) else None,
            "observedAt": observed_value,
        }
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


def audit_predictions(predictions):
    details = []
    post_kickoff = 0
    missing_timestamps = 0
    total = 0
    for index, prediction in enumerate(predictions or []):
        total += 1
        if not isinstance(prediction, dict):
            details.append({"index": index, "reasons": ["entree_invalide"]})
            continue
        kickoff = parse_timestamp(prediction.get("kickoff"))
        consulted = parse_timestamp(prediction.get("consultedAt") or prediction.get("recordedAt"))
        reasons = []
        if kickoff is None:
            reasons.append("kickoff_manquant")
        if consulted is None:
            reasons.append("consultation_manquante")
        if kickoff is None or consulted is None:
            missing_timestamps += 1
        elif consulted >= kickoff:
            reasons.append("apres_coup_envoi")
            post_kickoff += 1
        if reasons:
            home = prediction.get("home")
            away = prediction.get("away")
            match = f"{home} vs {away}" if home and away else (home or away or None)
            details.append({
                "eventId": prediction.get("eventId"),
                "match": match,
                "kickoff": iso_timestamp(kickoff),
                "consultedAt": iso_timestamp(consulted),
                "reasons": reasons,
            })
    return {
        "total": total,
        "valid": total - len(details),
        "invalid": len(details),
        "postKickoff": post_kickoff,
        "missingTimestamps": missing_timestamps,
        "details": details[:AUDIT_DETAIL_LIMIT],
        "detailsTruncated": len(details) > AUDIT_DETAIL_LIMIT,
    }


def clamp_probability(value):
    return min(1 - 1e-9, max(1e-9, value))


def empty_metric():
    return {
        "n": 0, "brier": None, "logLoss": None, "meanProbability": None,
        "observedRate": None, "brierCi95": [None, None],
        "logLossCi95": [None, None], "observedRateCi95": [None, None],
    }


def valid_probability(value):
    return isinstance(value, (int, float)) and math.isfinite(value) and 0 <= value <= 1


def mean_ci(values, upper=None):
    if len(values) < 2:
        return [None, None]
    mean = sum(values) / len(values)
    variance = sum((value - mean) ** 2 for value in values) / (len(values) - 1)
    margin = 1.96 * math.sqrt(variance / len(values))
    low = max(0, mean - margin)
    high = mean + margin
    if upper is not None:
        high = min(upper, high)
    return [low, high]


def wilson_interval(outcomes):
    if not outcomes:
        return [None, None]
    n = len(outcomes)
    rate = sum(outcomes) / n
    z = 1.96
    denominator = 1 + z * z / n
    centre = (rate + z * z / (2 * n)) / denominator
    margin = z * math.sqrt(rate * (1 - rate) / n + z * z / (4 * n * n)) / denominator
    return [max(0, centre - margin), min(1, centre + margin)]


def summarize_pairs(pairs):
    if not pairs:
        return empty_metric()
    brier_values = [(probability - outcome) ** 2 for probability, outcome in pairs]
    log_loss_values = [
        -(outcome * math.log(probability) + (1 - outcome) * math.log(1 - probability))
        for probability, outcome in pairs
    ]
    outcomes = [outcome for _, outcome in pairs]
    n = len(pairs)
    return {
        "n": n,
        "brier": sum(brier_values) / n,
        "logLoss": sum(log_loss_values) / n,
        "meanProbability": sum(probability for probability, _ in pairs) / n,
        "observedRate": sum(outcomes) / n,
        "brierCi95": mean_ci(brier_values, 1),
        "logLossCi95": mean_ci(log_loss_values),
        "observedRateCi95": wilson_interval(outcomes),
    }


def metric_pairs(records, config=None, issues=None, market=False):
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
            if valid_probability(probability):
                pairs.append((clamp_probability(probability), outcome))
    return pairs


def metric(records, config=None, issues=None, market=False):
    return summarize_pairs(metric_pairs(records, config, issues, market))


def complete_metric(records, configs, issues=None):
    if issues is None:
        issues = BASE_ISSUES
    pairs = {config: [] for config in configs}
    for record in records:
        for issue in issues:
            outcome = result_for_issue(record, issue)
            if outcome is None:
                continue
            probabilities = {}
            for config in configs:
                value = probability_for_issue(record["probs"].get(config, {}), issue)
                if not valid_probability(value):
                    break
                probabilities[config] = clamp_probability(value)
            else:
                for config in configs:
                    pairs[config].append((probabilities[config], outcome))
    return {config: summarize_pairs(values) for config, values in pairs.items()}


def paired_probability_pairs(records, config_a, config_b=None, issues=None, market_b=False, bookmaker=None):
    if issues is None:
        issues = BASE_ISSUES
    pairs_a, pairs_b = [], []
    for record in records:
        for issue in issues:
            outcome = result_for_issue(record, issue)
            if outcome is None:
                continue
            value_a = probability_for_issue(record["probs"].get(config_a, {}), issue)
            if market_b:
                value_b = market_probability(record["odds"], issue, record["kickoff"], bookmaker=bookmaker)
            else:
                value_b = probability_for_issue(record["probs"].get(config_b, {}), issue)
            if valid_probability(value_a) and valid_probability(value_b):
                pairs_a.append((clamp_probability(value_a), outcome))
                pairs_b.append((clamp_probability(value_b), outcome))
    return pairs_a, pairs_b


def paired_metric(records, config_a, config_b=None, issues=None, market_b=False, bookmaker=None):
    pairs_a, pairs_b = paired_probability_pairs(records, config_a, config_b, issues, market_b, bookmaker)
    return summarize_pairs(pairs_a), summarize_pairs(pairs_b)


def bookmaker_report(records, config, issues=None):
    if issues is None:
        issues = BASE_ISSUES
    keys = set()
    for record in records:
        odds = record["odds"]
        if isinstance(odds, dict) and isinstance(odds.get("bookmakers"), dict):
            keys.update(odds["bookmakers"])
    result = {}
    for key in sorted(keys):
        model_values, market_values = paired_metric(
            records, config, issues=issues, market_b=True, bookmaker=key,
        )
        if model_values["n"]:
            result[key] = {"model": model_values, "market": market_values}
    return result


def calibration_report(records, config, issues=None, market=False, bin_count=5, paired_market=False):
    if paired_market:
        pairs_a, pairs_b = paired_probability_pairs(records, config, issues=issues, market_b=True)
        pairs = pairs_b if market else pairs_a
    else:
        pairs = metric_pairs(records, config, issues, market)
    grouped = [[] for _ in range(bin_count)]
    for probability, outcome in pairs:
        index = min(bin_count - 1, int(probability * bin_count))
        grouped[index].append((probability, outcome))
    result = []
    for index, bin_pairs in enumerate(grouped):
        values = summarize_pairs(bin_pairs)
        values["lower"] = index / bin_count
        values["upper"] = (index + 1) / bin_count
        result.append(values)
    return result


def _market_records(records, config_a, config_b, market):
    issues = market["issues"]
    return [
        record for record in records
        if all(
            valid_probability(probability_for_issue(record["probs"].get(config, {}), issue))
            for config in (config_a, config_b)
            for issue in issues
        )
    ]


def _verdict_for_record(record, config, market):
    probs = record["probs"].get(config, {})
    if market["type"] == "1x2":
        values = {issue: probability_for_issue(probs, issue) for issue in market["issues"]}
        if not all(valid_probability(value) for value in values.values()):
            return None
        best = max(values.values())
        winners = [issue for issue, value in values.items() if value == best]
        if len(winners) != 1:
            return None
        actual = next((issue for issue in market["issues"] if result_for_issue(record, issue) == 1), None)
        return (winners[0], actual) if actual else None
    if market["type"] == "btts":
        probability = probability_for_issue(probs, "btts")
        actual = result_for_issue(record, "btts")
        if not valid_probability(probability) or actual is None or probability == 0.5:
            return None
        return (probability > 0.5, bool(actual))
    line = market["line"]
    over = probability_for_issue(probs, f"ou_{line}_over")
    under = probability_for_issue(probs, f"ou_{line}_under")
    actual = result_for_issue(record, f"ou_{line}_over")
    if not valid_probability(over) or not valid_probability(under) or actual is None or over == under:
        return None
    return (over > under, bool(actual))


def _paired_verdict_accuracy(records, market):
    pairs = []
    for record in records:
        full = _verdict_for_record(record, "full", market)
        window = _verdict_for_record(record, "fenetre20", market)
        if full is None or window is None:
            continue
        pairs.append((full[0] == full[1], window[0] == window[1]))
    n = len(pairs)
    return {
        "n": n,
        "full": sum(pair[0] for pair in pairs) / n if n else None,
        "fenetre20": sum(pair[1] for pair in pairs) / n if n else None,
    }


def _reliability_preference(full_metrics, window_metrics):
    if not full_metrics["n"] or not window_metrics["n"]:
        return "indetermine"
    full_key = (full_metrics["brier"], full_metrics["logLoss"])
    window_key = (window_metrics["brier"], window_metrics["logLoss"])
    if window_key < full_key:
        return "fenetre20"
    if full_key < window_key:
        return "full"
    return "egalite"


def reliability_report(test):
    result = []
    for market in RELIABILITY_MARKETS:
        records = _market_records(test, "full", "fenetre20", market)
        full_metrics, window_metrics = paired_metric(records, "full", "fenetre20", issues=market["issues"])
        verdict = _paired_verdict_accuracy(records, market)
        result.append({
            "key": market["key"],
            "label": market["label"],
            "matches": len(records),
            "verdictMatches": verdict["n"],
            "status": "ok" if len(records) >= MIN_DEPLOY_TEST and verdict["n"] >= MIN_DEPLOY_TEST else "indetermine",
            "full": full_metrics,
            "fenetre20": window_metrics,
            "fullVerdictAccuracy": verdict["full"],
            "fenetre20VerdictAccuracy": verdict["fenetre20"],
            "fullCalibration": calibration_report(records, "full", issues=market["issues"]) if records else [],
            "fenetre20Calibration": calibration_report(records, "fenetre20", issues=market["issues"]) if records else [],
            "preferred": _reliability_preference(full_metrics, window_metrics),
        })
    return result


def complete_pair_match_count(records, config_a, config_b):
    count = 0
    for record in records:
        if all(
            valid_probability(probability_for_issue(record["probs"].get(config, {}), issue))
            for config in (config_a, config_b)
            for issue in BASE_ISSUES
        ):
            count += 1
    return count


def deployment_decision(records, test, selected):
    summary = {
        "recommendedConfig": "full",
        "candidateConfig": selected,
        "totalMatches": len(records),
        "testMatches": len(test),
    }
    if len(records) < MIN_DEPLOY_TOTAL or len(test) < MIN_DEPLOY_TEST:
        return {
            **summary,
            "status": "insufficient_data",
            "reason": f"Au moins {MIN_DEPLOY_TOTAL} prédictions settles au total et {MIN_DEPLOY_TEST} sur le test sont nécessaires.",
        }
    if selected == "full":
        return {**summary, "status": "stable", "reason": "La configuration full est conservée."}
    baseline, candidate = paired_metric(test, "full", selected, issues=BASE_ISSUES)
    if not baseline["n"]:
        return {
            **summary,
            "status": "insufficient_data",
            "reason": "Aucune paire commune disponible pour comparer la configuration candidate à full.",
        }
    candidate_matches = complete_pair_match_count(test, "full", selected)
    if candidate_matches < MIN_DEPLOY_TEST:
        return {
            **summary,
            "status": "insufficient_data",
            "reason": f"Au moins {MIN_DEPLOY_TEST} matchs avec probabilités complètes sur le test sont nécessaires pour cette configuration candidate.",
            "candidateTestMatches": candidate_matches,
        }
    improved = (
        candidate["brier"] <= baseline["brier"] - MIN_DEPLOY_BRIER_IMPROVEMENT
        and candidate["logLoss"] <= baseline["logLoss"]
    )
    return {
        **summary,
        "recommendedConfig": selected if improved else "full",
        "status": "validated" if improved else "not_retained",
        "candidateTestMatches": candidate_matches,
        "reason": (
            "La configuration candidate améliore Brier et ne dégrade pas Log Loss sur le test."
            if improved else
            "Le gain sur le test est insuffisant ; la configuration full est conservée."
        ),
        "baseline": baseline,
        "candidate": candidate,
    }


def _evolution_option(test, baseline_config, candidate_config):
    if baseline_config == candidate_config or candidate_config not in AUTO_EVOLUTION_CONFIGS:
        return None
    matches = complete_pair_match_count(test, baseline_config, candidate_config)
    if matches < MIN_DEPLOY_TEST:
        return None
    baseline, candidate = paired_metric(test, baseline_config, candidate_config, issues=BASE_ISSUES)
    if not baseline["n"] or not candidate["n"]:
        return None
    improved = (
        candidate["brier"] <= baseline["brier"] - MIN_DEPLOY_BRIER_IMPROVEMENT
        and candidate["logLoss"] <= baseline["logLoss"]
    )
    return {
        "fromConfig": baseline_config,
        "toConfig": candidate_config,
        "candidateTestMatches": matches,
        "baseline": baseline,
        "candidate": candidate,
        "deltaBrier": candidate["brier"] - baseline["brier"],
        "deltaLogLoss": candidate["logLoss"] - baseline["logLoss"],
        "improved": improved,
    }


def automatic_evolution_decision(records, test, selected, active_config="full"):
    summary = {
        "fromConfig": active_config,
        "toConfig": active_config,
        "selectedConfig": selected,
        "action": "none",
        "status": "insufficient_data",
        "totalMatches": len(records),
        "testMatches": len(test),
    }
    if len(records) < MIN_DEPLOY_TOTAL or len(test) < MIN_DEPLOY_TEST:
        return {
            **summary,
            "reason": f"Au moins {MIN_DEPLOY_TOTAL} prédictions settles au total et {MIN_DEPLOY_TEST} sur le test sont nécessaires.",
        }
    if active_config not in CONFIGS:
        return {**summary, "reason": "Configuration active inconnue ; aucune évolution automatique."}
    candidates = []
    if selected in AUTO_EVOLUTION_CONFIGS and selected != active_config:
        option = _evolution_option(test, active_config, selected)
        if option and option["improved"]:
            candidates.append(option)
    if active_config != "full":
        option = _evolution_option(test, active_config, "full")
        if option and option["improved"]:
            candidates.append(option)
    if not candidates:
        return {
            **summary,
            "status": "stable" if selected == active_config else "not_retained",
            "reason": "Aucune configuration ne présente un gain suffisant par rapport à la configuration active.",
        }
    best = min(
        candidates,
        key=lambda option: (
            option["candidate"]["brier"],
            option["candidate"]["logLoss"],
            option["toConfig"] == "full",
        ),
    )
    action = "rollback" if best["toConfig"] == "full" and active_config != "full" else "activate"
    return {
        **summary,
        "action": action,
        "status": "validated",
        "toConfig": best["toConfig"],
        "candidateTestMatches": best["candidateTestMatches"],
        "baseline": best["baseline"],
        "candidate": best["candidate"],
        "deltaBrier": best["deltaBrier"],
        "deltaLogLoss": best["deltaLogLoss"],
        "reason": (
            f"Retour arrière vers full validé : gain Brier et Log Loss non dégradé sur le test."
            if action == "rollback" else
            f"Activation automatique validée de {best['toConfig']} : gain Brier et Log Loss non dégradé sur le test."
        ),
    }


def _competition_tid(prediction, by_name):
    tid = prediction.get("competitionId")
    if tid is None:
        tid = by_name.get(prediction.get("competition") or prediction.get("league"))
    try:
        return int(tid)
    except (TypeError, ValueError):
        return None


def _is_odds_pair(pair, first, second):
    return isinstance(pair, dict) and pair.get(first) is not None and pair.get(second) is not None


def _has_odds_pair(odds, key, first, second):
    return _is_odds_pair(odds.get(key) if isinstance(odds, dict) else None, first, second)


def _has_over_under_odds(odds):
    if not isinstance(odds, dict):
        return False
    lines = odds.get("ouLines")
    if isinstance(lines, dict) and any(_is_odds_pair(pair, "Over", "Under") for pair in lines.values()):
        return True
    return _has_odds_pair(odds, "ou25", "Over", "Under")


def _has_exploitable_history(prediction):
    if not prediction.get("settled") or not isinstance(prediction.get("probs"), dict):
        return False
    kickoff = parse_timestamp(prediction.get("kickoff"))
    consulted = parse_timestamp(prediction.get("consultedAt") or prediction.get("recordedAt"))
    return (
        kickoff is not None
        and consulted is not None
        and consulted < kickoff
        and parse_score(prediction.get("finalScore")) is not None
    )


def coverage_report(predictions, competitions, snapshots=None):
    competitions = competitions or []
    by_name = {c.get("name"): int(c["tid"]) for c in competitions if c.get("name") and c.get("tid") is not None}
    rows = {
        int(c["tid"]): {
            "tid": int(c["tid"]), "name": c.get("name", ""), "predictions": 0, "settled": 0,
            "withOdds": 0, "withXg": 0, "withBookmakers": 0, "withComposition": 0, "snapshots": 0, "sofaSnapshots": 0,
            "withAbsences": 0, "with1X2": 0, "withBtts": 0, "withOverUnder": 0, "exploitable": 0,
            "unibetSnapshots": 0, "polymarketSnapshots": 0,
            "firstPrediction": None, "lastPrediction": None,
            "firstSnapshot": None, "lastSnapshot": None,
            "firstCollectedAt": None, "lastCollectedAt": None,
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
        odds = prediction.get("odds") or {}
        if prediction.get("bookmakers") or (isinstance(odds, dict) and odds.get("bookmakers")):
            row["withBookmakers"] += 1
        if prediction.get("composition"):
            row["withComposition"] += 1
        quality = prediction.get("dataQuality") if isinstance(prediction.get("dataQuality"), dict) else {}
        if (quality.get("homeXgCoverage") or 0) > 0 or (quality.get("awayXgCoverage") or 0) > 0:
            row["withXg"] += 1
        if isinstance(odds, dict) and all(odds.get(key) is not None for key in ("home", "draw", "away")):
            row["with1X2"] += 1
        if _has_odds_pair(odds, "btts", "Yes", "No"):
            row["withBtts"] += 1
        if _has_over_under_odds(odds):
            row["withOverUnder"] += 1
        composition = prediction.get("composition")
        absence = prediction.get("absenceImpact")
        has_composition_absences = isinstance(composition, dict) and (
            (composition.get("missingCount") or 0) > 0 or bool(composition.get("missingNames"))
        )
        has_absence_snapshot = isinstance(absence, dict) and bool(absence.get("players"))
        if has_composition_absences or has_absence_snapshot:
            row["withAbsences"] += 1
        if _has_exploitable_history(prediction):
            row["exploitable"] += 1
        consulted = parse_timestamp(
            prediction.get("consultedAt") or prediction.get("recordedAt") or prediction.get("retrievedAt")
        )
        if consulted is not None:
            row["firstCollectedAt"] = consulted if row["firstCollectedAt"] is None else min(row["firstCollectedAt"], consulted)
            row["lastCollectedAt"] = consulted if row["lastCollectedAt"] is None else max(row["lastCollectedAt"], consulted)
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
            row["firstCollectedAt"] = observed if row["firstCollectedAt"] is None else min(row["firstCollectedAt"], observed)
            row["lastCollectedAt"] = observed if row["lastCollectedAt"] is None else max(row["lastCollectedAt"], observed)
    result = []
    for row in rows.values():
        row["firstPrediction"] = iso_timestamp(row["firstPrediction"])
        row["lastPrediction"] = iso_timestamp(row["lastPrediction"])
        row["firstSnapshot"] = iso_timestamp(row["firstSnapshot"])
        row["lastSnapshot"] = iso_timestamp(row["lastSnapshot"])
        row["firstCollectedAt"] = iso_timestamp(row["firstCollectedAt"])
        row["lastCollectedAt"] = iso_timestamp(row["lastCollectedAt"])
        row["historicalStatus"] = (
            "exploitable" if row["exploitable"]
            else "données_insuffisantes" if row["predictions"] or row["snapshots"]
            else "aucune_donnée_locale"
        )
        row["coverageStatus"] = "données_locales" if row["predictions"] or row["snapshots"] else "aucune_donnée_locale"
        result.append(row)
    return {"competitions": result, "unmapped": unmapped, "unmappedSnapshots": unmapped_snapshots}


ADJUSTMENT_COMPARISONS = [
    ("saison", "Saison", "full", "sansSaison"),
    ("pondération", "Pondération", "full", "sansPondération"),
    ("dixon", "Dixon-Coles", "dixon", "poisson"),
    ("absences", "Absents", "avecAbsents", "full"),
    ("fenêtre20", "Fenêtre 20 pondérée", "fenetre20", "full"),
]


def _adjustment_comparison(test, key, label, with_config, without_config):
    matches = complete_pair_match_count(test, with_config, without_config)
    with_metrics, without_metrics = paired_metric(test, with_config, without_config, issues=BASE_ISSUES)
    has_metrics = bool(with_metrics["n"] and without_metrics["n"])
    delta_brier = without_metrics["brier"] - with_metrics["brier"] if has_metrics else None
    delta_log_loss = without_metrics["logLoss"] - with_metrics["logLoss"] if has_metrics else None
    improved = bool(
        has_metrics
        and delta_brier >= MIN_DEPLOY_BRIER_IMPROVEMENT
        and with_metrics["logLoss"] <= without_metrics["logLoss"]
    )
    sufficient = matches >= MIN_DEPLOY_TEST and has_metrics
    status = "indetermine" if not sufficient else "ameliore" if improved else "non_retenu"
    return {
        "key": key,
        "label": label,
        "withConfig": with_config,
        "withoutConfig": without_config,
        "matches": matches,
        "with": with_metrics,
        "without": without_metrics,
        "deltaBrier": delta_brier,
        "deltaLogLoss": delta_log_loss,
        "status": status,
        "reason": (
            "Gain Brier confirmé et Log Loss non dégradé."
            if status == "ameliore" else
            "Pas assez de matchs avec probabilités complètes pour conclure."
            if status == "indetermine" else
            "Gain Brier insuffisant ou Log Loss dégradé."
        ),
    }


def adjustment_analysis(test):
    if not test:
        return []
    return [
        _adjustment_comparison(test, key, label, with_config, without_config)
        for key, label, with_config, without_config in ADJUSTMENT_COMPARISONS
    ]


def build_backtest_report(predictions, competitions=None, snapshots=None, active_config="full"):
    records, invalid = prepare_records(predictions)
    prediction_audit = audit_predictions(predictions)
    coverage = coverage_report(predictions, competitions, snapshots)
    deployment = deployment_decision(records, [], "full")
    if len(records) < 4:
        return {
            "status": "insufficient_data",
            "reason": "Au moins 4 prédictions pré-match réglées sont nécessaires.",
            "validPredictions": len(records),
            "invalidPredictions": invalid,
            "predictionAudit": prediction_audit,
            "coverage": coverage,
            "deployment": deployment,
            "autoEvolution": automatic_evolution_decision(records, [], "full", active_config),
            "adjustmentAnalysis": adjustment_analysis([]),
            "marketReliability": [],
        }
    test_count = max(1, round(len(records) * 0.3))
    test_count = min(test_count, len(records) - 2)
    split = len(records) - test_count
    train, test = records[:split], records[split:]
    available = [
        config for config in CONFIGS
        if any(issues_for_probs(record["probs"].get(config, {})) for record in train)
    ]
    selection_metrics = complete_metric(train, available, BASE_ISSUES)
    selection = {config: values for config, values in selection_metrics.items() if values["n"]}
    if not selection:
        return {
            "status": "insufficient_data",
            "reason": "Les configurations du modèle sont indisponibles sur une base commune de la période d'apprentissage.",
            "validPredictions": len(records),
            "invalidPredictions": invalid,
            "predictionAudit": prediction_audit,
            "coverage": coverage,
            "deployment": deployment,
            "autoEvolution": automatic_evolution_decision(records, [], "full", active_config),
            "adjustmentAnalysis": adjustment_analysis([]),
            "marketReliability": [],
        }
    selected = min(selection, key=lambda config: (selection[config]["brier"], selection[config]["logLoss"], CONFIGS.index(config)))
    issues = set()
    for record in test:
        issues.update(issues_for_probs(record["probs"].get(selected, {})))
    sorted_issues = sorted(issues)
    model_values, market_values = paired_metric(test, selected, issues=sorted_issues, market_b=True)
    by_issue = {}
    for issue in sorted_issues:
        issue_model, issue_market = paired_metric(test, selected, issues=[issue], market_b=True)
        if issue_model["n"]:
            by_issue[issue] = {"model": issue_model, "market": issue_market}
    ablation = {}
    for config in CONFIGS:
        if config == selected:
            continue
        config_model, config_values = paired_metric(test, selected, config, issues=sorted_issues)
        if not config_model["n"]:
            continue
        ablation[config] = {
            "n": config_model["n"],
            "selected": config_model,
            "config": config_values,
            "deltaBrier": config_values["brier"] - config_model["brier"],
            "deltaLogLoss": config_values["logLoss"] - config_model["logLoss"],
            "preferred": config if (config_values["brier"], config_values["logLoss"]) < (config_model["brier"], config_model["logLoss"]) else "selected",
        }
    competition_names = {
        str(c.get("tid")): c.get("name", "") for c in competitions or []
        if c.get("tid") is not None
    }
    grouped = {}
    for record in test:
        key = str(record.get("competitionId") or record.get("competition") or "unknown")
        grouped.setdefault(key, []).append(record)
    by_competition = {}
    for key, group in grouped.items():
        competition_model, competition_market = paired_metric(group, selected, issues=sorted_issues, market_b=True)
        by_competition[key] = {
            "name": group[0].get("competition") or competition_names.get(key) or key,
            "count": len(group),
            "model": competition_model,
            "market": competition_market,
        }
    by_competition = dict(sorted(by_competition.items(), key=lambda item: item[1]["name"]))
    deployment = deployment_decision(records, test, selected)
    auto_evolution = automatic_evolution_decision(records, test, selected, active_config)
    return {
        "status": "ok",
        "method": "chronological_holdout_v2",
        "uncertaintyMethod": "IC95 approximatifs pour les pertes ; intervalle de Wilson pour le taux observé",
        "deployment": deployment,
        "autoEvolution": auto_evolution,
        "adjustmentAnalysis": adjustment_analysis(test),
        "marketReliability": reliability_report(test),
        "validPredictions": len(records),
        "invalidPredictions": invalid,
        "predictionAudit": prediction_audit,
        "train": {
            "count": len(train), "start": iso_timestamp(train[0]["kickoff"]), "end": iso_timestamp(train[-1]["kickoff"]),
        },
        "test": {
            "count": len(test), "start": iso_timestamp(test[0]["kickoff"]), "end": iso_timestamp(test[-1]["kickoff"]),
            "selectedConfig": selected,
            "selectionOnTrain": selection[selected],
            "model": model_values,
            "market": market_values,
            "byIssue": by_issue,
            "configs": {config: metric(test, config, issues=sorted_issues) for config in CONFIGS},
            "calibration": calibration_report(test, selected, sorted_issues, paired_market=True),
            "calibrationMarket": calibration_report(test, selected, sorted_issues, market=True, paired_market=True),
            "ablation": ablation,
            "byCompetition": by_competition,
            "byBookmaker": bookmaker_report(test, selected, sorted_issues),
        },
        "coverage": coverage,
    }
