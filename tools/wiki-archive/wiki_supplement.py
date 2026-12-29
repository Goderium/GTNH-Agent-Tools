"""Offline, revision-bound evidence for redirects. Never store a saved browser session."""
from collections import Counter
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit
import zlib

from archive_store import atomic_file, encode, exclusive, load_snapshot, rows
from article_text import iter_articles
from raw_pages import HOST, require, title_key


def _hash(data):
    return hashlib.sha256(data).hexdigest()


def _config(head, key):
    values = re.findall(r'"'+key+r'"\s*:\s*("(?:[^"\\]|\\.)*"|\d+)', head)
    require(len(set(values)) == 1, f'页面身份缺失或冲突 {key}')
    return json.loads(values[0])


def _space(value):
    return ' '.join(value.replace('\u2060', '').replace('\u200b', '').split()).strip(' /')


# Parse only visible table cells from the article container. No browser UI, HTML,
# credentials, resource URLs, JavaScript, CSS, tooltips or arbitrary attributes.
class RenderedRows(HTMLParser):
    VOID = set('area base br col embed hr img input link meta param source track wbr'.split())
    EXCLUDE = set('script style noscript template iframe object svg textarea button select form'.split())

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.canonical = set()
        self.stack = []
        self.body = self.article = self.hidden = 0
        self.roots = self.closed = 0
        self.tables = []
        self.result = {}
        self.ids = Counter()

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        classes = (a.get('class') or '').split()
        if tag == 'link' and 'canonical' in (a.get('rel') or '').split() and a.get('href'):
            self.canonical.add(a['href'])
        if tag in self.VOID:
            if tag in ('br', 'hr') and not self.hidden:
                self.handle_data(' / ')
            return
        self.stack.append(tag)
        depth = len(self.stack)
        if tag == 'div' and a.get('id') == 'mw-content-text' and not self.body:
            self.body = depth
        if self.body and tag == 'div' and 'mw-parser-output' in classes and not self.article:
            self.article = depth
            self.roots += 1
        if not self.article or self.hidden:
            return
        if (tag in self.EXCLUDE or 'hidden' in a or a.get('aria-hidden') == 'true'
                or any(token in classes for token in ('mw-editsection', 'noprint', 'nei-data'))
                or re.search(r'(?:^|;)\s*display\s*:\s*none\b', a.get('style') or '', re.I)):
            self.hidden = depth
            return
        if tag == 'table':
            self.tables.append(dict(headers=[], current=None, number=0))
        elif self.tables:
            table = self.tables[-1]
            if tag == 'tr':
                table['number'] += 1
                table['current'] = dict(key=title_key(a.get('id') or ''), cells=[], header=True, cell=None)
            elif tag in ('td', 'th') and table['current'] is not None:
                row = table['current']
                row['header'] &= tag == 'th'
                row['cell'] = []
            elif tag in ('li', 'p', 'div'):
                self.handle_data(' ')

    def handle_data(self, value):
        if self.tables and not self.hidden:
            row = self.tables[-1]['current']
            if row and row['cell'] is not None:
                row['cell'].append(value)

    def handle_endtag(self, tag):
        if tag not in self.stack:
            return
        depth = len(self.stack) - self.stack[::-1].index(tag)
        del self.stack[depth-1:]
        if self.hidden:
            if depth <= self.hidden:
                self.hidden = 0
            return
        if self.tables:
            table = self.tables[-1]
            row = table['current']
            if tag == 'table':
                self.tables.pop()
            elif row and tag in ('th', 'td') and row['cell'] is not None:
                row['cells'].append(_space(''.join(row['cell'])))
                row['cell'] = None
            elif tag == 'tr' and row:
                cells = row['cells']
                if row['header'] and cells:
                    table['headers'] = cells
                key = row['key']
                if key and any(cells) and not row['header']:
                    self.ids[key] += 1
                    headers = table['headers'] if len(cells) == len(table['headers']) else []
                    self.result[key] = dict(cells=cells, headers=headers, row=table['number'])
                table['current'] = None
        if self.article and depth <= self.article:
            self.article = 0
            self.closed += 1
        if self.body and depth <= self.body:
            self.body = 0


def extract_html(text):
    """Return a minimal, safe, replayable projection. Never persist the input HTML."""
    head = text[:100000].split('</head>', 1)[0]
    title = title_key(_config(head, 'wgPageName'))
    pid, rev = _config(head, 'wgArticleId'), _config(head, 'wgRevisionId')
    require(title and type(pid) is int and pid > 0 and type(rev) is int and rev > 0, '缺少页面或修订 ID')
    parser = RenderedRows()
    parser.feed(text)
    parser.close()
    require(len(parser.canonical) == 1, '缺少唯一的站点永久地址')
    url = urlsplit(next(iter(parser.canonical)))
    require(url.scheme == 'https' and url.netloc == HOST and url.path.startswith('/wiki/')
            and title_key(unquote(url.path[6:])) == title, '非目标站点或标题不符')
    require(parser.roots == parser.closed == 1 and not parser.tables, '正文未完整保存')
    entries = {k: r for k, r in parser.result.items() if parser.ids[k] == 1}
    require(entries, '正文中没有唯一 ID 的可用表格行')
    return dict(format=1, pageid=pid, revid=rev, title=title, rows=entries,
                duplicate_ids=sorted(k for k, n in parser.ids.items() if n > 1))


def _pointer(folder):
    path = folder/'current.json'
    if not path.exists():
        return {}
    data = json.loads(path.read_bytes())
    require(data['format'] == 1 and isinstance(data['objects'], dict), '补充证据版本不兼容')
    for key, digest in data['objects'].items():
        require(re.fullmatch(r'[1-9]\d*-[1-9]\d*', key) and re.fullmatch(r'[a-f0-9]{64}', digest),
                '补充证据编号无效')
    return data['objects']


def _read(folder, digest):
    blob = (folder/(digest+'.json.z')).read_bytes()
    require(_hash(blob) == digest, '补充证据文件校验失败')
    return json.loads(zlib.decompress(blob))


def _save(folder, entries):
    """Stage all pages before replacing the small pointer under a shared write lock."""
    with exclusive(folder):
        before = _pointer(folder)
        new = dict(before)
        for key, data in entries.items():
            blob = zlib.compress(encode(data).encode('utf-8'), 6)
            digest = _hash(blob)
            path = folder/(digest+'.json.z')
            if not path.is_file():
                atomic_file(path, lambda out: out.write(blob))
            require(_read(folder, digest) == data, '无法复核补充证据')
            new[key] = digest
        if new != before:
            payload = (encode(dict(format=1, objects=new))+'\n').encode('utf-8')
            atomic_file(folder/'current.json', lambda out: out.write(payload))
        return sum(new[k] != before.get(k) for k in entries)


def import_html(root, paths):
    manifest = load_snapshot(root)
    require(manifest, '需要已归档的 Wiki 原文')
    inventory = {row['pageid']: row for row in rows(root, manifest, 'pages')}
    entries = {}
    for path in paths:
        data = extract_html(path.read_text(encoding='utf-8-sig'))
        pid = data['pageid']
        page = inventory.get(pid)
        require(page and (title_key(page['title']), page['revid']) == (data['title'], data['revid']),
                f'HTML 与归档标题或修订不一致 {data["title"]} / {data["revid"]}')
        key = f'{pid}-{page["revid"]}'
        data['article_sha256'] = page['slots']['main']['sha256']
        require(key not in entries or entries[key] == data, '同一修订有两种不同的表格，请逐份确认')
        entries[key] = data
    require(load_snapshot(root) == manifest, '导入期间归档变化，请重试')
    changed = _save(root/'supplement'/'rendered', entries)
    return dict(changed=changed, rows={v['title']: len(v['rows']) for v in entries.values()})


def signature(root):
    """The article snapshot, XML adjuncts and rendered tables evolve independently."""
    aux = root/'supplement'
    snap = load_snapshot(aux)
    result = {'pages': snap['manifests']['pages']['sha256']} if snap else {}
    for name in ('rendered', 'reviews'):
        pointer = aux/name/'current.json'
        if pointer.is_file():
            result[name] = _hash(pointer.read_bytes())
    return result


def sources(root, expected):
    aux = root/'supplement'
    snap = load_snapshot(aux)
    extra = {}
    if snap:
        # Only a manually supplied supplemental snapshot is consulted here. Never
        # treat article-space history as a replacement for the live article catalog.
        spaces = {r['ns'] for r in rows(aux, snap, 'pages')}
        for row in iter_articles(aux, snap, spaces):
            key = title_key(row['title'])
            require(key not in extra, '补充原件标题冲突 '+key)
            extra[key] = row
    layers = dict(pages=extra)
    for name in ('rendered', 'reviews'):
        folder = aux/name
        selected = {}
        for key, digest in _pointer(folder).items():
            data = _read(folder, digest)
            require(data['format'] == 1 and key == f'{data["pageid"]}-{data["revid"]}', '补充证据页面不符')
            selected[key] = dict(data, object_sha256=digest)
        layers[name] = selected
    require(signature(root) == expected, '补充原件在读取时更新，请重试')
    return layers


def linked_pages(extra, requested, occupied):
    """Expose only explicitly referenced, non-article targets. A module is never executed."""
    from wiki_markup import destination, redirect_target
    from raw_pages import SPACES
    more = set(requested)
    seen = set(occupied)
    while more:
        key = more.pop()
        row = extra.get(key)
        if not row or row['ns'] in SPACES or key in seen:
            continue
        seen.add(key)
        yield row, row['wikitext'].encode('utf-8')
        target = redirect_target(row['wikitext'])
        if target:
            more.add(destination(target)[0])


def import_reviews(root, records):
    """Caller has checked source/target revisions and lines. Never replace a redirect."""
    pending = {}
    for record in records:
        key = f'{record["pageid"]}-{record["revid"]}'
        require(key not in pending, '重复的复核来源 '+key)
        pending[key] = dict(record, format=1)
    return _save(root/'supplement'/'reviews', pending)
