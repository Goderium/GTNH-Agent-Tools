"""Read-only transport for a supplied dump and the GTNH Huiji Action API."""
import gzip
import hashlib
import json
import os
import math
import shutil
import time
import uuid
from urllib.error import HTTPError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from archive_store import atomic_file, checked, checksum, encode, now
from raw_pages import HOST, SITE, SPACES, XML_TYPES, api_identity, api_page, digest, require, stamp

UA = "GTNH-Agent-Tools/wiki-archive (local reference; https://github.com/Goderium/GTNH-Agent-Tools)"


class Direct(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None  # in particular never forward API credentials to another host


class Cancelled(Exception):
    """Stop at a checkpoint, keeping successfully validated responses."""


class StaleInventory(ValueError):
    """Cached requests cannot recover a scan that observed conflicting revisions."""


def https(url):
    target = urlsplit(url)
    require(target.scheme == "https" and target.hostname and target.username is None and target.password is None
            and not target.fragment and target.port in (None, 443), "expected a direct HTTPS URL on port 443")
    return target


def request(url, headers):
    https(url)
    req = Request(url, headers={"User-Agent": UA, **headers})
    try:
        return build_opener(Direct()).open(req, timeout=90)
    except HTTPError as exc:
        if exc.code == 304:
            return exc
        exc.close()
        if exc.headers.get("cf-mitigated") == "challenge":
            raise ValueError("site verification required; stopped without retries") from None
        raise


def fetch_export(archive, url, kind=None):
    target = https(url)
    suffix = target.path.lower()
    kind = kind or next((k for k in XML_TYPES if suffix.endswith("." + k)), None)
    require(kind in XML_TYPES, "specify a supported XML dump format")
    token = hashlib.sha256(url.encode()).hexdigest()
    origin = {"url": target.hostname, "url_id": token}
    old = archive.db.execute("SELECT data FROM exports WHERE json_extract(data,'$.origin.url_id')=? "
                             "ORDER BY json_extract(data,'$.received') DESC LIMIT 1", (token,)).fetchone()
    headers = {}
    if old:
        previous = json.loads(old[0])
        for field, header in (("etag", "If-None-Match"), ("modified", "If-Modified-Since")):
            if previous["origin"].get(field):
                headers[header] = previous["origin"][field]
    with request(url, headers) as response:
        if response.status == 304 or response.getcode() == 304:
            require(headers, "unsolicited 304")
            checked(archive.root, previous["object"])
            archive.stats["not_modified"] += 1
            return previous["object"]
        require(response.status == 200, "expected a complete dump response")
        dest = archive.temp / "download"
        with dest.open("wb") as out:
            shutil.copyfileobj(response, out, length=1024 * 1024)
        if response.headers.get("Content-Length"):
            require(dest.stat().st_size == int(response.headers["Content-Length"]), "truncated dump")
        origin.update(etag=response.headers.get("ETag"), modified=response.headers.get("Last-Modified"))
    return archive.ingest(dest, kind, origin)


class Client:
    def __init__(self, limit, interval, hosts, *, key=None, cancelled=None):
        self.key = (os.environ.get("HUIJI_API_KEY", "") if key is None else key).strip()
        self.cancelled = cancelled
        self.on_request = None
        self.interval_getter = None
        require(self.key, "set HUIJI_API_KEY for approved API access, or use offline XML ingest")
        require(self.key.isascii() and self.key.isprintable() and not any(c.isspace() for c in self.key),
                "invalid HUIJI_API_KEY format")
        require(limit > 0 and math.isfinite(interval) and interval >= 1,
                "set a positive API budget and interval >= 1 second")
        self.left, self.calls, self.interval, self.last = limit, 0, interval, 0
        self.media_hosts = {HOST, *hosts}

    def delay(self, seconds):
        if self.cancelled is None:
            time.sleep(seconds)
            return
        deadline = time.monotonic() + seconds
        while not self.cancelled():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return
            time.sleep(min(0.2, remaining))
        raise Cancelled()

    def wait(self):
        if self.last and self.interval_getter:
            while True:
                self.interval = self.interval_getter()
                require(2 <= self.interval <= 86400, "invalid API interval")
                remaining = self.last + self.interval - time.monotonic()
                if remaining <= 0:
                    break
                self.delay(min(0.2, remaining))
        elif self.last:
            self.delay(max(0, self.last + self.interval - time.monotonic()))
        self.last = time.monotonic()

    def query(self, params):
        url = SITE + "/api.php?" + urlencode(dict(action="query", format="json", formatversion=2,
                                                  maxlag=5, **params))
        for attempt in range(4):
            require(self.left > 0, "API budget reached; use --resume with a new budget")
            self.wait()
            if self.cancelled and self.cancelled():
                raise Cancelled()
            self.calls += 1
            self.left -= 1
            if self.on_request:
                self.on_request(attempt > 0)
            try:
                with request(url, {"X-Huiji-Key": self.key, "Accept-Encoding": "gzip"}) as response:
                    require(response.status == 200, "unexpected API response status")
                    data = response.read()
                    if response.headers.get("Content-Encoding") == "gzip":
                        data = gzip.decompress(data)
            except HTTPError as error:
                if error.code not in (429, 502, 503, 504) or attempt == 3:
                    raise
                error.close()
                if not self.left:
                    continue
                delay = error.headers.get("Retry-After", "0")
                require(delay.isdigit() and int(delay) <= 300, "defer until server Retry-After")
                self.delay(max(int(delay), 5 * 2**attempt))
                continue
            require(self.key.encode() not in data, "API response includes credentials; refused to save")
            result = json.loads(data)
            # Check decoded JSON too: escapes can hide a reflected header in the raw bytes.
            encoded = quote(self.key, safe='')
            if b'\\' in data or encoded != self.key:
                decoded = json.dumps(result, ensure_ascii=False)
                require(json.dumps(self.key)[1:-1] not in decoded and encoded not in decoded,
                        "API response includes credentials; refused to save")
            if result.get("error", {}).get("code") in ("maxlag", "ratelimited") and attempt < 3:
                if self.left:
                    self.delay(5 * 2**attempt)
                continue
            validate_response(result)
            return data
        raise RuntimeError("API retry limit reached")

    def file(self, url, path):
        target = https(url)
        require(target.hostname in self.media_hosts, f"unapproved media host: {target.hostname}")
        self.wait()
        with request(url, {}) as response, path.open("wb") as stream:
            require(response.status == 200, "unexpected file status")
            shutil.copyfileobj(response, stream, length=1024 * 1024)


def validate_response(data):
    if "error" in data:
        raise ValueError(f"API error: {data['error'].get('code', 'unknown')}")
    require(not data.get("errors") and not data.get("warnings"), "API returned errors or warnings")
    require("query" in data or "batchcomplete" in data, "not a query response")


class Sync:
    """Replay only an explicitly resumed scan. Each new scan checks metadata afresh."""
    def __init__(self, archive, client, pages_only, resume, articles=False, *, progress=None, cancelled=None):
        self.a, self.client, self.pages_only = archive, client, pages_only or articles
        self.articles = articles
        self.report, self.cancelled = progress, cancelled
        self.ns, self.phase, self.new_bodies = None, "siteinfo", 0
        if progress:
            client.on_request = lambda retry: self.notify("retry" if retry else self.phase)
        self.journal = archive.root / "pending.jsonl"
        self.seq, self.scan, self.last_count, self.committed = 0, 0, 0, False
        db = self.a.db
        db.executescript("""
            DELETE FROM inventory;
            CREATE TABLE answered (k TEXT PRIMARY KEY, obj TEXT);
            CREATE TABLE downloads (k TEXT PRIMARY KEY, obj TEXT);
            CREATE TABLE seen_pages (k INTEGER PRIMARY KEY, title TEXT UNIQUE);
            CREATE TABLE seen_files (k TEXT PRIMARY KEY);
            CREATE TABLE validated (obj TEXT PRIMARY KEY, sha1 TEXT, bytes INTEGER);
        """)
        base = archive.summary["snapshot"] if archive.summary else None
        info = {"base": base, "pages_only": self.pages_only, "host": HOST, "version": 1}
        if articles:
            info["article_namespaces"] = list(SPACES)
        if resume:
            require(self.journal.exists(), "nothing to resume")
            with self.journal.open("rb") as src:
                header = json.loads(src.readline())
                if (archive.summary and header.get("run_id")
                        and archive.summary["scope"].get("run_id") == header["run_id"]):
                    self.committed = True
                    return
                require(header["info"] == info, "different base snapshot or scope; start a fresh scan")
                self.started = header["started"]
                end = src.tell()
                for line in src:
                    if not line.endswith(b"\n"):
                        break
                    item = json.loads(line)
                    table = "downloads" if item["type"] == "file" else "answered"
                    db.execute(f"INSERT OR REPLACE INTO {table} VALUES (?,?)", (item["key"], item["object"]))
                    end += len(line)
            # Discard an interrupted final record before further appends.
            with self.journal.open("r+b") as out:
                out.truncate(end)
        else:
            self.started = now()
            header = {"info": info, "started": self.started, "run_id": uuid.uuid4().hex}
            atomic_file(self.journal, lambda f: f.write((encode(header) + "\n").encode()))
        self.run_id = header["run_id"]
        self.log = self.journal.open("ab")

    def checkpoint(self):
        if self.cancelled and self.cancelled():
            raise Cancelled()

    def notify(self, phase):
        if self.report:
            self.report(dict(phase=phase, interval=getattr(self.client, "interval", 2), network_requests=self.client.calls, scan=self.scan,
                             namespace=self.ns, checked_pages=self.a.count("seen_pages"),
                             downloaded_pages=self.new_bodies, reused_pages=self.a.stats["reused_pages"]))

    def log_item(self, kind, key, name):
        self.log.write((encode({"type": kind, "key": key, "object": name}) + "\n").encode())
        self.log.flush()

    def query(self, params, *, inventory=True):
        self.checkpoint()
        self.phase = "siteinfo" if "meta" in params else "content" if "pageids" in params else "inventory"
        key = hashlib.sha256(encode([self.scan, params]).encode()).hexdigest()
        cached = self.a.db.execute("SELECT obj FROM answered WHERE k=?", (key,)).fetchone()
        self.replayed = cached is not None
        if cached:
            name = cached[0]
            data = checked(self.a.root, name).read_bytes()
            self.a.stats["resumed_queries"] += 1
        else:
            data = self.client.query(params)
            validate_response(json.loads(data))
            name = self.a.save_bytes(data)
            self.log_item("query", key, name)
        result = json.loads(data)
        validate_response(result)
        if inventory:
            self.seq += 1
            self.a.put("inventory", {"seq": self.seq, "scan": self.scan, "params": params, "object": name})
        return result, name

    def batches(self, params, field):
        continuation, tokens, merged = {}, set(), {}
        while True:
            result, _ = self.query({**params, **continuation})
            group = result.get("query", {}).get(field, [])
            require(isinstance(group, list), "unexpected API list format")
            if field == "pages":
                # A property continuation may repeat a page before the generator advances.
                for page in group:
                    key = page["pageid"]
                    old = merged.setdefault(key, page)
                    require(all(page[k] == old[k] for k in ("ns", "title")), "inconsistent continued page")
                    if "revisions" in page:
                        require("revisions" not in old or old["revisions"] == page["revisions"],
                                "conflicting continued revision")
                        old["revisions"] = page["revisions"]
                if result.get("batchcomplete"):
                    yield list(merged.values())
                    merged.clear()
            else:
                yield group
            if "continue" not in result:
                require(result.get("batchcomplete") and not merged, "unfinished inventory")
                break
            continuation = result["continue"]
            token = encode(continuation)
            require(continuation and token not in tokens and not set(continuation).intersection(params),
                    "invalid or repeated continuation")
            tokens.add(token)

    def fetch_pages(self, group):
        expected = {row["pageid"]: (row, sha) for row, sha in group}
        params = dict(pageids="|".join(map(str, expected)), prop="revisions", rvslots="*",
                      rvprop="ids|timestamp|flags|sha1|size|roles|slotsha1|slotsize|contentmodel|content")
        response, name = self.query(params, inventory=False)
        require("continue" not in response and "batchcomplete" in response, "truncated page batch")
        for page in response["query"]["pages"]:
            row, _ = api_page(page, name)
            target, sha = expected.pop(row["pageid"], (None, None))
            if not target or not all(row[k] == v for k, v in target.items()):
                raise StaleInventory(f"page changed during download: {row['title']}; start fresh")
            if digest(page["revisions"][0]["sha1"]) != sha:
                raise StaleInventory("inventory SHA-1 mismatch")
            row["revision_sha1"] = sha
            self.a.put("pages", row)
            self.a.stats["downloaded_pages"] += 1
        if expected:
            raise StaleInventory(f"missing page IDs {list(expected)[:10]}")

        if not self.replayed:
            self.new_bodies += len(group)
        self.notify("content")

    def namespace(self, ns):
        self.ns = ns
        params = dict(generator="allpages", gapnamespace=ns, gaplimit=500, prop="revisions",
                      rvprop="ids|timestamp|sha1|size", rvslots="*")
        queued = []
        for pages in self.batches(params, "pages"):
            for page in pages:
                head = api_identity(page)
                pid = head["pageid"]
                require(head["ns"] == ns, "unexpected namespace")
                self.a.db.execute("INSERT INTO seen_pages VALUES (?,?)", (pid, head["title"]))
                old = self.a.get("pages", pid)
                if old and self.articles:
                    if (stamp(head["timestamp"]), head["revid"]) < (stamp(old["timestamp"]), old["revid"]):
                        raise StaleInventory("older article revision from API")
                    if head["revid"] == old["revid"] and head["timestamp"] != old["timestamp"]:
                        raise StaleInventory("same revision with different timestamp")
                sha = digest(page["revisions"][0]["sha1"])
                old_sha = old and (old.get("revision_sha1") or
                                   (old["slots"]["main"]["sha1"] if len(old["slots"]) == 1 else None))
                if old_sha and head["revid"] == old["revid"] and head["timestamp"] == old["timestamp"]:
                    require(old_sha == sha, f"same revision, different SHA-1: {pid}")
                    self.validate_cached(old["object"])
                    if old["title"] != head["title"] or old["ns"] != ns:
                        old.setdefault("source_title", old["title"])
                        old.setdefault("source_ns", old["ns"])
                        self.a.put("pages", {**old, **head})
                        self.a.stats["renamed"] += 1
                    self.a.stats["reused_pages" if self.scan == 1 else "rechecked_pages"] += 1
                else:
                    queued.append((head, sha))
                    if len(queued) == 50:
                        self.fetch_pages(queued)
                        queued.clear()
            self.notify("inventory")
            self.progress()
        if queued:
            self.fetch_pages(queued)

    def progress(self):
        count = sum(self.a.stats[k] for k in ("downloaded_pages", "reused_pages", "rechecked_pages", "files"))
        if count - self.last_count >= 1000 and not self.report:
            import sys
            if sys.stderr is not None:
                print(f"{count} entries, {self.client.calls} API requests", file=sys.stderr, flush=True)
            self.last_count = count

    def validate_cached(self, obj, sha1=None, size=None):
        db = self.a.db
        found = db.execute("SELECT sha1, bytes FROM validated WHERE obj=?", (obj,)).fetchone()
        if not found:
            path = checked(self.a.root, obj)
            if sha1:
                require(path.stat().st_size == size and checksum(path, "sha1") == sha1,
                        "cached original file mismatch")
            db.execute("INSERT INTO validated VALUES (?,?,?)", (obj, sha1, size))
        else:
            require(found == (sha1, size), "inconsistent object metadata")

    def media(self):
        params = dict(list="allimages", ailimit=500,
                      aiprop="timestamp|url|size|sha1|mime|mediatype")
        for batch in self.batches(params, "allimages"):
            for item in batch:
                name, size = item["name"], int(item["size"])
                sha1 = digest(item["sha1"])
                stamp(item["timestamp"])
                require(name and size >= 0, "bad file metadata")
                db = self.a.db
                db.execute("INSERT INTO seen_files VALUES (?)", (name,))
                saved = db.execute("SELECT json_extract(data,'$.object') FROM media "
                                   "WHERE json_extract(data,'$.sha1')=? LIMIT 1", (sha1,)).fetchone()
                saved = saved or db.execute("SELECT obj FROM downloads WHERE k=?", (sha1,)).fetchone()
                if saved:
                    obj = saved[0]
                    self.validate_cached(obj, sha1, size)
                    self.a.stats["reused_files" if self.scan == 1 else "rechecked_files"] += 1
                else:
                    path = self.a.temp / "media.bin"
                    self.client.file(item["url"], path)
                    require(path.stat().st_size == size and checksum(path, "sha1") == sha1,
                            f"file integrity mismatch: {name}")
                    obj = self.a.save(path, "bin")
                    self.log_item("file", sha1, obj)
                    self.a.stats["downloaded_files"] += 1
                self.a.put("media", {**item, "object": obj, "sha1": sha1, "size": size})
                self.a.stats["files"] += 1
                self.progress()

    def scan_inventory(self):
        db = self.a.db
        self.scan += 1
        self.ns = None
        db.execute("DELETE FROM seen_pages")
        db.execute("DELETE FROM seen_files")
        site, _ = self.query(dict(meta="siteinfo", siprop="general|namespaces|statistics", curtimestamp=1))
        info = site["query"]
        require(urlsplit(info["general"]["base"]).hostname == HOST, "unexpected wiki site")
        spaces = info["namespaces"]
        namespaces = sorted(n["id"] for n in (spaces.values() if isinstance(spaces, dict) else spaces)
                            if n["id"] >= 0)
        require(0 in namespaces and len(set(namespaces)) == len(namespaces), "invalid namespace list")
        if self.articles:
            namespaces = [ns for ns in namespaces if ns in SPACES]
            if namespaces != list(SPACES):
                raise StaleInventory("incomplete article namespace list")
        for ns in namespaces:
            before = self.a.count("seen_pages") if self.articles else 0
            self.namespace(ns)
            if self.articles and self.a.count("seen_pages") <= before:
                raise StaleInventory("empty main namespace inventory" if ns == 0 else f"empty article namespace {ns}")
        if not self.pages_only:
            self.media()
        signature = hashlib.sha256(encode(namespaces).encode())
        for (row,) in db.execute("SELECT data FROM pages JOIN seen_pages USING(k) ORDER BY k"):
            signature.update(row.encode())
        for row in db.execute("""SELECT k, json_extract(data,'$.timestamp'), json_extract(data,'$.sha1'),
                                 json_extract(data,'$.size') FROM media JOIN seen_files USING(k) ORDER BY k"""):
            signature.update(encode(row).encode())
        return signature.digest(), site, namespaces

    def run(self):
        if self.committed:
            # The previous process switched current.json but exited before removing the journal.
            self.journal.unlink(missing_ok=True)
            return self.a.summary
        try:
            previous = None
            for _ in range(3):
                current, site, namespaces = self.scan_inventory()
                info = site["query"]
                stats = info["statistics"]
                pages, files = self.a.count("seen_pages"), self.a.count("seen_files")
                # The site-wide page and article counters do not count these three namespaces.
                if (previous == current and (self.articles or pages == stats["pages"])
                        and (self.pages_only or files == stats["images"])):
                    break
                previous = current
            else:
                raise StaleInventory(f"no stable inventory: {pages}/{stats['pages']} pages, "
                                     f"{files}/{stats['images']} files; start a fresh scan")
            db = self.a.db
            if self.articles:
                # Partial coverage cannot establish a deletion or a move out of scope.
                self.a.stats["unrefreshed_pages_retained"] = self.a.count("pages") - pages
            else:
                self.a.stats["not_listed_pages"] = db.execute(
                    "DELETE FROM pages WHERE k NOT IN (SELECT k FROM seen_pages)").rowcount
            if not self.pages_only:
                self.a.stats["not_listed_files"] = db.execute(
                    "DELETE FROM media WHERE k NOT IN (SELECT k FROM seen_files)").rowcount
            self.checkpoint()
            self.ns = None
            self.notify("verify")
            self.a.stats["api_requests_this_run"] = self.client.calls
            scope = dict(kind="api", namespaces=namespaces, started=self.started, scans=self.scan, run_id=self.run_id,
                         server_time=site.get("curtimestamp"), generator=info["general"]["generator"],
                         coverage="visible-current-pages" if self.pages_only else "visible-current-pages-and-files",
                         media="not-refreshed" if self.pages_only else "originals",
                         site_pages=stats["pages"], site_images=stats["images"])
            if self.articles:
                unlisted = [pid for pid, ns in db.execute(
                    "SELECT k, json_extract(data,'$.ns') FROM pages "
                    "WHERE k NOT IN (SELECT k FROM seen_pages) ORDER BY k") if ns in SPACES]
                scope.update(coverage="visible-article-namespaces-only", refreshed_pages=pages,
                             unlisted_article_ids=unlisted, absence="not-a-deletion")
                self.a.verify_objects()
            self.checkpoint()
            summary = self.a.publish(scope)
        finally:
            self.log.close()
        self.journal.unlink(missing_ok=True)
        return summary
