"""The station converter should work without a local game installation in CI."""
import base64
import io
import unittest
from zipfile import ZipFile

from agent import pack
from examples.station import MATERIALS
from examples.station_vanilla import apply_blocks

# Two synthetic 16x16 grayscale swatches, with no game assets.
LIGHT = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAAAAAA6mKC9AAAAD0lEQVR4nGP4jwYYRrYAAID5/wEokJxdAAAAAElFTkSuQmCC"
DARK = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAAAAAA6mKC9AAAADUlEQVR4nGNgGAXIAAABEAABoJMRpQAAAABJRU5ErkJggg=="
NAMES = """quartz_block_side quartz_block_top quartz_block_bottom quartz_block_chiseled
quartz_block_chiseled_top sandstone_normal sandstone_top sandstone_bottom stonebrick
wool_colored_gray wool_colored_cyan diamond_block lapis_block gold_block planks_acacia
hardened_clay_stained_red glowstone glass glass_yellow""".split()


def fixture(with_yellow=True):
    archive = ZipFile(io.BytesIO(), "w")
    for name in NAMES:
        if not with_yellow and name == "glass_yellow":
            continue
        pixel = DARK if name.endswith(("_bottom", "_yellow")) else LIGHT
        archive.writestr("assets/minecraft/textures/blocks/" + name + ".png", base64.b64decode(pixel))
    return archive


class VanillaStationTests(unittest.TestCase):
    def setUp(self):
        self.source = dict(name="测试站", parts=[dict(name="窗格")], materials=MATERIALS,
                           boxes=[[0, 0, 0, 1, 2, 1, "amber", 0, 1]],
                           sourceSha256="old", initialPreview={"style": "solid"})

    def test_blocks_views_and_fallback(self):
        with fixture() as archive:
            clear = apply_blocks(self.source, archive, "clear")
            yellow = apply_blocks(clear, archive, "yellow")
        self.assertNotIn("initialPreview", clear)
        self.assertNotIn("sourceSha256", clear)
        self.assertEqual(len(yellow["views"]), 2)
        self.assertEqual(clear["boxes"], self.source["boxes"])
        self.assertEqual(clear["initialStyle"], "texture")
        self.assertNotIn("texture", self.source["materials"]["amber"])
        for key, material in clear["materials"].items():
            self.assertEqual(material["color"], MATERIALS[key]["color"])
            self.assertTrue(material["texture"].endswith(LIGHT))
        self.assertTrue(clear["materials"]["lime"]["faces"]["down"].endswith(DARK))
        self.assertTrue(clear["materials"]["ash"]["faces"]["up"].endswith(LIGHT))
        self.assertTrue(yellow["materials"]["amber"]["texture"].endswith(DARK))
        window = clear["materials"]["amber"]
        self.assertEqual(window["surface"], "glass")
        self.assertEqual(window["opacity"], 1)
        self.assertIs(window["cullSame"], True)
        self.assertNotIn("glow", window)
        self.assertEqual(pack(clear)["counts"], [2])
        window["cullSame"] = "false"
        with self.assertRaisesRegex(ValueError, "cullSame"):
            pack(clear)

    def test_missing_glass_is_not_substituted(self):
        with fixture(with_yellow=False) as archive:
            apply_blocks(self.source, archive, "clear")
            with self.assertRaisesRegex(ValueError, "glass_yellow.png"):
                apply_blocks(self.source, archive, "yellow")
            with self.assertRaisesRegex(ValueError, "station.py"):
                apply_blocks({"materials": {}}, archive, "clear")


if __name__ == "__main__":
    unittest.main()
