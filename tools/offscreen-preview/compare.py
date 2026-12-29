"""Cases may change appearance, never the camera, mechanical clock or starting pose."""

import re

from exchange import background, layer_names, read, need


def cases(a, config, report):
    base = dict(name="base", background=a.background, layers=a.layers)
    extra = []
    for preset in a.compare or ():
        if preset == "lighting":
            for name, bg in (("night", "040b17"), ("day", "cbe5ff")):
                if bg != a.background:
                    extra.append(dict(name=name, background=bg))
        elif preset == "layers":
            extra.extend(dict(name=name, layers=name) for name in
                         (("gem", "orbits") if a.scene == "demo" else ("solid", "glass")))
    if a.batch:
        rows = read(a.batch, report["inputs"], "batch")
        need(isinstance(rows, list) and rows, "--batch requires a nonempty JSON array")
        extra.extend(rows)
    need(len(extra) <= 15, "at most 16 comparison columns including base")
    result, names = [], set()
    for i, item in enumerate([base, *extra]):
        need(isinstance(item, dict), "invalid comparison case")
        need(not set(item)-base.keys(), f"unsupported or pose-changing fields {set(item)-base.keys()}")
        row = {**base, **item}
        name = row["name"]
        need(isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,32}", name) and name not in names,
             f"expected a unique ASCII case name, got {name!r}")
        names.add(name)
        row["background"] = background(row["background"])
        row["layers"] = layer_names(row["layers"], a.scene)
        result.append(row)
        config.update({f"v{i}.{key}": value for key, value in row.items()})
    config["variants"] = len(result)
    report["variants"] = result
    return result
