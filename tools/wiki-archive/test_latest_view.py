"""Synthetic local snapshots only. No network, browser or live archive."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import archive_store as store
import latest_view as view
from test_archive import TEXT, export, revision


class LatestTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / "articles" / "latest.jsonl"
        self.state = self.output.with_name("latest.state.json")
        self.redirect = " #重定向 [[甲]]\n"
        data = export((1, "甲", revision(10, "旧") + revision(11, TEXT)),
                      (2, "别名", revision(20, self.redirect)),
                      (3, "指南:甲", revision(30, "#REDIRECT [[甲]]")),
                      (4, "Mod:甲", revision(40, "")),
                      (5, "模板:甲", revision(50, "排除")))
        for pid, ns in ((3, 16), (4, 1000), (5, 10)):
            data = data.replace(f"<ns>0</ns><id>{pid}</id>".encode(),
                                f"<ns>{ns}</ns><id>{pid}</id>".encode())
        self.first = self.ingest(data)
        self.second = self.ingest(export((1, "甲", revision(12, "新"))))

    def ingest(self, data):
        with store.catalog(self.root) as archive:
            source = self.root / "test.xml"
            source.write_bytes(data)
            archive.ingest(source, "xml", {})
            return archive.publish({"kind": "xml"})

    def texts(self):
        return {row["pageid"]: row["wikitext"]
                for row in map(json.loads, self.output.read_bytes().splitlines())}

    def test_refresh_and_repeat(self):
        result = view.refresh_latest(self.root, self.first)
        self.assertTrue(result["changed"])
        self.assertEqual(result["pages"], 4)
        self.assertEqual(store.checksum(self.output), result["sha256"])
        self.assertEqual(self.texts(), {1: TEXT, 2: self.redirect, 3: "#REDIRECT [[甲]]", 4: ""})
        with patch("latest_view.atomic_file", side_effect=AssertionError):
            repeat = view.refresh_latest(self.root, self.first)
        self.assertEqual(repeat, {**result, "changed": False})
        self.assertTrue(view.refresh_latest(self.root, self.second)["changed"])
        self.assertEqual(self.texts()[1], "新")
        with store.catalog(self.root, self.first["snapshot"]) as original:
            self.assertEqual(original.verify()["verified"]["pages"], 5)

    def test_new_metadata_does_not_rewrite_current_bodies(self):
        first = view.refresh_current(self.root, self.second)
        updated = self.ingest(export((1, "甲", revision(12, "新"))))
        identity = self.output.stat().st_ino
        with patch("latest_view.iter_articles", side_effect=AssertionError):
            result = view.refresh_current(self.root, updated)
        self.assertNotEqual(first["snapshot"], result["snapshot"])
        self.assertEqual(json.loads(self.state.read_bytes())["current"]["snapshot"], result["snapshot"])
        self.assertFalse(result["changed"])
        self.assertEqual(self.output.stat().st_ino, identity)

    def test_selection_and_exact_titles(self):
        view.refresh_latest(self.root, self.first)
        selected = {1: "甲", 2: "别名"}
        view.refresh_latest(self.root, self.first, selection=selected)
        self.assertEqual(self.texts(), {1: TEXT, 2: self.redirect})
        repeat = view.refresh_latest(self.root, self.first, selection={2: "别名", 1: "甲"})
        self.assertFalse(repeat["changed"])
        for selection in ({1: "甲 "}, {5: "模板:甲"}, {1: "甲", 6: "缺页"}, {"1": "甲"}):
            with self.assertRaises(ValueError):
                view.refresh_latest(self.root, self.first, selection=selection)
            self.assertEqual(store.checksum(self.output), repeat["sha256"])
        self.assertTrue(view.refresh_latest(self.root, self.first)["changed"])
        self.assertEqual(len(self.texts()), 4)

    def test_repair_missing_or_corrupted_output(self):
        result = view.refresh_latest(self.root, self.first)
        self.output.write_bytes(b"partial")
        for _ in range(2):
            self.assertTrue(view.refresh_latest(self.root, self.first)["changed"])
            self.assertEqual(store.checksum(self.output), result["sha256"])
            self.output.unlink()

    def test_preserves_local_edits_and_no_return_of_deleted_page_id(self):
        rebuilt = self.ingest(export((9, "甲", revision(200, "新页面"))))
        view.refresh_current(self.root, rebuilt, complete={9: "甲", 2: "别名", 3: "指南:甲", 4: "Mod:甲"})
        self.output.write_bytes(b"local edits")
        old = self.ingest(export((1, "甲", revision(15, "删除之前的修订"))))
        result = view.refresh_current(self.root, old)
        self.assertEqual(Path(result["preserved_local_copy"]).read_bytes(), b"local edits")
        self.assertNotIn(1, self.texts())
        self.assertEqual(self.texts()[9], "新页面")
        self.assertFalse(view.refresh_current(self.root, old)["changed"])
        view.refresh_current(self.root, old, complete={1: "甲"})
        self.assertEqual(self.texts(), {1: "删除之前的修订"})

    def test_interrupt_before_replace(self):
        view.refresh_latest(self.root, self.first)
        replace = Path.replace

        def fail_on_output(source, target):
            if target == self.output:
                raise OSError("interrupted")
            return replace(source, target)

        with patch.object(Path, "replace", fail_on_output), self.assertRaises(OSError):
            view.refresh_latest(self.root, self.second)
        self.assertEqual(self.texts()[1], TEXT)
        self.assertFalse(list(self.output.parent.glob("*.part")))
        self.assertFalse(view.refresh_latest(self.root, self.first)["changed"])
        self.assertIsNone(json.loads(self.state.read_bytes())["pending"])
        self.assertTrue(view.refresh_latest(self.root, self.second)["changed"])
        self.assertEqual(self.texts()[1], "新")

    def test_interrupt_after_first_publish(self):
        save = view._save_state

        def fail_on_commit(path, current, pending=None, **kwargs):
            if pending is None:
                raise OSError("interrupted")
            save(path, current, pending, **kwargs)

        with patch("latest_view._save_state", fail_on_commit), self.assertRaises(OSError):
            view.refresh_latest(self.root, self.first)
        self.assertEqual(self.texts()[1], TEXT)
        self.assertFalse(view.refresh_latest(self.root, self.first)["changed"])
        self.assertIsNone(json.loads(self.state.read_bytes())["pending"])
        self.assertTrue(view.refresh_latest(self.root, self.second)["changed"])

    def test_foreign_file_appears_during_initial_publish(self):
        install = view._install_new

        def competing_write(source, target):
            if target == self.output:
                target.write_bytes(b"mine")
            install(source, target)

        with patch("latest_view._install_new", competing_write), self.assertRaises(FileExistsError):
            view.refresh_latest(self.root, self.first)
        with self.assertRaises(FileExistsError):
            view.refresh_latest(self.root, self.first)
        self.assertEqual(self.output.read_bytes(), b"mine")

    def test_refuse_foreign_files(self):
        self.output.parent.mkdir()
        self.output.write_bytes(b"mine")
        with self.assertRaises(FileExistsError):
            view.refresh_latest(self.root, self.first)
        self.assertEqual(self.output.read_bytes(), b"mine")
        self.output.unlink()
        self.state.write_bytes(b"{}")
        with self.assertRaises(ValueError):
            view.refresh_latest(self.root, self.first)
        self.assertEqual(self.state.read_bytes(), b"{}")
        self.assertFalse(self.output.exists())
        self.state.unlink()
        view.refresh_latest(self.root, self.first)
        other = self.root / "foreign"
        other.write_bytes(b"other")
        other.replace(self.output)
        with self.assertRaises(FileExistsError):
            view.refresh_latest(self.root, self.second)
        self.assertEqual(self.output.read_bytes(), b"other")
