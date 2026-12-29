"""Offline round trips using synthetic XML and Action API responses."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import archive_store as store
from article_text import export_articles
from raw_pages import api_page, read_pages
from test_archive import TEXT, TIME, export, page, revision


class ArticleTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / "articles.jsonl"

    def ingest(self, *sources):
        with store.catalog(self.root) as archive:
            path = self.root / "test.xml"
            for data in sources:
                path.write_bytes(data)
                archive.ingest(path, "xml", {})
            return archive.publish({"kind": "xml"})

    def test_history_redirect_empty_short_and_whitespace(self):
        redirect = "#重定向 [[青铜]]\n"
        blank = f"<revision><id>30</id><timestamp>{TIME}</timestamp><text/></revision>"
        summary = self.ingest(export(
            (1, "青铜", revision(11, TEXT) + revision(10, "old")),
            (2, "别名", revision(20, redirect)),
            (3, "空", blank),
            (4, "短", revision(40, "短")),
            (5, "空格", revision(50, " \t\n"))))
        self.ingest(export((1, "青铜", revision(12, "later"))))
        with patch("article_text.read_pages", wraps=read_pages) as parse:
            result = export_articles(self.root, summary, self.output)
            parse.assert_called_once()
        self.assertEqual(result["snapshot"], summary["snapshot"])
        self.assertEqual(result["pages"], 5)
        self.assertEqual(result["objects"], 1)
        self.assertEqual(result["sha256"], store.checksum(self.output))
        lines = self.output.read_bytes().splitlines()
        self.assertEqual(len(lines), 5)
        articles = {row["pageid"]: row for row in map(json.loads, lines)}
        self.assertEqual(articles[1]["revid"], 11)
        self.assertIsNone(articles[3]["slots"]["main"]["sha1"])
        for pid, text in enumerate((TEXT, redirect, "", "短", " \t\n"), 1):
            row = articles[pid]
            data = text.encode("utf-8")
            self.assertEqual(row["wikitext"].encode("utf-8"), data)
            self.assertEqual(row["bytes"], len(data))
            self.assertEqual(row["sha1"], hashlib.sha1(data).hexdigest())
            self.assertEqual(row["sha256"], hashlib.sha256(data).hexdigest())
            self.assertTrue(store.object_path(self.root, row["object"]).is_file())

    def test_api_mixed_namespaces_and_rename(self):
        text = "  \r\n[[文件:保留.png]]\r\n"
        pages = [page(1, "旧名", content=text), page(2, "模板:例", rid=20, ns=10),
                 page(3, "指南:核电", rid=30, ns=16), page(4, "Mod:示例", rid=40, ns=1000)]
        with store.catalog(self.root) as archive:
            name = archive.save_bytes(store.encode({"query": {"pages": pages}}).encode())
            for item in pages:
                row, _ = api_page(item, name)
                if row["pageid"] == 1:
                    row.update(source_title="旧名", title="新名", source_ns=0)
                archive.put("pages", row)
            summary = archive.publish({"kind": "api"})
        result = export_articles(self.root, summary, self.output)
        self.assertEqual(result["pages"], 1)
        row = json.loads(self.output.read_bytes())
        self.assertEqual((row["title"], row["ns"], row["object"]), ("新名", 0, name))
        self.assertEqual(row["wikitext"], text)
        expanded = self.root / "expanded.jsonl"
        result = export_articles(self.root, summary, expanded, namespaces=(0, 16, 1000))
        self.assertEqual(result["pages"], 3)
        articles = map(json.loads, expanded.read_bytes().splitlines())
        self.assertEqual({(a["ns"], a["title"]) for a in articles},
                         {(0, "新名"), (16, "指南:核电"), (1000, "Mod:示例")})

    def test_bad_second_object_removes_partial_output(self):
        summary = self.ingest(export((1, "甲", revision(10, TEXT))),
                              export((2, "乙", revision(20, "坏"))))
        _, second = store.rows(self.root, summary, "pages")
        store.object_path(self.root, second["object"]).write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError, "damaged object"):
            export_articles(self.root, summary, self.output)
        self.assertFalse(self.output.exists())
        self.assertFalse(list(self.root.glob("*.part")))

    def test_missing_revision_and_damaged_manifest(self):
        summary = self.ingest(export((1, "甲", revision(10, TEXT))))
        with patch("article_text.read_pages", return_value=()):
            with self.assertRaisesRegex(ValueError, "missing source revision"):
                export_articles(self.root, summary, self.output)
        self.assertFalse(self.output.exists())
        summary["manifests"]["pages"]["count"] += 1
        with self.assertRaisesRegex(ValueError, "manifest mismatch"):
            export_articles(self.root, summary, self.output)
        self.assertFalse(self.output.exists())

    def test_never_overwrite_even_if_created_during_export(self):
        summary = self.ingest(export((1, "甲", revision(10, TEXT))))

        def concurrent_write(path):
            self.output.write_bytes(b"keep")
            yield from read_pages(path)

        with patch("article_text.read_pages", concurrent_write):
            with self.assertRaises(FileExistsError):
                export_articles(self.root, summary, self.output)
        with self.assertRaises(FileExistsError):
            export_articles(self.root, summary, self.output)
        self.assertEqual(self.output.read_bytes(), b"keep")
        self.assertFalse(list(self.root.glob("*.part")))
