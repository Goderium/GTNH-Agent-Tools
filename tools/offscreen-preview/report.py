"""Separate loaded faces, submitted passes and observed pixels in the export receipt."""
import csv
import json
import math


def part_status(part, calls):
    if not part["tierCells"]:
        return "该等级未包含"
    if part["hidden"]:
        return "已隐藏"
    if not part["cells"]:
        return "已剖除"
    if not part["solidFaces"] and not part["glassFaces"]:
        return "无外露面"
    g = str(part["group"])
    if ((part["solidFaces"] and "solid"+g in calls) or
            (part["glassFaces"] and "glass"+g in calls)):
        return None
    return "未提交该图层或网格"


def signals(case, row, report):
    calls = set(row["submitted"].split("|")) - {""}
    requested = set(row["layers"].split("|")) - {""}
    case["resolvedLayers"] = ",".join(sorted(requested))
    parts, skipped = [], []
    for part in report.get("structure", {}).get("parts", []):
        label = part.get("id", part["name"])
        reason = part_status(part, calls)
        if reason:
            skipped.append(dict(part=label, index=part["index"], reason=reason))
        else:
            parts.append(label)
    case["submittedParts"] = parts
    case["omittedParts"] = skipped
    case["firstFrame"] = {k: row[k] for k in ("file", "submitted", "centerRGB")}
    tokens = {"variant", "background", "layers"} | case["firstFrame"].keys()
    case["firstFrame"].update({k: float(v) if v else None for k, v in row.items() if k not in tokens})
    if report["scene"] == "structure":
        active = {name for name in requested if any(call.startswith(name) for call in calls)}
    else:
        active = requested
    case["effectiveLayers"] = sorted(active)
    case["inactiveLayers"] = sorted(requested-active)


def check_angles(report, base):
    angles = report["viewAngles"]
    if not angles:
        return
    first = base["firstFrame"]
    measured = {name: first[f"group{g['id']}Deg"] for name, g in
                report.get("structure", {}).get("groups", {}).items()}
    for name, expected in angles.items():
        if name not in measured:
            report["warnings"].append(f"没有可核对的运动组 {name}")
        elif abs(math.remainder(measured[name]-expected, 360)) > .001:
            report["warnings"].append(f"{name} 与视图角度不符，按工作台方向期望 {expected:.4f}°，"
                                      f"本次 {measured[name]:.4f}°。可用 poseOverrides 锁定")


def finish(work, config, report):
    output = work / "output"
    lines = (work / "result.properties").read_text(encoding="utf-8").splitlines()
    values = dict(line.split("=", 1) for line in lines if line and not line.startswith("#"))
    values = {k: int(v) if v.isdecimal() else v for k, v in values.items()}
    mesh = report.get("structure")
    if mesh:
        for p in mesh["parts"]:
            for layer in ("solid", "glass"):
                p[layer+"Faces"] = values.pop(f"{layer}.{p['index']}")
        mesh["backingFaces"] = {key[8:]: values.pop(key) for key in list(values) if key.startswith("backing.")}
        total = sum(p["glassFaces"] for p in mesh["parts"])
        values["flatGlassFaces"] = total - values["sampledGlassFaces"]
        values["ordinaryGlassFaces"] = values["sampledGlassFaces"] - values["compactGlassFaces"]
        if not 0 <= values["compactGlassFaces"] <= values["sampledGlassFaces"] <= total:
            raise ValueError("inconsistent glass face counts")
    report["settings"] = {k: v for k, v in config.items() if "." not in k}
    cases = report["variants"]
    rows = 0
    with (output / "frames.csv").open(encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            if rows < len(cases):
                signals(cases[rows], row, report)
                if not int(row["nonBackgroundPixels"]):
                    report["warnings"].append(row["variant"]+" 首帧只有背景")
            rows += 1
    if rows != len(cases)*config["frames"]:
        raise ValueError("incomplete Java frame log")
    base = cases[0]
    check_angles(report, base)
    values["layers"] = base["resolvedLayers"]
    report["result"] = values
    summary = dict(values, camera=report["camera"], variants=len(cases), warnings=report["warnings"],
                   submittedParts=base["submittedParts"], omittedParts=base["omittedParts"],
                   effectiveLayers=base["effectiveLayers"], centerRGB=base["firstFrame"]["centerRGB"],
                   inactiveLayers=base["inactiveLayers"], nonBackgroundPixels=int(base["firstFrame"]["nonBackgroundPixels"]))
    if mesh:
        summary.update(name=mesh["name"], sha256=mesh["sha256"], tier=mesh["tier"], cells=mesh["cells"],
                       glassCells=mesh["glassCells"], glassStyle=mesh["glass"]["style"], backingFaces=mesh["backingFaces"])
    (output / "manifest.json").write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False)+"\n",
                                           encoding="utf-8")
    return summary
