"""Exercise the public CSV example, validation and conversion CLI with synthetic data."""
import base64
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from agent import pack, read_json
from tabular import import_csv

ROOT = Path(__file__).resolve().parent
CSV = ROOT / "examples/turbine.csv"
MAPPING = ROOT / "examples/turbine.mapping.json"


class TableTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)

    def test_example(self):
        scene = import_csv(CSV, MAPPING)
        self.assertEqual(pack(scene)["counts"], [10, 12, 14])
        self.assertEqual(scene["boxes"][0], [-1, 0, 0, 3, 1, 1, "housing", 0, 1])
        self.assertEqual([b[-2] for b in scene["boxes"][-6:]], [1, 1, 2, 2, 3, 3])
        self.assertEqual(scene["parts"][2]["motion"], "slow")
        self.assertEqual(scene["parts"][3]["motion"], "fast")
        self.assertNotIn("rules", scene)
        for key, value in read_json(MAPPING).items():
            if key != "rules":
                self.assertEqual(scene[key], value, key)

    def test_relative_texture(self):
        path = self.directory / "mapping.json"
        scene = read_json(MAPPING)
        image = ("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk"
                 "+A8AAQUBAScY42YAAAAASUVORK5CYII=")
        (self.directory / "pixel.png").write_bytes(base64.b64decode(image))
        scene["materials"]["blade"]["texture"] = "pixel.png"
        path.write_text(json.dumps(scene), encoding="utf-8")
        result = import_csv(CSV, path)
        self.assertEqual(result["materials"]["blade"]["texture"], "data:image/png;base64," + image)

    def test_csv_errors(self):
        path = self.directory / "cells.csv"
        for line, error in [
            ("1,0,0,1,unknown,0", "未知材料"),
            ("1,0,0,1,glass,1", "运动设置不符"),
            ("1,0,0,1,shaft,1", "未匹配部件"),
            ("1,0,0,1,shaft,2", "rotating"),
            ("1,0,0,1,shaft", "列数"),
            ("1,0,0,1,shaft,0,9", "列数"),
        ]:
            with self.subTest(line=line):
                path.write_text("tier,x,y,z,material,rotating\n" + line, encoding="utf-8-sig")
                with self.assertRaisesRegex(ValueError, "cells.csv:2 .*" + error):
                    import_csv(path, MAPPING)

    def test_mapping_errors(self):
        path = self.directory / "mapping.json"
        for rule, error in [
            ({"part": "body", "teir": 3}, "无效的部件规则"),
            ({"part": "missing"}, "未知部件"),
            ({"part": "body", "tier": 4}, "等级超出范围"),
        ]:
            with self.subTest(rule=rule):
                scene = read_json(MAPPING)
                scene["rules"].append(rule)
                path.write_text(json.dumps(scene), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, error):
                    import_csv(CSV, path)

    def test_cli(self):
        path = self.directory / "scene.json"
        cmd = [sys.executable, "-B", "-X", "utf8", str(ROOT / "tabular.py"), str(CSV),
               "--mapping", str(MAPPING), "-o", str(path)]
        result = subprocess.run(cmd, check=True, capture_output=True)
        self.assertEqual(json.loads(result.stdout)["counts"], [10, 12, 14])
        self.assertEqual(read_json(path), import_csv(CSV, MAPPING))
        self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)
        before = path.read_bytes()
        bad = self.directory / "overlap.csv"
        bad.write_text(CSV.read_text(encoding="utf-8").rstrip() + "\n1,0,0,0,housing,0\n", encoding="utf-8")
        cmd[5] = str(bad)
        result = subprocess.run(cmd + ["--force"], capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("格位重叠", result.stderr.decode("utf-8"))
        self.assertEqual(path.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
