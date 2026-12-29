"""Export selected article sources from a snapshot without rendering them."""
from collections import defaultdict
import hashlib
import os
from pathlib import Path
import tempfile

from archive_store import checked, encode, rows, same_content
from raw_pages import read_pages, require


def _articles(root, name, selected):
    matched = set()
    for source, texts in read_pages(checked(root, name)):
        pid = source["pageid"]
        page = selected.get(pid)
        if page is None or page["revid"] != source["revid"]:
            continue
        require(same_content(page, source), f"index mismatch at {pid}")
        # The current title and namespace can change without a new revision.
        require((page.get("source_title", page["title"]), page.get("source_ns", page["ns"]))
                == (source["title"], source["ns"]), f"source title mismatch at {pid}")
        if pid in matched:
            continue
        matched.add(pid)
        main = page["slots"]["main"]
        text = texts["main"]
        yield {**page, "wikitext": text, "bytes": main["bytes"], "sha256": main["sha256"],
               "sha1": main["sha1"] or hashlib.sha1(text.encode("utf-8")).hexdigest()}
    require(len(matched) == len(selected), f"missing source revision in {name}")


def iter_articles(root, summary, namespaces):
    """Verify and read each source object once, even when many pages share it."""
    namespaces = set(namespaces)
    require(namespaces and all(type(ns) is int and ns >= 0 for ns in namespaces),
            "expected nonnegative namespace IDs")
    groups = defaultdict(dict)
    seen = set()
    for page in rows(root, summary, "pages"):
        pid = page["pageid"]
        require(pid not in seen, f"duplicate page ID {pid}")
        seen.add(pid)
        if page["ns"] in namespaces:
            groups[page["object"]][pid] = page
    for name, selected in groups.items():
        yield from _articles(root, name, selected)


def export_articles(root: Path, summary: dict, output: Path, namespaces=(0,)) -> dict:
    """Write one JSON line per selected page, grouped by immutable source object."""
    if output.exists():
        raise FileExistsError(output)
    objects = set()

    output.parent.mkdir(parents=True, exist_ok=True)
    sha = hashlib.sha256()
    count = 0
    temp = tempfile.NamedTemporaryFile(dir=output.parent, suffix=".part", delete=False)
    path = Path(temp.name)
    try:
        with temp:
            for article in iter_articles(root, summary, namespaces):
                objects.add(article["object"])
                line = (encode(article) + "\n").encode("utf-8")
                temp.write(line)
                sha.update(line)
                count += 1
            temp.flush()
            os.fsync(temp.fileno())
        # Both operations refuse a destination created while the export ran.
        if os.name == "nt":
            path.rename(output)
        else:
            os.link(path, output)
    finally:
        path.unlink(missing_ok=True)
    return dict(snapshot=summary["snapshot"], pages=count, objects=len(objects),
                output=str(output), sha256=sha.hexdigest())
