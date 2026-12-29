"""Validate MediaWiki exports and Action API responses without modifying page source."""
import bz2
import gzip
import hashlib
import json
import lzma
import re
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET

SPACES = {0: "词条", 16: "指南", 1000: "Mod"}
HOST = "gtnh.huijiwiki.com"
SITE = "https://" + HOST
XML_TYPES = {"xml": open, "xml.gz": gzip.open, "xml.bz2": bz2.open, "xml.xz": lzma.open}


def title_key(title):
    # Do not fold case or translate namespace prefixes without site settings.
    return re.sub(r"[ _]+", " ", title).strip(" ")


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def stamp(value):
    require(isinstance(value, str) and value.endswith("Z"), f"expected UTC timestamp, got {value!r}")
    return datetime.fromisoformat(value).astimezone(timezone.utc)


def digest(value):
    """Normalize XML base36 and API hex to the same digest."""
    if re.fullmatch("[0-9a-fA-F]{40}", value):
        return value.lower()
    require(re.fullmatch("[0-9a-z]{1,31}", value), "invalid SHA-1")
    result = f"{int(value, 36):040x}"
    require(len(result) == 40, "SHA-1 out of range")
    return result


def slot(content, model, content_format, size=None, sha1=None):
    require(isinstance(content, str), "missing or hidden slot content")
    data = content.encode("utf-8")
    if size is not None:
        require(len(data) == int(size), "slot byte count mismatch")
    if sha1:
        require(hashlib.sha1(data).hexdigest() == digest(sha1), "slot SHA-1 mismatch")
    return {"model": model, "format": content_format, "bytes": len(data),
            "sha1": digest(sha1) if sha1 else None, "sha256": hashlib.sha256(data).hexdigest()}


def identity(pid, ns, title, rev, timestamp):
    require(int(pid) > 0 and int(ns) >= 0 and int(rev) > 0 and title, "bad page identity")
    stamp(timestamp)
    return dict(pageid=int(pid), ns=int(ns), title=title, revid=int(rev), timestamp=timestamp)


def xml_revision(page, rev, name):
    get = lambda field: rev.findtext("{*}" + field)
    row = identity(page.findtext("{*}id"), page.findtext("{*}ns"), page.findtext("{*}title"),
                   get("id"), get("timestamp"))
    parts = []
    if rev.find("{*}text") is not None:
        parts.append(("main", rev))
    # Export 0.11 stores main directly, other slots as <content><role>…</role>…</content>.
    for item in rev.findall("{*}content") + rev.findall("{*}slots/{*}slot"):
        parts.append((item.get("role") or item.findtext("{*}role"), item))
    slots, texts = {}, {}
    for role, part in parts:
        text = part.find("{*}text")
        require(role and role not in slots and text is not None and "deleted" not in text.attrib
                and not len(text), f"unavailable or duplicate slot on {row['title']}")
        if (text.get("id") or text.get("location")) and text.text is None:
            require(text.get("bytes") == "0", f"external text stub on {row['title']}")
        sha1 = text.get("sha1") or (get("sha1") if len(parts) == 1 else None)
        texts[role] = text.text or ""
        slots[role] = slot(texts[role], part.findtext("{*}model"), part.findtext("{*}format"),
                           text.get("bytes"), sha1)
        if len(parts) == 1 and get("sha1"):
            require(slots[role]["sha1"] == digest(get("sha1")), "revision and slot SHA-1 differ")
    require("main" in slots, f"missing main slot on {row['title']}")
    return {**row, "object": name, "slots": slots}, texts


def xml_pages(path, name):
    kind = name.split(".", 1)[1]
    with XML_TYPES[kind](path, "rb") as stream:
        parser = ET.iterparse(stream, events=("start", "end"))
        _, root = next(parser)
        require(re.fullmatch(r"\{https?://www.mediawiki.org/xml/export-\d+\.\d+/\}mediawiki", root.tag),
                "not a MediaWiki XML export")
        site = False
        count = 0
        for event, node in parser:
            if event != "end":
                continue
            tag = node.tag.split("}")[-1]
            if tag == "siteinfo":
                base = urlsplit(node.findtext("{*}base") or "")
                require(not site and base.hostname == HOST, "wrong or duplicate export site")
                site = True
            elif tag == "page":
                require(site, "missing export siteinfo")
                revisions = node.findall("{*}revision")
                require(revisions, f"no revisions for {node.findtext('{*}title')}")
                for revision in revisions:
                    yield xml_revision(node, revision, name)
                    count += 1
                root.remove(node)
                node.clear()
            elif tag == "error":
                raise ValueError("error in XML export")
        require(site and count, "empty export")


def api_identity(page):
    revisions = page.get("revisions") or []
    require(len(revisions) == 1, f"expected one visible revision for {page.get('title')}")
    rev = revisions[0]
    require(not any(k in rev for k in ("texthidden", "sha1hidden", "suppressed")),
            f"revision unavailable for {page.get('title')}")
    return identity(page["pageid"], page["ns"], page["title"], rev["revid"], rev["timestamp"])


def api_page(page, name):
    row = api_identity(page)
    rev = page["revisions"][0]
    slots, texts = {}, {}
    for role, part in rev["slots"].items():
        require("content" in part and "texthidden" not in part, "unavailable API slot")
        texts[role] = part["content"]
        single = len(rev["slots"]) == 1
        slots[role] = slot(part["content"], part.get("contentmodel"), part.get("contentformat"),
                           part.get("size", rev.get("size") if single else None),
                           part.get("sha1") or (rev.get("sha1") if single else None))
    require("main" in slots and all(s["sha1"] for s in slots.values()), "missing API main slot or SHA-1")
    if len(slots) == 1 and rev.get("sha1"):
        require(slots["main"]["sha1"] == digest(rev["sha1"]), "API revision and slot SHA-1 differ")
    require(not rev.get("roles") or set(rev["roles"]) == set(slots), "omitted API slots")
    return {**row, "object": name, "slots": slots}, texts


def read_pages(path):
    name = Path(path).name
    if name.endswith(".json"):
        response = json.loads(Path(path).read_bytes())
        for page in response["query"]["pages"]:
            yield api_page(page, name)
    else:
        yield from xml_pages(path, name)
