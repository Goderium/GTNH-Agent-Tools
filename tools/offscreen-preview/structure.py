"""Load structure-preview boxes. Grid filtering is in the unrotated model coordinate system."""

import math
import re
import struct

from glass import GlassInputs


def need(ok, message):
    if not ok:
        raise ValueError(message)


def number(v):
    return type(v) in (int, float) and math.isfinite(v)


def vector(v, name, integer=False):
    need(isinstance(v, (list, tuple)) and len(v) == 3 and
         all(type(n) is int if integer else number(n) for n in v), f"{name} must be a 3-vector")
    return list(v)


def unsupported(obj, known, path, warnings):
    need(isinstance(obj, dict), f"{path} must be an object")
    extra = sorted(set(obj) - set(known.split()))
    if extra:
        warnings.append(f"未还原 {path} 字段 " + ", ".join(extra))


def part_index(parts, ref):
    if isinstance(ref, dict):
        ref = ref.get("id", ref.get("name"))
    if type(ref) is int and 0 <= ref < len(parts):
        return ref
    if isinstance(ref, str) and ref:
        for key in ("id", "name"):
            matches = [i for i, p in enumerate(parts) if ref == p.get(key)]
            if len(matches) == 1:
                return matches[0]
            need(not matches, f"ambiguous part {ref!r}, supply a stable id")
    raise ValueError(f"unknown part {ref!r}")


def read_parts(model):
    rows = model.get("parts", [])
    need(isinstance(rows, list) and 1 <= len(rows) <= 255, "expected 1..255 parts")
    parts = []
    ids = set()
    for i, p in enumerate(rows):
        need(isinstance(p, dict) and isinstance(p.get("name"), str) and p["name"], f"invalid part {i}")
        key = p.get("id")
        if key is not None:
            need(isinstance(key, str) and key and key not in ids, f"invalid or duplicate part id {key}")
            ids.add(key)
        parts.append({**p, "index": i, "cells": 0, "glassCells": 0, "tierCells": 0, "hidden": False})
    return parts


def palette(model, glass_inputs, warnings):
    materials = model.get("materials")
    need(isinstance(materials, dict) and 1 <= len(materials) <= 255, "expected 1..255 materials")
    colors = {}
    skipped = set()
    for key, m in materials.items():
        need(isinstance(m, dict) and isinstance(m.get("color"), str)
             and re.fullmatch(r"#[a-fA-F0-9]{6}", m["color"]), f"expected #RRGGBB for material {key}")
        surface = m.get("surface")
        glass = m.get("glass") or m.get("transparent") or surface == "glass"
        opacity = m.get("opacity", m.get("alpha", .32 if glass else 1))
        need(number(opacity) and 0 <= opacity <= 1, f"invalid opacity for {key}")
        glass = glass or 0 < opacity < 1
        if surface == "frame":
            skipped.add("frame（框架按实体方块近似）")
            glass, opacity = False, 1
        if not glass:
            skipped.update("实体 " + k for k in ("texture", "faces", "compact") if m.get(k))
        if m.get("glow"):
            skipped.add("材料自发光")
        alpha = 0 if m.get("air") or opacity == 0 else max(1, round(opacity * 255))
        # A fully opaque multiplier lets the texture alone control transparency.
        cull_same = m.get("cullSame", False)
        layer = glass_inputs.material(key, m, opacity, cull_same) if glass and not m.get("air") else 0
        colors[key] = (int(m["color"][1:], 16), alpha, layer)
    if skipped:
        warnings.append("未还原 " + ", ".join(sorted(skipped)))
    return colors


def generic_motion(model, parts, poses):
    anim = model.get("animation", {})
    specs = {}
    for spec in anim.get("groups", []):
        key = spec["id"]
        need(isinstance(key, str) and key and key not in specs, "invalid or duplicate motion id")
        specs[key] = spec
    groups = {}
    for p in parts:
        p.update(group=0, rigid=0, role="fixed")
        if not p.get("rotor") and not p.get("motion"):
            continue
        name = p.get("motion", "rotor")
        need(isinstance(name, str), "motion must reference a group")
        need(not p.get("motion") or name in specs, f"unknown motion group {name}")
        spec = specs.get(name, {})
        pivot = vector(spec.get("pivot", anim.get("pivot", [0, 0, 0])), "pivot")
        if spec:
            rate = spec["degreesPerSecond"]
        else:
            period = anim.get("period")
            need(number(period) and period > 0, "missing or invalid rotor period")
            rate = 360 / period
        offset = spec.get("offsetDeg", 0)
        if name in poses:
            offset, rate = poses[name], 0
        need(number(rate) and number(offset), "invalid motion angle or speed")
        g = groups.setdefault(name, dict(id=len(groups)+1, pivot=pivot, rate=rate, offset=offset))
        p.update(group=g["id"], rigid=g["id"], role=name)
    need(not set(poses)-groups.keys(), f"unknown pose groups {set(poses)-groups.keys()}")
    return groups


def grid_bounds(a, section, model, warnings):
    lo, hi = [-32768]*3, [32767]*3
    selected = None
    if section:
        unsupported(section, "format version anchor tier axis cell center view min max value level mode", "section", warnings)
        need(section.get("mode", "slice") in ("slice", "half", "cut"), "unsupported section.mode")
        need(str(section.get("axis")).upper() in ("X", "Y", "Z"), "invalid section axis")
        axis = "XYZ".index(section["axis"].upper())
        anchor = section.get("anchor", "model")
        anchors = {**model.get("anchors", {}), "model": [0, 0, 0], "controller": model.get("controller"),
                   "origin": model.get("origin", [0, 0, 0])}
        origin = vector(anchors.get(anchor), f"section anchor {anchor}", True)
        if section.get("cell") is not None:
            cell = vector(section["cell"], "section.cell", True)
            selected = [n+o for n, o in zip(cell, origin)]
        value = section.get("level", section.get("value"))
        if value is None and selected is not None:
            value = selected[axis] - origin[axis]
        start = section.get("min")
        end = section.get("max", value)
        if start is None and "max" not in section and section.get("mode") not in ("cut", "half"):
            start = value
        need(start is not None or end is not None, "section has no bounds")
        for n in (start, end):
            need(n is None or type(n) is int, "section bounds must be integers")
        if start is not None:
            lo[axis] = start + origin[axis]
        if end is not None:
            hi[axis] = end + origin[axis]
        if section.get("mode", "slice") == "slice" and not a.section:
            warnings.append("按装配格筛出单层，沿用三维机位与运动。正投影单层请加 --slice")
        if a.section and section.get("mode", "slice") == "slice":
            need(selected is not None, "a single layer needs section.cell")
            need(section.get("view", "detail") in ("detail", "full"), "unknown slice view")
            warnings.append("按装配坐标输出单层正交图，不显示特效、格网与文字标注")
            center = section.get("center", section.get("cell"))
            if center and not a.target:
                a.slice_center = [n+o for n, o in zip(vector(center, "section.center", True), origin)]
                for k in range(3):
                    if k == axis or abs(a.slice_center[k]-selected[k]) > 7:
                        a.slice_center[k] = selected[k]
            a.slice_axis = axis
    for expr in a.cut or ():
        match = re.fullmatch(r"([XYZxyz])=(-?\d+)", expr)
        need(match, "--cut expects X=4, Y=0 or Z=-3")
        axis = "XYZ".index(match[1].upper())
        hi[axis] = min(hi[axis], int(match[2]))
    need(all(l <= h for l, h in zip(lo, hi)), "empty or reversed section interval")
    return lo, hi, selected


def build(a, model, view, work, warnings):
    parts = read_parts(model) if model else []
    if not model:
        need(not (a.hide or a.show or a.cut or a.section or a.track or view.get("hiddenParts")
                  or view.get("hiddenPartIds") or view.get("section") or view.get("selection")),
             "hiding, tracking and sectioning require --structure")
        return None
    groups = generic_motion(model, parts, a.poses)
    refs = view.get("hiddenPartIds", view.get("hiddenParts", []))
    need(isinstance(refs, list), "hiddenParts must be an array")
    if "hiddenPartIds" in view:
        need(all(isinstance(ref, str) and ref for ref in refs), "hiddenPartIds must be stable identifiers")
    if any(type(ref) is int for ref in refs):
        warnings.append("旧视图的数字部件下标仅对当前场景有效，跨版本请使用部件 ID 或唯一名称")
    for ref in refs:
        if "hiddenPartIds" in view:
            matches = [p for p in parts if p.get("id", p["name"]) == ref or
                       (not model["parts"][p["index"]].get("id") and p["name"] == ref)]
            need(len(matches) == 1, f"missing or ambiguous hiddenPartId {ref!r}")
            matches[0]["hidden"] = True
        else:
            parts[part_index(parts, ref)]["hidden"] = True
    for ref in [int(r) if r.isdecimal() else r for r in a.hide or ()]:
        parts[part_index(parts, ref)]["hidden"] = True
    for ref in a.show or ():
        parts[part_index(parts, int(ref) if ref.isdecimal() else ref)]["hidden"] = False
    low, high, selected = grid_bounds(a, a.section or view.get("section"), model, warnings)
    tracks = []
    selection = view.get("selection", view.get("selected"))
    if isinstance(selection, dict):
        selection = selection.get("cell")
    for point in [selected, selection, *(a.track or ())]:
        if point is not None:
            point = vector(point, "selected cell", True)
            if not any(t["cell"] == point for t in tracks):
                tracks.append({"cell": point})
    need(len(tracks) <= 32, "at most 32 tracked cells")
    glass_inputs = GlassInputs(model, view, work, warnings)
    colors = palette(model, glass_inputs, warnings)
    boxes = model.get("boxes")
    need(isinstance(boxes, list) and boxes, "expected non-empty model.boxes")
    lo, hi = [32768]*3, [-32769]*3
    tiers = model.get("tiers", ["1"])
    count, selected_count, visible = 0, 0, 0
    controller = model.get("controller")
    found = controller is None
    if not found:
        vector(controller, "controller", True)
    for i, box in enumerate(boxes):
        need(isinstance(box, list) and len(box) == 9, f"invalid boxes[{i}]")
        x, y, z, w, h, d, key, part, tier = box
        need(all(type(n) is int for n in (x, y, z, w, h, d, part, tier)) and min(w, h, d) > 0
             and str(key) in colors and 0 <= part < len(parts) and 1 <= tier <= len(tiers), f"invalid boxes[{i}]")
        for k in range(3):
            lo[k] = min(lo[k], box[k])
            hi[k] = max(hi[k], box[k]+box[k+3]-1)
            need(-32768 <= lo[k] <= hi[k] <= 32767, f"coordinate overflow in boxes[{i}]")
        count += w*h*d
        need(count <= 2_000_000, "model exceeds 2 million cells")
    width, height, depth = [b-a+3 for a, b in zip(lo, hi)]
    need(width*height*depth <= 32_000_000, "model bounds exceed 32 million cells")
    occupied = bytearray(width*height*depth)
    packed = struct.Struct(">12i")
    with (work / "structure.bin").open("wb") as dest:
        dest.write(b"\0"*4)
        for box in boxes:
            x, y, z, w, h, d, key, index, tier = box
            key = str(key)
            for zz in range(z, z+d):
                for yy in range(y, y+h):
                    offset = ((zz-lo[2])*height + yy-lo[1])*width + x-lo[0]
                    need(occupied.find(1, offset, offset+w) < 0, f"overlap near {(x, yy, zz)}")
                    occupied[offset:offset+w] = b"\1"*w
            rgb, alpha, layer = colors[key]
            present = bool(alpha or layer)
            if not found and tier == 1 and present and inside(controller, box):
                found = True
            p = parts[index]
            minima = [max(box[k], low[k]) for k in range(3)]
            sizes = [min(box[k]+box[k+3], high[k]+1)-minima[k] for k in range(3)]
            enabled = present and tier <= a.tier and not p["hidden"]
            for t in tracks:
                if "part" not in t and inside(t["cell"], box):
                    t.update(material=key, part=index, group=p["group"], tier=tier,
                             included=bool(enabled and inside(t["cell"], minima+sizes)))
            if present and tier <= a.tier:
                p["tierCells"] += w*h*d
            if not enabled or min(sizes) <= 0:
                continue
            volume = math.prod(sizes)
            p["cells"] += volume
            if layer:
                p["glassCells"] += volume
            visible += volume
            rigid = 0 if a.drive == "restored" else p["rigid"]
            dest.write(packed.pack(*minima, *sizes, index, p["group"], rigid, rgb, alpha, layer))
            selected_count += 1
        dest.seek(0)
        dest.write(struct.pack(">i", selected_count))
    need(found, "controller must be a tier 1 solid cell")
    for t in tracks:
        if not t.get("included"):
            warnings.append(f"选格 {t['cell']} 为空或被筛除，定位只作坐标参考")
    if not visible:
        warnings.append("当前筛选没有实体格")
    fields = "id name index role group rigid tierCells cells glassCells hidden".split()
    return dict(name=model.get("name", "structure"), controller=controller, lo=lo, hi=hi, tier=a.tier,
                tierName=tiers[a.tier-1], tierCells=sum(p["tierCells"] for p in parts), cells=visible,
                glassCells=sum(p["glassCells"] for p in parts), groups=groups, tracks=tracks,
                parts=[{key: p[key] for key in fields if key in p} for p in parts],
                glass=glass_inputs.write(), bounds=dict(min=low, max=high))


def inside(point, box):
    return all(box[i] <= point[i] < box[i]+box[i+3] for i in range(3))
