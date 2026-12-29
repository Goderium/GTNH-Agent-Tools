"""Convert a tiered voxel CSV and a scene mapping into structure-preview JSON."""
import argparse
import csv
import json
from pathlib import Path

from agent import check, pack, read_json, surfaces


def part_rules(scene, rules):
    """Compile ordered selectors once. Part IDs stay stable across source revisions."""
    parts = scene["parts"]
    check(isinstance(parts, list) and parts, "需要非空的 parts 数组")
    ids = {}
    for i, part in enumerate(parts):
        check(isinstance(part, dict) and "id" in part, f"部件 {i} 缺少 id")
        key = part["id"]
        check(isinstance(key, str) and key.strip() and key not in ids, f"部件 id 为空或重复 {key}")
        ids[key] = i
    check(isinstance(rules, list) and rules, "需要非空的 rules 数组")
    compiled = []
    for rule in rules:
        check(isinstance(rule, dict) and set(rule) <= {"tier", "material", "rotating", "part"},
              f"无效的部件规则 {rule}")
        check(rule.get("part") in ids, f"规则引用未知部件 {rule}")
        if "tier" in rule:
            check(type(rule["tier"]) is int and 1 <= rule["tier"] <= len(scene.get("tiers", ["整机"])),
                  f"规则等级超出范围 {rule}")
        if "rotating" in rule:
            check(type(rule["rotating"]) is int and rule["rotating"] in (0, 1),
                  f"规则 rotating 须为 0 或 1 {rule}")
        if "material" in rule:
            check(rule["material"] in scene["materials"], f"规则引用未知材料 {rule}")
        compiled.append((rule.get("tier"), rule.get("material"), rule.get("rotating"), ids[rule["part"]]))
    return compiled


def import_csv(path, mapping):
    """Resolve PNGs relative to the mapping and return an unpacked scene for agent.pack."""
    scene = read_json(mapping)
    check(isinstance(scene, dict) and "boxes" not in scene, "映射须为不含 boxes 的场景对象")
    scene.setdefault("name", path.stem)
    rules = part_rules(scene, scene.pop("rules", None))
    surfaces(scene["materials"], mapping.parent, scene.get("compact"))
    boxes = scene["boxes"] = []
    with path.open(encoding="utf-8-sig", newline="") as stream:
        rows = csv.DictReader(stream, strict=True)
        try:
            fields = rows.fieldnames or []
            check(len(fields) == len(set(fields)), "CSV 列名重复")
            missing = {"tier", "x", "y", "z", "material", "rotating"} - set(fields)
            check(not missing, f"CSV 缺列 {sorted(missing)}")
            for count, row in enumerate(rows, 1):
                check(count <= 2_000_000, "单个场景最多 200 万格")
                check(None not in row and None not in row.values(), "列数与表头不一致")
                tier, x, y, z, rotating = (int(row[k]) for k in ("tier", "x", "y", "z", "rotating"))
                material = row["material"].strip()
                check(material and material in scene["materials"], f"未知材料 {material!r}")
                check(rotating in (0, 1), "rotating 须为 0 或 1")
                for t, m, r, p in rules:
                    if (t is None or t == tier) and (m is None or m == material) and (r is None or r == rotating):
                        break
                else:
                    raise ValueError(f"未匹配部件规则 {(tier, material, rotating)}")
                part = scene["parts"][p]
                check(bool(part.get("motion") or part.get("rotor")) == bool(rotating),
                      f"rotating 与部件 {part['id']} 的运动设置不符")
                if (boxes and boxes[-1][0] + boxes[-1][3] == x and boxes[-1][1:3] == [y, z]
                        and boxes[-1][-3:] == [material, p, tier]):
                    boxes[-1][3] += 1
                else:
                    boxes.append([x, y, z, 1, 1, 1, material, p, tier])
        except (csv.Error, ValueError) as exc:
            raise ValueError(f"{path.name}:{rows.reader.line_num} {exc}") from exc
    return scene


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("--mapping", type=Path, required=True)
    parser.add_argument("--name")
    parser.add_argument("-o", "--output", type=Path, required=True)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    try:
        path = args.output
        check(path.suffix.lower() == ".json" and path.resolve() not in
              {args.input.resolve(), args.mapping.resolve()}, "请指定独立的 .json 输出文件")
        scene = import_csv(args.input, args.mapping)
        if args.name is not None:
            scene["name"] = args.name
        packed = pack(scene)
        data = json.dumps(scene, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("w" if args.force else "x", encoding="utf-8") as stream:
            stream.write(data)
        print(json.dumps(dict(name=scene["name"], counts=packed["counts"], output=path.name),
                         ensure_ascii=False))
    except (ValueError, KeyError, TypeError, IndexError, AttributeError, OSError) as exc:
        parser.error(exc.strerror if isinstance(exc, OSError) and exc.strerror else str(exc))


if __name__ == "__main__":
    main()
