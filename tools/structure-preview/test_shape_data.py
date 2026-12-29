"""Portable checks for authoring errors and the private sparse-cell codec."""
import base64
import gzip
import unittest
from copy import deepcopy

from agent import pack, scene_from_cells
from shape_data import compact_shapes


class ShapeDataTests(unittest.TestCase):
    @staticmethod
    def fixture():
        return dict(name="长廊", parts=[dict(name="主体")],
                    materials={"A": dict(name="主体", color="#123456"),
                               "B": dict(name="基材", color="#456789")},
                    boxes=[[-7, 2, -111, 1, 1, 330, "A", 0, 1]],
                    shapeTemplates=[dict(boxes=[[0, 0, 0, 16, 8, 16, "B"]]),
                                    dict(kind="architecture", shape=0, base="B", turn=3)],
                    shapeCells=[[-7, 2, z, z & 1] for z in range(218, -112, -1)])

    def test_private_payload(self):
        scene = self.fixture()
        original = deepcopy(scene)
        packed = pack(scene)
        data = compact_shapes(packed)
        raw = gzip.decompress(base64.b64decode(data["shapeCells"], validate=True))
        self.assertEqual(raw[:4], b"VSC1")
        self.assertEqual(len(raw), 4+6*330)
        self.assertEqual(raw[4:4+4*330], bytes(4*330))
        self.assertEqual(raw[4+4*330:4+5*330], bytes(z & 1 for z in range(-111, 219)))
        self.assertEqual(original, scene)
        self.assertIsInstance(packed["shapeCells"], list)

    def test_absent_carrier(self):
        for change in ([-7, 1, 0, 0], [-7, 2, 219, 0], [-7, 2, 0, 100],
                       [-7, 2, 0, 0], [-7, 2, 0.5, 0]):
            with self.subTest(change=change), self.assertRaises(ValueError):
                scene = self.fixture()
                scene["shapeCells"].append(change)
                pack(scene)

    def test_bad_shapes(self):
        for invalid in (dict(kind="architecture", shape=0, base="B", side=6),
                        dict(kind="architecture", shape=0, base="C"),
                        dict(boxes=[[0, 1, 0, 1, 1, 1]]),
                        dict(boxes=[[0, 0, 0, 16, 16, 16, "missing"]]),
                        dict(triangles=[[0, 0, 0, 1, 1, 1, 0, 0, float("inf")]])):
            with self.subTest(item=invalid), self.assertRaises(ValueError):
                scene = self.fixture()
                scene["shapeTemplates"][0] = invalid
                pack(scene)

    def test_manual_palette(self):
        cells = [(0, 0, 1, "B", "主体"), (1, 0, 1, "minecraft:stone_slab:8", "主体")]
        palette = {"B": dict(block="minecraft:oak_stairs", properties=dict(facing="south"))}
        data = scene_from_cells("楼梯", cells, {}, palette)
        self.assertEqual(data["materials"]["B"]["properties"]["facing"], "south")
        self.assertEqual(data["materials"]["minecraft:stone_slab:8"]["block"], "minecraft:stone_slab:8")
        self.assertEqual(pack(data)["counts"], [2])


if __name__ == "__main__":
    unittest.main()
