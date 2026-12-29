"""One noninteractive article refresh. Credentials and signed URLs stay out of argv and reports."""
import wiki_privacy
import json
import os
from pathlib import Path
import sys
import uuid
from urllib.error import HTTPError, URLError
from urllib.parse import unquote

from archive_store import atomic_file, catalog, checked, encode, exclusive, now, same_content
from download import Cancelled, Client, StaleInventory, Sync, fetch_export, https
from latest_view import refresh_current
from wiki import DEFAULT, inputs
from raw_pages import HOST, SPACES, XML_TYPES, read_pages, require, title_key


class Stop(Exception):
    """Only constant, local messages may enter the shared receipt."""
    def __init__(self, code, message):
        self.code, self.message = code, message
        super().__init__(code)


def configured():
    url = os.environ.get("GTNH_WIKI_DUMP_URL", "").strip()
    file = os.environ.get("GTNH_WIKI_DUMP_FILE", "").strip()
    selected = os.environ.get("GTNH_WIKI_SOURCE", "").strip().lower()
    if not selected and not (url or file):
        raise Stop("needs_source", "请使用 API 面板，或显式配置后台来源和预算。未发起网络请求。")
    if url and file or selected not in ("", "dump", "file", "api"):
        raise Stop("invalid_source", "请选择一个数据源。")
    selected = selected or ("dump" if url else "file")
    if selected == "api":
        if url or file:
            raise Stop("invalid_source", "同时配置了 XML 与 API，请只选择一种来源。")
        cap = os.environ.get("HUIJI_MAX_REQUESTS", "")
        if not cap.isascii() or not cap.isdigit() or not 0 < len(cap) <= 9 or int(cap) < 1:
            raise Stop("needs_budget", "授权 API 需要明确本轮请求上限 HUIJI_MAX_REQUESTS。")
        try:
            return selected, Client(int(cap), 2.0, []), None
        except ValueError:
            raise Stop("needs_key", "未配置可用的站点授权。") from None
    if selected == "file":
        if not file or not Path(file).is_absolute() or url:
            raise Stop("invalid_source", "请指定 XML 文件或专用目录的绝对路径。")
        return selected, Path(file), None
    try:
        target = https(url)
        kind = os.environ.get("GTNH_WIKI_DUMP_KIND") or next(
            (k for k in XML_TYPES if target.path.lower().endswith("." + k)), None)
        path = unquote(target.path).lower()
        if target.hostname == HOST or target.hostname.endswith(".huijiwiki.com"):
            require(not path.startswith("/wiki/") and not path.endswith(("/api.php", "/index.php")),
                    "not a dump link")
        require(kind in XML_TYPES and not file, "expected an XML dump")
    except ValueError:
        raise Stop("invalid_source", "需要获准的 HTTPS XML 直链，不能填网页、API 或导出表单。") from None
    return selected, url, kind


def check_export(archive, name, *, fresh, claims):
    """Keep each raw XML intact. Only accept one current revision per article."""
    ids, titles = set(), set()
    for row, _ in read_pages(checked(archive.root, name)):
        pid, title = row["pageid"], title_key(row["title"])
        if row["ns"] not in SPACES or pid in ids or title in titles:
            raise Stop("unexpected_export", "需要仅含词条、指南和 Mod 的当前版 XML，每页限一条修订。")
        ids.add(pid)
        titles.add(title)
        identity = row["ns"], row["title"]
        if claims.setdefault((pid, row["revid"]), identity) != identity:
            raise Stop("conflicting_titles", "同一页面和修订出现不同标题，无法判定移动顺序。请使用同一轮原件。")
        old = archive.get("pages", pid)
        if fresh and old and same_content(old, row) and (old["title"], old["ns"]) != (row["title"], row["ns"]):
            # The new export is itself the source of a move with no text change.
            archive.put("pages", row)
            archive.stats["renamed"] += 1
    return len(ids)


def import_dumps(archive, source, value, kind, status):
    claims = {}
    if source == "dump":
        status["network_requests"] = 1
        name = fetch_export(archive, value, kind)
        status["input_pages"] = check_export(archive, name, fresh=bool(archive.stats["exports"]), claims=claims)
    else:
        status["input_pages"] = 0
        if not value.exists():
            raise Stop("source_missing", "共享源尚不可用，已保留原有快照。")
        for path, file_kind in inputs([value]):
            before = archive.stats["exports"]
            name = archive.ingest(path, file_kind, {"source": "shared-xml"})
            status["input_pages"] += check_export(archive, name, fresh=archive.stats["exports"] > before,
                                                  claims=claims)
    status["phase"] = "verify"
    if archive.stats["exports"] or archive.stats["validators_updated"]:
        archive.verify_objects()
        return archive.publish(dict(kind="xml", coverage="supplied-exports-only",
                                    media="not-refreshed", absence="not-a-deletion"))
    return archive.summary


def sync_api(archive, client, status, progress=None, cancelled=None):
    pending = archive.root / "pending.jsonl"
    resume = pending.exists()
    if resume:
        with pending.open("rb") as stream:
            header = json.loads(stream.readline())
        info = header.get("info", {})
        if info.get("article_namespaces") != list(SPACES) or info.get("host") != HOST:
            raise Stop("different_scan", "有其他范围的 API 任务未完成，已保留原断点。")
    status["resumed"] = resume
    status["max_requests"] = client.left
    try:
        return Sync(archive, client, pages_only=True, resume=resume, articles=True,
                    progress=progress, cancelled=cancelled).run()
    except Cancelled:
        raise Stop("cancelled", "已停止，已保存的响应可在下次同步时续用。") from None
    except StaleInventory:
        # Replaying the same inconsistent responses can never produce a stable scan.
        # Preserve the evidence and wait for a separate, explicitly budgeted launch.
        target = archive.root / "background" / ("stale-" + uuid.uuid4().hex + ".jsonl")
        pending.rename(target)
        status["saved_scan"] = target.name
        raise Stop("stale_scan", "目录缺失或修订不一致，旧断点已单独保存。下次启动重新核对目录。") from None
    except ValueError as exc:
        if str(exc).startswith("API budget reached"):
            raise Stop("budget_reached", "本轮请求额度用尽，已保存断点。") from None
        if str(exc).startswith("different base snapshot"):
            raise Stop("different_scan", "断点基于其他快照，未覆盖原进度。") from None
        if str(exc).startswith("API error:"):
            raise Stop("api_error", "灰机 API 返回错误，请检查 Key 审批、有效期、燃料及限速。") from None
        if str(exc).startswith("site verification"):
            raise Stop("verification", "站点要求验证，已停止。请检查授权及站点可用性。") from None
        raise
    finally:
        status["network_requests"] = client.calls
        status["estimated_fuel"] = client.calls / 1000


def run(root, *, check=False, api_key=None, max_requests=None, interval=2.0, progress=None,
        cancelled=None, interval_getter=None):
    path = root / "background" / "status.json"
    status = dict(started=now(), phase="configure", state="running", network_requests=0,
                  source=None, check_only=check, published=False)

    def save():
        data = (encode(status) + "\n").encode("utf-8")
        atomic_file(path, lambda out: out.write(data))

    # A second launch must not overwrite the progress of the active writer.
    with exclusive(root):
        try:
            if api_key is None and max_requests is None:
                source, value, kind = configured()
            else:
                # A panel launch never falls back to a dump URL or a different key.
                if type(max_requests) is not int or not 1 <= max_requests <= 999999999:
                    raise Stop("needs_budget", "请设置正整数请求上限。")
                if not isinstance(interval, (int, float)) or not 2 <= interval <= 86400:
                    raise Stop("invalid_interval", "请设置 2 到 86400 秒之间的请求间隔。")
                try:
                    value = Client(max_requests, interval, [], key=api_key or "", cancelled=cancelled)
                except ValueError:
                    raise Stop("needs_key", "请配置已获批的 GTNH API Key。") from None
                value.interval_getter = interval_getter
                source, kind = "api", None
            status["source"] = source
            if check:
                status.update(state="configured", message="配置已通过本地检查，未连接来源或检验访问权限。")
            else:
                status["phase"] = "open"
                with catalog(root) as archive:
                    previous = archive.summary
                    status["phase"] = "acquire"
                    save()
                    if source == "api":
                        status.update(interval=interval, coverage="visible-article-namespaces-only")

                        def report(event):
                            status.update(event)
                            status["estimated_fuel"] = event["network_requests"] / 1000
                            if progress:
                                progress(dict(status))

                        summary = sync_api(archive, value, status, report, cancelled)
                    else:
                        summary = import_dumps(archive, source, value, kind, status)
                    status.update(phase="latest", snapshot=summary["snapshot"], published=summary != previous,
                                  changes=dict(archive.stats), full_inventory=source == "api")
                    save()
                    if progress:
                        progress(dict(status))
                    latest = refresh_current(root, summary)
                    status.update(state="ok", phase="done", pages=latest["pages"], latest_changed=latest["changed"],
                                  latest_sha256=latest["sha256"], message="已核验并更新本地最新版。" if latest["changed"]
                                  else "已核验，本地最新版未变。")
                    if source == "api":
                        status.update(phase="index", state="running", message="正在更新离线查询索引。")
                        save()
                        if progress:
                            progress(dict(status))
                        try:
                            from wiki_index import build
                            record = build(root)
                        except Exception as error:
                            status["error_type"] = type(error).__name__
                            raise Stop("index_failed", "原文已更新，索引未完成。可离线运行 wiki_index.py 修复。") from None
                        status.update(state="ok", phase="done", indexed_pages=record["counts"]["pages"],
                                      message="已核验最新版并更新离线查询索引。")
        except Stop as error:
            status.update(state=error.code, message=error.message)
        except HTTPError as error:
            error.close()
            reason = {401: "请检查 Key 是否有效。", 403: "请检查站点审批和 Key 权限。",
                      429: "触发限速，请稍后增大请求间隔再试。"}.get(error.code, "来源拒绝请求或响应异常，已停止。")
            status.update(state="http_error", http_status=error.code, message=f"HTTP {error.code}，{reason}")
        except (URLError, TimeoutError, ConnectionError):
            status.update(state="connection_error", message="连接未完成，请检查来源可用性。")
        except Exception as error:
            # Exceptions from web clients can contain a signed URL or secret. Never echo them.
            if status["phase"] == "latest":
                message = "本地最新版写入失败，请检查文件归属或占用，重试 latest 可修复。"
            elif status["phase"] in ("acquire", "verify", "inventory", "siteinfo", "content", "retry"):
                message = "获取或原件校验失败，请检查授权、文件格式和完整性。"
            else:
                message = "本地归档检查失败，请使用 verify 核对。"
            status.update(state="failed", error_type=type(error).__name__, message=message)
        status["finished"] = now()
        save()
    return status


def main(argv=None):
    parser = wiki_privacy.Parser(description=__doc__)
    parser.add_argument("--store", type=Path, default=DEFAULT)
    parser.add_argument("--check", action="store_true", help="check configuration only, with no source requests")
    parser.add_argument("--use-panel", action="store_true",
                        help="explicitly use this Windows user's API key and request limits from the panel")
    args = parser.parse_args(argv)
    try:
        options = {}
        if args.use_panel:
            from api_panel import load_options
            from api_settings import load_key
            options = dict(api_key=load_key(), **load_options())
        result = run(args.store, check=args.check, **options)
    except Exception as error:
        result = dict(state="unavailable", error_type=type(error).__name__, message="无法读取本机配置或写入归档，请检查设置、占用与权限。")
    if sys.stdout is not None:
        print(encode(result))
    return 0 if result["state"] in ("ok", "configured") else 2


if __name__ == "__main__":
    raise SystemExit(main())
