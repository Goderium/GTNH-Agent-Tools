"""Refit station_vanilla.py's million-cell station with reusable shaped blocks.

python -B -X utf8 examples/station_shapes.py out/station-vanilla.json -o out/shaped.json
Pass --jar with a local 1.7.10 client for the oak fence and glass pane edge.
"""
import argparse
import base64
from collections import Counter
import json
from pathlib import Path
from zipfile import BadZipFile, ZipFile

if __package__:
    from .station import MATERIALS, PARTS, TARGET, VAULTS, arc
else:
    from station import MATERIALS, PARTS, TARGET, VAULTS, arc


VIEWS = (
    dict(name="迎宾石阶", target=[-12, 12, -154], span=17, yaw=-0.62, pitch=0.43),
    dict(name="外檐花栏", target=[150, 44, -54], span=12, yaw=1.20, pitch=0.27),
    dict(name="金笼灯柱", target=[-12, 14.5, -155], span=4.6, yaw=0.64, pitch=0.22),
    dict(name="东穹坡瓦", target=[48, 137, -24], span=24, yaw=0.91, pitch=0.59),
    dict(name="挑檐与站台", target=[51, 53, 143], span=15, yaw=2.84, pitch=0.29),
)


def station_texture(path, name):
    with ZipFile(path) as jar:
        tile = jar.getinfo(f"assets/minecraft/textures/blocks/{name}.png")
        if tile.file_size > 1024 * 1024:
            raise ValueError(f"{name} 贴图过大")
        data = jar.read(tile)
    if (not data.startswith(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") or len(data) < 33 or
            data[16:24] != b"\0\0\0\x10\0\0\0\x10"):
        raise ValueError(f"需要原版 16 × 16 贴图 {name}")
    return "data:image/png;base64," + base64.b64encode(data).decode("ascii")


def palette(source, jar=None):
    materials = source.copy()

    def add(key, base, name, block, **extra):
        materials[key] = dict(source[base], name=name, block=block, **extra)

    def stairs(key, base, name, block, facing):
        add(key, base, name, "minecraft:" + block + "_stairs",
            properties=dict(facing=facing, half="bottom", shape="straight"))

    stairs("entry", "lime", "石英楼梯 · 迎宾", "quartz", "south")
    stairs("descent", "ash", "砂岩楼梯 · 下站台", "sandstone", "north")
    add("seat", "rust", "金合欢台阶 · 座面", "minecraft:acacia_slab", properties=dict(type="bottom"))
    add("fascia", "lime", "石英台阶 · 檐底", "minecraft:quartz_slab", properties=dict(type="top"))
    add("car", "lime", "石英台阶 · 车顶", "minecraft:quartz_slab", properties=dict(type="bottom"))
    yellow = source["amber"]["block"] == "minecraft:stained_glass:4"
    add("pane", "amber", "黄色染色玻璃板" if yellow else "玻璃板",
        "minecraft:yellow_stained_glass_pane" if yellow else "minecraft:glass_pane")
    if jar:
        add("rail", "rust", "橡木栅栏", "minecraft:oak_fence", texture=station_texture(jar, "planks_oak"),
            color="#B28F58")
        edge = station_texture(jar, "glass_pane_top_yellow" if yellow else "glass_pane_top")
        materials["pane"]["faces"] = {"up": edge, "down": edge}
    else:
        add("rail", "rust", "金合欢栅栏", "minecraft:acacia_fence")

    # Hollow panels in sixteenths. Rotate the deck grille into the transverse bridges.
    grille = [[6, 0, 0, 10, 2, 16, "brass"], [6, 14, 0, 10, 16, 16, "brass"],
              [6, 2, 0, 10, 14, 2, "night"], [6, 2, 14, 10, 14, 16, "night"]]
    for key, label, boxes in (
            ("grilleZ", "纵", grille),
            ("grilleX", "横", [[c, b, a, f, e, d, m] for a, b, c, d, e, f, m in grille])):
        name = "镂空花格 · " + label
        add(key, "brass", name, "ForgeMultipart:block", geometry=dict(name=name, boxes=boxes, triangles=[]))

    # Gold collars sandwich a luminous core and four lapis corner strips.
    lantern = [[1, 0, 1, 15, 2, 15, "brass"], [1, 14, 1, 15, 16, 15, "brass"],
               [3, 2, 3, 13, 14, 13, "lamp"]]
    for x in (1, 13):
        for z in (1, 13):
            lantern.append([x, 2, z, x+2, 14, z+2, "night"])
    add("lantern", "lamp", "金笼壁灯", "littletiles:BlockLittleTiles",
        geometry=dict(name="金笼壁灯", boxes=lantern, triangles=[]))

    # ArchitectureCraft side 0 rises along +Z before the Y quarter-turn.
    for base in ("brass", "sea", "jade", "night"):
        for turn, label in ((1, "东"), (3, "西")):
            name = source[base]["name"] + "坡瓦 · " + label
            add(f"{base}{turn}", base, name, "architecturecraft:shape",
                geometry=dict(kind="architecture", name=name, shape=0, side=0, turn=turn,
                              offset=0, disconnected=0, base=base, secondary=base))
    return materials


def roof_steps():
    # Match the original inner/outer vault heights. Replace the exposed upper
    # corner only where the next column drops. Leave flat skylights intact.
    steps = {}
    for center, radius, spring, rise in VAULTS:
        for distance in range(1, radius+1):
            if not center and distance <= 6:
                continue
            inner = arc(distance-1, radius, rise)
            if arc(distance, radius, rise) < inner:
                for sign, turn in ((-1, 1), (1, 3)):
                    steps[center+sign*distance, spring+inner+1] = turn
    return steps


ROOF_STEPS = roof_steps()


def replacement(part, m, x, y, z):
    if m == "amber":
        return "pane"
    if m == "lamp" and part in ("stairs", "deck", "gallery", "portal", "tower", "viaduct"):
        return "lantern"
    if part == "stairs" and z < -122 and y == z+163 and m in ("white", "lime") and x%24 != 12:
        return "entry"
    if part == "platform" and m == "rust":
        return "seat"
    if part == "train" and y == 50 and m == "lime":
        return "car"
    if part == "deck" and abs(x) == 150:
        if y == 44 and z%12:
            return "rail"
        if 41 <= y <= 43 and m == "iron":
            return "grilleZ"
    if part == "gallery":
        if m == "ash" and (y+z in (-1, 143)) and y <= 66:
            return "descent"
        if m == "blue" and y == 73 and abs(x) in (63, 81):
            return "fascia"
        if m == "brass" and (y == 78 or y == 70 and z in (-77, -67, -5, 5, 67, 77, 127, 137)):
            return "rail"
        if m == "night":
            return "grilleX" if y <= 69 else "grilleZ"
    if part == "roof" and (x, y) in ROOF_STEPS:
        return f"{m}{ROOF_STEPS[x, y]}"
    if part == "canopy":
        offset = (x+12)%24-12
        if abs(offset) in (3, 6) and y == 54+abs(offset)//3:
            return f"{m}{1 if offset > 0 else 3}"
    return m


def refit_runs(scene):
    """Split only at material changes, preserving each original run's owner and tier."""
    parts = [p["id"] for p in scene["parts"]]
    for x, y, z, w, h, d, m, p, tier in scene["boxes"]:
        length = max(w, h, d)
        if min(w, h, d) < 1 or w*h*d != length or not 0 <= p < len(parts):
            raise ValueError("需要 station.py 生成的连续单轴格位")
        dx, dy, dz = int(w > 1), int(h > 1), int(d > 1)
        start = 0
        key = replacement(parts[p], m, x, y, z)
        for i in range(1, length+1):
            next_key = replacement(parts[p], m, x+i*dx, y+i*dy, z+i*dz) if i < length else None
            if next_key != key:
                n = i-start-1
                yield [x+start*dx, y+start*dy, z+start*dz, 1+n*dx, 1+n*dy, 1+n*dz, key, p, tier]
                start, key = i, next_key


def apply_shapes(scene, jar=None):
    source = scene.get("materials", {})
    if (set(source) != set(MATERIALS) or not all(m.get("texture") for m in source.values()) or
            [part.get("id") for part in scene.get("parts", [])] != list(PARTS) or
            sum(w*h*d for _, _, _, w, h, d, *_ in scene.get("boxes", [])) != TARGET):
        raise ValueError("需要 station_vanilla.py 生成的百万格贴图车站")
    result = dict(scene, name="云穹总站 · 异形方块", materials=palette(source, jar),
                  views=[*scene["views"], *VIEWS], boxes=list(refit_runs(scene)))
    result.pop("sourceSha256", None)
    result.pop("initialPreview", None)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("station", type=Path, help="station_vanilla.py 的玻璃车站 JSON")
    parser.add_argument("--jar", type=Path, help="从本机 1.7.10 客户端 JAR 读取橡木和玻璃板侧边贴图，默认用金合欢木")
    parser.add_argument("-o", "--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.suffix.lower() != ".json":
        parser.error("输出文件应为 .json")
    try:
        model = apply_shapes(json.loads(args.station.read_text(encoding="utf-8-sig")), args.jar)
        counts = Counter()
        for _, _, _, w, h, d, key, *_ in model["boxes"]:
            if key not in MATERIALS:
                counts[model["materials"][key]["block"]] += w*h*d
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with args.output.open("x", encoding="utf-8", newline="\n") as output:
            json.dump(model, output, ensure_ascii=False, separators=(",", ":"))
            output.write("\n")
        print(f"{args.output.name}  {TARGET:,} 格，异形 {counts.total():,} 格  {dict(counts)}")
    except (BadZipFile, OSError, ValueError, KeyError) as exc:
        parser.error(exc.strerror if isinstance(exc, OSError) and exc.strerror else str(exc))


if __name__ == "__main__":
    main()
