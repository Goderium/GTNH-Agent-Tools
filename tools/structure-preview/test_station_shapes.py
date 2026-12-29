"""Station geometry regressions using only synthetic textures."""
import base64
from collections import Counter
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from examples import station, station_shapes, station_vanilla
from test_station_vanilla import DARK, LIGHT, fixture


class StationShapesTests(unittest.TestCase):
    def test_million_cells_and_orientations(self):
        original = station.build()
        with fixture() as jar:
            plain = station_vanilla.apply_blocks(station.scene(original), jar, "clear")
        model = station_shapes.apply_shapes(plain)
        self.assertEqual(model["parts"], plain["parts"])
        self.assertEqual(model["views"][:8], plain["views"])
        self.assertEqual(model["initialView"], "云穹全景")
        self.assertEqual(len(set(v["name"] for v in model["views"])), 13)
        self.assertEqual(len(original.cells), 1_000_000)
        self.assertEqual(len(model["parts"]), 14)
        materials = model["materials"]
        self.assertTrue(all(m["texture"].endswith(LIGHT) for m in materials.values()))
        self.assertEqual(materials["entry"]["faces"], plain["materials"]["lime"]["faces"])
        self.assertNotIn("properties", materials["rail"])
        self.assertNotIn("properties", materials["pane"])
        self.assertEqual(materials["pane"]["surface"], "glass")

        probes = {(0, 1, -162): "entry", (24, 65, -66): "descent", (150, 44, -54): "rail",
                  (150, 41, -54): "grilleZ", (-12, 14, -155): "lantern", (25, 42, -84): "seat",
                  (63, 73, -59): "fascia", (144, 65, 34): "pane", (56, 47, -79): "pane",
                  (51, 55, 143): "jade1", (45, 55, 143): "jade3",
                  (49, 137, -24): "brass3", (-49, 137, -24): "brass1"}
        counts = Counter()
        for x, y, z, w, h, d, key, part, tier in model["boxes"]:
            self.assertEqual(tier, 1)
            for cell in product(range(x, x+w), range(y, y+h), range(z, z+d)):
                old, owner = original.cells.pop(cell)
                self.assertEqual(owner, part)
                if key != old:
                    counts[materials[key]["block"]] += 1
                if cell in probes:
                    self.assertEqual(key, probes.pop(cell))
        self.assertFalse(original.cells)
        self.assertFalse(probes)
        self.assertEqual(counts, {"minecraft:quartz_stairs": 4940, "minecraft:sandstone_stairs": 2080,
                                  "minecraft:acacia_slab": 1456, "minecraft:quartz_slab": 5860,
                                  "minecraft:glass_pane": 12384, "minecraft:acacia_fence": 3556,
                                  "ForgeMultipart:block": 4966, "littletiles:BlockLittleTiles": 1214,
                                  "architecturecraft:shape": 38076})
        self.assertEqual(materials["entry"]["properties"]["facing"], "south")
        self.assertEqual(materials["descent"]["properties"]["facing"], "north")
        self.assertEqual(materials["seat"]["properties"]["type"], "bottom")
        self.assertEqual(materials["fascia"]["properties"]["type"], "top")
        for key in ("brass1", "brass3", "jade1", "jade3"):
            roof = materials[key]["geometry"]
            self.assertEqual((roof["shape"], roof["side"], roof["turn"]), (0, 0, int(key[-1])))
            self.assertEqual(roof["base"], key[:-1])

    def test_microblocks_have_no_overlap_or_hidden_filler(self):
        with fixture() as jar:
            source = station_vanilla.apply_blocks(dict(materials=station.MATERIALS, boxes=[1]), jar, "yellow")
        materials = station_shapes.palette(source["materials"])
        self.assertEqual(materials["pane"]["block"], "minecraft:yellow_stained_glass_pane")
        self.assertTrue(materials["pane"]["texture"].endswith(DARK))
        for key in ("grilleX", "grilleZ", "lantern"):
            occupied = set()
            for x, y, z, x1, y1, z1, material in materials[key]["geometry"]["boxes"]:
                self.assertIn(material, station.MATERIALS)
                for lo, hi in ((x, x1), (y, y1), (z, z1)):
                    self.assertTrue(0 <= lo < hi <= 16)
                cells = set(product(range(x, x1), range(y, y1), range(z, z1)))
                self.assertTrue(occupied.isdisjoint(cells))
                occupied.update(cells)
            self.assertEqual((8, 8, 8) in occupied, key == "lantern")

    def test_oak_uses_supplied_texture_and_wrong_source_fails(self):
        with self.assertRaisesRegex(ValueError, "station_vanilla.py"):
            station_shapes.apply_shapes({"materials": station.MATERIALS})
        with TemporaryDirectory() as tmp, fixture() as archive:
            source = station_vanilla.apply_blocks(dict(materials=station.MATERIALS, boxes=[1]), archive, "clear")
            path = Path(tmp) / "client.jar"
            with ZipFile(path, "w") as jar:
                jar.writestr("assets/minecraft/textures/blocks/planks_oak.png", base64.b64decode(DARK))
                jar.writestr("assets/minecraft/textures/blocks/glass_pane_top.png", base64.b64decode(LIGHT))
            palette = station_shapes.palette(source["materials"], path)
            self.assertTrue(palette["pane"]["faces"]["up"].endswith(LIGHT))
            rail = palette["rail"]
            self.assertEqual(rail["block"], "minecraft:oak_fence")
            self.assertTrue(rail["texture"].endswith(DARK))


if __name__ == "__main__":
    unittest.main()
