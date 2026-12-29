"""Portable end-to-end tests. All inputs are synthetic, outputs use an isolated directory."""
import base64
import gzip
import json
import math
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from agent import pack, read_json, render
from exchange import normalize_view
from tabular import import_csv

ROOT = Path(__file__).resolve().parent
EXAMPLE = ROOT / "examples"


class ExchangeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)
        self.raw = import_csv(EXAMPLE / "turbine.csv", EXAMPLE / "turbine.mapping.json")
        self.view = read_json(EXAMPLE / "turbine.view.json")

    def cli(self, *args, ok=True):
        result = subprocess.run([sys.executable, "-B", "-X", "utf8", str(ROOT / "agent.py"), *map(str, args)],
                                cwd=self.work, encoding="utf-8", capture_output=True)
        self.assertEqual(result.returncode == 0, ok, result.stdout+result.stderr)
        return json.loads(result.stdout) if ok else result.stderr

    def test_demo_binding_and_output_names(self):
        structure = self.work / "model.json"
        report = self.cli(EXAMPLE / "demo-arm.json", "--save-structure", structure)
        self.assertEqual(report["outputs"], ["model.json"])
        scene = read_json(structure)
        self.assertEqual(scene["parts"][1]["motion"], "dial")
        self.assertEqual(scene["materials"]["window"]["surface"], "glass")
        self.assertEqual(scene["animation"]["effect"], "pulse")
        self.cli(structure, "--save-structure", "again.json")
        self.assertEqual(scene, read_json(self.work / "again.json"))

    def test_two_documents_and_embedded_template(self):
        project, view = self.work / "p.json", self.work / "v.json"
        report = self.cli(EXAMPLE / "turbine.csv", "--mapping", EXAMPLE / "turbine.mapping.json",
                          "--view", EXAMPLE / "turbine.view.json", "--section", EXAMPLE / "turbine.section.json",
                          "--save-view", view, "--save-project", project, "--save-structure", "body.json",
                          "-o", "one.html", "--fragment", "fragment.html")
        self.assertEqual(report["scenes"][0]["counts"], [10, 12, 14])
        v, p = read_json(view), read_json(project)
        self.assertEqual(v, p["view"])
        self.assertEqual(v["animation"]["angles"], {"slow": 60, "fast": -120})
        self.assertEqual(v["selection"], [0, 1, -1])
        self.assertEqual(v["section"]["center"], [0, 1, 0])
        self.assertNotIn("boxes", v)
        self.assertEqual(p["structure"], read_json(self.work / "body.json"))
        for key in ("boxes", "materials", "parts", "tiers", "views", "anchors", "animation"):
            self.assertEqual(p["structure"][key], self.raw[key])
        self.cli(project, "--save-project", "roundtrip.json", "-o", "two.html")
        self.assertEqual(read_json(self.work / "roundtrip.json"), p)
        one = (self.work / "one.html").read_text(encoding="utf-8")
        two = (self.work / "two.html").read_text(encoding="utf-8")
        self.assertEqual(one, two)
        fragment = (self.work / "fragment.html").read_text(encoding="utf-8")
        self.assertIn('id="nh-save-project"', one)
        self.assertNotIn('id="nh-save-project"', fragment)
        self.assertNotIn("createObjectURL", fragment)
        self.assertIn("createSection(", fragment)
        self.assertIn("已有文件", self.cli(project, "-o", "two.html", ok=False))
        self.assertIn("不能相同", self.cli(project, "-o", "same.html", "--fragment", "same.html", ok=False))
        self.assertIn("独立", self.cli(project, "--save-project", project, "--force", ok=False))

    def test_stable_part_ids_and_safe_legacy(self):
        self.raw["parts"][0], self.raw["parts"][1] = self.raw["parts"][1], self.raw["parts"][0]
        self.raw["sourceSha256"] = "new"
        s = pack(self.raw)
        v = {**self.view, "hiddenPartIds": ["guard", "gone"], "hiddenParts": [1], "sourceSha256": "old"}
        result, warnings = normalize_view(s, v)
        self.assertEqual(result["hiddenParts"], [0])
        self.assertTrue(any("gone" in w for w in warnings))
        del v["hiddenPartIds"]
        result, warnings = normalize_view(s, v)
        self.assertEqual(result["hiddenParts"], [])
        self.assertTrue(any("下标" in w for w in warnings))
        del v["sourceSha256"]
        self.assertEqual(normalize_view(s, v)[0]["hiddenPartIds"], ["body"])

    def test_invalid_documents_never_write(self):
        bad = self.work / "bad.json"
        bad.write_text(json.dumps({**self.view, "camera": {"span": -1}}), encoding="utf-8")
        self.cli(EXAMPLE / "press.json", "--view", bad, "-o", "untouched.html", ok=False)
        self.assertFalse((self.work / "untouched.html").exists())
        s = pack(self.raw)
        for override in [{"tier": 0}, {"version": 2}, {"camera": None},
                         {"animation": {"time": -2, "phase": 0, "drive": "running"}},
                         {"section": {"axis": "Y", "cell": [0, 0, 0], "anchor": "missing"}}]:
            with self.subTest(override=override), self.assertRaises(ValueError):
                normalize_view(s, {**self.view, **override})
        for override in [{"opacity": 1.01}, {"surface": "unknown"}]:
            with self.assertRaises(ValueError):
                pack({**self.raw, "materials": {**self.raw["materials"], "unused":
                    {"name": "bad", "color": "#ffffff", **override}}})
        self.raw["parts"][1]["motion"] = "invalid"
        with self.assertRaises(ValueError):
            pack(self.raw)

    @unittest.skipUnless(shutil.which("node"), "Node.js 22+ required for projection import")
    def test_projection_and_java_cli(self):
        from test_station_vanilla import LIGHT
        subprocess.run(["node", "-e", """
            const fs=require("node:fs"), f=require(process.argv[1]).browserFixtures();
            fs.writeFileSync("hall.litematic",f.modern);
            fs.writeFileSync("旧版.schematic",f.classic);
        """, ROOT / "import-source-test.cjs"], cwd=self.work, check=True)
        with ZipFile(self.work / "local.jar", "w") as archive:
            archive.writestr("assets/minecraft/textures/blocks/glass.png", base64.b64decode(LIGHT))
            archive.writestr("assets/minecraft/textures/blocks/not_selected.png", b"ignored")
        java = self.work / "Demo.java"
        java.write_text('class Demo { String[][] a={{"~"}}; String[][] b={{"~A"}}; }', encoding="utf-8")
        report = self.cli("hall.litematic", "旧版.schematic", java, "--array", "b", "--vanilla-jar",
                          "local.jar", "--save-project", "hall.json", "-o", "library.html")
        self.assertEqual([s["counts"] for s in report["scenes"]], [[2], [2], [2]])
        project = read_json(self.work / "hall.json")
        body = project["structure"]
        self.assertEqual(body["tiers"], ["整机"])
        self.assertEqual(body["materials"]["minecraft:glass"]["texture"], "data:image/png;base64," + LIGHT)
        self.assertNotIn("texture", body["materials"]["minecraft:stone"])
        self.assertIn("--array", self.cli(java, "-o", "ambiguous.html", ok=False))
        self.assertFalse((self.work / "ambiguous.html").exists())
        project["view"]["display"] = {"lighting": False, "effects": True}
        (self.work / "flat.json").write_text(json.dumps(project), encoding="utf-8")
        self.cli("flat.json", "--save-view", "flat-view.json")
        self.assertEqual(read_json(self.work / "flat-view.json")["display"], project["view"]["display"])

    @unittest.skipUnless(shutil.which("node"), "Node.js 22+ required for binary import")
    def test_binary_pair_and_zip(self):
        records = [struct.pack(">hhhB", i, 20, 1, i) for i in (1, 2, 3)]
        main = (b"STAR" + struct.pack(">I6hi", 1, 0, 8, 1, 3, 20, 6, 4)
                + struct.pack(">hhhB", 0, 8, 6, 45) + b"".join(records))
        rings = b"STRG" + struct.pack(">I", 1) + b"".join(struct.pack(">I", 1) + r for r in records)
        a, b = "star_that_never_was.bin.gz", "star_rings.bin.gz"
        with ZipFile(self.work / "bundle.zip", "w", compression=ZIP_DEFLATED) as archive:
            for name, data in [(a, main), (b, rings)]:
                contents = gzip.compress(data, mtime=0)
                (self.work / name).write_bytes(contents)
                archive.writestr("folder/" + name, contents)
        for i, inputs in enumerate([(b, a), ("bundle.zip",), (a, "--rings", b)]):
            report = self.cli(*inputs, "--save-structure", f"body{i}.json")
            self.assertEqual([s["counts"] for s in report["scenes"]], [[4, 4]])
        results = [read_json(self.work / f"body{i}.json") for i in range(3)]
        self.assertEqual(results[0], results[2])
        for key in ("boxes", "parts", "materials", "controller"):
            self.assertEqual(results[0][key], results[1][key])

    def test_slice_pan(self):
        scene = pack(self.raw)
        section = read_json(EXAMPLE / "turbine.section.json")
        for view in ("detail", "full"):
            section.update(view=view, pan=[1.125, -3.5])
            v, _ = normalize_view(scene, self.view, section)
            self.assertEqual(v["section"]["pan"], [1.125, -3.5])
            self.assertEqual(v["selection"], [0, 1, -1])
            self.assertEqual(normalize_view(scene, v)[0]["section"], v["section"])
        for pan in ([0], [True, 0], [0, math.inf], None, ["0", 0], [0, 1e20]):
            with self.subTest(pan=pan), self.assertRaises(ValueError):
                normalize_view(scene, self.view, {**section, "pan": pan})

    def test_follow_and_half_space(self):
        self.raw["animation"]["initial"] = 3
        self.raw["views"] = [{"name":"跟随", "target":[2, 2, 0], "span":4, "yaw":0, "pitch":0, "follow":"slow"}]
        self.raw["initialView"] = "跟随"
        v, _ = normalize_view(pack(self.raw))
        self.assertAlmostEqual(v["camera"]["yaw"], math.pi/2)
        self.assertAlmostEqual(v["camera"]["target"][2], 2)
        half = {"mode":"half", "axis":"Z", "level":-1}
        self.assertEqual(normalize_view(pack(self.raw), {**v, "section":half})[0]["section"], half)

    def test_no_markup_interpolation_and_old_format(self):
        self.raw["name"] = "</script><img src=invalid>"
        self.assertNotIn(self.raw["name"], render([pack(self.raw)], False))
        tsv = self.work / "voxels.tsv"
        tsv.write_text("x\ty\tz\tblock\tpart\n1\t1\t0\twood\t木件\n", encoding="utf-8")
        out = self.cli(tsv, EXAMPLE / "press.json", "--compare", EXAMPLE / "sweep.json", "-o", "inputs.html")
        self.assertEqual([s["counts"] for s in out["scenes"]], [[1], [74], [2]])


if __name__ == "__main__":
    unittest.main()
