"""Offline coverage of the API panel's production path, using disposable keys and fixtures."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qsl, urlsplit

import api_settings
import background
import download
from test_archive import page, Response
from test_background import Articles


class ApiRuntimeTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.folder = Path(work.name)
        self.root = self.folder / "test-archive"
        self.marker = "offline-key-not-valid-054123"
        self.enterContext(patch.dict(os.environ, LOCALAPPDATA=work.name, HUIJI_API_KEY="",
                                     GTNH_WIKI_DUMP_URL="https://example.invalid/other.xml"))
        self.request = self.enterContext(patch.object(download, "request", side_effect=AssertionError("network")))
        self.progress = []

    def start(self, **changes):
        args = dict(api_key=self.marker, max_requests=20, interval=2, progress=self.progress.append)
        result = background.run(self.root, **{**args, **changes})
        self.assertNotIn(self.marker, str(self.progress))
        for p in self.root.rglob("*"):
            if p.is_file():
                self.assertNotIn(self.marker.encode(), p.read_bytes())
        return result

    @unittest.skipUnless(os.name == "nt", "Windows DPAPI")
    def test_current_user_key_roundtrip_precedence_and_clear(self):
        self.assertEqual(api_settings.load_key(), "")
        api_settings.save_key(self.marker)
        p = api_settings.key_path()
        self.assertTrue(p.is_relative_to(self.folder))
        self.assertNotIn(self.marker.encode(), p.read_bytes())
        self.assertEqual(api_settings.load_key(), self.marker)
        with patch.dict(os.environ, HUIJI_API_KEY="other-key"):
            self.assertEqual(api_settings.load_key(), "other-key")
        with self.assertRaises(ValueError):
            api_settings.save_key("line\nbreak")
        self.assertEqual(api_settings.load_key(), self.marker)
        api_settings.save_key("")
        self.assertFalse(p.exists())

    def test_silent_panel_mode_requires_explicit_flag(self):
        args = ["--store", str(self.root), "--check"]
        with patch("api_settings.load_key", return_value=self.marker) as secret, \
                patch("background.sys.stdout", None):
            self.assertEqual(background.main(args), 0)  # independently configured XML source
            secret.assert_not_called()
            self.assertEqual(background.main([*args, "--use-panel"]), 0)
            secret.assert_called_once_with()
        status = json.loads((self.root / "background/status.json").read_bytes())
        self.assertEqual((status["source"], status["network_requests"]), ("api", 0))
        self.request.assert_not_called()

    def test_panel_has_no_implicit_fallback(self):
        for args, state in [({"api_key":""}, "needs_key"), ({"max_requests":0}, "needs_budget"),
                            ({"interval":1}, "invalid_interval"), ({"check":True}, "configured"),
                            ({"cancelled":lambda:True}, "cancelled")]:
            self.assertEqual(self.start(**args)["state"], state)
        self.request.assert_not_called()

    def test_retry_cap_and_cancellation_during_backoff(self):
        self.request.side_effect = lambda *a: Response(b'{"error":{"code":"ratelimited"}}')
        with patch.object(download.Client, "delay") as wait:
            result = self.start(max_requests=2)
        self.assertEqual((result["state"], result["network_requests"], result["estimated_fuel"]),
                         ("budget_reached", 2, 0.002))
        self.assertIn("retry", [p["phase"] for p in self.progress])
        self.assertEqual(wait.call_count, 2)
        self.request.side_effect = HTTPError("https://example.invalid", 429, self.marker, {"Retry-After":"290"}, None)
        result = self.start(cancelled=lambda: self.request.call_count >= 3)
        self.assertEqual((result["state"], result["network_requests"]), ("cancelled", 1))

    def test_live_interval_changes_wait_and_leaves_backoff_separate(self):
        client = download.Client(3, 30, [], key=self.marker)
        client.last = 1
        client.interval_getter = unittest.mock.Mock(side_effect=[30, 2])
        with patch.object(download.time, "monotonic", side_effect=[3, 3.2, 3.2]), \
                patch.object(client, "delay") as delay:
            client.wait()
        delay.assert_called_once_with(0.2)
        self.assertEqual(client.interval, 2)

    def test_portable_store_and_interactive_budget(self):
        import archive_store
        import api_panel
        import wiki
        import wiki_query
        with patch.dict(os.environ, GTNH_WIKI_STORE=str(self.root)):
            self.assertEqual(archive_store.default_store(), self.root)
        with patch.dict(os.environ, GTNH_WIKI_STORE="relative"):
            with self.assertRaises(ValueError):
                archive_store.default_store()
        self.assertEqual(wiki.DEFAULT, wiki_query.DEFAULT)
        self.assertEqual(api_panel.load_options()["max_requests"], 10)
        self.assertEqual(api_panel.load_options(self.root)["max_requests"], 500)
        self.root.mkdir()
        (self.root / "current.json").touch()
        self.assertEqual(api_panel.load_options(self.root)["max_requests"], 100)
        api_panel.save_options(api_panel.options(4, 12))
        self.assertEqual(api_panel.load_options(self.root), {"interval": 4, "max_requests": 12})

    def test_new_checkout_ignores_only_its_own_archive(self):
        import archive_store
        root = self.folder / "cache/agent-tools/wiki-archive/gtnh"
        (self.folder / ".git").mkdir()
        with patch.object(archive_store, "WORKSPACE_STORE", root):
            with archive_store.exclusive(root):
                self.assertEqual((root / ".gitignore").read_text().strip(), "*")
            with archive_store.exclusive(self.root):
                self.assertFalse((self.root / ".gitignore").exists())

    def test_incremental_sync_refreshes_read_only_queries(self):
        import wiki_query
        engine = Articles([page(), page(3, "指南:甲", 33, ns=16), page(4, "Mod:甲", 44, ns=1000)])
        self.request.side_effect = self.transport(engine)
        with patch.object(download.Client, "wait"):
            self.assertEqual(self.start()["state"], "ok")
            engine.pages[0] = page(1, "青铜", 77, "修订后的合金正文", ts="2026-11-02T03:04:05Z")
            engine.bodies.clear()
            self.assertEqual(self.start()["state"], "ok")
        self.assertEqual(engine.bodies, [1])
        args = wiki_query.arguments(["--store", str(self.root), "--no-refresh", "--page", "青铜", "--raw"])
        self.assertIn("修订后的合金正文", str(wiki_query.run(args)))

    def test_index_error_keeps_download_for_offline_repair(self):
        import wiki_index
        engine = Articles([page(), page(3, "指南:甲", 33, ns=16), page(4, "Mod:甲", 44, ns=1000)])
        self.request.side_effect = self.transport(engine)
        with patch.object(download.Client, "wait"), patch.object(wiki_index, "build", side_effect=OSError(self.marker)):
            result = self.start()
        self.assertEqual(result["state"], "index_failed")
        self.assertTrue(result["published"])
        self.request.reset_mock()
        self.assertEqual(wiki_index.build(self.root)["counts"]["pages"], 3)
        wiki_index.check(self.root)
        self.request.assert_not_called()

    def transport(self, engine):
        def transport(url, headers):
            self.assertEqual(headers["X-Huiji-Key"], self.marker)
            params = dict(parse_qsl(urlsplit(url).query))
            self.assertFalse({"user", "userid", "comment"} & set(params.get("rvprop", "").split("|")))
            if "gapnamespace" in params:
                params["gapnamespace"] = int(params["gapnamespace"])
            return Response(engine.query(params))

        return transport

    def test_interrupt_replay_and_no_double_counting(self):
        engine = Articles([page(), page(3, "指南:甲", 33, ns=16), page(4, "Mod:甲", 44, ns=1000)])
        self.request.side_effect = self.transport(engine)
        with patch.object(download.Client, "wait"):
            result = self.start(cancelled=lambda: len(engine.bodies) == 1)
            self.assertEqual(result["state"], "cancelled")
            self.assertFalse((self.root / "current.json").exists())
            self.progress.clear()
            result = self.start()
        self.assertTrue(result["resumed"])
        self.assertEqual(result["state"], "ok")
        self.assertEqual((engine.bodies, result["downloaded_pages"]), ([1, 3, 4], 2))
        self.assertEqual(result["checked_pages"], 3)
        import wiki_index
        self.assertEqual(result["indexed_pages"], 3)
        wiki_index.check(self.root)
        self.assertEqual(result["network_requests"], 8)
        self.assertEqual(result["estimated_fuel"], .008)
        self.assertEqual({p["phase"] for p in self.progress}, {"siteinfo","inventory","content","verify","latest","index"})
        self.assertEqual(json.loads((self.root / "background/status.json").read_bytes()), result)


if __name__ == "__main__":
    unittest.main()
