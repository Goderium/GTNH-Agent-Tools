"""All fixtures are synthetic. No test makes a network request."""
import bz2
import gzip
import hashlib
from io import BytesIO
import json
import lzma
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from xml.etree.ElementTree import ParseError
from xml.sax.saxutils import escape

import archive_store as store
import download
from raw_pages import HOST, SITE
import wiki

TIME = "2026-10-24T01:02:03Z"
TEXT = "\n  {{编号|𫓧}}\n{|\n| & <tag> \ue90a   \n|}\n<!--end-->\n"


def sha(data):
    return hashlib.sha1(data).hexdigest()


def base36(value):
    result = ""
    while value:
        value, digit = divmod(value, 36)
        result = "0123456789abcdefghijklmnopqrstuvwxyz"[digit] + result
    return result.zfill(31)


def revision(rid, text, ts=TIME):
    data = text.encode()
    h = base36(int(sha(data), 16))
    return (f"<revision><id>{rid}</id><timestamp>{ts}</timestamp><model>wikitext</model>"
            f'<format>text/x-wiki</format><text bytes="{len(data)}" sha1="{h}" xml:space="preserve">'
            f"{escape(text)}</text><sha1>{h}</sha1></revision>")


def export(*items, host=HOST):
    pages = "".join(f"<page><title>{escape(title)}</title><ns>0</ns><id>{pid}</id>{revs}</page>"
                    for pid, title, revs in items)
    return (f'<mediawiki xmlns="http://www.mediawiki.org/xml/export-0.11/">'
            f"<siteinfo><base>https://{host}/wiki/X</base></siteinfo>{pages}</mediawiki>").encode()


def page(pid=1, title="青铜", rid=10, content=TEXT, ns=0, ts=TIME):
    data = content.encode()
    slot = dict(sha1=sha(data), size=len(data), content=content, contentmodel="wikitext",
                contentformat="text/x-wiki")
    rev = dict(revid=rid, timestamp=ts, sha1=sha(data), size=len(data), slots={"main": slot}, roles=["main"])
    return dict(pageid=pid, title=title, ns=ns, revisions=[rev])


class Fake:
    def __init__(self, pages=None, files=None, max_queries=None):
        self.pages = pages if pages is not None else [page(), page(2, "模板:矿", 11, "", 10)]
        self.files = files if files is not None else {"a.png": b"\x89png\x00test"}
        self.calls = self.scans = 0
        self.bodies, self.downloads = [], []
        self.max_queries = max_queries

    def query(self, params):
        if self.max_queries is not None and self.calls >= self.max_queries:
            raise RuntimeError("simulated interruption")
        self.calls += 1
        result = {"batchcomplete": True, "query": {}}
        query = result["query"]
        if "meta" in params:
            self.scans += 1
            spaces = [{"id": -2}, {"id": 0}, {"id": 10}, {"id": 3500}]
            query.update(general={"base": SITE + "/wiki/Main", "generator": "MediaWiki test"},
                         namespaces=spaces if self.scans == 1 else {str(n["id"]): n for n in spaces},
                         statistics={"pages": len(self.pages), "images": len(self.files)})
        elif "generator" in params:
            current = [p for p in self.pages if p["ns"] == params["gapnamespace"]]
            index = int(params.get("gapcontinue", 0))
            if len(current) > index:
                p = current[index]
                rev = {k: v for k, v in p["revisions"][0].items() if k not in ("slots", "roles")}
                query["pages"] = [{**p, "revisions": [rev]}]
                if len(current) > index + 1:
                    result["continue"] = {"gapcontinue": str(index + 1), "continue": "gapcontinue||"}
            else:
                result.pop("query")
        elif "pageids" in params:
            ids = [int(k) for k in params["pageids"].split("|")]
            self.bodies.extend(ids)
            query["pages"] = [p for p in self.pages if p["pageid"] in ids]
        elif "list" in params:
            query["allimages"] = [dict(name=k, url=SITE + "/image/" + k, sha1=sha(v),
                                       timestamp=TIME, size=len(v)) for k, v in self.files.items()]
        else:
            raise AssertionError(params)
        return json.dumps(result, ensure_ascii=False).encode()

    def file(self, url, path):
        name = url.rsplit("/", 1)[-1]
        self.downloads.append(name)
        path.write_bytes(self.files[name])


class Response(BytesIO):
    def __init__(self, body=b"", status=200, **headers):
        super().__init__(body)
        self.status, self.headers = status, headers

    def getcode(self):
        return self.status


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name)
        self.root = self.temp / "archive"
        self.data = export((1, "青铜", revision(10, TEXT)))

    def run_tool(self, *args):
        return wiki.run(["--store", str(self.root), *map(str, args)])

    def ingest(self, data, suffix=".xml"):
        path = self.temp / ("下载" + suffix)
        path.write_bytes(data)
        return self.run_tool("ingest", path)

    def sync(self, api, resume=False, pages_only=False):
        with store.exclusive(self.root), store.catalog(self.root) as ar:
            return download.Sync(ar, api, pages_only, resume).run()

    def rows(self, table="pages"):
        return list(store.rows(self.root, store.load_snapshot(self.root), table))

    def test_roundtrip_duplicate_and_compression(self):
        for suffix, compress in [(".xml", bytes), (".xml.gz", gzip.compress),
                                 (".xml.bz2", bz2.compress), (".xml.xz", lzma.compress)]:
            raw = compress(self.data)
            done = self.ingest(raw, suffix)
            self.assertEqual(self.ingest(raw, suffix)["published"], False)
            self.assertEqual(done["manifests"]["pages"]["count"], 1)
            item = next(o for o in self.rows("exports") if o["object"].endswith(suffix))
            self.assertEqual(store.checked(self.root, item["object"]).read_bytes(), raw)
        out = self.temp / "页"
        self.run_tool("extract", "--pageid", 1, "--output", out)
        self.assertEqual(out.read_bytes(), TEXT.encode())
        self.assertEqual(self.run_tool("verify")["verified"]["stored_revisions_checked"], 4)
        with self.assertRaises(FileExistsError):
            self.run_tool("extract", "--title", "青铜", "--output", out)

    def test_older_newer_same_second_and_omitted_page(self):
        first = self.ingest(export((1, "青铜", revision(10, TEXT)), (2, "别名", revision(9, "#REDIRECT [[青铜]]"))))
        self.ingest(export((1, "青铜", revision(12, "新版") + revision(11, "旧版"))))
        self.ingest(export((1, "青铜", revision(13, "过期", "2020-01-01T00:00:00Z"))))
        self.assertEqual([row["revid"] for row in self.rows()], [12, 9])
        self.assertEqual(self.run_tool("verify")["verified"]["pages"], 2)
        out = self.temp / "old"
        self.run_tool("extract", "--title", "青铜", "--snapshot", first["snapshot"], "--output", out)
        self.assertEqual(out.read_bytes(), TEXT.encode())

    def test_wrong_site_truncated_hidden_conflict_and_corrupt_do_not_publish(self):
        first = self.ingest(self.data)
        for bad in [export((1, "X", revision(99, "x")), host="example.org"), self.data[:-6],
                    self.data.replace(b"<text ", b'<text deleted="deleted" '),
                    self.data.replace(b"tag", b"TAg"), self.data.replace(b'bytes="', b'bytes="1'),
                    export((1, "青铜", revision(10, "不符"))), export(), b"<html/>"]:
            with self.assertRaises((ValueError, ParseError)):
                self.ingest(bad)
            self.assertEqual(self.run_tool("status")["snapshot"], first["snapshot"])
        self.run_tool("verify")

    def test_older_xml_inline_id_stub_and_conflicting_hash(self):
        old = self.data.replace(b"export-0.11", b"export-0.10").replace(b"<text ", b'<text id="8" ')
        left, right = old.index(b' sha1="'), old.index(b' xml:space')
        self.ingest(old[:left] + old[right:])
        self.assertEqual(self.run_tool("verify")["verified"]["slots_with_sha1"], 1)
        with self.assertRaisesRegex(ValueError, "external text stub"):
            self.ingest(export((2, "外部", '<revision><id>11</id><timestamp>' + TIME +
                               '</timestamp><text location="file:///outside"/></revision>')))
        with self.assertRaisesRegex(ValueError, "SHA-1 differ"):
            self.ingest(self.data.split(b"<sha1>")[0] + b"<sha1>1</sha1></revision></page></mediawiki>")

    def test_multiple_slots_and_blank(self):
        part = '<content><role>other</role><model>json</model><format>application/json</format><text>{}</text></content>'
        rev = revision(13, "").replace("</revision>", part + "</revision>")
        self.ingest(export((1, "空", rev)))
        self.assertEqual(self.run_tool("verify")["verified"]["slots"], 2)
        out = self.temp / "json"
        self.run_tool("extract", "--pageid", 1, "--slot", "other", "--output", out)
        self.assertEqual(out.read_bytes(), b"{}")

    def test_verification_detects_object_and_manifest_corruption(self):
        self.ingest(self.data)
        obj = store.checked(self.root, self.rows()[0]["object"])
        obj.write_bytes(b"x")
        with self.assertRaisesRegex(ValueError, "damaged"):
            self.run_tool("verify")
        obj.write_bytes(self.data)
        manifest = Path(self.run_tool("status")["directory"]) / "pages.jsonl"
        manifest.write_bytes(manifest.read_bytes() + b" ")
        with self.assertRaises(ValueError):
            self.run_tool("verify")

    def test_conditional_download(self):
        url = "https://example.org/data.xml?access=not-to-store"
        responses = [Response(self.data, ETag='"v1"', **{"Last-Modified": "Tue, 01 Dec 2026 00:00:00 GMT"}),
                     Response(status=304), Response(b"<html>challenge</html>")]
        with patch.object(download, "request", side_effect=responses) as get:
            first = self.run_tool("fetch", url)
            self.assertFalse(self.run_tool("fetch", url)["published"])
            self.assertEqual(get.call_args.args[1]["If-None-Match"], '"v1"')
            self.assertIn("If-Modified-Since", get.call_args.args[1])
            with self.assertRaises(ValueError):
                self.run_tool("fetch", url)
        self.assertEqual(first["snapshot"], self.run_tool("status")["snapshot"])
        self.assertNotIn("not-to-store", str(self.rows("exports")))
        with self.assertRaises(ValueError):
            self.run_tool("fetch", "http://example.org/dump.xml")

    def test_receive_checks_only_new_gt_exports(self):
        downloads = self.temp / "Downloads"
        downloads.mkdir()
        (downloads / "unrelated.xml").write_bytes(b"not wiki XML")
        (downloads / "GTNH中文维基-other.xml").write_bytes(b"not wiki XML")
        (downloads / "GTNH中文维基-20261001000000.xml").write_bytes(self.data)
        batches = self.temp / "batches"
        batches.mkdir()
        (batches / "batch-0001.txt").write_text("青铜\n蒸汽_机\n", encoding="utf-8")
        (batches / "batch-0002.txt").write_text("缺页\n", encoding="utf-8")
        with patch.object(Path, "home", return_value=self.temp):
            self.run_tool("ingest", "--downloads")
            (downloads / "GTNH中文维基-20261227000000 (1).xml").write_bytes(
                export((3, "蒸汽 机", revision(14, "新")), (4, "模板:额外", revision(15, ""))))
            result = self.run_tool("ingest", "--downloads", "--expect", batches)
            check = result["scope"]["new_exports_check"]
            self.assertEqual((check["matched"], check["missing"], check["extra"]), (1, 2, 1))
            path = Path(self.run_tool("status")["directory"]) / "missing.txt"
            self.assertEqual(path.read_text(encoding="utf-8"), "青铜\n缺页\n")
            self.assertFalse(self.run_tool("ingest", "--downloads", "--expect", batches)["published"])
            self.run_tool("verify")

    def test_concurrent_writers_excluded(self):
        with store.exclusive(self.root):
            with self.assertRaises((RuntimeError, OSError)):
                self.ingest(self.data)
        self.ingest(self.data)
        self.run_tool("verify")

    def test_sync_pagination_dedup_incremental_rename_removal(self):
        self.ingest(self.data)
        pages = [page(), page(2, "模板:矿", 11, "", 10), page(3, "别名", 12, "#REDIRECT [[青铜]]"),
                 page(4, "Data:物品.json", 13, "{}", 3500)]
        api = Fake(pages, {"a": b"PNG", "b": b"PNG"})
        first = self.sync(api)
        self.assertEqual(first["scope"]["scans"], 2)
        self.assertEqual(sorted(api.bodies), [2, 3, 4])
        self.assertEqual(api.downloads, ["a"])
        self.assertEqual(self.run_tool("verify")["verified"]["media"], 2)
        second = Fake([page(title="青铜/新版"), pages[1], page(4, "Data:物品.json", 14, "[]", 3500)],
                      {"a": b"PNG", "c": b"JPG"})
        done = self.sync(second)
        self.assertEqual(second.bodies, [4])
        self.assertEqual(second.downloads, ["c"])
        self.assertEqual(done["changes"]["not_listed_pages"], 1)
        self.assertEqual(done["changes"]["not_listed_files"], 1)
        self.assertEqual(self.rows()[0]["title"], "青铜/新版")
        self.assertEqual(self.run_tool("verify")["verified"]["pages"], 3)
        third = Fake(second.pages, second.files)
        self.sync(third)
        self.assertEqual((third.bodies, third.downloads), ([], []))
        self.run_tool("verify", "--snapshot", first["snapshot"])

    def test_article_mode_reuses_xml_and_preserves_other_namespaces(self):
        class Articles(Fake):
            def query(self, params):
                if "gapnamespace" in params:
                    if params["gapnamespace"] not in (0, 16, 1000):
                        raise AssertionError("outside article scope")
                if "list" in params:
                    raise AssertionError("unexpected media enumeration")
                reply = json.loads(super().query(params))
                if "meta" in params:
                    reply["query"]["namespaces"] = [{"id": n} for n in (0, 6, 10, 16, 1000, 3500)]
                return json.dumps(reply).encode()

        self.ingest(self.data)
        self.ingest(export((8, "模板:旧", revision(80, "保留"))).replace(b"<ns>0", b"<ns>10"))
        self.ingest(export((9, "未列", revision(90, ""))))
        api = Articles([page(), page(2, "模板:新", 20, ns=10), page(3, "指南:布局", 30, ns=16),
                        page(4, "Mod:试", 40, ns=1000), page(5, "Data:项目", 50, ns=3500)])
        with patch.object(wiki, "Client", return_value=api):
            result = self.run_tool("sync", "--articles", "--max-requests", 50)
        self.assertEqual(result["scope"]["namespaces"], [0, 16, 1000])
        self.assertEqual(result["scope"]["refreshed_pages"], 3)
        self.assertEqual(result["changes"]["unrefreshed_pages_retained"], 2)
        self.assertEqual(api.bodies, [3, 4])
        self.assertEqual(api.downloads, [])
        self.assertEqual([row["pageid"] for row in self.rows()], [1, 3, 4, 8, 9])
        self.run_tool("verify")
        with patch.object(wiki, "Client", return_value=Articles([])), self.assertRaisesRegex(ValueError, "empty main"):
            self.run_tool("sync", "--articles", "--max-requests", 50)
        with self.assertRaisesRegex(ValueError, "scope"):
            self.sync(Fake(), resume=True, pages_only=True)
        self.assertEqual(self.run_tool("status")["snapshot"], result["snapshot"])

    def test_interruption_resume_and_torn_journal_record(self):
        base = self.ingest(self.data)
        with self.assertRaisesRegex(RuntimeError, "interruption"):
            self.sync(Fake(max_queries=6))
        self.assertEqual(base["snapshot"], self.run_tool("status")["snapshot"])
        with (self.root / "pending.jsonl").open("ab") as log:
            log.write(b'{"partial"')
        retry = Fake()
        done = self.sync(retry, resume=True)
        self.assertEqual(done["changes"]["resumed_queries"], 6)
        self.assertEqual(retry.bodies, [])
        self.assertEqual(retry.downloads, [])
        self.assertFalse((self.root / "pending.jsonl").exists())
        self.run_tool("verify")

    def test_resume_after_commit_does_not_repeat_requests(self):
        result = self.sync(Fake())
        journal = self.root / "pending.jsonl"
        journal.write_text(json.dumps({"run_id": result["scope"]["run_id"]}) + "\n", encoding="utf-8")
        self.assertEqual(self.sync(Fake(max_queries=0), resume=True)["snapshot"], result["snapshot"])
        self.assertFalse(journal.exists())
        self.run_tool("verify")

    def test_stale_inventory_with_equal_count_is_not_accepted(self):
        class Moving(Fake):
            def query(self, params):
                if "meta" in params and self.scans:
                    self.pages[0] = page(4, "新页", 14, "new")
                return super().query(params)
        result = self.sync(Moving(), pages_only=True)
        self.assertEqual(result["scope"]["scans"], 3)
        self.assertEqual([row["pageid"] for row in self.rows()], [2, 4])
        self.run_tool("verify")

    def test_unstable_or_damaged_does_not_publish(self):
        class Unstable(Fake):
            def query(self, params):
                if "meta" in params:
                    self.pages[0] = page(rid=20 + self.scans)
                return super().query(params)
        class Damaged(Fake):
            def file(self, url, path):
                path.write_bytes(b"incorrect")
        first = self.sync(Fake())
        with self.assertRaisesRegex(ValueError, "stable inventory"):
            self.sync(Unstable())
        with self.assertRaisesRegex(ValueError, "integrity"):
            self.sync(Damaged(files={"new": b"xyz"}))
        obj = store.checked(self.root, self.rows("media")[0]["object"])
        obj.write_bytes(b"x" * obj.stat().st_size)
        with self.assertRaisesRegex(ValueError, "damaged"):
            self.sync(Fake())
        self.assertEqual(first["snapshot"], self.run_tool("status")["snapshot"])

    def test_api_partial_property_continuation(self):
        class Partial(Fake):
            def query(self, params):
                if params.get("gapnamespace") == 0 and "rvcontinue" not in params:
                    return json.dumps({"query": {"pages": [dict(pageid=1, title="青铜", ns=0)]},
                                       "continue": dict(rvcontinue="a", **{"continue": "||"})}).encode()
                return super().query(params)
        self.sync(Partial())
        self.assertEqual(len(self.rows()), 2)

    def test_fail_closed_on_missing_body_and_api_error(self):
        class Truncated(Fake):
            def query(self, params):
                if "pageids" in params:
                    return b'{"batchcomplete":true,"query":{"pages":[]}}'
                return super().query(params)
        with self.assertRaisesRegex(ValueError, "missing page IDs"):
            self.sync(Truncated())
        with patch.dict(os.environ, {"HUIJI_API_KEY": ""}), patch.object(download, "request") as get:
            with self.assertRaisesRegex(ValueError, "HUIJI_API_KEY"):
                self.run_tool("sync", "--max-requests", 1)
            get.assert_not_called()
        self.assertFalse((self.root / "current.json").exists())
        with patch.dict(os.environ, {"HUIJI_API_KEY": "dummy-no-network"}):
            client = download.Client(1, 1, [])
            with patch.object(download, "request", return_value=Response(b'{"error":{"code":"denied"}}')) as get:
                with self.assertRaisesRegex(ValueError, "denied"):
                    client.query({})
                with self.assertRaisesRegex(ValueError, "budget"):
                    client.query({})
                self.assertEqual(get.call_count, 1)
                self.assertNotIn(client.key, get.call_args.args[0])
            with self.assertRaisesRegex(ValueError, "unapproved"):
                client.file("https://invalid.example/file", self.temp / "never")


if __name__ == "__main__":
    unittest.main()
