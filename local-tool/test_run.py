"""Tests for local-tool/run.py that need no browser:  py -m unittest local-tool/test_run.py"""

import http.server
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import run  # noqa: E402

LATER = int(time.time()) + 86400


def ev(home, away, markets, start=LATER):
    return {"sport": "soccer", "home": home, "away": away, "startTime": start, "markets": markets}


class MergeTest(unittest.TestCase):
    def test_later_pages_add_and_replace_markets(self):
        acc = {}
        run.merge(acc, [ev("A", "B", [{"type": "1x2", "prices": {"1": 2, "X": 3, "2": 4}}])])
        run.merge(acc, [ev("A", "B", [{"type": "1x2", "prices": {"1": 2.1, "X": 3, "2": 4}},
                                      {"type": "totals", "line": 2.5, "prices": {"over": 1.9, "under": 1.9}}])])
        self.assertEqual(len(acc), 1)
        (e,) = acc.values()
        by = {m["type"]: m for m in e["markets"]}
        self.assertEqual(by["1x2"]["prices"]["1"], 2.1)
        self.assertIn("totals", by)

    def test_started_and_empty_events_are_dropped(self):
        acc = run.merge({}, [ev("A", "B", [{"type": "btts", "prices": {"yes": 1.8, "no": 2}}], start=int(time.time()) - 5),
                             ev("C", "D", [])])
        self.assertEqual(acc, {})


class ConfigTest(unittest.TestCase):
    def test_placeholders_and_disabled_sites_are_skipped(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "sites.json"
            p.write_text(json.dumps({"server": "https://x.example", "sites": [
                {"book": "Bets10", "platform": "obg", "url": "www.10057bets10.com/en/sportsbook/football"},
                {"book": "1xbet", "platform": "xbet", "url": "https://PASTE-1XBET-MIRROR/"},
                {"book": "hepbet", "platform": "betconstruct", "url": "https://hepbet1.com", "enabled": False},
            ]}))
            cfg = run.load_config(p)
        self.assertEqual([s["book"] for s in cfg["sites"]], ["bets10"])
        self.assertTrue(cfg["sites"][0]["url"].startswith("https://"))
        self.assertEqual(cfg["maxPagesPerSite"], 25)

    def test_example_config_is_valid(self):
        cfg = run.load_config(Path(__file__).resolve().parent / "sites.example.json")
        self.assertTrue(all(s["platform"] in {"obg", "xbet", "stake", "betconstruct", "digitain", "pronet", "betby", "betsolutions"}
                            for s in cfg["sites"]))


class UploadTest(unittest.TestCase):
    def test_posts_feed_with_key(self):
        got = {}

        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                got["path"] = self.path
                got["key"] = self.headers.get("X-Upload-Key")
                got["body"] = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                out = json.dumps({"ok": True, "events": len(got["body"]["events"])}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)

            def log_message(self, *a):
                pass

        srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            r = run.post_feed(f"http://127.0.0.1:{srv.server_port}/", "k123", "bets10",
                              [ev("A", "B", [{"type": "btts", "prices": {"yes": 1.8, "no": 2}}])], 1700000000000)
        finally:
            srv.shutdown()
        self.assertEqual(r["events"], 1)
        self.assertEqual(got["path"], "/api/feed/upload")
        self.assertEqual(got["key"], "k123")
        self.assertEqual(got["body"]["book"], "bets10")


if __name__ == "__main__":
    unittest.main()
