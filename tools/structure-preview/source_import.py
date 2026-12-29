"""Command-line bridge to the same local decoders embedded in the viewer."""
import base64
import json
import re
import shutil
import subprocess
from pathlib import Path
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parent
ADAPTERS = ("import-materials.js", "shape-forge.js", "shape-little.js", "shape-architecture.js",
            "import-shapes.js", "import-nbt.js", "import-gt.js")


def browser_sources():
    source = (ROOT / "import-source.js").read_text(encoding="utf-8")
    bundle = "\n".join((ROOT / file).read_text(encoding="utf-8") for file in ADAPTERS)
    return source.replace("/* IMPORT ADAPTERS */", bundle)


def request(payload):
    node = shutil.which("node")
    if not node:
        raise ValueError("命令行导入投影与 GT 资源需要 Node.js 22+。独立页可以直接导入，无需 Node。")
    result = subprocess.run([node, str(ROOT / "import-cli.cjs")],
                            input=json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8"),
                            capture_output=True)
    if result.returncode:
        raise ValueError(result.stderr.decode("utf-8", "replace").strip() or "结构读取进程未能完成")
    return json.loads(result.stdout)


def vanilla_tiles(path):
    """Only package named, static 1.7.10 block textures from the requested local archive."""
    if not path:
        return {}
    result = {}
    try:
        with ZipFile(path) as jar:
            for name in request({"tilesOnly": True}):
                if not re.fullmatch("[a-zA-Z0-9_]+", name):
                    raise ValueError("贴图名无效")
                entry = f"assets/minecraft/textures/blocks/{name}.png"
                try:
                    info = jar.getinfo(entry)
                except KeyError:
                    continue
                if info.file_size > 1048576:
                    raise ValueError("贴图过大 " + entry)
                data = jar.read(info)
                if (len(data) < 33 or not data.startswith(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") or
                        data[16:24] != b"\0\0\0\x10\0\0\0\x10"):
                    continue
                result[name] = "data:image/png;base64," + base64.b64encode(data).decode("ascii")
    except BadZipFile as exc:
        raise ValueError("原版贴图来源需要本机 1.7.10 客户端 JAR") from exc
    if not result:
        raise ValueError("没有找到可用的 1.7.10 原版贴图")
    return result


def shape_resources(scene, library):
    """Resolve JAR models for hand-authored JSON too. Do not re-send all voxel runs."""
    templates = [*scene.get("shapeTemplates", []),
                 *(m.get("geometry") for m in scene["materials"].values())]
    specs = [t for t in templates if t and t.get("kind") == "architecture"]
    if not specs or not library:
        return
    resources = dict(shapeTemplates=specs, architecture=scene.get("architecture"))
    result = request({"resources": resources, "architecture": library})
    if result.get("architecture"):
        scene["architecture"] = result["architecture"]
    if result.get("importNotes"):
        scene.setdefault("importNotes", []).extend(result["importNotes"])


def decode_source(paths, args, palette):
    opts = dict(front=args.front, offset=args.offset, order=args.order, array=args.array, palette=palette,
                nibbles=args.nibbles, tiles=args.tiles, architecture=getattr(args, "architecture", None))
    scene = request({"inputs": [str(p.resolve()) for p in paths], "options": opts})
    # The browser exports the explicit default tier after packing. Match it
    # when saving the same projection directly through --save-structure.
    if not isinstance(scene, dict) or "boxes" not in scene:
        raise ValueError("未找到结构格位。工程和视图请使用 .json 扩展名")
    scene.setdefault("tiers", ["整机"])
    return scene
