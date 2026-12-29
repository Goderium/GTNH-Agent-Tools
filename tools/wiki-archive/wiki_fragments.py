"""Locate an actual rendered row, a named record or an exact definition; never invent a URL fragment."""
from collections import defaultdict
import json
import re
import zlib

from raw_pages import SITE, require, title_key
from wiki_markup import COMMENT, destination, locate

MACHINES = 'Data:单方块机器.tabx'
TIERS = ('青铜', '钢', 'ULV', 'LV', 'MV', 'HV', 'EV', 'IV', 'LuV', 'ZPM', 'UV', 'UHV',
         'UEV', 'UIV', 'UMV', 'UXV', 'MAX')
KINDS = {'html': '网页表格行', 'machine': '机器表同名型号', 'tier': '机器表明确等级',
         'field': '原文关联字段', 'definition': '原文定义行'}
COLUMNS = {'索引-主关联', '索引-副关联', '信息-页签标题', '信息-页签说明', '控制-电压族'}
REF = re.compile(r'^\|\s*([^|={}\n]+?)\s*=\s*([^\n]*)$')


def citation(row):
    return dict(title=row['title'], pageid=row['pageid'], revid=row['revid'],
                sha256=row['sha256'], url=SITE+'/index.php?oldid='+str(row['revid']))


def machine_table(page):
    if page is None:
        return {}
    require(page['title'] == MACHINES and page['ns'] == 3500, '机器表来源空间不符')
    data = json.loads(page['wikitext'])
    fields = [field['name'] for field in data['schema']['fields']]
    require('type' in fields and len(set(fields)) == len(fields) and set(fields).intersection(TIERS),
            '机器表列名无法识别')
    result = {}
    for number, cells in enumerate(data['data'], 1):
        require(len(cells) == len(fields), f'机器表第 {number} 行列数不符')
        record = dict(zip(fields, cells))
        name = record['type']
        require(isinstance(name, str) and name.strip() and name not in result, '机器表类型缺失或重复')
        result[name] = [(tier, record[tier].strip(), number)
                        for tier in TIERS if isinstance(record.get(tier), str) and record[tier].strip()]
    return result


def _mk(name):
    # Match Mk-I / MK I as suffixes only. No fuzzy translations or tier-by-order guesses.
    match = re.fullmatch(r'(.+?)\s+[Mm][Kk][- ]([IVXivx]+)', name)
    return (match[1], match[2].upper()) if match else None


def _machine(name, columns, machines, source):
    if not machines or columns.get('控制-电压族', (0, []))[1] != ['是']:
        return None
    found = {}
    for key in ('索引-主关联', '索引-副关联'):
        number, families = columns.get(key, (0, ()))
        for family in families:
            for tier, item, row in machines.get(family, ()):
                exact = (title_key(item).replace('（', '(').replace('）', ')') ==
                         name.replace('（', '(').replace('）', ')'))
                if not exact and not (name in (tier+family, family+'('+tier+')', family+'（'+tier+'）')
                                      or (_mk(name) and _mk(name) == _mk(item))):
                    continue
                found[(family, tier, item)] = dict(
                    kind='machine' if exact else 'tier', line=number, family=family, tier=tier,
                    item=item, row=row, source=citation(source), text=f'{family} · {tier} · {item}')
    if len(found) == 1:
        return next(iter(found.values()))


def _columns(lines, title):
    result = {}
    duplicate = set()
    for n, line in enumerate(lines, 1):
        m = REF.match(line)
        if not m or m[1] not in COLUMNS or '{{' in m[2] or '[[' in m[2]:
            continue
        if m[1] in result:
            duplicate.add(m[1])
        # The source uses ASCII commas for slots, Chinese commas within descriptions.
        result[m[1]] = (n, [title_key(s) for s in m[2].split(',')] if m[2] else [])
    for key in duplicate:
        result.pop(key)
    # 模块:条目/接口 distinguishes an omitted primary from an explicitly empty value.
    if ('控制-电压族' in result and '索引-主关联' not in result
            and not any(re.search(r'\|\s*索引-主关联\s*=', line) for line in lines)
            and any(line.strip().startswith('{{条目/可获得对象') for line in lines)):
        leaf = re.sub(r'/\d+(?:\.\d+){1,3}$', '', title).rsplit('/', 1)[-1]
        result['索引-主关联'] = (result['控制-电压族'][0], [leaf])
    return result


def _field(name, columns):
    for key in ('信息-页签标题', '索引-副关联'):
        n, values = columns.get(key, (0, ()))
        if values.count(name) != 1:
            continue
        index = values.index(name)
        result = dict(kind='field', line=n, key=key, position=index+1, text=name)
        primary = columns.get('索引-主关联', (0, []))[1] if key == '索引-副关联' else []
        other, notes = columns.get('信息-页签说明', (0, ()))
        if len(notes) == len(values) + len(primary):
            detail = notes[index+len(primary)]
            if detail:
                result.update(text=f'{name} · {detail}', detail_line=other)
        return result


def _definition(name, lines):
    # Match left-hand labels in records or definition lists, not arbitrary prose occurrences.
    for n, value in enumerate(lines, 1):
        if value.startswith(('*', ';', '#')):
            labels = re.split(r'[:：]', value.lstrip('*;# ').strip(), maxsplit=1)
            if len(labels) == 2 and name in [title_key(x) for x in labels[0].split('、')]:
                return dict(kind='definition', line=n, text=value)


def _table(key, layer):
    if not layer or key not in layer['rows']:
        return None
    row = layer['rows'][key]
    require(len(row['headers']) in (0, len(row['cells'])), '表头与单元格数量不符')
    values = []
    for i, value in enumerate(row['cells']):
        if value:
            label = row['headers'][i] if row['headers'] else ''
            values.append((label+'　' if label else '') + value)
    return dict(kind='html', row=row['row'], headers=row['headers'], cells=row['cells'],
                text='\n'.join(values), object_sha256=layer['object_sha256'])


def rendered_for(layer, pid, revision, title, digest):
    html = layer.get(f'{pid}-{revision}')
    if html:
        require((html['title'], html['article_sha256']) == (title_key(title), digest), '保存的表格与原文不符')
    return html


def _load(db, pid):
    row = db.execute('''SELECT p.*,s.raw,r.data FROM pages p JOIN source s USING(pid)
                        JOIN reading r USING(pid) WHERE p.pid=?''', (pid,)).fetchone()
    return row, json.loads(zlib.decompress(row['data'])), zlib.decompress(row['raw']).decode('utf-8').split('\n')


def entries(db, titles, layers):
    """Re-evaluate pointers when a redirect, source page or any supplement changes."""
    groups = defaultdict(set)
    for pid in titles.redirects:
        target, fragment, _, error = titles.routes[pid]
        if not error and fragment:
            groups[target].add(title_key(fragment))
    for row in layers['rendered'].values():
        if row['pageid'] in titles.titles:
            groups.setdefault(row['pageid'], set())
    table_page = layers['pages'].get(MACHINES)
    machines = machine_table(table_page)
    for pid, keys in sorted(groups.items()):
        page, doc, raw = _load(db, pid)
        saved = rendered_for(layers['rendered'], pid, page['rev'], page['title'], page['digest'])
        if saved:
            keys.update(saved['rows'])
        visible = COMMENT.sub(lambda m: '\n'*m[0].count('\n'), '\n'.join(raw)).split('\n')
        columns = _columns(visible, page['title'])
        names = defaultdict(list)
        for n, value in enumerate(visible, 1):
            match = REF.match(value)
            if match and match[1] == '模组英文名':
                names[title_key(match[2])].append(n)
        for key in sorted(keys):
            if locate(doc, key) is not None:
                continue
            entry = (_table(key, saved) or _machine(key, columns, machines, table_page) or
                     _field(key, columns) or _definition(key, doc['lines']))
            if not entry and len(names[key]) == 1:
                entry = dict(kind='field', line=names[key][0], key='模组英文名', text=key)
            if entry:
                entry['label'] = KINDS[entry['kind']]
                yield pid, key, entry


def _related(db, pid, line=None, fragment=None):
    row, doc, raw = _load(db, pid)
    item = dict(pageid=pid, title=row['title'], revid=row['rev'], sha256=row['digest'],
                url=SITE+'/index.php?oldid='+str(row['rev']))
    require(bool(line) != bool(fragment), '复核记录需指定证据行或表格行')
    if fragment:
        from urllib.parse import quote
        key = title_key(fragment)
        x = db.execute('SELECT data FROM evidence WHERE pid=? AND fragment=?', (pid, key)).fetchone()
        require(x is not None, '待复核的引用表格缺失')
        evidence = json.loads(zlib.decompress(x[0]))
        require(evidence['kind'] == 'html', '只有经核实的 HTML 行可用作跳转锚点')
        item.update(fragment=key, object_sha256=evidence['object_sha256'], example=evidence['text'][:360])
        item['url'] += '#' + quote(key.replace(' ', '_'), safe='')
    else:
        require(type(line) is int and 1 <= line <= len(raw), '复核记录行号越界')
        item.update(line=line, example=(doc['lines'][line-1] or raw[line-1])[:260])
    return item


def _route_signature(db, titles, pid):
    target, fragment, chain, error = titles.routes[pid]
    route = []
    for arrow in dict.fromkeys(chain + ([target] if target else [])):
        info = db.execute('SELECT title,rev,digest FROM pages WHERE pid=?', (arrow,)).fetchone()
        route.append([arrow, *info])
    return dict(route=route, fragment=fragment, error=error)


def bind_reviews(db, titles, notes, layers):
    """Freeze separately reviewed reading suggestions against both revisions."""
    result = []
    source = layers['pages'].get(MACHINES)
    machines = machine_table(source)
    for note in notes:
        pid = titles.by_title.get(title_key(note['source']))
        require(pid in titles.redirects, '复核来源不是重定向 '+note['source'])
        target = titles.by_title.get(title_key(note['suggest_title']))
        require(target is not None and target not in titles.redirects, '复核目标须是正文')
        require(note['confidence'] in ('strong', 'possible') and 0 < len(note['reason']) < 400, '复核说明无效')
        row = db.execute('SELECT rev,digest FROM pages WHERE pid=?', (pid,)).fetchone()
        require(destination(titles.redirects[pid]) == (title_key(note['target']), title_key(note['fragment'])),
                '复核记录与实际跳转不符 '+note['source'])
        dest = titles.routes[pid][0]
        current_target = db.execute('SELECT rev FROM pages WHERE pid=?', (dest,)).fetchone() if dest else None
        require(note.get('source_rev') == row['rev'] and
                note.get('target_rev') == (current_target[0] if current_target else None),
                '复核来源或原目标的修订已变化 '+note['source'])
        item = _related(db, target, note.get('line'), note.get('suggest_fragment'))
        require(item['revid'] == note.get('suggest_rev'), '建议页修订不符 '+note['suggest_title'])
        if note.get('suggest_fragment'):
            require(note.get('rendered_sha256') == item['object_sha256'], '网页表格证据已变化')
        if note.get('machine'):
            require(source and note.get('machine_rev') == source['revid'], '机器表修订已变化')
            family, tier = note['machine']
            candidates = [(name, num) for t, name, num in machines.get(family, ()) if t == tier]
            require(len(candidates) == 1, '复核机器表中不存在此型号或等级')
            name, num = candidates[0]
            item['machine'] = dict(citation(source), family=family, tier=tier, item=name, row=num)
        result.append(dict(pageid=pid, revid=row['rev'], source_sha256=row['digest'],
                           binding=_route_signature(db, titles, pid),
                           title=titles.titles[pid], original=titles.redirects[pid], reference=item,
                           reason=note['reason'], confidence=note['confidence']))
    return result


def valid_reviews(db, titles, layers):
    for note in layers['reviews'].values():
        src = note['pageid']
        ref = note['reference']
        if (titles.redirects.get(src) != note['original'] or titles.titles.get(src) != note['title']
                or titles.titles.get(ref['pageid']) != ref['title']):
            continue
        route = _route_signature(db, titles, src)
        if note['binding'] != route:
            continue
        if route['fragment'] and not route['error']:
            dest = route['route'][-1][0]
            if describe_match(db, dest, route['fragment']) or locate(_load(db, dest)[1], route['fragment']):
                continue
        rp = db.execute('SELECT rev,digest FROM pages WHERE pid=?', (src,)).fetchone()
        if (rp['rev'], rp['digest']) != (note['revid'], note['source_sha256']):
            continue
        rp = db.execute('SELECT rev,digest FROM pages WHERE pid=?', (ref['pageid'],)).fetchone()
        if (rp['rev'], rp['digest']) != (ref['revid'], ref['sha256']):
            continue
        if 'machine' in ref:
            page = layers['pages'].get(MACHINES)
            if not page or ref['machine']['sha256'] != page['sha256'] or ref['machine']['revid'] != page['revid']:
                continue
        if 'fragment' in ref:
            layer = layers['rendered'].get(f'{ref["pageid"]}-{ref["revid"]}')
            if not layer or layer['object_sha256'] != ref['object_sha256']:
                continue
        yield src, dict(reference=ref, reason=note['reason'], confidence=note['confidence'])


def describe_match(db, pid, fragment):
    row = db.execute('SELECT data FROM evidence WHERE pid=? AND fragment=?',
                     (pid, title_key(fragment))).fetchone()
    return json.loads(zlib.decompress(row[0])) if row else None
