import importlib.util
import csv
import io
import json
import os
import tempfile
import time
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]


class ServerBackoffTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data_dir = tempfile.TemporaryDirectory()
        cls.previous_data_dir = os.environ.get("DD1_DATA_DIR")
        os.environ["DD1_DATA_DIR"] = cls.data_dir.name
        spec = importlib.util.spec_from_file_location(
            "dd1_server_under_test", ROOT / "server.py"
        )
        cls.server = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.server)

    @classmethod
    def tearDownClass(cls):
        if cls.previous_data_dir is None:
            os.environ.pop("DD1_DATA_DIR", None)
        else:
            os.environ["DD1_DATA_DIR"] = cls.previous_data_dir
        cls.data_dir.cleanup()

    def setUp(self):
        self.server._UPSTREAM_BACKOFF.clear()

    def test_refresh_minimum(self):
        self.assertEqual(self.server._refresh_seconds(60), 600)
        self.assertEqual(self.server._refresh_seconds(1200), 1200)
        self.assertEqual(self.server._refresh_seconds("invalid"), 600)

    def test_fetch_url_backoff(self):
        calls = []

        def blocked(req, timeout):
            calls.append(req.full_url)
            raise urllib.error.HTTPError(req.full_url, 403, "blocked", {}, None)

        with patch.object(self.server, "USER_AGENTS", ["test-agent"]), patch.object(
            self.server.urllib.request, "urlopen", blocked
        ):
            with self.assertRaises(self.server.UpstreamBackoffError):
                self.server._fetch_url("https://www.sofascore.com/api/v1/test")
            self.assertEqual(len(calls), 1)
            with self.assertRaises(self.server.UpstreamBackoffError):
                self.server._fetch_url("https://www.sofascore.com/api/v1/test")
            self.assertEqual(len(calls), 1)

    def test_odds_fetch_backoff(self):
        calls = []

        def blocked(req, timeout):
            calls.append(req.full_url)
            raise urllib.error.HTTPError(req.full_url, 403, "blocked", {}, None)

        url = "https://api.the-odds-api.com/v4/test"
        with patch.object(self.server.urllib.request, "urlopen", blocked):
            with self.assertRaises(urllib.error.HTTPError):
                self.server._odds_fetch(url)
            with self.assertRaises(self.server.UpstreamBackoffError):
                self.server._odds_fetch(url)
        self.assertEqual(len(calls), 1)

    def test_success_clears_backoff(self):
        key = "www.sofascore.com"
        self.server._UPSTREAM_BACKOFF[key] = (time.time() - 1, 1)

        class Response:
            status = 200
            headers = {}

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self):
                return b'{"ok":true}'

        with patch.object(
            self.server.urllib.request, "urlopen", lambda req, timeout: Response()
        ):
            status, _, body = self.server._fetch_url(
                "https://www.sofascore.com/api/v1/test"
            )
        self.assertEqual(status, 200)
        self.assertEqual(body, b'{"ok":true}')
        self.assertNotIn(key, self.server._UPSTREAM_BACKOFF)

    def test_snapshot_size_budget(self):
        now = time.time()
        rows = [{"ts": now - index, "payload": "x" * 100} for index in range(5)]
        target = Path(self.data_dir.name) / "budget.jsonl"
        with patch.object(self.server, "SNAPSHOT_FILE", target), patch.object(
            self.server, "SNAPSHOT_MAX_BYTES", 250
        ):
            kept = self.server.prune_snapshots(rows)
        self.assertLess(len(kept), len(rows))
        self.assertLessEqual(target.stat().st_size, 250)
        self.assertGreaterEqual(kept[-1]["ts"], kept[0]["ts"])

    def test_competitions_config_is_shared(self):
        config = json.loads((ROOT / "competitions.json").read_text(encoding="utf-8"))
        ids = [int(c["tid"]) for c in config]
        self.assertEqual(len(ids), len(set(ids)))
        enabled = [int(c["tid"]) for c in config if c.get("enabled", True)]
        self.assertEqual(self.server.LEAGUE_IDS, enabled)
        for competition in config:
            tid = int(competition["tid"])
            self.assertTrue(competition["name"])
            self.assertEqual(self.server.SOFA_TO_ODDS_SPORT[tid], competition["oddsSport"])
            self.assertEqual(self.server.KAMBI_PATHS[tid], competition["kambiPath"])

    def test_bets_post_preserves_active_model_config(self):
        body = json.dumps({"settings": {"activeModelConfig": "poisson"}, "bets": []}).encode()
        handler = object.__new__(self.server.Handler)
        handler.rfile = io.BytesIO(body)
        handler.headers = {"Content-Length": str(len(body))}
        handler._send = lambda *args: None
        target = Path(self.data_dir.name) / "bets-model-config.json"
        with patch.object(self.server, "BETS_FILE", target):
            handler.handle_bets_post()
        saved = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(saved["settings"]["activeModelConfig"], "poisson")
        body = json.dumps({"settings": {"activeModelConfig": "invalid"}, "bets": []}).encode()
        handler.rfile = io.BytesIO(body)
        handler.headers = {"Content-Length": str(len(body))}
        with patch.object(self.server, "BETS_FILE", target):
            handler.handle_bets_post()
        saved = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(saved["settings"]["activeModelConfig"], "full")

    def test_bets_post_preserves_auto_evolution_settings(self):
        history = [{"at": "2026-01-01T00:00:00Z", "from": "full", "to": "poisson"}]
        body = json.dumps({
            "settings": {
                "activeModelConfig": "avecAbsents",
                "autoEvolution": False,
                "modelEvolution": history,
                "activeModelValidation": {"config": "avecAbsents", "status": "validated", "at": "2026-01-01T00:00:00Z"},
            },
            "bets": [],
        }).encode()
        handler = object.__new__(self.server.Handler)
        handler.rfile = io.BytesIO(body)
        handler.headers = {"Content-Length": str(len(body))}
        handler._send = lambda *args: None
        target = Path(self.data_dir.name) / "bets-auto-evolution.json"
        with patch.object(self.server, "BETS_FILE", target):
            handler.handle_bets_post()
        saved = json.loads(target.read_text(encoding="utf-8"))
        self.assertFalse(saved["settings"]["autoEvolution"])
        self.assertEqual(saved["settings"]["modelEvolution"], history)
        self.assertEqual(saved["settings"]["activeModelValidation"]["config"], "avecAbsents")

    def test_csv_includes_ou_line(self):
        body = self.server.bets_to_csv({"bets": [{
            "market": "ou", "line": 1.5, "selection": "over", "label": "Plus de 1,5 buts",
            "odd": 1.8, "stake": 10, "eventId": 1,
        }]})
        self.assertIn("Over/Under 1,5", body)

    def test_csv_bets_include_model_and_bookmaker_traceability(self):
        body = self.server.bets_to_csv({"bets": [{
            "eventId": 1, "match": "Home vs Away", "market": "1x2", "selection": "1",
            "modelActive": "avecAbsents", "modelVersion": "xg-poisson-1.1-absences",
            "modelConfig": {"activeConfig": "avecAbsents", "window": 5},
            "odds": {
                "source": "SofaScore", "observedAt": "2026-01-01T00:00:00Z",
                "bookmakersObservedAt": "2026-01-01T00:01:00Z",
                "bookmakers": {"winamax_fr": {"home": 2.1, "line": 2.5}},
            },
            "composition": {"confirmed": True, "missingNames": ["Absent"]},
            "absenceImpact": {"status": "validated"},
        }]})
        rows = list(csv.reader(io.StringIO(body), delimiter=";"))
        header, row = rows[0], rows[1]
        self.assertEqual(row[header.index("modele_config")], "avecAbsents")
        self.assertIn("winamax_fr", row[header.index("bookmakers")])
        self.assertEqual(row[header.index("bookmakers_observees")], "2026-01-01T00:01:00Z")
        self.assertIn("Absent", row[header.index("composition")])
        self.assertIn("validated", row[header.index("absence_modele")])

    def test_csv_predictions_include_probabilities_and_snapshots(self):
        body = self.server.predictions_to_csv({"predictions": [{
            "eventId": 2, "home": "Home", "away": "Away", "kickoff": 1767225600,
            "consultedAt": "2025-12-31T23:00:00Z", "settled": False,
            "modelConfig": {"activeConfig": "full"}, "modelVersion": "xg-poisson-1.1-absences",
            "probs": {"full": {"home": 0.5, "draw": 0.2, "away": 0.3}},
            "odds": {"bookmakers": {"pinnacle": {"home": 2.0}}},
            "absenceImpact": {"status": "not_required"},
        }]})
        rows = list(csv.reader(io.StringIO(body), delimiter=";"))
        header, row = rows[0], rows[1]
        self.assertEqual(row[header.index("event_id")], "2")
        self.assertIn("full", row[header.index("probas_modele")])
        self.assertIn("pinnacle", row[header.index("bookmakers")])
        self.assertIn("not_required", row[header.index("absence_modele")])

    def import_record(self, event_id=1, **changes):
        record = {
            "eventId": event_id,
            "home": "Home",
            "away": "Away",
            "kickoff": 2000,
            "consultedAt": 1000,
            "settled": True,
            "finalScore": "2–1",
            "probs": {"full": {"home": 0.5, "draw": 0.2, "away": 0.3}},
        }
        record.update(changes)
        return record

    def test_prediction_import_validates_dates_scores_and_probabilities(self):
        self.assertEqual(self.server.validate_prediction_import(self.import_record())["eventId"], 1)
        for changes in (
            {"consultedAt": 3000},
            {"probs": {}},
            {"probs": {"full": {"home": 1.5}}},
            {"finalScore": "invalid"},
        ):
            with self.subTest(changes=changes):
                with self.assertRaises(ValueError):
                    self.server.validate_prediction_import(self.import_record(**changes))
        template = json.loads((ROOT / "import_predictions_template.json").read_text(encoding="utf-8"))
        self.assertEqual(template["predictions"], [])
        self.assertIn("full", template["example"]["probs"])

    def test_merge_prediction_import_preserves_existing_and_skips_duplicates(self):
        existing = [self.import_record(1)]
        incoming = [
            self.import_record(1),
            self.import_record(2),
            self.import_record(3, consultedAt=4000),
        ]
        merged, stats = self.server.merge_prediction_import(existing, incoming)
        self.assertEqual([item["eventId"] for item in merged], [1, 2])
        self.assertEqual(stats["imported"], 1)
        self.assertEqual(stats["duplicates"], 1)
        self.assertEqual(stats["invalid"], 1)
        self.assertEqual(merged[0], existing[0])

    def test_predictions_import_handler_merges_and_backs_up(self):
        existing = self.import_record(1)
        body = json.dumps({"predictions": [self.import_record(1), self.import_record(2)]}).encode()
        handler = object.__new__(self.server.Handler)
        handler.rfile = io.BytesIO(body)
        handler.headers = {"Content-Length": str(len(body))}
        responses = []
        handler._send = lambda status, content_type, payload: responses.append((status, json.loads(payload)))
        target = Path(self.data_dir.name) / "predictions-import.json"
        target.write_text(json.dumps({"predictions": [existing]}), encoding="utf-8")
        with patch.object(self.server, "PREDICTIONS_FILE", target):
            handler.handle_predictions_import()
        saved = json.loads(target.read_text(encoding="utf-8"))
        backup = json.loads(target.with_name(target.name + ".bak").read_text(encoding="utf-8"))
        self.assertEqual([item["eventId"] for item in saved["predictions"]], [1, 2])
        self.assertEqual(backup["predictions"], [existing])
        self.assertEqual(responses[0][0], 200)
        self.assertEqual(responses[0][1]["imported"], 1)
        self.assertEqual(responses[0][1]["duplicates"], 1)

    def test_predictions_csv_roundtrip_preserves_import_data(self):
        record = self.import_record(7)
        record.update({
            "kickoff": 1767225600,
            "consultedAt": "2025-12-31T23:00:00Z",
            "competition": "Premier League",
            "modelConfig": {"activeConfig": "full", "window": 5},
            "modelVersion": "test-version",
            "dataQuality": {"homeXgCoverage": 5, "awayXgCoverage": 5, "homeMatches": 5, "awayMatches": 5},
            "composition": {"confirmed": True, "missingNames": []},
            "absenceImpact": {"status": "not_required"},
            "odds": {
                "observedAt": "2025-12-31T23:00:00Z",
                "home": 2.0,
                "bookmakers": {"pinnacle": {"home": 2.1}},
                "bookmakersObservedAt": "2025-12-31T23:01:00Z",
            },
        })
        body = self.server.predictions_to_csv({"predictions": [record]})
        records, errors = self.server.predictions_from_csv(body)
        self.assertEqual(errors, [])
        self.assertEqual(len(records), 1)
        parsed = records[0]
        self.assertEqual(parsed["eventId"], 7)
        self.assertEqual(parsed["probs"]["full"]["home"], 0.5)
        self.assertEqual(parsed["dataQuality"]["homeMatches"], 5)
        self.assertEqual(parsed["odds"]["bookmakers"]["pinnacle"]["home"], 2.1)
        self.assertEqual(parsed["odds"]["bookmakersObservedAt"], "2025-12-31T23:01:00Z")
        self.assertEqual(
            self.server.backtest.parse_timestamp(parsed["consultedAt"]),
            self.server.backtest.parse_timestamp(record["consultedAt"]),
        )
        merged, stats = self.server.merge_prediction_import([], records)
        self.assertEqual(stats["imported"], 1)
        self.assertEqual(len(merged), 1)

    def test_predictions_csv_reports_invalid_json_cells(self):
        body = self.server.predictions_to_csv({"predictions": [self.import_record(8)]})
        rows = list(csv.reader(io.StringIO(body), delimiter=";"))
        rows[1][rows[0].index("probas_modele")] = "{invalid"
        output = io.StringIO()
        csv.writer(output, delimiter=";").writerows(rows)
        records, errors = self.server.predictions_from_csv(output.getvalue())
        self.assertEqual(records, [])
        self.assertEqual(len(errors), 1)
        self.assertIn("JSON", errors[0]["reason"])

    def test_predictions_import_handler_accepts_csv(self):
        body = self.server.predictions_to_csv({"predictions": [self.import_record(9)]}).encode()
        handler = object.__new__(self.server.Handler)
        handler.rfile = io.BytesIO(body)
        handler.headers = {"Content-Length": str(len(body)), "Content-Type": "text/csv; charset=utf-8"}
        responses = []
        handler._send = lambda status, content_type, payload: responses.append((status, json.loads(payload)))
        target = Path(self.data_dir.name) / "predictions-import-csv.json"
        with patch.object(self.server, "PREDICTIONS_FILE", target):
            handler.handle_predictions_import()
        saved = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(saved["predictions"][0]["eventId"], 9)
        self.assertEqual(responses[0][0], 200)
        self.assertEqual(responses[0][1]["imported"], 1)

    def test_odds_payload_metadata(self):
        payload = self.server.build_odds_payload("Home", "Away", "", None)
        self.assertEqual(payload["source"], "The Odds API")
        self.assertIn("observed_at", payload)
        self.assertTrue(payload["observed_at"])


if __name__ == "__main__":
    unittest.main()
