"""Apply unmodified block PNGs from a user-specified Minecraft 1.7.10 client to station.py output."""
import argparse
import base64
import json
from pathlib import Path
from zipfile import BadZipFile, ZipFile

# Station role -> display name, vanilla block with metadata, side, top, bottom.
# Only filenames are distributed with the generator. Use client assets supplied at runtime.
BLOCKS = {
    "lime": ("石英块", "quartz_block:0", "quartz_block_side", "quartz_block_top", "quartz_block_bottom"),
    "ash": ("砂岩", "sandstone:0", "sandstone_normal", "sandstone_top", "sandstone_bottom"),
    "white": ("錾制石英块", "quartz_block:1", "quartz_block_chiseled", "quartz_block_chiseled_top",
              "quartz_block_chiseled_top"),
    "blue": ("石砖", "stonebrick:0", "stonebrick"),
    "iron": ("灰色羊毛", "wool:7", "wool_colored_gray"),
    "jade": ("青色羊毛", "wool:9", "wool_colored_cyan"),
    "sea": ("钻石块", "diamond_block:0", "diamond_block"),
    "night": ("青金石块", "lapis_block:0", "lapis_block"),
    "brass": ("金块", "gold_block:0", "gold_block"),
    "rust": ("金合欢木板", "planks:4", "planks_acacia"),
    "red": ("红色染色黏土", "stained_hardened_clay:14", "hardened_clay_stained_red"),
    "lamp": ("萤石", "glowstone:0", "glowstone"),
}
WINDOWS = {
    "clear": ("玻璃", "glass:0", "glass"),
    "yellow": ("黄色染色玻璃", "stained_glass:4", "glass_yellow"),
}
WINDOW_VIEWS = (
    dict(name="侧廊拱窗", target=[144, 65, 34], span=16, yaw=1.37, pitch=0.10),
    dict(name="钟塔窗格", target=[-88, 91, -132], span=12, yaw=-0.24, pitch=0.085),
)


def apply_blocks(scene, archive, glass):
    """Preserve the original boxes, role keys, camera presets and solid-color fallback."""
    definitions = {**BLOCKS, "amber": WINDOWS[glass]}
    if set(scene.get("materials", {})) != set(definitions) or not scene.get("boxes"):
        raise ValueError("需要 examples/station.py 生成的车站结构 JSON")

    def tile(name):
        entry = f"assets/minecraft/textures/blocks/{name}.png"
        try:
            info = archive.getinfo(entry)
        except KeyError as exc:
            raise ValueError(f"未找到 {entry}，请选择原版 1.7.10 客户端 JAR") from exc
        if info.file_size > 1024 * 1024:
            raise ValueError(f"贴图过大 {entry}")
        data = archive.read(info)
        if (not data.startswith(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") or len(data) < 33 or
                data[16:24] != b"\0\0\0\x10\0\0\0\x10"):
            raise ValueError(f"需要原版 16 × 16 PNG 贴图 {entry}")
        return "data:image/png;base64," + base64.b64encode(data).decode("ascii")

    materials = {}
    for key, original in scene["materials"].items():
        name, block, side, *ends = definitions[key]
        material = dict(name=name, block="minecraft:" + block, color=original["color"], texture=tile(side))
        if ends:
            material["faces"] = dict(up=tile(ends[0]), down=tile(ends[1]))
        if key == "amber":
            # Let the texture's own alpha control the window. A glowing tint or
            # the viewer's default glass opacity would change the source alpha.
            material.update(surface="glass", opacity=1, cullSame=True)
        if key == "lamp":
            material["glow"] = original.get("glow", 0)
        materials[key] = material
    views = list(scene.get("views", []))
    for preset in WINDOW_VIEWS:
        if not any(view.get("name") == preset["name"] for view in views):
            views.append(preset)
    result = {**scene, "name": "云穹总站 · " + ("原版玻璃" if glass == "clear" else "黄色玻璃"),
              "initialStyle": "texture", "materials": materials, "views": views}
    result.pop("sourceSha256", None)
    result.pop("initialPreview", None)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("station", type=Path, help="station.py 生成的结构 JSON")
    parser.add_argument("--jar", type=Path, required=True, help="本机 Minecraft 1.7.10 客户端 JAR")
    parser.add_argument("--glass", choices=WINDOWS, default="clear")
    parser.add_argument("-o", "--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.suffix.lower() != ".json":
        parser.error("输出文件应为 .json")
    try:
        source = json.loads(args.station.read_text(encoding="utf-8-sig"))
        with ZipFile(args.jar) as jar:
            model = apply_blocks(source, jar, args.glass)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with args.output.open("x", encoding="utf-8", newline="\n") as output:
            json.dump(model, output, ensure_ascii=False, separators=(",", ":"))
            output.write("\n")
        print(f"{model['name']}  {len(model['materials'])} 种材料  {args.output.name}")
    except (BadZipFile, OSError, ValueError, KeyError) as exc:
        parser.error(exc.strerror if isinstance(exc, OSError) and exc.strerror else str(exc))


if __name__ == "__main__":
    main()
