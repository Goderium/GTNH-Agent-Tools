"""Atomically refresh the local article view while retaining immutable snapshots."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import uuid

from archive_store import atomic_file, checksum, encode, rows
from article_text import iter_articles
from raw_pages import SPACES, require, title_key

FORMAT = "wiki-archive/latest-v1"


def _install_new(source, target):
    if os.name == "nt":
        source.rename(target)
    else:
        os.link(source, target)


def _save_state(path, current, pending=None, *, create=False):
    state = dict(format=FORMAT, current=current, pending=pending)
    data = (encode(state) + "\n").encode("utf-8")
    if not create:
        atomic_file(path, lambda stream: stream.write(data))
    else:
        temp = path.with_name(uuid.uuid4().hex + ".part")
        try:
            atomic_file(temp, lambda stream: stream.write(data))
            _install_new(temp, path)
        finally:
            temp.unlink(missing_ok=True)


def _current(output, state, *, recover=False):
    require(not output.is_symlink() and not state.is_symlink(), "refusing linked article view")
    if not state.exists():
        if output.exists():
            raise FileExistsError(f"unmanaged article file: {output}")
        return None
    data = json.loads(state.read_bytes())
    require(isinstance(data, dict) and data.get("format") == FORMAT, "unmanaged article state")
    if not output.exists():
        return None
    # A crash can leave either complete generation on disk. Never claim a
    # different file just because it occupies the same path as a previous view.
    inode = output.stat().st_ino
    actual = checksum(output)
    entries = [e for e in (data["pending"], data["current"]) if e]
    entry = next((e for e in entries if inode and e["inode"] == inode), None)
    if not entry:
        entry = next((e for e in entries if e["sha256"] == actual), None)
    if not entry:
        raise FileExistsError(f"unmanaged replacement of article file: {output}")
    if recover and data["pending"]:
        _save_state(state, entry)
    return entry, actual


def _write(stream, root, summary, selection, entry):
    remaining = None if selection is None else selection.copy()
    digest = hashlib.sha256()
    count = 0
    unlisted = {}
    for article in iter_articles(root, summary, SPACES):
        pid = article["pageid"]
        if remaining is not None:
            if pid not in remaining:
                unlisted[str(pid)] = [article["title"], article["revid"]]
                continue
            require(remaining.pop(pid) == article["title"], f"article title mismatch at {pid}")
        line = (encode(article) + "\n").encode("utf-8")
        stream.write(line)
        digest.update(line)
        count += 1
    if remaining:
        raise ValueError(f"missing selected articles: {len(remaining)}, first page ID {next(iter(remaining))}")
    entry.update(pages=count, sha256=digest.hexdigest())
    if unlisted:
        entry["unlisted"] = unlisted


def refresh_latest(root: Path, summary: dict, *, selection=None) -> dict:
    """Caller holds the archive write lock. Selection maps IDs to exact snapshot titles."""
    output = root / "articles" / "latest.jsonl"
    state = output.with_name("latest.state.json")
    require(not output.parent.is_symlink(), "refusing linked article directory")
    if selection is not None:
        require(isinstance(selection, dict) and all(type(pid) is int and pid > 0
                and isinstance(title, str) and title for pid, title in selection.items()),
                "expected page ID to title mapping")
    key = dict(snapshot=summary["snapshot"], namespaces=list(SPACES),
               manifest_sha256=summary["manifests"]["pages"]["sha256"],
               selection_sha256=None if selection is None else hashlib.sha256(
                   encode(selection).encode("utf-8")).hexdigest())
    create = not state.exists()
    previous = _current(output, state, recover=True)
    preserved = None
    if previous:
        old, actual = previous
        if old["sha256"] == actual and all(old[k] == v for k, v in key.items() if k != "snapshot"):
            # A new metadata-only scan (or a changed HTTP validator) may
            # select exactly the same source rows and visible IDs.
            if old["snapshot"] != key["snapshot"]:
                _save_state(state, {**old, **key})
            return dict(**key, pages=old["pages"], sha256=actual, output=str(output), changed=False)
        if old["sha256"] != actual:
            # A locally edited file and accidental corruption are indistinguishable.
            preserved = output.with_name("latest-local-" + actual + ".jsonl")
            if not preserved.exists():
                with output.open("rb") as src:
                    atomic_file(preserved, lambda dest: shutil.copyfileobj(src, dest))
            require(checksum(preserved) == actual, "could not preserve local article changes")

    temp = output.with_name(uuid.uuid4().hex + ".part")
    entry = key.copy()
    try:
        atomic_file(temp, lambda stream: _write(stream, root, summary, selection, entry))
        require(checksum(temp) == entry["sha256"], "article view write failed")
        # Record ownership before the atomic swap so an interrupted first
        # publication can also be retried without overwriting unrelated files.
        pending = dict(**entry, inode=temp.stat().st_ino)
        if previous:
            require(_current(output, state) == previous, "article file changed during refresh")
        _save_state(state, previous[0] if previous else None, pending, create=create)
        if previous:
            temp.replace(output)
        else:
            _install_new(temp, output)
        _save_state(state, pending)
    finally:
        temp.unlink(missing_ok=True)
    result = dict(**key, pages=entry["pages"], sha256=entry["sha256"], output=str(output), changed=True)
    if preserved:
        result["preserved_local_copy"] = str(preserved)
    return result


def refresh_current(root, summary, *, complete=None):
    """Only a verified complete directory can retire old pages from the live view."""
    scope = summary.get("scope", {})
    if complete is None and scope.get("kind") == "api" and "unlisted_article_ids" in scope:
        # Persist the result of the two stable scans even if the launcher was
        # interrupted between committing the snapshot and writing the view.
        omitted = set(scope["unlisted_article_ids"])
        complete = {p["pageid"]: p["title"] for p in rows(root, summary, "pages")
                    if p["ns"] in SPACES and p["pageid"] not in omitted}
        require(scope["namespaces"] == list(SPACES) and len(complete) == scope["refreshed_pages"],
                "incomplete API article inventory")
    if complete is not None:
        require(complete, "empty complete article inventory")
        return refresh_latest(root, summary, selection=complete)
    state = root / "articles" / "latest.state.json"
    unlisted = {}
    scoped = False
    if state.is_file():
        data = json.loads(state.read_bytes())
        current = data.get("current")
        if data.get("pending") and state.with_name("latest.jsonl").exists():
            current = _current(state.with_name("latest.jsonl"), state, recover=True)[0]
        unlisted = (current or {}).get("unlisted", {})
        scoped = bool((current or {}).get("selection_sha256"))
    # A historical XML with a different revision is not evidence that a retired ID reappeared.
    # A subsequent complete, current collection can explicitly reinstate it.
    visible = {}
    for page in rows(root, summary, "pages"):
        if page["ns"] not in SPACES or str(page["pageid"]) in unlisted:
            continue
        key = title_key(page["title"])
        old = visible.get(key)
        if old:
            scoped = True
        if not old or (page["timestamp"], page["revid"]) > (old["timestamp"], old["revid"]):
            visible[key] = page
    selected = {p["pageid"]: p["title"] for p in visible.values()} if scoped else None
    return refresh_latest(root, summary, selection=selected)
