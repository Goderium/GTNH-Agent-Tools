"""Immutable source objects and atomically selected manifests. SQLite is local scratch only."""
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile
import uuid

from raw_pages import HOST, read_pages, require, stamp, xml_pages

WORKSPACE_STORE = Path(__file__).resolve().parents[2] / "cache" / "agent-tools" / "wiki-archive" / "gtnh"


def default_store():
    """Use the same archive for ingestion, indexing and every query entry point."""
    override = os.environ.get("GTNH_WIKI_STORE", "").strip()
    if override:
        root = Path(override)
        require(root.is_absolute(), "GTNH_WIKI_STORE must be an absolute archive path")
        return root
    return WORKSPACE_STORE


DEFAULT = default_store()
SCHEMA = 1
TABLES = {"pages": "pageid", "media": "name", "exports": "object", "inventory": "seq"}


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def checksum(path, algo="sha256"):
    with path.open("rb") as source:
        return hashlib.file_digest(source, algo).hexdigest()


def atomic_file(path, writer):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + "." + uuid.uuid4().hex + ".part")
    try:
        with temp.open("xb") as output:
            writer(output)
            output.flush()
            os.fsync(output.fileno())
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


@contextmanager
def exclusive(root):
    """Lock the archive identity file, including across SMB clients. No stale PID lock."""
    root.mkdir(parents=True, exist_ok=True)
    # A fresh checkout may have no user-specific Git excludes. Never hide an arbitrary --store.
    if root == WORKSPACE_STORE and (root.parents[3] / ".git").exists():
        try:
            with (root / ".gitignore").open("x", encoding="ascii") as ignore:
                ignore.write("*\n")
        except FileExistsError:
            pass
    with (root / "site.txt").open("a+b") as file:
        file.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise RuntimeError("cannot lock archive for writing") from error
        expected = HOST.encode("ascii") + b"\n"
        value = file.read()
        if not value:
            file.write(expected)
            file.flush()
        else:
            require(value == expected, "another site owns this directory")
        yield


def object_path(root, name):
    require(re.fullmatch(r"[a-f0-9]{64}\.(?:xml(?:\.gz|\.xz|\.bz2)?|json|bin)", name),
            "invalid object reference")
    return root / "objects" / name[:2] / name


def checked(root, name):
    path = object_path(root, name)
    require(checksum(path) == name[:64], f"damaged object {name}")
    return path


def load_snapshot(root, snapshot=None):
    if snapshot is None:
        pointer = root / "current.json"
        if not pointer.exists():
            return None
        ref = json.loads(pointer.read_bytes())
        snapshot = ref["snapshot"]
        expected = ref["sha256"]
    else:
        expected = None
    require(re.fullmatch(r"\d{8}T\d{6}Z-[0-9a-f]{12}", snapshot), "invalid snapshot ID")
    path = root / "snapshots" / snapshot / "summary.json"
    if expected:
        require(checksum(path) == expected, "summary checksum mismatch")
    summary = json.loads(path.read_bytes())
    require(summary["schema"] == SCHEMA and summary["host"] == HOST
            and summary["snapshot"] == snapshot, "wrong site or archive schema")
    return summary


def rows(root, summary, table):
    path = root / "snapshots" / summary["snapshot"] / (table + ".jsonl")
    spec = summary["manifests"][table]
    count, sha = 0, hashlib.sha256()
    with path.open("rb") as stream:
        for line in stream:
            sha.update(line)
            count += 1
            yield json.loads(line)
    require(sha.hexdigest() == spec["sha256"] and count == spec["count"],
            f"manifest mismatch: {path}")


def same_content(a, b):
    return (a["pageid"] == b["pageid"] and a["revid"] == b["revid"]
            and stamp(a["timestamp"]) == stamp(b["timestamp"])
            and a["slots"] == b["slots"])


class Archive:
    def __init__(self, root, temp, db, snapshot=None):
        self.root = root
        self.temp = Path(temp)
        self.summary = load_snapshot(root, snapshot)
        self.stats = Counter()
        self.db = db
        self.db.execute("PRAGMA journal_mode=OFF")
        self.db.execute("PRAGMA synchronous=OFF")
        for table, key in TABLES.items():
            self.db.execute(f"CREATE TABLE {table} (k PRIMARY KEY, data TEXT NOT NULL)")
            if self.summary:
                self.db.executemany(f"INSERT INTO {table} VALUES (?,?)",
                                    ((r[key], encode(r)) for r in rows(root, self.summary, table)))
        self.db.execute("CREATE INDEX media_sha ON media(json_extract(data,'$.sha1'))")
        self.db.execute("CREATE TABLE incoming (title TEXT PRIMARY KEY)")

    def get(self, table, key):
        result = self.db.execute(f"SELECT data FROM {table} WHERE k=?", (key,)).fetchone()
        return json.loads(result[0]) if result else None

    def put(self, table, row):
        self.db.execute(f"INSERT OR REPLACE INTO {table} VALUES (?,?)", (row[TABLES[table]], encode(row)))

    def count(self, table):
        return self.db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]

    def save(self, source, kind, sha=None):
        name = (sha or checksum(source)) + "." + kind
        path = object_path(self.root, name)
        if path.exists():
            checked(self.root, name)
        else:
            def copy(output):
                with source.open("rb") as stream:
                    shutil.copyfileobj(stream, output, length=1024 * 1024)
            atomic_file(path, copy)
            checked(self.root, name)
        return name

    def save_bytes(self, data):
        name = hashlib.sha256(data).hexdigest() + ".json"
        path = object_path(self.root, name)
        if not path.exists():
            atomic_file(path, lambda f: f.write(data))
        checked(self.root, name)
        return name

    def ingest(self, source, kind, origin):
        # Freeze input before checking it. A concurrent download must never change validated bytes.
        staged = self.temp / ("input." + kind)
        shutil.copyfile(source, staged)
        sha = checksum(staged)
        name = sha + "." + kind
        previous = self.get("exports", name)
        if previous:
            checked(self.root, name)
            self.stats["identical_exports"] += 1
            if origin.get("url") and previous.get("origin") != origin:
                self.put("exports", {**previous, "origin": origin, "received": now()})
                self.stats["validators_updated"] += 1
            return name
        count = 0
        for row, _ in xml_pages(staged, name):
            count += 1
            self.db.execute("INSERT OR IGNORE INTO incoming VALUES (?)", (row["title"],))
            old = self.get("pages", row["pageid"])
            if old:
                if old["revid"] == row["revid"]:
                    require(same_content(old, row), f"inconsistent revision {row['revid']}")
                    if (old["title"], old["ns"]) != (row["title"], row["ns"]):
                        self.stats["same_revision_different_title"] += 1
                    self.stats["unchanged"] += 1
                    continue
                if (stamp(row["timestamp"]), row["revid"]) < (stamp(old["timestamp"]), old["revid"]):
                    self.stats["older"] += 1
                    continue
            self.put("pages", row)
            self.stats["updated" if old else "added"] += 1
        self.save(staged, kind, sha)
        self.put("exports", dict(object=name, received=now(), bytes=staged.stat().st_size,
                                 origin=origin, revisions=count))
        self.stats.update(exports=1, revisions=count)
        return name

    def publish(self, scope, expected=None):
        require(self.count("pages"), "refusing to publish an empty page inventory")
        snapshot = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ-") + uuid.uuid4().hex[:12]
        folder = self.root / "snapshots" / snapshot
        folder.mkdir(parents=True)
        if expected:
            # Deliberately exclude old snapshots. An old copy must not hide omissions in new exports.
            from raw_pages import title_key
            found = {title_key(title) for (title,) in self.db.execute("SELECT title FROM incoming")}
            missing = [title for key, title in expected.items() if key not in found]
            report = folder / "missing.txt"
            data = "".join(title + "\n" for title in missing).encode("utf-8")
            atomic_file(report, lambda f: f.write(data))
            require(checksum(report) == hashlib.sha256(data).hexdigest(), "missing-title report write failed")
            scope["new_exports_check"] = dict(expected=len(expected), matched=len(expected) - len(missing),
                                               extra=len(found - expected.keys()), missing=len(missing),
                                               report=report.name, sha256=checksum(report))
        manifests = {}
        for table in TABLES:
            path = folder / (table + ".jsonl")
            sha, count = hashlib.sha256(), 0
            with path.open("xb") as dest:
                for (data,) in self.db.execute(f"SELECT data FROM {table} ORDER BY k"):
                    line = (data + "\n").encode("utf-8")
                    dest.write(line)
                    sha.update(line)
                    count += 1
            require(checksum(path) == sha.hexdigest(), "manifest write failed")
            manifests[table] = {"sha256": sha.hexdigest(), "count": count}
        summary = dict(schema=SCHEMA, host=HOST, snapshot=snapshot, created=now(),
                       previous=self.summary["snapshot"] if self.summary else None,
                       scope=scope, manifests=manifests, changes=dict(self.stats))
        path = folder / "summary.json"
        body = (json.dumps(summary, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
        atomic_file(path, lambda f: f.write(body))
        require(path.read_bytes() == body, "summary write failed")
        pointer = dict(snapshot=snapshot, sha256=hashlib.sha256(body).hexdigest())
        atomic_file(self.root / "current.json", lambda f: f.write((encode(pointer) + "\n").encode("utf-8")))
        self.summary = summary
        return summary

    def verify(self):
        require(self.summary, "no published snapshot")
        check = self.summary["scope"].get("new_exports_check")
        if check:
            report = self.root / "snapshots" / self.summary["snapshot"] / "missing.txt"
            require(checksum(report) == check["sha256"], "damaged missing-title report")
        return dict(snapshot=self.summary["snapshot"], verified=self.verify_objects(), scope=self.summary["scope"])

    def verify_objects(self):
        """Verify the staged catalog too, before a background run switches current.json."""
        counts = Counter()
        self.db.execute("DROP TABLE IF EXISTS refs")
        self.db.execute("DROP TABLE IF EXISTS matched")
        self.db.execute("CREATE TABLE refs (name TEXT PRIMARY KEY, revisions INTEGER)")
        self.db.execute("INSERT INTO refs SELECT k, json_extract(data,'$.revisions') FROM exports")
        self.db.execute("INSERT OR IGNORE INTO refs SELECT json_extract(data,'$.object'), NULL FROM pages")
        self.db.execute("CREATE TABLE matched (id INTEGER PRIMARY KEY)")
        for name, expected in self.db.execute("SELECT * FROM refs"):
            path = checked(self.root, name)
            n = 0
            for row, _ in read_pages(path):
                n += 1
                latest = self.get("pages", row["pageid"])
                if latest and latest["object"] == name and latest["revid"] == row["revid"]:
                    require(same_content(latest, row), f"index mismatch at {row['pageid']}")
                    require((latest.get("source_title", latest["title"]), latest.get("source_ns", latest["ns"]))
                            == (row["title"], row["ns"]), "source title mismatch")
                    self.db.execute("INSERT OR IGNORE INTO matched VALUES (?)", (row["pageid"],))
                counts["slots_with_sha1"] += sum(bool(s["sha1"]) for s in row["slots"].values())
                counts["slots"] += len(row["slots"])
            require(expected is None or n == expected, f"revision count mismatch for {name}")
            counts["page_objects"] += 1
            counts["stored_revisions_checked"] += n
        require(self.count("matched") == self.count("pages"), "page inventory has unmatched revisions")
        counts["pages"] = self.count("pages")
        for (data,) in self.db.execute("SELECT data FROM inventory"):
            checked(self.root, json.loads(data)["object"])
            counts["inventory_responses"] += 1
        for (data,) in self.db.execute("SELECT data FROM media"):
            item = json.loads(data)
            path = checked(self.root, item["object"])
            require(path.stat().st_size == item["size"] and checksum(path, "sha1") == item["sha1"],
                    f"media mismatch: {item['name']}")
            counts["media"] += 1
        return dict(counts)


@contextmanager
def catalog(root, snapshot=None):
    with tempfile.TemporaryDirectory(prefix="wiki-archive-") as temp:
        db = sqlite3.connect(Path(temp) / "catalog.sqlite")
        try:
            yield Archive(root, temp, db, snapshot)
        finally:
            db.close()
