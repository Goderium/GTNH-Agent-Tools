"""Reproducible geometry limits. Synthetic cases, not a model import format."""
import argparse
import json
from pathlib import Path


def fixture(kind, columns):
    if not 1 <= columns <= 200:
        raise ValueError("列数应在 1 至 200 之间")
    # A column adds 10,000 solid cells. In 'lines', adjacent blocks alternate
    # materials so greedy merging can't erase the cost of a thin beam.
    label = {"points": "离散格", "lines": "交错线架", "solid": "实心体"}[kind]
    return dict(name=f"{label} · {columns} 万格", front="north", yaw=-.58, pitch=.36,
                materials={"a": dict(name="铜色", color="#e8aa65"),
                           "b": dict(name="青蓝", color="#558ca3")},
                parts=[dict(name=label, id="body")])


def boxes(kind, columns):
    if kind == "solid":
        yield [0, 0, 0, columns, 100, 100, "a", 0, 1]
        return
    for x in range(columns):
        for y in range(100):
            for z in range(100):
                yield [x*(2 if kind == "points" else 1), 2*y, 2*z, 1, 1, 1,
                       "a" if (x+y+z) & 1 else "b", 0, 1]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("kind", choices=["points", "lines", "solid"])
    p.add_argument("--columns", type=int, default=100, help="每列一万格")
    p.add_argument("-o", "--output", required=True, type=Path)
    args = p.parse_args()
    scene = fixture(args.kind, args.columns)
    if args.output.suffix.lower() != ".json":
        p.error("输出文件应为 .json")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8", newline="\n") as output:
        output.write(json.dumps(scene, ensure_ascii=False)[:-1]+',"boxes":[\n')
        for i, row in enumerate(boxes(args.kind, args.columns)):
            if i:
                output.write(",\n")
            output.write(json.dumps(row, separators=(",", ":")))
        output.write("]}\n")


if __name__ == "__main__":
    main()
