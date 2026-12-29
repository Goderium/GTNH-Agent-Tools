"""The two portable documents used by the workbench and independent renderers."""
import copy
import json
import math
from functools import lru_cache
from pathlib import Path


def require(condition, message):
    if not condition:
        raise ValueError(message)


def finite(n):
    return type(n) in (int, float) and math.isfinite(n)


def triple(v, integer=False):
    return isinstance(v, list) and len(v) == 3 and all(
        type(n) is int if integer else finite(n) for n in v)


@lru_cache
def bindings():
    # Only adapters shipped with the tool can be selected by a document.
    return {p.stem: json.loads(p.read_text(encoding="utf-8"))
            for p in sorted(Path(__file__).with_name("adapters").glob("*.json"))}


def read_project(value):
    require(isinstance(value, dict), "场景应为 JSON 对象")
    if value.get("format") != "gtnh-preview-project":
        require("boxes" in value, "缺少结构格位，视图文件请用 --view")
        return value, None
    require(value.get("version") == 1 and isinstance(value.get("structure"), dict)
            and value.get("view", {}).get("format") == "gtnh-preview-view", "工程不完整或版本不支持")
    return value["structure"], value["view"]


def adapt(scene, view):
    """Resolve a legacy machine's roles by explicit identity, never by box coordinates or index."""
    machine = (view or {}).get("machine") or scene.get("machine") or {}
    adapter = bindings().get(machine.get("id"))
    anim = scene.get("animation")
    if not adapter or not anim or anim.get("groups") or scene.get("machine", {}).get("id") not in (None, machine.get("id")):
        return scene
    if not set(adapter["motions"]).issubset({p["name"] for p in scene["parts"]}):
        return scene
    scene = copy.deepcopy(scene)
    scene["machine"] = machine
    for p in scene["parts"]:
        if p["name"] in adapter["partIds"]:
            p.setdefault("id", adapter["partIds"][p["name"]])
        if p["name"] in adapter["motions"]:
            p["motion"] = adapter["motions"][p["name"]]
            p.pop("rotor", None)
    scene["animation"]["groups"] = [dict(g, pivot=anim["pivot"]) for g in adapter["groups"]]
    for style in adapter["surfaces"]:
        for key in style["keys"]:
            m = scene["materials"].get(key)
            if m is not None and "surface" not in m:
                m["surface"] = style["surface"]
                m.setdefault("opacity", style["opacity"])
    return scene


def prepare_animation(value):
    a = {"cycle": 6, "ramp": 1.2, "short": .5, "initial": 0, **value}
    if a.get("groups"):
        a.setdefault("pivot", [0, 0, 0])
        a.setdefault("period", a["cycle"])
    require(triple(a.get("pivot")) and all(finite(a.get(k)) and a[k] > 0
            for k in ("period", "cycle", "short", "ramp")), "无效的动画")
    require(finite(a["initial"]) and 0 <= a["initial"] < a["cycle"], "明灭初相超出周期")
    require(all(type(n) is int and 1 <= n <= 120 for n in a.get("durations", [])),
            "GIF 时长须为 1 至 120 整秒")
    seen = {"rotor"}
    groups = []
    for group in a.get("groups", []):
        g = {"offsetDeg": 0, "pivot": a["pivot"], **group}
        require(isinstance(g.get("id"), str) and g["id"].strip() and g["id"] not in seen, "运动组 ID 缺失、重复或保留")
        g.setdefault("name", g["id"])
        require(triple(g["pivot"]) and finite(g.get("degreesPerSecond")) and finite(g["offsetDeg"])
                and g.get("reportSign", 1) in (-1, 1), "无效的运动组 " + g["id"])
        seen.add(g["id"])
        groups.append(g)
    require(len(groups) <= 255, "运动组超过 255 个")
    if groups:
        a["groups"] = groups
    return a


def identity(part):
    return part.get("id", part["name"])


def validate_parts(scene):
    anim = scene.get("animation") or {}
    motions = {g["id"] for g in anim.get("groups", [])}
    explicit = set()
    for part in scene["parts"]:
        require(isinstance(part["name"], str) and part["name"].strip(), "无效的部件名")
        if "id" in part:
            ident = part["id"]
            require(isinstance(ident, str) and ident.strip() and ident not in explicit, "部件 ID 为空或重复")
            explicit.add(ident)
        if "motion" in part:
            require(part["motion"] in motions, f"未知运动组 {part['motion']}")
        elif part.get("rotor"):
            require("period" in anim, "旧式 rotor 需要指定 animation.period")


def default_camera(scene):
    front = {"north": 0, "east": math.pi/2, "south": math.pi, "west": -math.pi/2}
    yaw = scene.get("yaw", front[scene.get("front", "north")] - .46)
    pitch = scene.get("pitch", .32)
    s, c, p, q = math.sin(yaw), math.cos(yaw), math.sin(pitch), math.cos(pitch)
    spans = [b-a+1 for a, b in zip(scene["lo"], scene["hi"])]
    target = [(a+b)/2 for a, b in zip(scene["lo"], scene["hi"])]
    span = 1.10 * max(sum(abs(x)*n for x, n in zip(axis, spans)) for axis in ([-c, 0, -s], [-s*p, q, c*p]))
    camera = dict(target=target, yaw=yaw, pitch=pitch, span=span)
    for v in scene.get("views", []):
        if v.get("name") and v["name"] == scene.get("initialView"):
            camera.update({k: v[k] for k in ("target", "yaw", "pitch", "span", "follow") if k in v})
            break
    if camera.get("follow"):
        fx = scene["animation"]
        ident = camera["follow"]
        group = next((g for g in fx.get("groups", []) if g["id"] == ident), {})
        pivot = group.get("pivot", fx["pivot"])
        rate = group.get("degreesPerSecond", 360/fx["period"])
        angle = math.radians(group.get("offsetDeg", 0) + rate*fx["initial"])
        dx, dy, dz = [n-b for n, b in zip(camera["target"], pivot)]
        camera["target"] = [pivot[0]+dx*math.cos(angle)-dz*math.sin(angle), pivot[1]+dy,
                            pivot[2]+dx*math.sin(angle)+dz*math.cos(angle)]
        camera["yaw"] += angle
    return dict(projection="orthographic", distance=1.5*camera["span"], width=800, height=800, **camera)


def section_value(scene, value):
    require(isinstance(value, dict), "截面参数应为 JSON 对象")
    if "format" in value:
        require(value["format"] == "voxel-section" and value.get("version") == 1, "不支持的单层截面版本")
    axis = value.get("axis")
    require(axis in ("X", "Y", "Z"), "截面轴须为 X、Y 或 Z")
    a = "XYZ".index(axis)
    if value.get("mode") == "half":
        require(type(value.get("level")) is int, "半空间剖切需要整数层号")
        return dict(mode="half", axis=axis, level=value["level"])
    require(value.get("mode", "slice") == "slice" and value.get("view", "detail") in ("detail", "full"),
            "未知的截面模式")
    name = value.get("anchor", "model")
    anchor = {"model": [0]*3, "controller": scene.get("controller"), "origin": scene.get("origin", [0]*3),
              **scene.get("anchors", {})}.get(name)
    require(triple(anchor, True), f"截面锚点缺失或不在整格上 {name}")
    cell, center = value.get("cell"), value.get("center", value.get("cell"))
    require(triple(cell, True) and triple(center, True), "截面需要整数格坐标")
    cell = [v+n for v, n in zip(cell, anchor)]
    center = [v+n for v, n in zip(center, anchor)]
    center[a] = cell[a]
    result = dict(mode="slice", axis=axis, cell=cell, center=center, view=value.get("view", "detail"))
    if "pan" in value:
        pan = value["pan"]
        require(isinstance(pan, list) and len(pan) == 2 and all(finite(v) and abs(v) <= 1e7 for v in pan),
                "截面平移需要两个有效的格数偏移")
        result["pan"] = list(pan)
    return result


def normalize_view(scene, view=None, section=None):
    """Resolve explicit overrides for CLI exports. The browser additionally handles live camera state."""
    warnings = []
    if view is not None and view.get("format") == "voxel-section":
        section, view = section or view, None
    if view is not None:
        require(view.get("format") == "gtnh-preview-view" and view.get("version") == 1, "不支持的视图格式或版本")
        require(isinstance(view.get("camera"), dict), "视图缺少机位")
    v = copy.deepcopy(view or {})
    tiers = scene["tiers"]
    tier = section.get("tier", v.get("tier", len(tiers))) if section is not None else v.get("tier", len(tiers))
    require(type(tier) is int and tier >= 1, "等级应为正整数")
    if tier > len(tiers):
        warnings.append(f"等级 {tier} 不可用，改用最高级")
        tier = len(tiers)
    for k in ("origin", "controller"):
        point = scene.get(k, [0]*3 if k == "origin" else None)
        if k in v and v[k] != point:
            warnings.append(f"{k} 已改变，视图沿用模型绝对坐标")
        v[k] = point
    if v.get("sourceSha256") and v["sourceSha256"] != scene.get("sourceSha256"):
        warnings.append("结构来源版本不同，按部件标识与模型坐标套用")
    v.update(format="gtnh-preview-view", version=1, tier=tier, sourceSha256=scene.get("sourceSha256"))
    cam = v.setdefault("camera", default_camera(scene))
    require(isinstance(cam, dict) and triple(cam.get("target"))
            and all(finite(cam.get(k)) for k in ("span", "yaw", "pitch")) and 0 < cam["span"] <= 1e6
            and abs(cam["pitch"]) <= math.pi/2,
            "缺少有效的正交机位")
    require(cam.setdefault("projection", "orthographic") == "orthographic", "仅支持正交投影")
    require(finite(cam.setdefault("distance", 1.5*cam["span"])) and 0 < cam["distance"] <= 1e6,
            "相机距离必须为正")
    for k in ("width", "height"):
        require(type(cam.setdefault(k, 800)) is int and 0 < cam[k] <= 4096, "画幅每边须为 1 至 4096 像素")
    ids = [identity(part) for part in scene["parts"]]
    hidden = []
    if "hiddenPartIds" in v:
        require(isinstance(v["hiddenPartIds"], list), "无效的隐藏部件列表")
        for key in v["hiddenPartIds"]:
            if ids.count(key) == 1:
                hidden.append(ids.index(key))
            else:
                warnings.append(f"部件不存在或名称不唯一，未隐藏 {key}")
    else:
        require(isinstance(v.get("hiddenParts", []), list), "无效的隐藏部件列表")
        ordinal = v.get("hiddenParts", [])
        if ordinal and view.get("sourceSha256") and view["sourceSha256"] != scene.get("sourceSha256"):
            warnings.append("旧视图只有数字下标，来源不同，已跳过隐藏项")
            ordinal = []
        elif ordinal and not view.get("sourceSha256"):
            warnings.append("旧视图未注明来源，按所配结构的部件顺序读取")
        for i in ordinal:
            require(type(i) is int and 0 <= i < len(ids), "未知的隐藏部件下标")
            hidden.append(i)
    v["hiddenParts"] = sorted(set(hidden))
    v["hiddenPartIds"] = [ids[i] for i in v["hiddenParts"]]
    plane = section if section is not None else v.get("section")
    v["section"] = section_value(scene, plane) if plane is not None else None
    if v["section"] and v["section"]["mode"] == "slice":
        v["selection"] = v["section"]["cell"]
    require(v.get("selection") is None or triple(v["selection"], True), "选格须为整数坐标")
    fx = scene.get("animation")
    if fx:
        a = v.setdefault("animation", dict(drive="running", time=fx["initial"], phase=fx["initial"]))
        require(a.get("drive") in ("running", "idle", "off", "once", "assembled")
                and finite(a.get("time")) and 0 <= a["time"] <= 1e10 and finite(a.get("phase"))
                and (a["phase"] == -1 or 0 <= a["phase"] < fx["cycle"]), "无效的驱动状态、机械秒或明灭相位")
        require(finite(a.get("ramp", 1)) and 0 <= a.get("ramp", 1) <= 1 and
                finite(a.get("left", 0)) and a.get("left", 0) >= 0, "无效的动力进度或短配方余量")
        require(all(finite(n) for n in a.get("poseOverrides", {}).values()), "无效的姿态角度")
        groups = list(fx.get("groups", []))
        if any(p.get("rotor") and not p.get("motion") for p in scene["parts"]):
            groups.append({"id": "rotor", "degreesPerSecond": 360/fx["period"]})
        overrides = a.get("poseOverrides", {})
        a["angles"] = {g["id"]: 0 if a["drive"] == "assembled" else math.fmod(overrides.get(
            g["id"], g.get("offsetDeg", 0) + a["time"]*g["degreesPerSecond"]), 360) for g in groups}
    elif v.pop("animation", None) is not None:
        warnings.append("静态模型未应用动画")
    v.setdefault("layers", "all")
    if scene.get("machine"):
        v.setdefault("machine", scene["machine"])
    return v, warnings


def document(kind, scene, view):
    data = {"structure": scene, "view": view,
            "project": dict(format="gtnh-preview-project", version=1, structure=scene, view=view)}[kind]
    return json.dumps(data, ensure_ascii=False, allow_nan=False,
                      indent=2 if kind == "view" else None, separators=(",", ":")) + "\n"
