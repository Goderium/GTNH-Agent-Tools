"""Read-only acquisition of raw GTNH Chinese Wiki exports, page sources and original files."""
import wiki_privacy
import csv
import json
import re
from pathlib import Path
import sqlite3
import sys
from xml.etree.ElementTree import ParseError

from archive_store import DEFAULT, catalog, checked, exclusive, load_snapshot, rows
from article_text import export_articles
from download import Client, Sync, fetch_export
from latest_view import refresh_current
from raw_pages import SPACES, XML_TYPES, read_pages, require, title_key



def inputs(paths):
    seen = set()
    for path in paths:
        for item in sorted(path.iterdir()) if path.is_dir() else [path]:
            if item.is_dir():
                continue
            kind = next((k for k in XML_TYPES if item.name.lower().endswith("." + k)), None)
            if kind is None and path.is_dir():
                continue
            require(kind, f"unsupported export file: {item}")
            if item.resolve() not in seen:
                seen.add(item.resolve())
                yield item, kind
    require(seen, "no XML files selected")


def expected_titles(path):
    if not path:
        return None
    batches = sorted(path.glob("batch-*.txt")) if path.is_dir() else [path]
    titles = {}
    for batch in batches:
        with batch.open(encoding="utf-8-sig") as source:
            for line in source:
                if line.strip():
                    title = line.strip(" \t\r\n").replace("\t", " ")
                    require(title_key(title) and not re.search(r"[\x00-\x1f\x7f\x85\u2028\u2029#<>\[\]{}|]", title),
                            "invalid page title")
                    titles[title_key(title)] = title
    require(titles, "empty expected title list")
    return titles


def write(args):
    client = Client(args.max_requests, args.interval, args.media_host) if args.command == "sync" else None
    expected = None
    if args.command == "ingest":
        expected = expected_titles(args.expect)
        if args.downloads:
            require(not args.files, "use --downloads or explicit paths, not both")
            args.files = sorted(p for p in (Path.home() / "Downloads").glob("GTNH中文维基-*.xml")
                                if p.is_file() and re.fullmatch(r"GTNH中文维基-\d{14}(?: \(\d+\))?\.xml", p.name))
        require(args.files, "no matching GTNH XML exports")
    with exclusive(args.store), catalog(args.store) as archive:
        if client:
            articles = not (args.pages_only or args.with_media)
            return Sync(archive, client, args.pages_only, args.resume, articles=articles).run()
        if args.command == "fetch":
            fetch_export(archive, args.url, args.kind)
        else:
            for path, kind in inputs(args.files):
                archive.ingest(path, kind, {"filename": path.name})
        if archive.stats["exports"] or archive.stats["validators_updated"]:
            return archive.publish({"kind": "xml", "coverage": "supplied-exports-only",
                                    "media": "not-refreshed", "absence": "not-a-deletion"}, expected)
        return {"snapshot": archive.summary["snapshot"], "published": False, "changes": dict(archive.stats),
                "new_exports_check": "no new exports" if expected else None}


def extract(args, summary):
    match = None
    for row in rows(args.store, summary, "pages"):
        if row["pageid"] == args.pageid or row["title"] == args.title:
            require(match is None, "ambiguous title; use --pageid")
            match = row
    require(match, "page not in this snapshot")
    path = checked(args.store, match["object"])
    for row, texts in read_pages(path):
        if (row["pageid"], row["revid"]) == (match["pageid"], match["revid"]):
            require(row["slots"] == match["slots"] and args.slot in texts, "slot mismatch or missing slot")
            with args.output.open("xb") as f:
                f.write(texts[args.slot].encode("utf-8"))
            return match
    raise ValueError("source revision missing")


def run(argv=None):
    parser = wiki_privacy.Parser(description=__doc__)
    parser.add_argument("--store", type=Path, default=DEFAULT, help="archive directory (default: workspace cache)")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("latest", help="maintain articles/latest.jsonl across future imports and updates")
    ingest = sub.add_parser("ingest", help="accept local MediaWiki XML exports without network access")
    ingest.add_argument("files", nargs="*", type=Path, help="XML files or directories (nonrecursive)")
    ingest.add_argument("--downloads", action="store_true", help="GTNH Chinese Wiki timestamped XML in ~/Downloads")
    ingest.add_argument("--expect", type=Path, help="check only newly received exports against a title list or batch directory")
    fetch = sub.add_parser("fetch", help="conditional download of a provided HTTPS XML dump")
    fetch.add_argument("url", help="direct dump URL; no webpage scraping or authentication")
    fetch.add_argument("--kind", choices=XML_TYPES, help="override URL extension")
    sync = sub.add_parser("sync", help="approved Huiji API only; may incur charges")
    sync.add_argument("--max-requests", type=int, required=True, help="API request cap including retries")
    sync.add_argument("--interval", type=float, default=2, help="minimum seconds between requests (>=1)")
    scope = sync.add_mutually_exclusive_group()
    scope.add_argument("--pages-only", action="store_true", help="all page namespaces without media binaries")
    scope.add_argument("--articles", action="store_true", help="only main, guide and Mod namespaces, no media")
    scope.add_argument("--with-media", action="store_true", help="all page namespaces and media files")
    sync.add_argument("--media-host", action="append", default=[], help="allow this exact CDN hostname, repeatable")
    sync.add_argument("--resume", action="store_true", help="continue the interrupted inventory, not a new scan")
    commands = {key: sub.add_parser(key, help=desc) for key, desc in (
        ("articles", "write the current articles as original Wikitext in UTF-8 JSONL"),
        ("status", "show archive coverage and manifest paths"),
        ("verify", "validate manifests, raw objects, content and file hashes"),
        ("list", "write a CSV inventory or a title list"),
        ("extract", "write the original UTF-8 bytes of a revision slot"))}
    for cmd in commands.values():
        cmd.add_argument("--snapshot", help="select an earlier snapshot ID")
    commands["articles"].add_argument("--output", required=True, type=Path)
    listing = commands["list"]
    listing.add_argument("--articles", action="store_true", help="only main, guide and Mod pages")
    listing.add_argument("--titles", action="store_true", help="one title per line instead of CSV")
    listing.add_argument("--output", required=True, type=Path)
    extraction = commands["extract"]
    group = extraction.add_mutually_exclusive_group(required=True)
    group.add_argument("--pageid", type=int)
    group.add_argument("--title")
    extraction.add_argument("--slot", default="main")
    extraction.add_argument("--output", required=True, type=Path)
    args = parser.parse_args(argv)
    if args.command == "latest":
        with exclusive(args.store):
            summary = load_snapshot(args.store)
            require(summary, "no published snapshot")
            return refresh_current(args.store, summary)
    if args.command in ("sync", "fetch", "ingest"):
        result = write(args)
        if args.command == "sync" or (args.store / "articles" / "latest.state.json").is_file():
            # Re-read current.json while holding the writer lock in case another import intervened.
            with exclusive(args.store):
                result["latest"] = refresh_current(args.store, load_snapshot(args.store))
                if args.command == "sync":
                    from wiki_index import build
                    result["indexed_pages"] = build(args.store)["counts"]["pages"]
        return result
    summary = load_snapshot(args.store, args.snapshot)
    require(summary, "no published snapshot")
    if args.command == "articles":
        return export_articles(args.store, summary, args.output, namespaces=SPACES)
    if args.command == "status":
        return {**summary, "directory": str(args.store / "snapshots" / summary["snapshot"]),
                "pending_api_scan": (args.store / "pending.jsonl").is_file()}
    if args.command == "verify":
        with catalog(args.store, summary["snapshot"]) as archive:
            return archive.verify()
    if args.command == "extract":
        return extract(args, summary)
    with args.output.open("x", encoding="utf-8", newline="") as output:
        writer = csv.DictWriter(output, fieldnames=["title", "pageid", "revid", "timestamp", "ns"],
                                extrasaction="ignore", lineterminator="\n")
        if not args.titles:
            writer.writeheader()
        count = 0
        for row in rows(args.store, summary, "pages"):
            if args.articles and row["ns"] not in SPACES:
                continue
            count += 1
            if args.titles:
                output.write(row["title"] + "\n")
            else:
                writer.writerow(row)
    return {"pages": count, "output": str(args.output)}


if __name__ == "__main__":
    try:
        print(json.dumps(wiki_privacy.summary(run()), ensure_ascii=False, indent=2))
    except (ValueError, TypeError, KeyError, RuntimeError, OSError, EOFError, sqlite3.Error, ParseError) as err:
        print(f"wiki-archive: {wiki_privacy.diagnostic(err)}", file=sys.stderr)
        sys.exit(1)
