"""Input tests use only Python. Set OFFSCREEN_GL_TESTS=1 for the real CLI + GPU checks."""

import base64
import csv
import io
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zlib

import agent
import gif_export
from compare import cases
from exchange import prepare

ROOT = Path(__file__).resolve().parent
MEDIA = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def png_uri(side=2, rgba=(27, 48, 62, 128)):
    """Tiny uniform test tile. The test suite does not need Pillow or any game assets."""
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

    header = struct.pack(">2I5B", side, side, 8, 6, 0, 0, 0)
    rows = (b"\0" + bytes(rgba) * side) * side
    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")
    return "data:image/png;base64," + base64.b64encode(data).decode("ascii")


class InputTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)
        self.model = read(ROOT / "examples/rig.json")
        self.view = read(ROOT / "examples/view.json")

    def plan(self, *extra):
        project = dict(format="gtnh-preview-project", version=1, structure=self.model, view=self.view)
        path = self.work / "project.json"
        path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
        args = ["agent.py", "structure", "--structure", str(path), *extra]
        with patch.object(sys, "argv", args):
            a = agent.arguments()
        cfg, report = prepare(a, self.work)
        cases(a, cfg, report)
        return cfg, report

    def test_project_and_camera(self):
        cfg, result = self.plan("--pitch", "0.25")
        self.assertEqual((cfg["pitch"], cfg["yaw"], cfg["x"], cfg["y"], cfg["z"]), (.25, .57, 0, 1.4, 0))
        self.assertEqual((cfg["start"], cfg["phase"], cfg["projection"]), (1.25, .5, "orthographic"))
        self.assertEqual(result["structure"]["cells"], 164)
        self.assertEqual(result["structure"]["tracks"][0]["material"], "green")

    def test_stable_hidden_beats_indices(self):
        self.view.update(hiddenParts=[0], hiddenPartIds=["shield"])
        _, result = self.plan()
        self.assertEqual(result["structure"]["glassCells"], 0)
        self.assertFalse(result["structure"]["parts"][0]["hidden"])
        self.view["hiddenPartIds"] = ["old-window"]
        with self.assertRaisesRegex(ValueError, "hiddenPartId"):
            self.plan()

    def test_glass_identity_and_opacity(self):
        window = self.model["materials"]["window"]
        for opacity in (1, .999, .5, 0):
            with self.subTest(opacity=opacity):
                window["opacity"] = opacity
                _, report = self.plan()
                self.assertEqual(report["structure"]["glassCells"], 35)
                surface = report["structure"]["glass"]["materials"]["window"]
                self.assertEqual((surface["mode"], surface["opacity"], surface["cullSame"]), ("color", opacity, True))
                if opacity == 1:
                    self.assertTrue(any("无 PNG" in w for w in report["warnings"]))
        del window["opacity"]
        self.assertEqual(self.plan()[1]["structure"]["glass"]["materials"]["window"]["opacity"], .32)
        window["air"] = True
        self.assertEqual(self.plan()[1]["structure"]["glassCells"], 0)

    def test_glass_styles_and_face_overrides(self):
        tiles = [png_uri(rgba=(i, 100, 120, 255)) for i in range(5)]
        self.model.update(compact=dict(tiles=tiles), initialStyle="compact")
        self.model["materials"]["window"].update(compact=True, opacity=1, texture=tiles[2], faces={"north": tiles[4]})
        for style, expected, count in [(None, "compact", 5), ("single", "single", 5),
                                       ("texture", "texture", 2), ("solid", "color", 0)]:
            with self.subTest(style=style):
                self.view["display"] = {"style": style} if style else {}
                glass = self.plan()[1]["structure"]["glass"]
                material = glass["materials"]["window"]
                self.assertEqual((material["mode"], len(glass["images"])), (expected, count))
                faces = material["faces"]
                self.assertEqual(faces["north"] != faces["south"], style == "texture")
                if style == "single":
                    self.assertEqual(set(faces.values()), {glass["compact"][0]})

    def test_glass_input_fallback_and_validation(self):
        self.view["display"] = {"style": "compact"}
        window = self.model["materials"]["window"]
        window.update(compact=True, texture="https://example.invalid/do-not-read.png", faces={"up": png_uri()})
        _, report = self.plan()
        self.assertEqual(report["structure"]["glass"]["materials"]["window"]["mode"], "mixed")
        self.assertTrue(any("未读取外部" in w for w in report["warnings"]))
        self.assertTrue(any("缺少五张" in w for w in report["warnings"]))
        for key, bad in [("texture", "data:image/png;base64,!"), ("texture", "data:image/png;base64,YWJj"),
                         ("tiles", 3), ("cullSame", "false"), ("faces", {"other": png_uri()})]:
            with self.subTest(key=key), patch.dict(window, {key: bad}), self.assertRaises(ValueError):
                self.plan()
        for tiles in [[png_uri(3)] * 5, [png_uri()] * 4 + [png_uri(4)]]:
            self.model["compact"] = {"tiles": tiles}
            with self.assertRaisesRegex(ValueError, "equal even"):
                self.plan()

    def test_half_space_and_tier(self):
        self.view.update(tier=1, section=dict(mode="half", axis="X", level=2))
        _, result = self.plan()
        model = result["structure"]
        self.assertFalse(model["tracks"][0]["included"])
        self.assertEqual(model["parts"][3]["cells"], 0)
        self.assertEqual(model["parts"][2]["cells"], 8)

    def test_separate_slice_panel(self):
        self.view["section"] = dict(mode="slice", axis="Y", cell=[3, 0, 0], center=[0, 0, 0])
        cfg, layer = self.plan()
        self.assertEqual(layer["structure"]["cells"], 20)
        self.assertEqual(cfg["pitch"], .39)
        self.assertEqual(cfg["drive"], "running")
        cfg, flat = self.plan("--slice")
        self.assertEqual(flat["structure"]["cells"], 20)
        self.assertEqual(cfg["drive"], "restored")
        self.assertAlmostEqual(cfg["pitch"], -1.5707963267948966)

    def test_anchor_and_local_cell(self):
        path = self.work / "section.json"
        path.write_text(json.dumps(dict(format="voxel-section", version=1, tier=1,
                                        axis="Y", anchor="controller", cell=[3, 1, 4])), encoding="utf-8")
        _, result = self.plan("--section", str(path))
        self.assertEqual(result["structure"]["tracks"][0]["cell"], [3, 0, 0])

    def test_timing_and_batch(self):
        self.view["animation"].update(drive="off", ramp=.5, phase=-1)
        cfg, result = self.plan("--compare", "lighting", "--compare", "layers")
        self.assertEqual((cfg["drive"], cfg["ramp"], cfg["start"]), ("off", .5, 1.25))
        self.assertEqual(len(result["variants"]), 4)
        self.assertNotEqual(result["variants"][1]["background"], cfg["background"])

    def test_bad_inputs(self):
        for field, value in [("controller", [0, 0, 0]), ("version", 2), ("tier", 0),
                             ("display", {"colors": []}), ("display", {"effects": 1}), ("section", 1),
                             ("camera", {"pitch": float("nan")}), ("animation", {"ramp": -1})]:
            with self.subTest(field=field), patch.dict(self.view, {field: value}), self.assertRaises(ValueError):
                self.plan()
        self.model["boxes"].append(self.model["boxes"][0])
        with self.assertRaisesRegex(ValueError, "overlap"):
            self.plan()

    def test_template_defaults_and_mismatch(self):
        self.view["camera"] = {"span": 30}
        self.view.update(layers=["geometry", "glass"], display={"style": "solid", "colors": {"cap": "#80d0c1"}})
        cfg, report = self.plan()
        self.assertEqual((cfg["width"], cfg["height"], cfg["distance"]), (800, 800, 45))
        self.assertEqual(cfg["layers"], "solid,glass")
        self.assertEqual(report["warnings"], [])
        del self.view["hiddenPartIds"]
        self.view.update(sourceSha256="older", hiddenParts=[1])
        with self.assertRaisesRegex(ValueError, "hash changed"):
            self.plan()

    def test_non_finite_motion_group(self):
        self.model["animation"]["groups"][0]["offsetDeg"] = float("inf")
        with self.assertRaisesRegex(ValueError, "motion groups"):
            self.plan()

    def test_reject_pose_changing_batch(self):
        path = self.work / "variants.json"
        path.write_text('[{"name":"wrong","start":4}]', encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "pose-changing"):
            self.plan("--batch", str(path))


class GifTests(unittest.TestCase):
    def test_timing(self):
        for frames, fps, target, count, duration in [(180, 30, 20, 120, 600), (1080, 30, 20, 720, 3600),
                                                      (35, 30, 20, 23, 117), (1, 120, 50, 1, 2), (3, 30, 1, 1, 10)]:
            with self.subTest(frames=frames):
                n, cs, last = gif_export.timing(frames, fps, target)
                self.assertEqual((n, cs), (count, duration))
                self.assertGreaterEqual(last, 2)
                self.assertEqual(int((n - 1) * cs / n + .5) + last, cs)

    def test_invalid_options_before_java(self):
        for args in ("--gif-fps 10", "--gif-size 4 4", "--gif --gif-size 0 240", "--gif --gif-size 1 4097",
                     "--gif --gif-fps 0", "--gif --gif-fps 21", "--fps 60 --gif --gif-fps 51"):
            with self.subTest(args=args), patch.object(sys, "argv", ["agent.py", "demo", *args.split()]), \
                    patch.object(sys, "stderr", io.StringIO()), self.assertRaises(SystemExit):
                agent.arguments()
        with patch.object(sys, "argv", ["agent.py", "demo", "--gif"]), patch("shutil.which", return_value=None), \
                patch.object(sys, "stderr", io.StringIO()) as err, self.assertRaises(SystemExit):
            agent.arguments()
        self.assertIn("ffmpeg", err.getvalue())

    @staticmethod
    def probe(path):
        raw = subprocess.check_output(["ffprobe", "-v", "error", "-show_entries",
                                       "stream=width,height,nb_frames,duration", "-of", "json", str(path)])
        stream = json.loads(raw)["streams"][0]
        return stream["width"], stream["height"], int(stream["nb_frames"]), float(stream["duration"])

    @unittest.skipUnless(MEDIA, "requires ffmpeg and ffprobe")
    def test_reencode_timing_padding_and_source_protection(self):
        with tempfile.TemporaryDirectory() as folder:
            src = Path(folder) / "原始 帧"
            src.mkdir()
            settings = dict(frames=36, fps=30, variants=1)
            (src / "manifest.json").write_text(json.dumps(dict(settings=settings)), encoding="utf-8")
            colors = {0: (180, 90, 10, 255), 2: (10, 180, 90, 255)}
            for index in range(36):
                uri = png_uri(8, colors.get(index, (30, 90, 180, 255)))
                (src / f"frame-{index:06}.png").write_bytes(base64.b64decode(uri.split(",")[1]))
            cmd = [sys.executable, "-B", "-X", "utf8", str(ROOT / "gif_export.py"), str(src)]
            dst = Path(folder) / "分享"
            args = [*cmd, "-o", str(dst), "--frames", "35", "--gif-fps", "20", "--gif-size", "19", "11"]
            result = json.loads(subprocess.check_output(args))
            self.assertEqual(result["output"], dst.name)
            self.assertNotIn("source", result)
            self.assertEqual(result["gif"]["durationCs"], 117)
            gif = dst / "preview.gif"
            self.assertEqual(self.probe(gif), (19, 11, 23, 1.17))
            self.assertIn(b"NETSCAPE2.0\x03\x01\x00\x00", gif.read_bytes())
            pixels = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(gif), "-frames:v", "2",
                                              "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"])
            self.assertEqual(pixels[:3], b"\0\0\0")
            center = (5 * 19 + 9) * 3
            self.assertGreater(pixels[center], 150)
            # The second sample is closer to source frame 2 (green) than frame 1 (blue).
            self.assertGreater(pixels[19 * 11 * 3 + center + 1], 150)
            self.assertEqual(len(list(src.iterdir())), 37)
            self.assertNotEqual(subprocess.run(args, capture_output=True).returncode, 0)
            short = Path(folder) / "one"
            subprocess.check_output([*cmd, "-o", str(short), "--frames", "1", "--gif-fps", "1"])
            self.assertEqual(self.probe(short / "preview.gif"), (8, 8, 1, .03))
            native = Path(folder) / "native"
            subprocess.check_output([*cmd, "-o", str(native)])
            self.assertEqual(self.probe(native / "preview.gif"), (8, 8, 36, 1.2))
            (src / "frame-000035.png").unlink()
            missing = subprocess.run([*cmd, "-o", str(Path(folder) / "incomplete")], capture_output=True)
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn(b"frame-000035.png", missing.stderr)


@unittest.skipUnless(os.getenv("OFFSCREEN_GL_TESTS") == "1", "requires LWJGL and OpenGL")
class RenderTests(unittest.TestCase):
    def render(self, *args):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        out = Path(temp.name) / "frames"
        cmd = [sys.executable, "-X", "utf8", "-B", str(ROOT / "agent.py"), *args, "-o", str(out)]
        result = subprocess.run(cmd, cwd=ROOT, encoding="utf-8", capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        summary = json.loads(result.stdout)
        manifest = read(out / "manifest.json")
        self.assertEqual(summary["output"], out.name)
        for record in (summary, manifest["result"]):
            self.assertTrue({"renderer", "opengl", "java"}.isdisjoint(record))
        for record in (summary, manifest):
            self.assertNotIn(json.dumps(str(out.parent))[1:-1], json.dumps(record))
        with (out / "frames.csv").open(encoding="utf-8") as log:
            rows = list(csv.DictReader(log))
        self.assertGreater(int(rows[0]["nonBackgroundPixels"]), 0)
        return out, manifest, rows

    @unittest.skipUnless(MEDIA, "requires ffmpeg and ffprobe")
    def test_gif_and_video_share_original_frames(self):
        options = ["demo", "--frames", "12", "--fps", "24", "--size", "144", "108", "--compare", "lighting"]
        out, data, rows = self.render(*options, "--video", "--gif", "--gif-size", "99", "81", "--gif-fps", "12")
        baseline, plain, original = self.render(*options, "--video")
        self.assertNotIn("gif", plain)
        self.assertFalse(list(baseline.glob("*.gif")))
        self.assertEqual(rows, original)
        self.assertEqual(data["gif"]["frames"], 6)
        for name in ("preview", "compare"):
            self.assertEqual(GifTests.probe(out / (name + ".gif")), (99, 81, 6, .5))
            self.assertEqual(GifTests.probe(out / (name + ".mp4")), GifTests.probe(baseline / (name + ".mp4")))
        self.assertEqual(GifTests.probe(out / "preview.mp4"), (144, 108, 12, .5))
        for file in baseline.glob("*.png"):
            self.assertEqual(file.read_bytes(), (out / file.name).read_bytes())

    def test_demo(self):
        _, data, _ = self.render("demo", "--check", "--pitch", "0.26", "--yaw", "2.6")
        self.assertEqual(data["result"]["demoChecks"], 2)

    def test_generic(self):
        out, data, rows = self.render("structure", "--structure", "examples/rig.json", "--view", "examples/view.json",
                                      "--batch", "examples/batch.json", "--frames", "2", "--lock-pose", "--check")
        self.assertEqual(data["result"]["meshChecks"], 5)
        self.assertEqual(data["result"]["glassChecks"], 5)
        self.assertEqual(data["variants"][0]["firstFrame"]["centerRGB"], rows[0]["centerRGB"])
        self.assertEqual(len(rows), 8)
        self.assertTrue((out / "compare-000001.png").is_file())
        for row in rows:
            self.assertAlmostEqual(float(row["group1Deg"]), 37.5)
            self.assertAlmostEqual(float(row["group2Deg"]), -56.25)
        self.assertNotEqual(rows[0]["phase"], rows[-1]["phase"])

    def test_box_repacking_preserves_alpha_blend(self):
        model = dict(parts=[dict(name="Windows")],
                     materials={"a": dict(color="#fe3311", opacity=.4), "b": dict(color="#2244ed", opacity=.5)},
                     boxes=[[0, 0, 2, 2, 1, 1, "a", 0, 1], [0, 0, -2, 2, 1, 1, "b", 0, 1]])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "windows.json"

            def frame():
                path.write_text(json.dumps(model), encoding="utf-8")
                out, _, _ = self.render("structure", "--structure", str(path), "--size", "128", "128")
                return (out / "frame-000000.png").read_bytes()

            before = frame()
            model["boxes"] = [[x, 0, z, 1, 1, 1, "a" if z == 2 else "b", 0, 1] for x in range(2) for z in (-2, 2)]
            self.assertEqual(before, frame())

    def test_glass_interfaces(self):
        parts = [dict(name=k) for k in ("joined", "separate", "mixed", "fixed", "rotor")]
        parts[-1]["motion"] = "rotor"
        model = dict(parts=parts, animation=dict(groups=[dict(id="rotor", degreesPerSecond=30)]),
                     materials={k: dict(color="#6cbacc", surface="glass", opacity=1 if k == "a" else .999,
                                        cullSame=k != "b") for k in "abc"},
                     boxes=[[0, 0, 0, 2, 1, 1, "a", 0, 1], [0, 2, 0, 2, 1, 1, "b", 1, 1],
                            [0, 4, 0, 1, 1, 1, "a", 2, 1], [1, 4, 0, 1, 1, 1, "c", 2, 1],
                            [0, 6, 0, 1, 1, 1, "a", 3, 1], [1, 6, 0, 1, 1, 1, "a", 4, 1]])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "interfaces.json"
            path.write_text(json.dumps(model), encoding="utf-8")
            _, data, _ = self.render("structure", "--structure", str(path), "--size", "128", "128", "--drive", "running")
        self.assertEqual(data["structure"]["glassCells"], 8)
        self.assertEqual([p["glassFaces"] for p in data["structure"]["parts"]], [10, 12, 12, 6, 6])
        self.assertEqual(data["result"]["flatGlassFaces"], 46)


if __name__ == "__main__":
    unittest.main()
