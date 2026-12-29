"""Resolve paired view/scene files before any Java code is compiled."""

import hashlib
import json
import math
import re

from structure import build, need, number, unsupported, vector


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read(path, hashes, key):
    raw = path.read_bytes()
    hashes[key] = sha(raw)
    return json.loads(raw.decode("utf-8-sig"))


def version(doc, kind):
    need(isinstance(doc, dict) and doc.get("format") == kind and
         type(doc.get("version")) is int and doc["version"] == 1, f"expected {kind} version 1")


def layer_names(layers, scene):
    if isinstance(layers, list):
        need(all(isinstance(x, str) for x in layers), "expected an array of layer names")
        layers = ",".join(layers) if layers else "none"
    need(isinstance(layers, str), "expected layer names or all/none")
    items = [item.strip() for item in layers.lower().split(",")]
    if scene == "structure":
        items = ["solid" if item == "geometry" else item for item in items]
    need(all(re.fullmatch("[a-z_]+", item) for item in items) and len(set(items)) == len(items),
         "expected unique layer names separated by commas")
    return ",".join(items)


def background(value):
    need(isinstance(value, str) and re.fullmatch("#?[0-9a-fA-F]{6}", value), "expected six hexadecimal RGB digits")
    return value.lstrip("#").lower()


def timeline(a, model, anim, warnings):
    unsupported(anim, "drive time phase angles poseOverrides ramp left", "animation", warnings)
    source = model.get("animation", {})
    need(isinstance(source, dict), "model.animation must be an object")
    groups = source.get("groups", [])
    need(isinstance(groups, list) and all(isinstance(g, dict) and isinstance(g.get("id"), str) and g["id"]
         and number(g.get("degreesPerSecond")) and number(g.get("offsetDeg", 0)) for g in groups),
         "expected motion groups with an id and numeric angular rate")
    need(len({g["id"] for g in groups}) == len(groups), "duplicate motion group id")
    cycle = source.get("cycle", 6)
    need(number(cycle) and cycle > 0, "invalid cycle")
    a.expected_angles = anim.get("angles", {}) if a.start is None and a.drive is None else {}
    need(isinstance(a.expected_angles, dict) and all(number(v) for v in a.expected_angles.values()),
         "invalid animation.angles")
    if a.start is None:
        a.start = anim.get("time", source.get("initial", 0))
    need(number(a.start) and 0 <= a.start <= 1e10, "invalid start time")
    replay = a.drive is None and bool(anim)
    if a.drive is None:
        a.drive = anim.get("drive", "running")
    if a.drive == "assembled":
        a.drive = "restored"
    need(a.drive in ("running", "idle", "off", "restored", "once"), "invalid drive")
    if a.drive == "restored" or (a.drive in ("idle", "off") and not replay):
        need(a.phase in (None, -1), f"{a.drive} disables the pulse, omit --phase")
        if anim.get("phase", -1) != -1:
            warnings.append(f"{a.drive} 状态关闭明灭，已忽略视图中的活动相位")
        a.phase = -1
    elif a.phase is None:
        a.phase = anim.get("phase", a.start % cycle) if replay else a.start % cycle
    need(number(a.phase) and (a.phase == -1 or 0 <= a.phase < cycle), f"expected phase -1 or in [0,{cycle})")
    a.poses = anim.get("poseOverrides", {})
    need(isinstance(a.poses, dict) and all(number(v) for v in a.poses.values()), "invalid poseOverrides")
    if a.drive == "restored" and a.poses:
        warnings.append("还原方块时使用装配位置，忽略角度覆盖")
        a.poses = {}
    a.ramp = 0 if a.drive in ("off", "restored") else 1
    if replay:
        a.ramp = anim.get("ramp", a.ramp)
    a.duration = source.get("ramp", 1.2)
    a.left = anim.get("left", 0) if replay else 0
    need(number(a.ramp) and 0 <= a.ramp <= 1 and number(a.duration) and a.duration > 0
         and number(a.left) and a.left >= 0, "invalid ramp or remaining seconds")
    return cycle


def camera(a, model, view, mesh, warnings):
    camera = view.get("camera", {})
    need(isinstance(camera, dict), "camera must be an object")
    if a.camera_name:
        matches = [v for v in model.get("views", []) if v["name"] == a.camera_name]
        need(len(matches) == 1, f"missing or ambiguous view {a.camera_name!r}")
        need(matches[0].get("minTier", 1) <= a.tier, "view not available at this tier")
        camera = {**camera, **matches[0]}
    unsupported(camera, "name target yaw pitch span projection distance width height follow zoom minTier", "camera", warnings)
    if camera.get("follow"):
        warnings.append("按已导出的世界机位取帧，连续帧不再跟随机件转动")
    if a.size is None:
        default_size = 800 if "camera" in view else 440
        a.size = [camera.get("width", default_size), camera.get("height", default_size)]
    need(all(type(n) is int and 1 <= n <= 4096 for n in a.size), "size must be 1..4096 per side")
    if a.video:
        need(not any(n % 2 for n in a.size), "video requires even dimensions")
    if mesh:
        center = [(x+y)/2 for x, y in zip(mesh["lo"], mesh["hi"])]
        extent = math.dist(mesh["lo"], mesh["hi"]) + 2
    else:
        center, extent = [0, 0, 0], 9
    defaults = dict(target=center, span=extent, yaw=math.pi, pitch=0,
                    projection="orthographic" if mesh or "camera" in view else "perspective", distance=max(20, extent*1.5))
    if "camera" in view and number(camera.get("span")):
        defaults["distance"] = camera["span"] * 1.5
    if a.slice_axis is not None:
        axis = a.slice_axis
        camera = {}
        u, v = [(2, 1), (0, 2), (0, 1)][axis]
        target = center[:]
        target[axis] = mesh["bounds"]["min"][axis]
        sizes = [mesh["hi"][k]-mesh["lo"][k]+1 for k in (u, v)]
        if a.section.get("view", "detail") == "detail":
            sizes = [15, 15]
            target = a.target or a.slice_center
        scale = min(max(1, pixels-16)/n for pixels, n in zip(a.size, sizes))
        defaults.update(yaw=[-math.pi/2, math.pi, math.pi][axis], pitch=[0, -math.pi/2, 0][axis],
                        target=target, projection="orthographic", span=min(a.size)/scale)
    for key, default in defaults.items():
        if getattr(a, key) is None:
            setattr(a, key, camera.get(key, default))
    target = vector(a.target, "camera.target")
    need(a.projection in ("orthographic", "perspective"), "unsupported camera.projection")
    near = 0 if a.projection == "orthographic" else 1
    need(all(number(v) for v in (a.yaw, a.pitch, a.span, a.distance)) and -math.pi/2 <= a.pitch <= math.pi/2
         and near < a.distance <= 1e6 and 0 < a.span <= 1e6, "invalid camera yaw, pitch, distance or span")
    return dict(width=a.size[0], height=a.size[1], yaw=a.yaw, pitch=a.pitch, target=target, distance=a.distance,
                span=a.span, projection=a.projection)


def prepare(a, work):
    hashes, warnings = {}, []
    model, view = {}, {}
    if a.structure:
        model = read(a.structure, hashes, "structure")
        need(isinstance(model, dict), "expected a structure JSON object")
        if model.get("format") == "gtnh-preview-project":
            version(model, "gtnh-preview-project")
            view, model = model["view"], model["structure"]
            version(view, "gtnh-preview-view")
            need(isinstance(model, dict), "invalid project structure")
        need(model, "empty structure")
    if a.view:
        view = read(a.view, hashes, "view")
        need(isinstance(view, dict), "expected a view JSON object")
        if view.get("format") == "voxel-section":
            need(not a.section, "supply one section")
            a.section, view = view, {}
        else:
            version(view, "gtnh-preview-view")
    if view:
        version(view, "gtnh-preview-view")
        need(view.get("section") is None or isinstance(view["section"], dict), "view.section must be an object")
        unsupported(view, "format version tier controller origin sourceSha256 camera hiddenParts hiddenPartIds section selection "
                    "selected animation layers machine display", "view", warnings)
    if a.section:
        if not isinstance(a.section, dict):
            a.section = read(a.section, hashes, "section")
        version(a.section, "voxel-section")
    if a.slice:
        a.section = a.section or view.get("section")
        need(a.section and a.section.get("mode", "slice") == "slice", "--slice requires a single-layer section")
    if a.section and a.section.get("mode", "slice") == "slice":
        need(a.drive in (None, "assembled", "restored") and a.phase is None, "slice uses the assembled pose")
        a.drive = "restored"
    if a.section or a.scene == "structure":
        need(model, "this mode requires --structure")
    a.slice_axis = None
    if model:
        if view.get("sourceSha256") and view["sourceSha256"] != model.get("sourceSha256", hashes["structure"]):
            need(not view.get("hiddenParts") or "hiddenPartIds" in view,
                 "model hash changed, cannot replay hiddenParts without stable hiddenPartIds")
            warnings.append("结构来源哈希已变化，按部件标识和模型坐标重放")
        for key, default in (("origin", [0, 0, 0]), ("controller", None)):
            if key in view:
                need(view[key] == model.get(key, default), f"view.{key} does not match structure.{key}")
    machine = model.get("machine", {})
    override = view.get("machine", {})
    need(isinstance(machine, dict) and isinstance(override, dict), "invalid machine specification")
    if machine.get("id") and override.get("id"):
        need(machine["id"] == override["id"], "incompatible machine ids")
    unsupported({**machine, **override}, "id", "machine", warnings)
    if view.get("display") is not None:
        display = view["display"]
        need(isinstance(display, dict) and isinstance(display.get("colors", {}), dict),
             "display and display.colors must be objects")
        need(type(display.get("effects", True)) is bool, "display.effects must be a boolean")
        for key, value in display.get("colors", {}).items():
            if key in model.get("materials", {}):
                model["materials"][key]["color"] = value
            else:
                warnings.append(f"临时配色材料 {key} 不存在")
        flags = [key for key, value in display.items() if key != "colors" and value
                 and not (key == "style" and value in ("color", "solid", "compact", "single", "texture"))]
        if flags:
            warnings.append("未复刻 display 选项 " + ", ".join(flags))
    tiers = model.get("tiers", ["1"]) if model else ["1", "2", "3"]
    need(isinstance(tiers, list) and tiers and len(tiers) <= 255, "invalid tiers")
    if a.tier is None:
        a.tier = (a.section or {}).get("tier", view.get("tier", len(tiers)))
    need(type(a.tier) is int and 1 <= a.tier <= len(tiers), "tier outside structure range")
    cycle = timeline(a, model, view.get("animation", {}), warnings)
    mesh = build(a, model, view, work, warnings)
    cam = camera(a, model, view, mesh, warnings)
    x, y, z = cam["target"]
    source_layers = layer_names(view.get("layers", "all"), a.scene)
    a.layers = layer_names(a.layers, a.scene) if a.layers is not None else source_layers
    a.background = background(a.background)
    cfg = {k: v for k, v in cam.items() if k != "target"}
    depth = max(300, a.distance)
    if mesh:
        radius = max(math.hypot(*mesh[k]) for k in ("lo", "hi")) + math.dist(mesh["lo"], mesh["hi"])
        pivots = [math.hypot(*g["pivot"]) for g in mesh["groups"].values()]
        depth = max(depth, math.hypot(x, y, z)+radius+2*max(pivots, default=0)+4)
    cfg.update(x=x, y=y, z=z, range=depth, start=a.start, phase=a.phase, cycle=cycle, drive=a.drive,
               frames=a.frames, fps=a.fps, background=a.background, layers=a.layers, check=a.check,
               ramp=a.ramp, rampSeconds=a.duration, left=a.left,
               lockPose=a.lock_pose,
               tier=a.tier, model=bool(mesh))
    if mesh:
        cfg.update(parts=len(mesh["parts"]), groups=len(mesh["groups"]), tracks=len(mesh["tracks"]))
        for g in mesh["groups"].values():
            cfg["group."+str(g["id"])] = ",".join(map(str, [*g["pivot"], g["rate"], g["offset"]]))
        for i, t in enumerate(mesh["tracks"]):
            cfg["track."+str(i)] = ",".join(map(str, [t.get("group", 0), *t["cell"]]))
    info = dict(camera=cam, inputs=hashes, warnings=warnings, viewAngles=a.expected_angles)
    if mesh:
        mesh["sha256"] = hashes["structure"]
        mesh["sourceSha256"] = model.get("sourceSha256", hashes["structure"])
        info["structure"] = mesh
    return cfg, info
