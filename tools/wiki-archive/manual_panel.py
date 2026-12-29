"""Local UI for a user-driven GTNH directory and XML export session.

The caller supplies validated directory data and a local refresh callback.
No automation of remote browser requests or credential handling.
"""
from __future__ import annotations
from html import escape
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import re
import secrets
import threading
import time
from urllib.parse import quote
import webbrowser
import wiki_privacy

HERE = Path(__file__).resolve().parent
DIRECTORY = re.compile(r"GTNH-AllPages-(?:0|16|1000)-\d{13}(?: \(\d+\))?\.html?", re.I)
XML = re.compile(r"GTNH中文维基-\d{14}(?: \(\d+\))?\.xml", re.I)


def incoming(inbox, roots):
    """Only named downloads at the top level. No browser asset subfolders."""
    for root in dict.fromkeys([inbox, *roots]):
        if not root.is_dir():
            continue
        for path in root.iterdir():
            if not (DIRECTORY.fullmatch(path.name) or XML.fullmatch(path.name)
                    or (root == inbox and path.suffix.lower() in {".htm", ".html"})):
                continue
            try:
                if path.is_file() and not path.is_symlink():
                    st = path.stat()
                    yield path, st.st_size, st.st_mtime_ns
            except FileNotFoundError:
                continue


def view(report, plan, receipt, inbox):
    counts = {item['batch']: item for item in receipt['batches'] if item['received']}
    warnings = [wiki_privacy.diagnostic(v) for v in report['errors']]
    for s in report['spaces']:
        if s['backlinks']:
            warnings.append(s['label']+'有分页变化，请复核相邻目录。')
    if report['review']:
        warnings.append('重定向标记需要复核　'+'、'.join(report['review'][:8]))
    if report['retry']:
        warnings.append('已提交但缺少原文，已列出补交批次。')
    for issue in receipt.get('rejected', []):
        warnings.append(wiki_privacy.diagnostic('未接收 '+issue['file']+'　'+issue['reason']))
    forms = []
    pending = set(report['retry'])
    for g in plan['batches']:
        if g['batch'] not in counts:
            forms.append(g)
        elif pending:
            titles = [t for t in g['titles'] if t in pending]
            if titles:
                forms.append(dict(batch=g['batch'], label='只补未返回的目录标题', titles=titles))
    # Serve only presentation fields. Raw collection records can contain private file paths.
    def select(row, keys):
        return {key: row[key] for key in keys if key in row}

    safe_report = select(report, ('local', 'seen', 'missing'))
    fields = ('label', 'matched', 'seen', 'pages', 'missing', 'waiting', 'url', 'cursor', 'complete')
    safe_report['spaces'] = [select(s, fields) for s in report['spaces']]
    return dict(report=safe_report, forms=[select(g, ('batch', 'label', 'titles')) for g in forms],
                done=[select(g, ('batch', 'received', 'expected')) for g in counts.values()],
                path=Path(inbox).name, warnings=warnings)


def render(data):
    script = (HERE/'save-directory.js').read_text(encoding='utf-8')
    code = 'javascript:' + quote(' '.join(line.strip() for line in script.splitlines()), safe="()!,-_.~")
    value = json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c')
    return ((HERE/'manual_panel.html').read_text(encoding='utf-8')
            .replace('@@BOOKMARK@@', escape(code, quote=True)).replace('@@INITIAL@@', value))


class Monitor:
    """Wait for stable file sizes. Failed runs never advance the input checkpoint."""

    def __init__(self, scan, refresh, data):
        self.scan, self.refresh = scan, refresh
        self.result = dict(status='正在检查下载目录', error='', data=data)
        self.candidate = self.accepted = None
        self.retry_at = 0

    def step(self):
        try:
            listing = frozenset(self.scan())
            if listing != self.candidate:
                self.candidate = listing
                self.retry_at = 0
                self.result = dict(self.result, status='等待文件写完')
                return
            if listing == self.accepted:
                if self.result['status'] != '正在接收下载':
                    self.result = dict(self.result, status='正在接收下载', error='')
                return
            if time.monotonic() < self.retry_at:
                return
            self.result = dict(self.result, status='正在核对目录和原件')
            changed = listing - (self.accepted or set())
            data = self.refresh(any(XML.fullmatch(p.name) for p, _, _ in changed))
            self.result = dict(status='正在接收下载', error='', data=data)
            self.accepted = listing
        except Exception as exc:
            self.result = dict(self.result, status='核对未完成', error=wiki_privacy.diagnostic(exc)[:450]+'，稍后自动重试。')
            self.retry_at = time.monotonic() + 30


def serve(monitor, launch=webbrowser.open, idle=1800):
    """Loopback only. No file serving or arbitrary command endpoints."""
    token = '/' + secrets.token_urlsafe(24) + '/'
    stop = threading.Event()
    last = time.monotonic()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, body, mime):
            raw = body.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', mime+'; charset=utf-8')
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Referrer-Policy', 'no-referrer')
            self.send_header('X-Frame-Options', 'DENY')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            nonlocal last
            if self.headers.get('Host') != host or self.path not in (token, token+'status'):
                return self.send_error(404)
            last = time.monotonic()
            if self.path == token:
                self.reply(render(monitor.result['data']), 'text/html')
            else:
                self.reply(json.dumps(monitor.result, ensure_ascii=False), 'application/json')

        def do_POST(self):
            if (self.headers.get('Host') != host or self.path != token+'stop'
                    or self.headers.get('Origin') != 'http://'+host or self.headers.get('X-Panel') != 'stop'):
                return self.send_error(403)
            stop.set()
            self.reply('OK', 'text/plain')

    class Server(HTTPServer):
        def get_request(self):
            conn, addr = super().get_request()
            conn.settimeout(3)
            return conn, addr

    def watch():
        while not stop.is_set():
            monitor.step()
            stop.wait(1.8)

    with Server(('127.0.0.1', 0), Handler) as http:
        host = '127.0.0.1:'+str(http.server_port)
        http.timeout = 1
        worker = threading.Thread(target=watch)
        worker.start()
        try:
            if not launch('http://'+host+token):
                raise RuntimeError('无法打开默认浏览器')
            while not stop.is_set() and time.monotonic()-last < idle:
                http.handle_request()
        finally:
            stop.set()
            worker.join()
