"""Validation and private HTML encoding for sparse sub-block geometry."""
import base64
import gzip
import math
import struct
from bisect import bisect_right


def validate_shapes(scene, runs):
    """The normal run encoder sorts and checks the complete carrier grid first."""
    cells = scene.get("shapeCells", [])
    templates = scene.get("shapeTemplates", [])
    materials = scene["materials"]
    if not isinstance(templates, list) or len(templates) > 65535:
        raise ValueError("异形模板需要列表，最多 65,535 个")
    if not isinstance(cells, list) or len(cells) > 2_000_000:
        raise ValueError("异形格需要列表，最多 200 万格")

    def valid_number(value):
        return type(value) in (float, int) and math.isfinite(value) and abs(value) <= 256

    def geometry(item):
        if not isinstance(item, dict):
            raise ValueError("无效的异形方块定义")
        if item.get("kind") == "architecture":
            for key, low, high in (("shape", 0, 116), ("side", 0, 5), ("turn", 0, 3),
                                   ("offset", -128, 127), ("disconnected", -128, 255)):
                value = item.get(key, 0 if key != "shape" else None)
                if type(value) is not int or not low <= value <= high:
                    raise ValueError("建筑师构件姿态无效 " + key)
            if item.get("base") not in materials or item.get("secondary", item["base"]) not in materials:
                raise ValueError("建筑师构件引用未知材料")
            return
        if not (item.get("boxes") or item.get("triangles")):
            raise ValueError("异形方块缺少形状")
        for name, size, limit in (("boxes", 6, 8192), ("triangles", 9, 65536)):
            rows = item.get(name, [])
            if not isinstance(rows, list) or len(rows) > limit:
                raise ValueError("异形几何列表无效或过长 " + name)
            for row in rows:
                if (not isinstance(row, list) or len(row) not in (size, size+1)
                        or not all(valid_number(x) for x in row[:size])):
                    raise ValueError("异形几何坐标无效 " + name)
                if len(row) > size and row[size] is not None and row[size] not in materials:
                    raise ValueError("异形方块引用未知材料")
                if size == 6 and any(row[i] >= row[i+3] for i in range(3)):
                    raise ValueError("子盒起点必须小于终点")

    for m in materials.values():
        if m.get("geometry") is not None:
            geometry(m["geometry"])
    for item in templates:
        geometry(item)
    library = scene.get("architecture")
    if library is not None:
        if (not isinstance(library, dict) or library.get("version") != 1
                or not isinstance(library.get("models"), dict) or len(library["models"]) > 512):
            raise ValueError("建筑师模型库格式无效")
        total = 0
        for faces in library["models"].values():
            if not isinstance(faces, list):
                raise ValueError("建筑师模型数据无效")
            total += len(faces)
            if total > 120_000 or any(
                not isinstance(row, list) or len(row) != 10
                or not all(valid_number(x) and abs(x) <= 4 for x in row[:9])
                or type(row[9]) is not int or not 0 <= row[9] <= 3 for row in faces
            ):
                raise ValueError("建筑师模型数据无效或过大")
    if not cells:
        return
    table = list(materials.values())
    occupied = set()
    for row in cells:
        if (not isinstance(row, list) or len(row) != 4 or not all(type(x) is int for x in row)
                or not 0 <= row[3] < len(templates)):
            raise ValueError("异形格需要三个整数坐标和有效模板编号")
        x, y, z, _ = row
        if (x, y, z) in occupied:
            raise ValueError(f"重复的异形格 {(x, y, z)}")
        i = bisect_right(runs, (x, y, z, math.inf))-1
        if (i < 0 or runs[i][:2] != (x, y) or z >= runs[i][2]+runs[i][3]
                or table[runs[i][4]].get("air")):
            raise ValueError(f"异形格缺少对应的实体格位 {(x, y, z)}")
        occupied.add((x, y, z))


def compact_shapes(scene):
    """Split sorted XYZ gaps and template IDs into byte planes just for the page."""
    rows = scene.get("shapeCells")
    if not rows or len(rows) < 256:
        return scene
    lo, hi = scene["lo"], scene["hi"]
    sy, sz = hi[1]-lo[1]+1, hi[2]-lo[2]+1
    raw = bytearray(6*len(rows))
    end = 0
    for i, (x, y, z, template) in enumerate(sorted(rows)):
        at = ((x-lo[0])*sy+y-lo[1])*sz+z-lo[2]
        struct.pack_into("<IH", raw, 6*i, at-end, template)
        end = at+1
    planes = b"VSC1"+b"".join(raw[i::6] for i in range(6))
    payload = base64.b64encode(gzip.compress(planes, 6, mtime=0)).decode("ascii")
    return {**scene, "shapeCells": payload}
