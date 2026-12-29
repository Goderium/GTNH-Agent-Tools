"""Build and validate a derived, offline GTNH article index. No requests or wiki writes."""
import wiki_privacy
from collections import Counter, defaultdict
from contextlib import closing, contextmanager, ExitStack
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import shutil
import sqlite3
import sys
from tempfile import TemporaryDirectory
import time
import zlib

if __name__ == '__main__':
    sys.dont_write_bytecode = True

from archive_store import DEFAULT, atomic_file, checksum, encode, exclusive, load_snapshot, rows
from latest_view import FORMAT
from raw_pages import SPACES, require, title_key
from wiki_markup import destination, locate, normalize, parse, redirect_target
import wiki_fragments as fragments
import wiki_supplement as supplement

# Bump for any changes to tokenization, derived data, or table layouts.
SCHEMA = 5
SQL = """
PRAGMA page_size=32768;
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE evidence(pid INTEGER NOT NULL,fragment TEXT NOT NULL,data BLOB NOT NULL,
                      PRIMARY KEY(pid,fragment)) WITHOUT ROWID;
CREATE TABLE reviews(pid INTEGER PRIMARY KEY,data BLOB NOT NULL);
CREATE TABLE pages(
    pid INTEGER PRIMARY KEY, title TEXT NOT NULL, ns INTEGER NOT NULL,
    rev INTEGER NOT NULL, edited TEXT NOT NULL, digest TEXT NOT NULL,
    object TEXT NOT NULL, version TEXT NOT NULL, flags TEXT NOT NULL,
    target TEXT, names TEXT NOT NULL, lines INTEGER NOT NULL,
    nfields INTEGER NOT NULL, nsections INTEGER NOT NULL
);
CREATE TABLE source(pid INTEGER PRIMARY KEY, raw BLOB NOT NULL);
CREATE TABLE reading(pid INTEGER PRIMARY KEY, data BLOB NOT NULL);
CREATE TABLE fields(pid INTEGER NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL,
                    line INTEGER NOT NULL, end INTEGER NOT NULL, key TEXT NOT NULL, val TEXT NOT NULL);
CREATE INDEX page_fields ON fields(pid);
CREATE INDEX field_lookup ON fields(key, val);
CREATE TABLE edges(src INTEGER NOT NULL, dest TEXT NOT NULL, fragment TEXT NOT NULL,
                   line INTEGER NOT NULL, kind TEXT NOT NULL, resolved INTEGER);
CREATE INDEX outgoing ON edges(src);
CREATE INDEX incoming ON edges(resolved);
CREATE VIRTUAL TABLE terms USING fts5(tokens, content='', detail=none, columnsize=0, tokenize='ascii');
"""
WORD = re.compile(r'[^\W_]+')
READ_ERRORS = (ValueError, KeyError, TypeError, RuntimeError, sqlite3.Error, OSError, zlib.error)


def grams(text, *, query=False):
    """Unicode characters and adjacent pairs. Exact matches are checked after FTS."""
    result = set()
    for word in WORD.findall(normalize(text)):
        if not query or len(word) == 1:
            result.update(word)
        if len(word) > 1:
            result.update(a+b for a, b in zip(word, word[1:]))
    return result


def terms(article):
    full = '\n'.join(article['lines']) + '\n' + '\n'.join(h['name'] for h in article['sections'])
    return ' '.join(sorted(grams(full)))


class Titles:
    """Exact MediaWiki identity takes priority over folded spelling and alternate labels."""

    def __init__(self, conn):
        self.titles = {}
        self.by_title = {}
        self.ns = {}
        self.redirects = {}
        self.names = defaultdict(list)
        # Keep the common read on SMB small: the catalog is a single compressed block.
        block = conn.execute("SELECT value FROM meta WHERE key='catalog'").fetchone()[0]
        for pid, title, ns, target, labels in unpack(block):
            key = title_key(title)
            require(key not in self.by_title, '重复标题：' + title)
            self.titles[pid], self.by_title[key], self.ns[pid] = title, pid, ns
            if target is not None:
                self.redirects[pid] = target
            self.names[normalize(title)].append((pid, title, '重定向' if target is not None else '标题'))
            for name, kind in labels:
                self.names[normalize(name)].append((pid, name, kind))
        self.routes = {pid: self.follow(pid) for pid in self.titles}

    def identify(self, name):
        key = title_key(name)
        if key in self.by_title:
            return self.by_title[key]
        # MediaWiki can capitalize the initial Latin letter; don't casefold distinct titles.
        return self.by_title.get(key[:1].upper() + key[1:])

    def follow(self, pid):
        route, fragment = [], ''
        while pid in self.redirects:
            if pid in route:
                return None, fragment, route, '重定向循环'
            if len(route) >= 64:
                return None, fragment, route, '重定向过长'
            route.append(pid)
            name, anchor = destination(self.redirects[pid])
            fragment = fragment or anchor
            pid = self.identify(name)
            if pid is None:
                return None, fragment, route, '目标未收录'
        return pid, fragment, route, ''


def _connect(path, readonly=True):
    if readonly:
        uri = path.resolve().as_uri()
        if uri.startswith('file://') and not uri.startswith('file:///'):
            uri = 'file:////' + uri[len('file://'):]
        conn = sqlite3.connect(uri+'?mode=ro&immutable=1', uri=True)
        conn.execute('PRAGMA query_only=ON')
    else:
        conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    return conn


def _view(root):
    """Read the committed selection. A partially swapped or stale view is not a source."""
    summary = load_snapshot(root)
    require(summary is not None, '缺少归档快照')
    directory = root/'articles'
    state = json.loads((directory/'latest.state.json').read_bytes())
    entry = state.get('current')
    require(state.get('format') == FORMAT and not state.get('pending') and entry,
            '原文视图尚未发布完毕，请等待接收完成或运行 wiki.py latest')
    require(entry['snapshot'] == summary['snapshot'] and entry['namespaces'] == list(SPACES)
            and entry['manifest_sha256'] == summary['manifests']['pages']['sha256'],
            '当前原文与归档快照不一致，请先运行 wiki.py latest')
    stat = (directory/'latest.jsonl').stat()
    return dict(snapshot=entry['snapshot'], source_sha256=entry['sha256'], pages=entry['pages'],
                source_size=stat.st_size, source_mtime_ns=stat.st_mtime_ns, schema=SCHEMA,
                supplement=supplement.signature(root)), entry, summary


def _published(root):
    pointer = root/'search'/'current.json'
    if not pointer.exists():
        return None
    record = json.loads(pointer.read_bytes())
    require(re.fullmatch('[a-f0-9]{64}', record['sha256']), '索引路径无效')
    return record


def database(root, record):
    return root/'search'/(record['sha256']+'.sqlite3')


def _ready(root, record, view):
    if record and record['view'] == view:
        path = database(root, record)
        return path.is_file() and path.stat().st_size == record['bytes']
    return False


def _same_articles(a, b):
    return all(a[key] == b[key] for key in ('schema', 'pages', 'source_sha256', 'supplement'))


def _check_binding(db, view):
    built = json.loads(db.execute("SELECT value FROM meta WHERE key='view'").fetchone()[0])
    require(_same_articles(built, view), '索引与原文不符，请用 wiki_index.py --rebuild')


def open_index(root, *, refresh=True):
    view = _view(root)[0]
    record = _published(root)
    if not _ready(root, record, view):
        require(refresh, '索引缺失或已过期，请运行 wiki_index.py')
        record = build(root)
    db = _connect(database(root, record))
    try:
        _check_binding(db, record['view'])
        return db, record
    except BaseException:
        db.close()
        raise


def _validated(root, view, state, summary, layers):
    requests = set()
    manifest = {r['pageid']: r for r in rows(root, summary, 'pages') if r['ns'] in SPACES}
    expected = set(manifest) - {int(k) for k in state.get('unlisted', {})}
    require(len(expected) == view['pages'] > 0, '原文选择与快照页数不一致')
    selection = {}
    digest = hashlib.sha256()
    with (root/'articles'/'latest.jsonl').open('rb') as source:
        for line in source:
            digest.update(line)
            row = json.loads(line)
            pid = row['pageid']
            require(pid in expected and pid not in selection, f'重复或意外的页面 ID {pid}')
            selection[pid] = row['title']
            page = manifest.pop(pid)
            require(all(row[k] == page[k] for k in ('ns', 'title', 'object', 'revid', 'timestamp')),
                    f'快照元数据不符 {pid}')
            main = page['slots']['main']
            raw = row['wikitext'].encode('utf-8')
            require(len(raw) == main['bytes'] == row['bytes'] and
                    hashlib.sha256(raw).hexdigest() == row['sha256'] == main['sha256'],
                    f'原文校验失败 {pid}')
            if layers['pages']:
                target = redirect_target(row['wikitext'])
                if target:
                    requests.add(destination(target)[0])
            yield row, raw
    require(digest.hexdigest() == view['source_sha256'] and set(selection) == expected,
            '原文文件有改动或缺行，未发布索引')
    if state.get('selection_sha256'):
        require(hashlib.sha256(encode(selection).encode()).hexdigest() == state['selection_sha256'],
                '原文选择校验失败')
    occupied = {title_key(s) for s in selection.values()}
    for row, raw in supplement.linked_pages(layers['pages'], requests, occupied):
        require(row['pageid'] not in selection, '补充原件与原文 ID 冲突')
        yield row, raw


def unpack(data):
    return json.loads(zlib.decompress(data))


def _remove(db, pid, was_redirect):
    if not was_redirect:
        old = unpack(db.execute('SELECT data FROM reading WHERE pid=?', (pid,)).fetchone()[0])
        db.execute("INSERT INTO terms(terms,rowid,tokens) VALUES('delete',?,?)", (pid, terms(old)))
    for tab in ('pages', 'source', 'reading', 'fields'):
        db.execute(f'DELETE FROM {tab} WHERE pid=?', (pid,))
    db.execute('DELETE FROM edges WHERE src=?', (pid,))


def _insert(db, row, raw):
    pid = row['pageid']
    info, article = parse(row['title'], row['wikitext'])
    if row['ns'] not in SPACES:
        info['flags'].append('补充原件' + (' · 仅文件说明页' if row['ns'] == 6 else ''))
    db.execute('INSERT INTO pages VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', (
        pid, row['title'], row['ns'], row['revid'], row['timestamp'], row['sha256'], row['object'],
        info['version'], encode(info['flags']), info['target'], encode(info['names']), len(article['lines']),
        len(article['fields']), len(article['sections'])))
    db.execute('INSERT INTO source VALUES(?,?)', (pid, zlib.compress(raw, 3)))
    db.executemany('INSERT INTO fields VALUES(?,?,?,?,?,?,?)',
                   ((pid, f['key'], f['value'], f['line'], f['end'], normalize(f['key']), normalize(f['value']))
                    for f in article.pop('fields')))
    if info['target'] is None:
        db.executemany('INSERT INTO edges VALUES(?,?,?,?,?,NULL)',
                       ((pid, *edge) for edge in dict.fromkeys(article.pop('links'))))
        db.execute('INSERT INTO terms(rowid,tokens) VALUES(?,?)', (pid, terms(article)))
    db.execute('INSERT INTO reading VALUES(?,?)', (pid, zlib.compress(encode(article).encode(), 3)))


def _relink(db, titles):
    # A title move or redirect change can affect unmodified sources, including multi-hop links.
    destinations = {}
    for (name,) in db.execute('SELECT DISTINCT dest FROM edges'):
        pid = titles.identify(name)
        destinations[name] = titles.routes[pid][0] if pid is not None else None
    db.create_function('destination_pid', 1, destinations.get)
    db.execute('UPDATE edges SET resolved=destination_pid(dest) WHERE resolved IS NOT destination_pid(dest)')
    db.create_function('destination_pid', 1, None)


def _update(db, root, view, state, summary):
    layers = supplement.sources(root, view['supplement'])
    existing = {r[0]: tuple(r[1:]) for r in db.execute(
        'SELECT pid,title,ns,rev,edited,digest,object,target IS NOT NULL FROM pages')}
    changes = dict(added=0, updated=0, removed=0, reused=0)
    extra = 0
    for row, raw in _validated(root, view, state, summary, layers):
        extra += int(row['ns'] not in SPACES)
        pid = row['pageid']
        old = existing.pop(pid, None)
        if old:
            if old[:-1] == tuple(row[k] for k in ('title', 'ns', 'revid', 'timestamp', 'sha256', 'object')):
                changes['reused'] += 1
                continue
            _remove(db, pid, old[-1])
            changes['updated'] += 1
        else:
            changes['added'] += 1
        _insert(db, row, raw)
    for pid, old in existing.items():
        _remove(db, pid, old[-1])
        changes['removed'] += 1
    names = [[pid, name, ns, target, json.loads(alt)] for pid, name, ns, target, alt in
             db.execute('SELECT pid,title,ns,target,names FROM pages ORDER BY pid')]
    db.execute("INSERT OR REPLACE INTO meta VALUES('catalog',?)", (zlib.compress(encode(names).encode(), 3),))
    titles = Titles(db)
    _relink(db, titles)
    db.execute('DELETE FROM evidence')
    db.execute('DELETE FROM reviews')
    db.executemany('INSERT INTO evidence VALUES(?,?,?)', (
        (pid, key, zlib.compress(encode(entry).encode(), 3))
        for pid, key, entry in fragments.entries(db, titles, layers)))
    db.executemany('INSERT INTO reviews VALUES(?,?)', (
        (pid, zlib.compress(encode(entry).encode(), 3))
        for pid, entry in fragments.valid_reviews(db, titles, layers)))
    db.execute("INSERT OR REPLACE INTO meta VALUES('view',?)", (encode(view),))
    db.execute("INSERT INTO terms(terms) VALUES('optimize')")
    db.execute("INSERT INTO terms(terms) VALUES('integrity-check')")
    db.commit()
    require(db.execute('PRAGMA quick_check').fetchone()[0] == 'ok', 'SQLite 快速校验失败')
    require(len(titles.titles) == view['pages'] + extra, '索引页数不符')
    counts = dict(db.execute('''SELECT count(*) pages, count(target) redirects, sum(nfields) fields,
        sum(nsections) sections, sum(version!='') versioned FROM pages''').fetchone())
    counts['primary_pages'] = view['pages']
    counts['supplemental_pages'] = extra
    counts['articles'] = view['pages'] - sum(titles.ns[p] in SPACES for p in titles.redirects)
    counts['reviewed'] = db.execute('SELECT count(*) FROM reviews').fetchone()[0]
    counts['stale_reviews'] = len(layers['reviews']) - counts['reviewed']
    counts['stale_tables'] = sum(
        not db.execute('SELECT 1 FROM pages WHERE pid=? AND rev=? AND digest=?',
                       (v['pageid'], v['revid'], v['article_sha256'])).fetchone()
        for v in layers['rendered'].values())
    counts['edges'] = db.execute('SELECT count(*) FROM edges').fetchone()[0]
    counts['resolved_redirects'] = sum(titles.routes[pid][0] is not None for pid in titles.redirects)
    counts['by_namespace'] = dict(Counter(titles.ns.values()))
    return counts, changes


@contextmanager
def _lock(root):
    # Another process may be updating the same shared index on first use.
    deadline = time.monotonic() + 120
    with ExitStack() as stack:
        while True:
            try:
                stack.enter_context(exclusive(root/'search'))
                break
            except RuntimeError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.4)
        yield


def _publish(root, record, previous):
    """Retain the preceding immutable DB. Never prune raw data, unknown files or a live generation."""
    stale = None
    if previous and previous['sha256'] != record['sha256']:
        record['previous'] = previous['sha256']
        stale = previous.get('previous')
    require(_view(root)[0] == record['view'], '构建期间归档变化，保留旧索引，请重试')
    atomic_file(root/'search'/'current.json', lambda f: f.write((encode(record)+'\n').encode('utf-8')))
    if (isinstance(stale, str) and re.fullmatch('[a-f0-9]{64}', stale)
            and stale not in (record['sha256'], record.get('previous'))):
        old = root/'search'/(stale+'.sqlite3')
        try:
            if old.is_file() and not old.is_symlink() and checksum(old) == stale:
                old.unlink()
        except OSError:
            # Windows can keep a file open while another reader finishes an older query.
            pass
    return record


def build(root, *, rebuild=False):
    """Stage private SQLite changes locally. Publish a verified immutable file before its pointer."""
    with _lock(root):
        view, state, summary = _view(root)
        previous = None if rebuild else _published(root)
        if _ready(root, previous, view):
            return previous
        if previous and _same_articles(previous['view'], view):
            # A new scan with identical published content only needs a fresh association.
            path = database(root, previous)
            if path.is_file() and checksum(path) == previous['sha256']:
                layers = supplement.sources(root, view['supplement'])
                for _ in _validated(root, view, state, summary, layers):
                    pass
                changes = dict(added=0, updated=0, removed=0, reused=previous['counts']['pages'])
                return _publish(root, dict(previous, view=view, changes=changes), previous)
        with TemporaryDirectory(prefix='gtnh-search-') as tmp:
            local = Path(tmp)/'wiki.sqlite3'
            if previous and previous['view']['schema'] == SCHEMA:
                src = database(root, previous)
                if src.is_file():
                    shutil.copyfile(src, local)
                    require(checksum(local) == previous['sha256'], '旧索引损坏，请用 wiki_index.py --rebuild')
            initial = not local.exists()
            with closing(_connect(local, False)) as db:
                db.execute('PRAGMA temp_store=MEMORY')
                if initial:
                    db.executescript(SQL)
                counts, changes = _update(db, root, view, state, summary)
            record = dict(view=view, sha256=checksum(local), bytes=local.stat().st_size,
                          built=datetime.now(timezone.utc).isoformat(timespec='seconds'),
                          counts=counts, changes=changes)
            target = database(root, record)
            if not target.is_file() or checksum(target) != record['sha256']:
                with local.open('rb') as source:
                    atomic_file(target, lambda output: shutil.copyfileobj(source, output, 1024*1024))
            require(checksum(target) == record['sha256'], '索引写入校验失败')
            return _publish(root, record, previous)


def check(root):
    view, state, summary = _view(root)
    record = _published(root)
    require(_ready(root, record, view), '当前快照没有可用索引')
    require(checksum(database(root, record)) == record['sha256'], '索引文件校验失败')
    with closing(_connect(database(root, record))) as db:
        require(db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok', '索引结构校验失败')
        _check_binding(db, view)
        require(db.execute('SELECT count(*) FROM fields').fetchone()[0] == record['counts']['fields'],
                '索引字段数不一致')
        require(db.execute('SELECT count(*) FROM edges').fetchone()[0] == record['counts']['edges'],
                '索引引用数不一致')
        require(db.execute('''SELECT 1 FROM fields f LEFT JOIN pages p USING(pid)
                WHERE p.pid IS NULL OR f.line<1 OR f.end<f.line OR f.end>p.lines LIMIT 1''').fetchone() is None,
                '字段范围超出原文')
        require(db.execute('''SELECT 1 FROM edges e LEFT JOIN pages p ON p.pid=e.src
                WHERE p.pid IS NULL OR e.line<1 OR e.line>p.lines LIMIT 1''').fetchone() is None,
                '引用行号超出原文')
        titles = Titles(db)
        require(len(titles.titles) == record['counts']['pages'] ==
                view['pages'] + record['counts']['supplemental_pages'], '标题索引缺页')
        layers = supplement.sources(root, view['supplement'])
        evidence = {(pid, key): entry for pid, key, entry in fragments.entries(db, titles, layers)}
        require(evidence == {(r['pid'], r['fragment']): unpack(r['data'])
                             for r in db.execute('SELECT * FROM evidence')}, '表格与字段证据不一致')
        reviews = dict(fragments.valid_reviews(db, titles, layers))
        require(reviews == {r['pid']: unpack(r['data']) for r in db.execute('SELECT * FROM reviews')},
                '复核记录不一致')
        coverage = Counter()
        anchors = defaultdict(list)
        audit = dict(missing_targets=0, cycles=0, overlong_chains=0, multi_hop=0,
                     located_anchors=0, unlocated_anchors=0)
        kinds = {'目标未收录': 'missing_targets', '重定向循环': 'cycles', '重定向过长': 'overlong_chains'}
        for pid in titles.redirects:
            target, anchor, chain, error = titles.routes[pid]
            if error:
                audit[kinds[error]] += 1
            else:
                audit['multi_hop'] += int(len(chain) > 1)
                if anchor:
                    anchors[target].append(anchor)
        require(len(titles.redirects) == record['counts']['redirects'] and
                sum(audit[k] for k in kinds.values()) + record['counts']['resolved_redirects'] == len(titles.redirects),
                '重定向统计不一致')
        expected = {r['pageid']: (r['title'], r['ns'], r['revid'], r['timestamp'], r['object'], r['sha256'])
                    for r, _ in _validated(root, view, state, summary, layers)}
        for row in db.execute('''SELECT p.*,s.raw,r.data
                                 FROM pages p JOIN source s USING(pid) JOIN reading r USING(pid)'''):
            pid = row['pid']
            raw = zlib.decompress(row['raw'])
            require(expected.pop(pid) == (row['title'], row['ns'], row['rev'], row['edited'], row['object'],
                                           row['digest']) and row['digest'] == hashlib.sha256(raw).hexdigest()
                    and titles.titles[pid] == row['title'] and titles.ns[pid] == row['ns']
                    and titles.redirects.get(pid) == row['target'], f'页面校验失败 {pid}')
            doc = unpack(row['data'])
            require(len(doc['lines']) == row['lines'] == raw.count(b'\n')+1, f'原文行号不一致 {pid}')
            require(len(doc['sections']) == row['nsections'] and
                    all(1 <= s['start'] <= s['end'] <= row['lines'] for s in doc['sections']) and
                    all(1 <= n <= row['lines'] for n in doc['anchors'].values()), f'章节或锚点超出原文 {pid}')
            for fragment in anchors.get(pid, ()):
                if locate(doc, fragment) is not None:
                    audit['located_anchors'] += 1
                    coverage['static'] += 1
                else:
                    entry = evidence.get((pid, title_key(fragment)))
                    coverage[entry['kind'] if entry else 'unresolved'] += 1
                    audit['located_anchors' if entry and entry['kind'] == 'html' else 'unlocated_anchors'] += 1
        require(not expected, '索引中缺页')
        require(_view(root)[0] == view, '校验期间归档变化，请重试')
    return dict(record, verified=record['counts']['pages'], redirect_audit=audit, fragment_evidence=dict(coverage))


def main():
    parser = wiki_privacy.Parser(description='构建或复核 GTNH Wiki 本地检索库')
    parser.add_argument('--store', type=Path, default=DEFAULT)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true', help='只读校验原文、索引、行号和重定向')
    mode.add_argument('--rebuild', action='store_true', help='忽略旧索引，全量重新解析')
    args = parser.parse_args()
    if args.check:
        result = check(args.store)
    else:
        previous = _published(args.store) if not args.rebuild else None
        result = build(args.store, rebuild=args.rebuild)
        result = dict(result, action='reused' if result == previous else 'published')
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    try:
        main()
    except READ_ERRORS as error:
        sys.exit(f'wiki_index: {wiki_privacy.diagnostic(error)}')
