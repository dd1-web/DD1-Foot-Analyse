import unittest
from datetime import datetime, timedelta, timezone

import backtest


class BacktestTests(unittest.TestCase):
    def prediction(self, day, good_config="full", invalid=False):
        kickoff = (datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(days=day - 1)).timestamp()
        consulted = kickoff + 3600 if invalid else kickoff - 3600
        good = {
            "home": 0.8, "draw": 0.1, "away": 0.1, "over25": 0.8, "btts": 0.8,
            "ou": {
                "1.5": {"over": 0.9, "under": 0.1},
                "2.5": {"over": 0.8, "under": 0.2},
                "3.5": {"over": 0.6, "under": 0.4},
            },
        }
        bad = {
            "home": 0.1, "draw": 0.1, "away": 0.8, "over25": 0.2, "btts": 0.2,
            "ou": {
                "1.5": {"over": 0.1, "under": 0.9},
                "2.5": {"over": 0.2, "under": 0.8},
                "3.5": {"over": 0.4, "under": 0.6},
            },
        }
        probs = {
            config: dict(good if config == good_config else bad)
            for config in backtest.CONFIGS
        }
        observed = datetime.fromtimestamp(consulted, tz=timezone.utc).isoformat()
        return {
            "eventId": day,
            "kickoff": kickoff,
            "consultedAt": datetime.fromtimestamp(consulted, tz=timezone.utc).isoformat(),
            "finalScore": "2–1",
            "settled": True,
            "probs": probs,
            "competition": "Premier League",
            "competitionId": 17,
            "dataQuality": {"homeXgCoverage": 1, "awayXgCoverage": 1},
            "odds": {
                "observedAt": observed,
                "home": 2.0, "draw": 3.0, "away": 4.0,
                "ou25": {"Over": 1.8, "Under": 2.0},
                "ouLines": {
                    "1.5": {"Over": 1.2, "Under": 3.0},
                    "2.5": {"Over": 1.8, "Under": 2.0},
                    "3.5": {"Over": 3.0, "Under": 1.2},
                },
                "btts": {"Yes": 1.7, "No": 2.1},
            },
        }

    def test_chronological_selection_does_not_use_test_outcomes(self):
        predictions = [self.prediction(day, "full" if day <= 4 else "poisson") for day in range(1, 7)]
        predictions.append(self.prediction(7, invalid=True))
        report = backtest.build_backtest_report(predictions, [{"tid": 17, "name": "Premier League"}])
        self.assertEqual(report["status"], "ok")
        self.assertEqual(report["test"]["selectedConfig"], "full")
        self.assertEqual(report["train"]["count"], 4)
        self.assertEqual(report["test"]["count"], 2)
        self.assertLess(report["train"]["end"], report["test"]["start"])
        self.assertEqual(report["invalidPredictions"], 1)
        self.assertEqual(report["coverage"]["competitions"][0]["licenceStatus"], "à_valider_manuellement")

    def test_insufficient_data_is_explicit(self):
        report = backtest.build_backtest_report([])
        self.assertEqual(report["status"], "insufficient_data")
        self.assertIn("reason", report)

    def test_prediction_audit_identifies_temporal_anomalies(self):
        valid = self.prediction(1)
        late = self.prediction(2, invalid=True)
        missing = self.prediction(3)
        missing["consultedAt"] = None
        audit = backtest.audit_predictions([valid, late, missing])
        self.assertEqual(audit["total"], 3)
        self.assertEqual(audit["valid"], 1)
        self.assertEqual(audit["invalid"], 2)
        self.assertEqual(audit["postKickoff"], 1)
        self.assertEqual(audit["missingTimestamps"], 1)
        self.assertEqual(audit["details"][0]["eventId"], 2)
        self.assertEqual(audit["details"][0]["reasons"], ["apres_coup_envoi"])
        self.assertEqual(audit["details"][1]["eventId"], 3)
        self.assertEqual(audit["details"][1]["reasons"], ["consultation_manquante"])
        report = backtest.build_backtest_report([valid, late, missing])
        self.assertEqual(report["predictionAudit"]["invalid"], 2)

    def test_market_odds_after_kickoff_are_excluded(self):
        prediction = self.prediction(1)
        kickoff = prediction["kickoff"]
        prediction["odds"]["observedAt"] = datetime.fromtimestamp(kickoff + 1, tz=timezone.utc).isoformat()
        self.assertIsNone(backtest.market_probability(prediction["odds"], "home", kickoff))

    def test_coverage_links_snapshots_to_competitions(self):
        predictions = [self.prediction(1), self.prediction(2)]
        snapshots = [
            {"eventId": 1, "competitionId": 17, "ts": 100, "odds": {"home": 2}, "unibet": {"home": 2}, "poly": {"home": 2}},
            {"eventId": 2, "ts": 200, "odds": {"home": 2}},
            {"eventId": 999, "ts": 300, "odds": {"home": 2}},
        ]
        report = backtest.coverage_report(predictions, [{"tid": 17, "name": "Premier League"}], snapshots)
        row = report["competitions"][0]
        self.assertEqual(row["predictions"], 2)
        self.assertEqual(row["snapshots"], 2)
        self.assertEqual(row["sofaSnapshots"], 2)
        self.assertEqual(row["unibetSnapshots"], 1)
        self.assertEqual(row["polymarketSnapshots"], 1)
        self.assertEqual(report["unmappedSnapshots"], 1)
        self.assertEqual(row["coverageStatus"], "données_locales")

    def test_coverage_measures_fields_and_exploitable_history(self):
        prediction = self.prediction(1)
        prediction["composition"] = {"missingCount": 1, "missingNames": ["Absent"]}
        prediction["absenceImpact"] = {"players": [{"name": "Absent"}]}
        row = backtest.coverage_report([prediction], [{"tid": 17, "name": "Premier League"}])["competitions"][0]
        self.assertEqual(row["withAbsences"], 1)
        self.assertEqual(row["with1X2"], 1)
        self.assertEqual(row["withBtts"], 1)
        self.assertEqual(row["withOverUnder"], 1)
        self.assertEqual(row["exploitable"], 1)
        self.assertEqual(row["historicalStatus"], "exploitable")
        self.assertIsNotNone(row["lastCollectedAt"])

        late = self.prediction(2, invalid=True)
        late_row = backtest.coverage_report([late], [{"tid": 17, "name": "Premier League"}])["competitions"][0]
        self.assertEqual(late_row["exploitable"], 0)
        self.assertEqual(late_row["historicalStatus"], "données_insuffisantes")

        snapshot_row = backtest.coverage_report(
            [], [{"tid": 17, "name": "Premier League"}],
            [{"eventId": 99, "competitionId": 17, "ts": 1767225600}],
        )["competitions"][0]
        self.assertEqual(snapshot_row["historicalStatus"], "données_insuffisantes")

    def test_validation_metrics_use_paired_samples_and_uncertainty(self):
        predictions = [self.prediction(day, "full" if day <= 4 else "poisson") for day in range(1, 7)]
        predictions[4]["odds"] = {}
        predictions[5]["probs"]["poisson"]["home"] = None
        report = backtest.build_backtest_report(predictions, [{"tid": 17, "name": "Premier League"}])
        test = report["test"]
        self.assertEqual(test["model"]["n"], test["market"]["n"])
        self.assertEqual(sum(b["n"] for b in test["calibration"]), test["model"]["n"])
        self.assertEqual(sum(b["n"] for b in test["calibrationMarket"]), test["market"]["n"])
        self.assertEqual(len(test["calibration"]), 5)
        self.assertIn("17", test["byCompetition"])
        for entry in test["ablation"].values():
            self.assertEqual(entry["n"], entry["selected"]["n"])
            self.assertEqual(entry["n"], entry["config"]["n"])
        self.assertIsNotNone(test["model"]["brierCi95"][0])

    def test_bookmaker_metrics_and_timestamps(self):
        prediction = self.prediction(1)
        observed = prediction["odds"]["observedAt"]
        prediction["odds"]["bookmakersObservedAt"] = observed
        prediction["odds"]["bookmakers"] = {
            "winamax_fr": {
                "title": "Winamax", "home": 2.1, "draw": 3.2, "away": 4.2,
                "over": 1.9, "under": 2.1, "line": 2.5, "updated": observed,
            }
        }
        records, _ = backtest.prepare_records([prediction])
        record = records[0]
        probability = backtest.market_probability(
            record["odds"], "home", record["kickoff"], bookmaker="winamax_fr",
        )
        self.assertAlmostEqual(probability, backtest.normalised_probabilities([2.1, 3.2, 4.2])[0])
        report = backtest.bookmaker_report(records, "full", issues=["home"])
        self.assertIn("winamax_fr", report)
        self.assertEqual(report["winamax_fr"]["model"]["n"], 1)
        coverage = backtest.coverage_report([prediction], [{"tid": 17, "name": "Premier League"}])
        self.assertEqual(coverage["competitions"][0]["withBookmakers"], 1)
        self.assertEqual(coverage["competitions"][0]["withComposition"], 0)
        prediction["composition"] = {
            "confirmed": True,
            "missingCount": 1,
            "missingNames": ["Joueur absent"],
            "homeFormation": "4-3-3",
            "awayFormation": "4-4-2",
        }
        coverage = backtest.coverage_report([prediction], [{"tid": 17, "name": "Premier League"}])
        self.assertEqual(coverage["competitions"][0]["withComposition"], 1)
        record["odds"]["bookmakers"]["winamax_fr"]["updated"] = datetime.fromtimestamp(
            record["kickoff"] + 1, tz=timezone.utc,
        ).isoformat()
        self.assertIsNone(backtest.market_probability(
            record["odds"], "home", record["kickoff"], bookmaker="winamax_fr",
        ))

    def test_backtest_keeps_low_probability_predictions_without_bets(self):
        prediction = self.prediction(1)
        prediction["probs"]["full"]["home"] = 0.44
        prediction["probs"]["full"]["over25"] = 0.56
        records, invalid = backtest.prepare_records([prediction])
        self.assertEqual(invalid, 0)
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["probs"]["full"]["home"], 0.44)
        self.assertEqual(records[0]["probs"]["full"]["over25"], 0.56)
        report = backtest.build_backtest_report([prediction])
        self.assertEqual(report["validPredictions"], 1)

    def test_deployment_requires_minimum_history(self):
        self.assertEqual(backtest.MIN_DEPLOY_TOTAL, 500)
        self.assertEqual(backtest.MIN_DEPLOY_TEST, 150)
        predictions = [self.prediction(day, "full") for day in range(1, 500)]
        report = backtest.build_backtest_report(predictions, [{"tid": 17, "name": "Premier League"}])
        self.assertEqual(report["deployment"]["status"], "insufficient_data")
        self.assertEqual(report["deployment"]["recommendedConfig"], "full")

    def test_deployment_requires_validated_improvement(self):
        validated = backtest.build_backtest_report(
            [self.prediction(day, "poisson") for day in range(1, 501)],
            [{"tid": 17, "name": "Premier League"}],
        )
        self.assertEqual(validated["test"]["selectedConfig"], "poisson")
        self.assertEqual(validated["deployment"]["status"], "validated")
        self.assertEqual(validated["deployment"]["recommendedConfig"], "poisson")
        not_retained = backtest.build_backtest_report(
            [self.prediction(day, "poisson" if day <= 350 else "full") for day in range(1, 501)],
            [{"tid": 17, "name": "Premier League"}],
        )
        self.assertEqual(not_retained["test"]["selectedConfig"], "poisson")
        self.assertEqual(not_retained["deployment"]["status"], "not_retained")
        self.assertEqual(not_retained["deployment"]["recommendedConfig"], "full")

    def test_deployment_requires_complete_candidate_matches(self):
        predictions = [self.prediction(day, "avecAbsents") for day in range(1, 501)]
        records, _ = backtest.prepare_records(predictions)
        test = records[-150:]
        test[0]["probs"]["avecAbsents"] = {}
        decision = backtest.deployment_decision(records, test, "avecAbsents")
        self.assertEqual(decision["status"], "insufficient_data")
        self.assertEqual(decision["candidateTestMatches"], 149)
    def test_automatic_evolution_activates_validated_candidate(self):
        predictions = [self.prediction(day, "poisson") for day in range(1, 501)]
        report = backtest.build_backtest_report(
            predictions, [{"tid": 17, "name": "Premier League"}], active_config="full",
        )
        decision = report["autoEvolution"]
        self.assertEqual(report["test"]["selectedConfig"], "poisson")
        self.assertEqual(decision["status"], "validated")
        self.assertEqual(decision["action"], "activate")
        self.assertEqual(decision["fromConfig"], "full")
        self.assertEqual(decision["toConfig"], "poisson")

    def test_automatic_evolution_rolls_back_degraded_active_config(self):
        predictions = [self.prediction(day, "full") for day in range(1, 501)]
        report = backtest.build_backtest_report(
            predictions, [{"tid": 17, "name": "Premier League"}], active_config="poisson",
        )
        decision = report["autoEvolution"]
        self.assertEqual(decision["status"], "validated")
        self.assertEqual(decision["action"], "rollback")
        self.assertEqual(decision["fromConfig"], "poisson")
        self.assertEqual(decision["toConfig"], "full")

    def test_automatic_evolution_requires_data_and_supports_absences(self):
        insufficient = backtest.build_backtest_report([self.prediction(1)], active_config="full")
        self.assertEqual(insufficient["autoEvolution"]["action"], "none")
        self.assertEqual(insufficient["autoEvolution"]["status"], "insufficient_data")

        predictions = [self.prediction(day, "avecAbsents") for day in range(1, 501)]
        activated = backtest.build_backtest_report(
            predictions, [{"tid": 17, "name": "Premier League"}], active_config="full",
        )
        self.assertEqual(activated["autoEvolution"]["action"], "activate")
        self.assertEqual(activated["autoEvolution"]["toConfig"], "avecAbsents")
        self.assertEqual(activated["autoEvolution"]["status"], "validated")

        stable = backtest.build_backtest_report(
            predictions, [{"tid": 17, "name": "Premier League"}], active_config="avecAbsents",
        )
        self.assertEqual(stable["autoEvolution"]["action"], "none")
        self.assertEqual(stable["autoEvolution"]["status"], "stable")
        self.assertEqual(stable["autoEvolution"]["toConfig"], "avecAbsents")

    def test_fenetre20_can_be_validated_automatically(self):
        predictions = [self.prediction(day, "fenetre20") for day in range(1, 501)]
        report = backtest.build_backtest_report(predictions, active_config="full")
        self.assertEqual(report["test"]["selectedConfig"], "fenetre20")
        self.assertEqual(report["autoEvolution"]["action"], "activate")
        self.assertEqual(report["autoEvolution"]["toConfig"], "fenetre20")
        analysis = {item["key"]: item for item in report["adjustmentAnalysis"]}
        self.assertEqual(analysis["fenêtre20"]["status"], "ameliore")
        reliability = {item["key"]: item for item in report["marketReliability"]}
        self.assertEqual(reliability["1x2"]["preferred"], "fenetre20")
        self.assertEqual(reliability["1x2"]["fullVerdictAccuracy"], 0)
        self.assertEqual(reliability["1x2"]["fenetre20VerdictAccuracy"], 1)

    def test_market_reliability_uses_paired_test_records(self):
        predictions = [self.prediction(day, "full") for day in range(1, 501)]
        report = backtest.build_backtest_report(predictions)
        reliability = {item["key"]: item for item in report["marketReliability"]}
        self.assertEqual(set(reliability), {"1x2", "btts", "ou_1.5", "ou_2.5"})
        for item in reliability.values():
            self.assertEqual(item["matches"], 150)
            self.assertEqual(item["verdictMatches"], 150)
            self.assertEqual(item["status"], "ok")
            self.assertEqual(item["preferred"], "full")
            self.assertEqual(item["fullVerdictAccuracy"], 1)
            self.assertEqual(item["fenetre20VerdictAccuracy"], 0)
            self.assertEqual(len(item["fullCalibration"]), 5)
            self.assertEqual(len(item["fenetre20Calibration"]), 5)
        small_report = backtest.build_backtest_report(predictions[:6])
        self.assertTrue(all(item["status"] == "indetermine" for item in small_report["marketReliability"]))

    def test_adjustment_analysis_compares_each_axes_with_paired_validation(self):
        predictions = [self.prediction(day, "full") for day in range(1, 501)]
        records, _ = backtest.prepare_records(predictions)
        report = backtest.build_backtest_report(predictions)
        self.assertEqual(len(report["adjustmentAnalysis"]), 5)

        analysis = {item["key"]: item for item in report["adjustmentAnalysis"]}
        self.assertEqual(analysis["saison"]["status"], "ameliore")
        self.assertEqual(analysis["pondération"]["status"], "ameliore")
        self.assertEqual(analysis["dixon"]["status"], "non_retenu")
        self.assertEqual(analysis["absences"]["status"], "non_retenu")
        self.assertEqual(analysis["saison"]["matches"], 150)
        self.assertGreater(analysis["saison"]["deltaBrier"], 0)
        self.assertLessEqual(analysis["saison"]["with"]["logLoss"], analysis["saison"]["without"]["logLoss"])

        small_sample = backtest.adjustment_analysis(records[:6])
        self.assertTrue(all(item["status"] == "indetermine" for item in small_sample))

        absence_predictions = [self.prediction(day, "avecAbsents") for day in range(1, 501)]
        absence_records, _ = backtest.prepare_records(absence_predictions)
        absence_analysis = {
            item["key"]: item for item in backtest.adjustment_analysis(absence_records[-150:])
        }
        self.assertEqual(absence_analysis["absences"]["status"], "ameliore")
        self.assertGreater(absence_analysis["absences"]["deltaBrier"], 0)


if __name__ == "__main__":
    unittest.main()
