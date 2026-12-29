"""Offline verification of the hidden entry, with no external service or credentials."""
import gzip
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import archive_store
import background
import download
from raw_pages import SITE
from test_archive import Fake, Response, TEXT, export, page, revision


class Articles(Fake):
    def query(self, params):
        if "list" in params or params.get("gapnamespace", 0) not in (0, 16, 1000):
            raise AssertionError("unexpected media or other namespace")
        result = json.loads(super().query(params))
        if "meta" in params:
            result["query"]["namespaces"] = [{"id": n} for n in (0, 6, 10, 16, 1000, 3500)]
        return json.dumps(result, ensure_ascii=False).encode()


class BackgroundTests(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.path = Path(work.name)
        self.root = self.path / "db"
        self.file = self.path / "导出.xml"
        self.status = self.root / "background" / "status.json"
        self.view = self.root / "articles" / "latest.jsonl"
        self.data = export((1, "青铜", revision(10, TEXT)), (2, "别名", revision(11, "#重定向 [[青铜]]")))
        self.file.write_bytes(self.data)
        self.auth = dict(GTNH_WIKI_SOURCE="api", HUIJI_MAX_REQUESTS="50", HUIJI_API_KEY="test-only-secret")
        self.pages = [page(), page(3, "指南:正文", 33, ns=16), page(4, "Mod:试", 44, ns=1000)]
        self.web = dict(GTNH_WIKI_DUMP_URL="https://mirror.example.org/signed.xml?sig=this-is-not-public")
        self.fetch = self.enterContext(patch.object(download, "request", side_effect=AssertionError("network")))
        self.enterContext(patch.object(download.Client, "wait", return_value=None))

    def start(self, *, check=False, **env):
        with patch.dict(os.environ, env, clear=True):
            value = background.run(self.root, check=check)
        self.assertEqual(json.loads(self.status.read_bytes()), value)
        return value

    def file_run(self):
        return self.start(GTNH_WIKI_DUMP_FILE=str(self.file))

    def current(self):
        return {r["pageid"]: r for r in map(json.loads, self.view.read_bytes().splitlines())}

    def test_no_implicit_key_use_no_source_and_check(self):
        self.assertEqual(self.start()["state"], "needs_source")
        self.assertEqual(self.start(HUIJI_API_KEY="valid", HUIJI_MAX_REQUESTS="50")["state"], "needs_source")
        self.assertEqual(self.start(**self.web, check=True)["state"], "configured")
        self.assertEqual(self.start(**self.auth, check=True)["state"], "configured")
        self.assertEqual(self.start(GTNH_WIKI_SOURCE="api")["state"], "needs_budget")
        self.assertEqual(self.start(GTNH_WIKI_SOURCE="api", HUIJI_MAX_REQUESTS="4")["state"], "needs_key")
        self.assertEqual(self.start(**self.auth, **self.web)["state"], "invalid_source")
        self.assertEqual(self.start(**self.web, GTNH_WIKI_DUMP_FILE=str(self.file))["state"], "invalid_source")
        self.fetch.assert_not_called()
        self.assertFalse((self.root / "current.json").exists())

    def test_refuses_forms_non_https_and_files_with_credentials(self):
        for url in ("http://mirror.example.org/latest.xml", SITE + "/wiki/特殊:导出页面/核电",
                    SITE + "/index.php?title=Special:Export", SITE + "/api.php",
                    "https://user:password@mirror.example.org/latest.xml"):
            self.assertEqual(self.start(GTNH_WIKI_DUMP_URL=url, GTNH_WIKI_DUMP_KIND="xml")["state"],
                             "invalid_source")
        self.fetch.assert_not_called()

    def test_shared_directory_compressed_dedupe_changes_and_partial_coverage(self):
        folder = self.path / "directory"
        folder.mkdir()
        (folder / "a.xml.gz").write_bytes(gzip.compress(self.data))
        (folder / "b.xml").write_bytes(export((3, "指南:甲", revision(31, "内文"))).replace(b"<ns>0", b"<ns>16"))
        env = dict(GTNH_WIKI_DUMP_FILE=str(folder))
        first = self.start(**env)
        self.assertEqual((first["state"], first["pages"], first["network_requests"]), ("ok", 3, 0))
        self.assertFalse(first["full_inventory"])
        self.assertEqual(self.current()[2]["wikitext"], "#重定向 [[青铜]]")
        again = self.start(**env)
        self.assertFalse(again["published"] or again["latest_changed"])
        self.assertEqual(again["snapshot"], first["snapshot"])
        (folder / "a.xml.gz").write_bytes(gzip.compress(export((1, "青铜", revision(12, "修订后\n ")))))
        update = self.start(**env)
        self.assertEqual((update["pages"], update["changes"]["updated"]), (3, 1))
        self.assertEqual(self.current()[1]["wikitext"], "修订后\n ")
        self.file_run()
        self.assertEqual(self.current()[1]["revid"], 12)
        self.fetch.assert_not_called()

    def test_move_with_no_text_change_and_old_file_replay(self):
        self.file_run()
        self.file.write_bytes(export((1, "青铜/移", revision(10, TEXT))))
        self.assertEqual(self.file_run()["changes"]["renamed"], 1)
        self.assertEqual(self.current()[1]["title"], "青铜/移")
        self.file.write_bytes(self.data)
        self.assertFalse(self.file_run()["published"])
        self.assertEqual(self.current()[1]["title"], "青铜/移")

    def test_folder_never_uses_name_order_to_choose_a_move(self):
        first = self.file_run()
        folder = self.path / "ambiguous"
        folder.mkdir()
        for names in (("青铜", "青铜/移"), ("青铜/移", "青铜")):
            for index, title in enumerate(names):
                (folder / f"{index}.xml").write_bytes(export((1, title, revision(10, TEXT))))
            report = self.start(GTNH_WIKI_DUMP_FILE=str(folder))
            self.assertEqual(report["state"], "conflicting_titles")
            self.assertFalse(report["published"])
            self.assertEqual(archive_store.load_snapshot(self.root)["snapshot"], first["snapshot"])
            self.assertEqual(self.current()[1]["title"], "青铜")

    def test_bad_xml_history_unrelated_data_and_incomplete_directory_do_not_publish(self):
        first = self.file_run()
        original = self.view.read_bytes()
        for raw in (b"<html>challenge</html>", self.data[:-10],
                    self.data.replace(b"<ns>0", b"<ns>3500"),
                    export((1, "青铜", revision(12, "新版") + revision(10, TEXT))),
                    export((1, "甲", revision(12, "新版")), (5, "甲", revision(20, "重复"))),
                    export((5, "非法", revision(50, "")), host="other.example.org")):
            self.file.write_bytes(raw)
            self.assertIn(self.file_run()["state"], ("failed", "unexpected_export"))
            self.assertEqual(archive_store.load_snapshot(self.root)["snapshot"], first["snapshot"])
            self.assertEqual(self.view.read_bytes(), original)
        folder = self.path / "partial"
        folder.mkdir()
        (folder / "a.xml").write_bytes(export((7, "新文", revision(90, ""))))
        (folder / "z.xml").write_bytes(b"partial")
        self.assertEqual(self.start(GTNH_WIKI_DUMP_FILE=str(folder))["state"], "failed")
        self.assertEqual(archive_store.load_snapshot(self.root)["snapshot"], first["snapshot"])

    def test_direct_304_changed_bundle_no_signatures_or_key(self):
        self.fetch.side_effect = [Response(self.data, ETag='"v1"'), Response(status=304),
                                  Response(export((2, "别名", revision(19, "#REDIRECT [[铜]]"))), ETag='"v2"')]
        first = self.start(**self.web, HUIJI_API_KEY="test-only-secret")
        self.assertEqual(self.fetch.call_args.args[1], {})
        again = self.start(**self.web)
        self.assertEqual(again["snapshot"], first["snapshot"])
        self.assertFalse(again["latest_changed"])
        self.assertEqual(self.fetch.call_args.args[1], {"If-None-Match": '"v1"'})
        self.assertEqual(again["changes"]["not_modified"], 1)
        latest = self.start(**self.web)
        self.assertEqual(latest["changes"]["updated"], 1)
        self.assertEqual(self.current()[1]["wikitext"], TEXT)
        self.assertEqual(self.current()[2]["wikitext"], "#REDIRECT [[铜]]")
        for path in self.root.rglob("*"):
            if path.is_file():
                for secret in (b"test-only-secret", b"this-is-not-public"):
                    self.assertNotIn(secret, path.read_bytes())

    def test_direct_failure_never_logs_url_or_retries(self):
        self.fetch.side_effect = ValueError(self.web["GTNH_WIKI_DUMP_URL"])
        report = self.start(**self.web)
        self.assertEqual((report["state"], report["network_requests"]), ("failed", 1))
        self.fetch.assert_called_once()
        self.assertNotIn("this-is-not-public", self.status.read_text(encoding="utf-8"))

    def test_corrupt_existing_view_source_does_not_select_new_snapshot(self):
        first = self.file_run()
        obj = archive_store.checked(self.root, self.current()[1]["object"])
        obj.write_bytes(b"corrupt")
        self.file.write_bytes(export((5, "新页", revision(51, "正文"))))
        result = self.file_run()
        self.assertEqual((result["state"], result["phase"]), ("failed", "verify"))
        self.assertEqual(archive_store.load_snapshot(self.root)["snapshot"], first["snapshot"])

    def test_api_two_stable_scans_incremental_reactivation_and_view_repair(self):
        self.file_run()
        client = Articles(self.pages)
        with patch.object(background, "Client", return_value=client, create=False):
            client.left = 50
            result = self.start(**self.auth)
        self.assertEqual(result["state"], "ok")
        self.assertTrue(result["full_inventory"])
        self.assertEqual(set(self.current()), {1, 3, 4})
        self.assertEqual(client.bodies, [3, 4])
        self.assertEqual(client.scans, 2)
        self.view.unlink()
        latest = background.refresh_current(self.root, archive_store.load_snapshot(self.root))
        self.assertEqual(latest["pages"], 3)
        client = Articles(self.pages + [page(2, "别名", 11, "#重定向 [[青铜]]")])
        client.left = 50
        with patch.object(background, "Client", return_value=client):
            result = self.start(**self.auth)
        self.assertEqual((result["pages"], client.bodies), (4, []))

    def test_real_client_budget_resume_and_scope_guard(self):
        from urllib.parse import urlsplit, parse_qsl
        engine = Articles(self.pages)
        def query(url, headers):
            self.assertEqual(headers.get("X-Huiji-Key"), "test-only-secret")
            params = dict(parse_qsl(urlsplit(url).query))
            if "gapnamespace" in params:
                params["gapnamespace"] = int(params["gapnamespace"])
            return Response(engine.query(params))
        self.fetch.side_effect = query
        halted = self.start(**{**self.auth, "HUIJI_MAX_REQUESTS": "2"})
        self.assertEqual((halted["state"], halted["network_requests"]), ("budget_reached", 2))
        self.assertFalse(self.view.exists())
        again = self.start(**self.auth)
        self.assertEqual((again["state"], again["pages"], again["resumed"]), ("ok", 3, True))
        self.assertEqual(again["changes"]["resumed_queries"], 2)
        self.assertEqual(self.fetch.call_count, 2 + again["network_requests"])
        journal = self.root / "pending.jsonl"
        journal.write_bytes(b'{"info":{"pages_only":false}}\n')
        before = self.fetch.call_count
        self.assertEqual(self.start(**self.auth)["state"], "different_scan")
        self.assertEqual(self.fetch.call_count, before)
        self.assertEqual(journal.read_bytes(), b'{"info":{"pages_only":false}}\n')

    def test_missing_namespace_or_older_api_cannot_roll_back(self):
        first = self.file_run()
        for client in (Fake(), Articles(self.pages[:2]), Articles([page(rid=9), *self.pages[1:]])):
            client.left = 50
            with patch.object(background, "Client", return_value=client):
                self.assertEqual(self.start(**self.auth)["state"], "stale_scan")
            self.assertEqual(archive_store.load_snapshot(self.root)["snapshot"], first["snapshot"])
            self.assertFalse((self.root / "pending.jsonl").exists())

    def test_conflicting_api_history_quarantined_new_launch_rechecks(self):
        class Moving(Articles):
            def query(self, params):
                if "meta" in params:
                    self.pages[0] = page(rid=40 + self.scans)
                return super().query(params)

        class Edited(Articles):
            def query(self, params):
                if "pageids" in params:
                    self.pages[0] = page(rid=99)
                return super().query(params)

        for kind in (Moving, Edited):
            moving = kind([page(rid=25), *self.pages[1:]])
            moving.left = 50
            with patch.object(background, "Client", return_value=moving):
                report = self.start(**self.auth)
            self.assertEqual(report["state"], "stale_scan")
            self.assertTrue((self.root / "background" / report["saved_scan"]).is_file())
            self.assertFalse((self.root / "pending.jsonl").exists())
            stable = Articles(self.pages)
            stable.left = 50
            with patch.object(background, "Client", return_value=stable):
                retry = self.start(**self.auth)
            self.assertEqual((retry["state"], retry["resumed"], stable.scans), ("ok", False, 2))

    def test_concurrent_launch_does_not_overwrite_status(self):
        self.file_run()
        before = self.status.read_bytes()
        with archive_store.exclusive(self.root), self.assertRaises((RuntimeError, OSError)):
            self.file_run()
        self.assertEqual(self.status.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
