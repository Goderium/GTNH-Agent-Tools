"""Build offline and Codex previews from the same voxel scenes. Python 3.10+."""
import argparse
import base64
import csv
import binascii
import gzip
import hashlib
import json
import math
import re
import sys
from pathlib import Path

from exchange import (adapt, bindings, document, normalize_view, prepare_animation,
                      read_project, validate_parts)
from run_codec import encode_runs
from shape_data import compact_shapes, validate_shapes
from source_import import browser_sources, decode_source, vanilla_tiles, shape_resources
from architecture_assets import load_architecture
from zipfile import BadZipFile

ROOT = Path(__file__).resolve().parent
COLORS = ["#6d8495", "#9aa7ad", "#42505e", "#53ccdc", "#eaac62", "#8a78ae", "#ba5845"]


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


FACES = ("east", "west", "up", "down", "south", "north")
PNG = "data:image/png;base64,"


def surfaces(materials, directory, compact=None):
    """Resolve only local PNGs beneath the scene/palette directory, never JARs or URLs."""
    directory = directory.resolve()

    def image(value):
        if value.startswith(PNG):
            try:
                data = base64.b64decode(value[len(PNG):], validate=True)
            except binascii.Error as exc:
                raise ValueError("无效的 PNG 编码") from exc
        else:
            name = Path(value)
            check(not name.anchor and name.suffix.lower() == ".png", "贴图须为相对 PNG 路径或内嵌 PNG")
            path = (directory / name).resolve()
            check(path.is_relative_to(directory), "贴图路径超出数据目录")
            data = path.read_bytes()
        check(data.startswith(b"\x89PNG\r\n\x1a\n") and len(data) >= 33, "无效的 PNG 文件")
        w = int.from_bytes(data[16:20], "big")
        h = int.from_bytes(data[20:24], "big")
        check(0 < w == h <= 2048 and w % tiles == 0, "贴图须为不超过 2048 像素的正方形，且能整除平铺数")
        return PNG + base64.b64encode(data).decode("ascii")

    if compact is not None:
        tiles = 1
        check(isinstance(compact["name"], str) and compact["name"].strip(), "缺少 CTM 方块名")
        check(len(compact["tiles"]) == 5, "compact CTM 需要依次提供 0 至 4 五张贴图")
        compact["tiles"] = [image(tile) for tile in compact["tiles"]]
        widths = {int.from_bytes(base64.b64decode(tile[len(PNG):])[16:20], "big")
                  for tile in compact["tiles"]}
        check(len(widths) == 1 and widths.pop() % 2 == 0, "五张 CTM 贴图必须同尺寸且边长为偶数")
        check(any(m.get("compact") for m in materials.values()), "没有选择要替换的 CTM 材料")
    for mat in materials.values():
        if mat.get("compact"):
            check(compact is not None and not mat.get("air"), "CTM 需要实体材料和 compact 配置")
        tiles = mat.get("tiles", 1)
        check(type(tiles) is int and tiles >= 1, "无效的平铺数")
        if mat.get("texture"):
            mat["texture"] = image(mat["texture"])
        for face, value in mat.get("faces", {}).items():
            check(face in FACES, "未知的贴图方向 " + face)
            mat["faces"][face] = image(value)


def scene_from_cells(name, cells, layout, palette):
    """Cells use model coordinates. Explicit air is kept separate from skipped cells."""
    parts, materials, boxes = {}, {}, []
    for x, y, z, key, part in cells:
        if key == " ":
            continue
        if key not in materials:
            style = palette.get(key, {})
            materials[key] = dict(name=style.get("name", key),
                                  color=style.get("color", COLORS[len(materials) % len(COLORS)]))
            if key.startswith("minecraft:"):
                materials[key]["block"] = key
            for field in ("texture", "faces", "tiles", "glow", "surface", "opacity", "cullSame",
                          "block", "canonicalBlock", "meta", "properties", "geometry", "tintRGB"):
                if field in style:
                    materials[key][field] = style[field]
            if key == "-":
                materials[key].update(name="必须为空", color="#7dd8ff", air=True)
            if key == "+":
                materials[key]["name"] = "任意非空气"
        parts.setdefault(part, len(parts))
        boxes.append([x, y, z, 1, 1, 1, key, parts[part], 1])
    for x, y, z in layout.get("air", []):
        parts.setdefault("所需空气", len(parts))
        materials["-"] = dict(name="必须为空", color="#7dd8ff", air=True)
        boxes.append([x, y, z, 1, 1, 1, "-", parts["所需空气"], 1])
    return dict(name=name, parts=[dict(name=p) for p in parts], materials=materials,
                boxes=boxes, controller=layout.get("controller"), front=layout.get("front", "north"))


def import_scene(path, args, companion=None):
    if path.suffix.lower() == ".csv":
        from tabular import import_csv
        check(args.mapping, "导入 CSV 需要 --mapping 指定材料和部件映射")
        return import_csv(path, args.mapping)
    if path.suffix.lower() == ".json":
        scene, view = read_project(read_json(path))
        if view is not None:
            scene = {**scene, "initialPreview": view}
        surfaces(scene["materials"], path.parent, scene.get("compact"))
        return scene
    palette = read_json(args.palette) if args.palette else {}
    if args.palette:
        surfaces(palette, args.palette.parent)
    layout = read_json(args.layout) if args.layout else {}
    if path.suffix.lower() == ".tsv":
        def rows():
            with path.open(encoding="utf-8-sig", newline="") as f:
                for row in csv.DictReader(f, delimiter="\t"):
                    key = row.get("block") or row["registry"] + ":" + (
                        row.get("block_meta") or row["item_meta"])
                    yield int(row["x"]), int(row["y"]), int(row["z"]), key, row.get("part") or "主体"
        return scene_from_cells(path.stem, rows(), layout, palette)
    if not args.scripts or path.suffix.lower() not in (".java", ".txt"):
        paths = [path, companion] if companion else [path]
        scene = decode_source(paths, args, palette)
        surfaces(scene["materials"], path.parent, scene.get("compact"))
        return scene
    sys.path.insert(0, str(args.scripts.resolve()))
    from import_structurelib import decode_shape, read_shape
    shape = read_shape(path.read_text(encoding="utf-8-sig"), args.array)
    cells, _ = decode_shape(shape, args.order or "bc", args.front, args.offset)
    if "~" in cells:
        layout["controller"] = [0, 0, 0]
    layout["front"] = args.front
    return scene_from_cells(path.stem, ((*p, s, args.array or "主体") for s, pts in cells.items()
                                        for p in pts), layout, palette)


def check(ok, message):
    if not ok:
        raise ValueError(message)


def vector(v):
    return isinstance(v, list) and len(v) == 3 and all(
        type(x) in (int, float) and math.isfinite(x) for x in v)


def pack(scene):
    """Validate occupied cells once and encode contiguous Z runs for the browser."""
    parts, materials = scene["parts"], scene["materials"]
    check(isinstance(scene["name"], str) and scene["name"].strip(), "缺少结构名称")
    check(0 < len(parts) <= 255 and 0 < len(materials) <= 2047, "需要 1–255 个部件和 1–2,047 种材料")
    tiers = scene.get("tiers", ["整机"])
    check(1 <= len(tiers) <= 255 and all(isinstance(t, str) for t in tiers), "无效的等级列表")
    check(scene.get("front", "north") in ("north", "east", "south", "west"), "无效的正面")
    validate_parts(scene)
    for mat in materials.values():
        check(isinstance(mat["name"], str) and re.fullmatch(r"#[a-fA-F0-9]{6}", mat["color"]),
              "材料须有名称和 #RRGGBB 颜色")
        check(mat.get("surface", "solid") in ("solid", "glass", "frame"), "未知的表面类型")
        check(type(mat.get("cullSame", False)) is bool, "cullSame 须为布尔值")
        for key in ("opacity", "glow"):
            if key in mat:
                check(type(mat[key]) in (int, float) and 0 <= mat[key] <= 1, key + " 须为 0–1")
    check(vector([scene.get("yaw", 0), scene.get("pitch", 0), 0]), "无效的相机角度")
    animation = scene.get("animation")
    if animation is not None:
        animation = prepare_animation(animation)
        scene = {**scene, "animation": animation}
    for view in scene.get("views", []):
        check(vector(view["target"]) and view["span"] > 0 and
              vector([view["yaw"], view["pitch"], view["span"]]), "无效的视角")
        check(not view.get("follow") or animation, "随动视角需要动画")
        if isinstance(view.get("follow"), str):
            check(any(g["id"] == view["follow"] for g in animation.get("groups", [])), "未知随动组")
    for key in ("controller", "player", "origin"):
        if scene.get(key) is not None:
            check(vector(scene[key]), "无效的 " + key)
    for key, value in scene.get("anchors", {}).items():
        check(key not in ("controller", "origin", "model") and key and vector(value), "无效的锚点 " + key)
    if scene.get("controller") is not None:
        check(all(type(x) is int for x in scene["controller"]), "控制器需要整数格坐标")
    mid = {k: i for i, k in enumerate(materials)}
    lo, hi = [32768] * 3, [-32769] * 3
    counts = [0] * len(tiers)
    volume, runs = 0, []
    controller = scene.get("controller")
    found = controller is None
    for box in scene["boxes"]:
        x, y, z, w, h, d, key, part, tier = box
        key = str(key)
        if not all(type(n) is int for n in (x, y, z, w, h, d, part, tier)) or min(w, h, d) <= 0:
            raise ValueError(f"格位和尺寸必须为整数且尺寸为正 {box}")
        if key not in mid or not (0 <= part < len(parts) and 1 <= tier <= len(tiers)):
            raise ValueError(f"未知材料、部件或等级 {box}")
        for axis in range(3):
            v = box[axis]
            last = v + box[axis+3] - 1
            if v < -32768 or last > 32767:
                raise ValueError("坐标超出有符号 16 位范围")
            if v < lo[axis]:
                lo[axis] = v
            if last > hi[axis]:
                hi[axis] = last
        volume += w*h*d
        check(volume <= 2000000, "单个场景最多 200 万格")
        if not materials[key].get("air"):
            counts[tier-1] += w*h*d
            if not found and tier == 1 and all(v <= c < v+n for v, c, n in zip(box, controller, (w,h,d))):
                found = True
        m = mid[key]
        if w == h == 1:
            runs.append((x, y, z, d, m, part, tier))
        else:
            for a in range(x, x + w):
                for b in range(y, y + h):
                    runs.append((a, b, z, d, m, part, tier))
    check(found, "控制器不在初始等级的实体中")
    check(volume, "模型为空")
    check(math.prod(b-a+3 for a, b in zip(lo, hi)) <= 32000000, "模型包围盒过大")
    for i in range(1, len(tiers)):
        counts[i] += counts[i-1]
    packed = encode_runs(runs, lo, hi, wide=len(materials) > 255)
    validate_shapes(scene, runs)
    return {**{k: v for k, v in scene.items() if k != "boxes"}, "tiers": tiers,
            "materialKeys": list(materials), "materials": list(materials.values()), "lo": lo, "hi": hi, "counts": counts,
            "runs": packed}


def render(scenes, inline, tiles=None, architecture=None):
    read = lambda name: (ROOT / name).read_text(encoding="utf-8")
    html = read("viewer.html")
    html = re.sub(r"<!-- offline -->.*?<!-- end -->",
                  lambda m: "" if inline else m[0], html, flags=re.S)
    styles = read("layout.css") + read("section.css") + ("" if inline else read("desktop.css"))
    scripts = ["compact.js", "shape-vanilla.js", "shape-boxes.js", "shapes.js", "model.js",
               "surfaces.js", "grid-ray.js", "shape-ray.js", "shape-renderer.js", "daylight.js", "renderer.js", "exchange.js",
               "section.js", "comparison.js", "inspection.js", "review.js", "workbench.js"]
    scripts[-1:-1] = ["files.js", "import-ui.js"]
    if not inline:
        scripts[-1:-1] = ["import-worker.js", "export.js"]
    js = browser_sources() + "\n" + "\n".join(read(p) for p in scripts)
    payload = json.dumps([compact_shapes(s) for s in scenes], ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    html = html.replace("/* STYLE */", styles).replace("/* CODE */", js)
    html = html.replace("<!-- ADAPTERS -->", json.dumps(bindings(), ensure_ascii=False).replace("<", r"\u003c"))
    html = html.replace("<!-- TILES -->", json.dumps(tiles or {}, separators=(",", ":")).replace("<", r"\u003c"))
    library = ""
    if architecture:
        raw = json.dumps(architecture, separators=(",", ":"), allow_nan=False).encode("utf-8")
        library = base64.b64encode(gzip.compress(raw, mtime=0)).decode("ascii")
    html = html.replace("<!-- ARCHITECTURE -->", library)
    html = html.replace("<!-- DATA -->", payload.replace("<", r"\u003c"))
    if inline:
        check(len(html.encode()) < 1000000, "内嵌预览超过 1 MB，请减少一次打包的场景数")
        return html
    return ('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<title>GTNH · 结构预览工作台</title><body>' + html + '</body></html>\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, nargs="+")
    parser.add_argument("-o", "--output", type=Path)
    parser.add_argument("--fragment", type=Path)
    parser.add_argument("--scripts", type=Path)
    parser.add_argument("--palette", type=Path)
    parser.add_argument("--layout", type=Path)
    parser.add_argument("--mapping", type=Path, help="CSV 字段与部件映射 JSON")
    parser.add_argument("--view", type=Path, help="应用到首台结构的机位模板或截面小样")
    parser.add_argument("--section", type=Path, help="在首台结构的机位上打开单层截面")
    parser.add_argument("--compare", type=Path, help="按同一视图对照的旧版结构")
    parser.add_argument("--save-view", type=Path, help="输出首台结构的机位和时钟 JSON")
    parser.add_argument("--save-project", type=Path, help="输出嵌入所有格位与贴图的首台工程 JSON")
    parser.add_argument("--save-structure", type=Path, help="输出解析后的首台结构 JSON")
    parser.add_argument("--array")
    parser.add_argument("--order", choices=["bc", "cb"], help="StructureLib 层次，默认识别 transpose 或使用 bc")
    parser.add_argument("--rings", type=Path, help="首个 STAR 输入配套的 STRG 星环")
    parser.add_argument("--vanilla-jar", type=Path, help="为投影导入附带本机 1.7.10 原版静态方块贴图")
    parser.add_argument("--architecture-jar", type=Path, help="本机 ArchitectureCraft JAR，提供窗框、栏杆等构件网格")
    parser.add_argument("--nibbles", choices=["auto", "low", "high"], default="auto",
                        help="旧版 schematic 的 AddBlocks 偶数格位置")
    parser.add_argument("--front", default="north", choices=["north", "east", "south", "west"])
    parser.add_argument("--offset", nargs=3, type=int)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    try:
        sources = list(args.input)
        args.tiles = vanilla_tiles(args.vanilla_jar)
        args.architecture = load_architecture(args.architecture_jar) if args.architecture_jar else None
        if args.rings:
            check(sources[0].suffix.lower() in (".bin", ".gz"), "--rings 请配合第一份 STAR 二进制使用")
        elif len(sources) >= 2 and {p.name.lower() for p in sources[:2]} == {
                "star_that_never_was.bin.gz", "star_rings.bin.gz"}:
            if sources[0].name.lower() == "star_rings.bin.gz":
                sources[0], sources[1] = sources[1], sources[0]
            args.rings = sources.pop(1)
        if args.compare:
            sources.append(args.compare)
        view = read_json(args.view) if args.view else None
        section = read_json(args.section) if args.section else None
        scenes, notices = [], []
        for index, source in enumerate(sources):
            companion = args.rings if not index else None
            raw = import_scene(source, args, companion)
            if source.suffix.lower() in (".json", ".tsv", ".csv", ".java", ".txt"):
                shape_resources(raw, args.architecture)
            notices.extend(str(note) for note in raw.get("importNotes", []) if isinstance(note, str))
            initial = raw.pop("initialPreview", None)
            if index == 0 and view is not None:
                initial = view
            raw = adapt(raw, initial or (view if source == args.compare else None))
            if not raw.get("sourceSha256"):
                digest = hashlib.sha256(source.read_bytes())
                if companion:
                    digest.update(companion.read_bytes())
                raw["sourceSha256"] = digest.hexdigest()
            item = pack(raw)
            if initial is not None or not index and (section is not None or args.save_view or args.save_project):
                current, warnings = normalize_view(item, initial, section if not index else None)
                notices.extend(warnings)
                if initial is not None or not index and section is not None:
                    item["initialPreview"] = current
            if not index:
                if args.compare:
                    item["compareWith"] = len(sources)-1
                first = raw
            scenes.append(item)
        outputs = [(p, kind) for p, kind in [(args.output, "page"), (args.fragment, "inline"),
                   (args.save_view, "view"), (args.save_project, "project"), (args.save_structure, "structure")] if p]
        inputs = sources + [args.mapping, args.layout, args.palette, args.view, args.section,
                            args.rings, args.vanilla_jar, args.architecture_jar, ROOT / "viewer.html"]
        for path, kind in outputs:
            suffix = ".html" if kind in ("page", "inline") else ".json"
            check(path.suffix.lower() == suffix and path.resolve() not in
                  {p.resolve() for p in inputs if p}, f"请指定独立的 {suffix} 输出文件")
            check(not path.exists() or args.force, f"已有文件 {path.name}，确认覆盖可加 --force")
        check(len({p.resolve() for p, _ in outputs}) == len(outputs), "输出路径不能相同")
        pages = []
        for path, kind in outputs:
            if kind in ("page", "inline"):
                body = render(scenes, kind == "inline", args.tiles, args.architecture)
            else:
                body = document(kind, first, scenes[0].get("initialPreview") or normalize_view(scenes[0], view, section)[0])
            pages.append((path, body))
        for path, content in pages:
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_text(content, encoding="utf-8", newline="\n")
        print(json.dumps(dict(scenes=[{k: s[k] for k in ("name", "counts", "lo", "hi")} for s in scenes],
                              warnings=notices, outputs=[p.name for p, _ in pages]), ensure_ascii=False))
    except (ValueError, KeyError, TypeError, IndexError, AttributeError, OverflowError, ImportError, OSError, BadZipFile) as exc:
        parser.error(exc.strerror if isinstance(exc, OSError) and exc.strerror else str(exc))


if __name__ == "__main__":
    main()
