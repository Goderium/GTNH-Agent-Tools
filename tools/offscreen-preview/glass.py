"""Prepare only the glass textures embedded in a structure-preview document."""

import base64
import binascii
import hashlib
import struct

# Match VoxelMesh's outward normals, not the workbench's packed WebGL order.
SIDES = ("west", "east", "down", "up", "north", "south")
PNG = "data:image/png;base64,"


class GlassInputs:
    def __init__(self, model, view, work, warnings):
        display = view.get("display") or {}
        self.style = display.get("style") or model.get("initialStyle") or "solid"
        if self.style not in ("color", "solid", "compact", "single", "texture"):
            warnings.append("不支持该玻璃样式，改用纯色")
            self.style = "solid"
        self.compact = model.get("compact")
        self.work = work
        self.warnings = warnings
        self.layers = {}
        self.images = {}
        self.surfaces = {}
        self.connected = None
        self.pixels = 0

    def image(self, value, tiles, label):
        if not value:
            return 0
        if not isinstance(value, str) or not value.startswith(PNG):
            warning = f"{label} 未提供内嵌 PNG，未读取外部地址，请先在结构工作台打包"
            if warning not in self.warnings:
                self.warnings.append(warning)
            return 0
        key = (value, tiles)
        if key in self.layers:
            return self.layers[key]
        if len(self.layers) >= 255 or len(value) > 48 * 1024 * 1024:
            raise ValueError("glass texture budget exceeded")
        try:
            data = base64.b64decode(value[len(PNG):], validate=True)
        except (ValueError, binascii.Error) as exc:
            raise ValueError(f"invalid base64 PNG for {label}") from exc
        if len(data) < 33 or not data.startswith(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"):
            raise ValueError(f"invalid PNG header for {label}")
        w, h = struct.unpack_from(">II", data, 16)
        if not 1 <= w == h <= 2048 or w % tiles:
            raise ValueError(f"{label} must be square, at most 2048 pixels and divisible by tiles")
        self.pixels += w * h
        if self.pixels > 64 * 1024 * 1024:
            raise ValueError("glass images exceed 64 megapixels")
        index = len(self.layers) + 1
        (self.work / f"glass-{index}.png").write_bytes(data)
        self.layers[key] = index
        self.images[index] = dict(size=w, tiles=tiles, sha256=hashlib.sha256(data).hexdigest())
        return index

    def compact_tiles(self):
        if self.connected is None:
            tiles = self.compact.get("tiles") if isinstance(self.compact, dict) else None
            if not isinstance(tiles, list) or len(tiles) != 5:
                self.warnings.append("缺少五张 Compact CTM 玻璃贴图，改用材料自身贴图或纯色")
                self.connected = []
            else:
                indices = [self.image(uri, 1, "Compact CTM") for uri in tiles]
                if not all(indices):
                    self.warnings.append("Compact CTM 未完整内嵌，改用材料自身贴图或纯色")
                    self.connected = []
                else:
                    sizes = {self.images[i]["size"] for i in indices}
                    if len(sizes) != 1 or next(iter(sizes)) % 2:
                        raise ValueError("Compact CTM requires five equal even-sized PNGs")
                    self.connected = indices
        return self.connected

    def material(self, key, m, opacity, cull_same):
        tiles = m.get("tiles", 1)
        faces = m.get("faces") or {}
        if type(tiles) is not int or tiles <= 0 or not isinstance(faces, dict) or set(faces) - set(SIDES):
            raise ValueError(f"invalid tiles or face names for glass {key}")
        if type(cull_same) is not bool:
            raise ValueError(f"invalid cullSame for {key}")
        mode = self.style
        indices = [0] * 6
        if mode in ("compact", "single") and m.get("compact") and self.compact_tiles():
            indices = [-1 if mode == "compact" else self.connected[0]] * 6
            kind = mode
        else:
            if mode in ("compact", "single", "texture"):
                indices = [self.image(faces.get(side) or m.get("texture"), tiles, key) for side in SIDES]
            kind = "texture" if all(indices) else "mixed" if any(indices) else "color"
        layer = len(self.surfaces) + 1
        if not all(indices) and (opacity == 1 or m.get("texture") or m.get("faces") or m.get("compact")):
            self.warnings.append(f"玻璃 {key} 有纯色面，使用材料颜色与 opacity={opacity:g}，无 PNG 透明度")
        self.surfaces[key] = dict(id=layer, mode=kind, opacity=opacity, cullSame=cull_same,
                                  faces=dict(zip(SIDES, indices)))
        return layer

    def write(self):
        # The JVM sees only generated, numeric filenames and indices. Input paths cannot escape the build.
        props = {"images": len(self.images), "materials": len(self.surfaces)}
        for idx, data in self.images.items():
            props[f"image.{idx}"] = data["tiles"]
        if self.connected and any(m["mode"] == "compact" for m in self.surfaces.values()):
            props["compact"] = ",".join(map(str, self.connected))
        for meta in self.surfaces.values():
            values = [int(meta["cullSame"]), int(meta["mode"] in ("compact", "single")), *meta["faces"].values()]
            props[f"glass.{meta['id']}"] = ",".join(map(str, values))
        (self.work / "glass.properties").write_text("".join(f"{k}={v}\n" for k, v in props.items()), encoding="ascii")
        return dict(style=self.style, materials=self.surfaces, images=self.images,
                    compact=self.connected or [], order=list(SIDES))
