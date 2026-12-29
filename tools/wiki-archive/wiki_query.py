"""Bounded, source-linked search of the local GTNH Wiki. Never contacts the site."""
import wiki_privacy
import argparse
from collections import defaultdict
from contextlib import closing
import hashlib
import json
import re
import sys
from pathlib import Path
from urllib.parse import quote
import zlib

if __name__ == '__main__':
    sys.dont_write_bytecode = True

from raw_pages import SITE, SPACES, require, title_key
from wiki_index import DEFAULT, READ_ERRORS, Titles, grams, open_index, unpack
from wiki_markup import locate, normalize
from wiki_fragments import describe_match

NS = {'main': 0, 'guide': 16, 'mod': 1000, '词条': 0, '主': 0, '指南': 16,
      '0': 0, '16': 16, '1000': 1000, '讨论': 1, 'project': 4, '文件': 6, '模板': 10, '分类': 14,
      '1': 1, '4': 4, '6': 6, '10': 10, '14': 14}


def namespace(s):
    if s.casefold() not in NS:
        raise argparse.ArgumentTypeError('空间可选 词条、指南、Mod、模板、Project、文件、讨论、分类或相应编号')
    return NS[s.casefold()]


def line_range(s):
    match = re.fullmatch(r'L?(\d+)(?:[:-]L?(\d+))?', s, re.I)
    if match:
        start, end = int(match[1]), int(match[2] or match[1])
        if 1 <= start <= end:
            return start, end
    raise argparse.ArgumentTypeError('行号应为 8、8:20 或 L8-L20，首行是 1')


def section_for(data, line):
    return next((s for s in reversed(data['sections']) if s['start'] <= line <= s['end']), None)


def useful(line):
    return line and not re.match(
        r'^(?:[\w]{2}-[^ ]+ =|〔|版本 ·|GuideNH|DatabaseWrapper|@|查看更多 ·|主条目 ·|需要扩展|导航$|已锁定|#html:|图标|消歧义页|快速导航|工艺/页眉)', line)


def intro(data):
    for s in data['sections']:
        if s['name'] in ('简介', '介绍', '概述', '概览'):
            for n in range(s['start'], min(s['end'], s['start']+8)+1):
                if useful(data['lines'][n-1]) and data['lines'][n-1] != s['name']:
                    return n
    for n, line in enumerate(data['lines'], 1):
        if useful(line) and len(line) >= 10:
            return n
    return next((i for i, line in enumerate(data['lines'], 1) if line), 1)


def clip(text, terms=(), length=180):
    if len(text) <= length:
        return text
    folded = normalize(text)
    pos = min((i for term in terms if (i := folded.find(term)) >= 0), default=0)
    start = max(0, min(pos-length//4, len(text)-length))
    return ('…' if start else '') + text[start:start+length] + ('…' if start+length < len(text) else '')


def record_snippet(text, terms):
    """Keep matching cells visible even when a long row starts with unrelated columns."""
    if len(text) > 180:
        cells = [line for line in text.splitlines() if any(t in normalize(line) for t in terms)]
        if cells:
            text = '\n'.join(cells)
    return clip(text, terms)


def snippet(data, line, terms=()):
    s = section_for(data, line)
    lines = data['lines']
    text = lines[line-1]
    end = line
    if s and line == s['start'] and (not text or text == s['name']):
        while end < min(line+4, s['end']):
            end += 1
            if useful(lines[end-1]):
                text = lines[end-1]
                break
    return dict(line=line, end=end, section=s['name'] if s else '', section_id=s['number'] if s else None,
                snippet=clip(text, terms))


class Library:
    def __init__(self, db):
        self.db = db
        self.t = Titles(db)

    @staticmethod
    def _weak(name, kind):
        return kind.startswith('索引-') and name.isascii() and len(name) < 4

    def _labels(self, name):
        candidates = self.t.names.get(normalize(name), ())
        literal = [row for row in candidates if title_key(name) == title_key(row[1])]
        # AL and Al denote different objects. A planet's internal key Me is not the ME system.
        if literal:
            candidates = literal
        major = [row for row in candidates if not self._weak(row[1], row[2])]
        return major or literal

    def resolve(self, name):
        pid = self.t.by_title.get(title_key(name))
        if pid is not None:
            return pid, None
        labels = self._labels(name)
        matches = [(p, kind) for p, _, kind in labels]
        require(matches, f'没有找到唯一标题「{name}」，可先用关键词搜索')
        destinations = {(self.t.routes[p][0] or p, self.t.routes[p][1]) for p, _ in matches}
        if len(destinations) > 1:
            options = '、'.join(self.t.titles[p] for p, _ in matches[:8])
            raise ValueError(f'名称「{name}」对应多个页面，请指定完整标题或 --pageid：{options}')
        pid, kind = min(matches, key=lambda pair: pair[0] not in self.t.redirects)
        return pid, dict(name=name, kind=kind)

    def read(self, pid):
        return unpack(self.db.execute('SELECT data FROM reading WHERE pid=?', (pid,)).fetchone()[0])

    def raw(self, pid, digest):
        data = zlib.decompress(self.db.execute('SELECT raw FROM source WHERE pid=?', (pid,)).fetchone()[0])
        require(hashlib.sha256(data).hexdigest() == digest, '索引中原文校验失败')
        return data.decode('utf-8')

    def identity(self, pid):
        row = self.db.execute('SELECT * FROM pages WHERE pid=?', (pid,)).fetchone()
        rev = row['rev']
        return dict(pageid=pid, title=row['title'], ns=row['ns'], revid=rev, timestamp=row['edited'],
                    version=row['version'] or None, flags=json.loads(row['flags']), lines=row['lines'],
                    sha256=row['digest'], object=row['object'], url=SITE+'/index.php?oldid='+str(rev))

    def describe(self, pid, *, anchor='', follow=True, via=None, data=None):
        target, fragment, chain, error = self.t.routes[pid] if follow else (pid, '', [], '')
        if target is None:
            target = pid
        info = self.identity(target)
        if info['ns'] not in SPACES:
            info['archive'] = 'supplement'
        if via:
            info['matched_name'] = via
        if chain:
            info['redirects'] = [dict(title=self.t.titles[i], pageid=i, target=self.t.redirects[i],
                                      revid=self.identity(i)['revid']) for i in chain]
        if error:
            info['flags'].append(error+'，显示重定向原文')
        if not follow and pid in self.t.redirects:
            info['redirect_to'] = self.t.redirects[pid]
        if anchor or fragment:
            fragment = anchor or fragment
            info['fragment'] = fragment
            if not error:
                position = locate(data if data is not None else self.read(target), fragment)
                info['fragment_line'] = position
                if position is None:
                    entry = describe_match(self.db, target, fragment)
                    if entry:
                        info['entry'] = entry
                        if entry['kind'] == 'html':
                            info['flags'].append('已核对网页表格行，原文不含该行')
                        else:
                            info['flags'].append('找到对应记录，未证实网页锚点')
                    else:
                        info['flags'].append('原跳转锚点未定位')
                if position is not None or info.get('entry', {}).get('kind') == 'html':
                    info['url'] += '#' + quote(title_key(fragment).replace(' ', '_'), safe='')
        if follow and not anchor and not info.get('entry') and (error or (fragment and not info.get('fragment_line'))):
            row = self.db.execute('SELECT data FROM reviews WHERE pid=?', (pid,)).fetchone()
            if row:
                info['related'] = unpack(row[0])
        return info

    def related(self, pid, mode):
        if mode == 'aliases':
            names = []
            for source in self.t.redirects:
                target, anchor, chain, _ = self.t.routes[source]
                if target == pid:
                    names.append(dict(title=self.t.titles[source], pageid=source, fragment=anchor,
                                      hops=len(chain), kind='重定向'))
            for name, kind in json.loads(self.db.execute('SELECT names FROM pages WHERE pid=?', (pid,)).fetchone()[0]):
                names.append(dict(title=name, kind=kind))
            return sorted(names, key=lambda v: (v['kind']=='重定向', v['title']))
        if mode == 'links':
            rows = self.db.execute('SELECT dest,resolved,line,kind,fragment FROM edges WHERE src=? ORDER BY line', (pid,))
        else:
            rows = self.db.execute('''SELECT p.title,e.src,e.line,e.kind,e.fragment FROM edges e
                JOIN pages p ON p.pid=e.src WHERE e.resolved=? ORDER BY p.title,e.line''', (pid,))
        result, seen = [], set()
        for title, other, line, kind, fragment in rows:
            if (title, fragment) in seen:
                continue
            seen.add((title, fragment))
            result.append(dict(title=title, pageid=other, line=line, kind=kind, fragment=fragment,
                               resolved_title=self.t.titles.get(other)))
        return result

    def fields(self, pid):
        return [dict(row) for row in self.db.execute(
            'SELECT name AS key,value,line,end FROM fields WHERE pid=? ORDER BY line', (pid,))]

    def matching_fields(self, filters):
        """Each filter must match an actual field on the same page. No SQL/regex in user values."""
        result = None
        for raw in filters:
            match = re.fullmatch(r'([^=~]{1,60})([=~])(.{1,200})', raw)
            require(match and normalize(match[1]) and normalize(match[3]), '字段条件格式为 等级=LV 或 结构数据~线圈')
            key, op, val = normalize(match[1]), match[2], normalize(match[3])
            hits = defaultdict(list)
            if op == '=':
                keys = [key] + [prefix+'-'+key for prefix in ('属性', '索引', '信息', '结构', '控制')]
                predicate = 'key IN ('+','.join('?'*len(keys))+') AND val=?'
                params = [*keys, val]
            else:
                predicate, params = 'instr(key,?) AND instr(val,?)', [key, val]
            for row in self.db.execute(
                    'SELECT pid,name AS key,value,line,end FROM fields WHERE '+predicate+' ORDER BY pid,line', params):
                hits[row['pid']].append(dict(row))
            if result is None:
                result = hits
            else:
                result = {pid: vals+hits[pid] for pid, vals in result.items() if pid in hits}
        return result

    def page(self, args):
        via, anchor = None, ''
        if args.pageid is not None:
            pid = args.pageid
            require(pid in self.t.titles, f'未收录页面 ID {pid}')
        else:
            title, _, anchor = args.page.partition('#')
            pid, via = self.resolve(title)
        info = self.describe(pid, anchor=anchor, follow=not args.no_follow, via=via)
        pid = info['pageid']
        data = self.read(pid)
        mode = args.mode
        if mode:
            if mode == 'toc':
                items = data['sections']
            elif mode == 'fields':
                items = [r for r in self.fields(pid) if not args.field or normalize(args.field) in normalize(r['key'])]
            else:
                items = self.related(pid, mode)
            return dict(mode=mode, page=info, total=len(items), offset=args.offset,
                        results=items[args.offset:args.offset+(args.limit or 30)])
        if args.query:
            return self.within(info, data, args)
        return self.excerpt(info, args, data)

    def _records(self, pid=None):
        """Read the same revision-bound records for page-local and global searches."""
        sql = 'SELECT pid,fragment,data FROM evidence'
        params = ()
        if pid is not None:
            sql += ' WHERE pid=?'
            params = (pid,)
        for page, key, packed in self.db.execute(sql+' ORDER BY pid,fragment', params):
            item = unpack(packed)
            yield page, key, item, normalize(key+' '+item['text'])

    def within(self, info, data, args):
        """Page-local hits are independently addressable, even on very long guides."""
        query = ' '.join(args.query).strip()
        words = normalize(query).split()
        require(words and len(words) <= 12 and len(query) <= 200, '请使用 1–12 个词，至多 200 字')
        lines = data['lines']
        if args.raw:
            lines = self.raw(info['pageid'], info['sha256']).split('\n')
        headings = {s['start']: s['name'] for s in data['sections']} if not args.raw else {}
        hits = []
        for n, line in enumerate(lines, 1):
            value = normalize(headings.get(n, '')+' '+line)
            if all(word in value for word in words):
                section = section_for(data, n)
                hits.append(dict(line=n, end=n, section=section['name'] if section else '',
                                 snippet=clip(line or headings.get(n, ''), words)))
        if not args.raw:
            # Search table text without ever presenting a generated row as a source line.
            extra = []
            for _, key, item, value in self._records(info['pageid']):
                if all(word in value for word in words):
                    extra.append(dict(fragment=key, kind=item['kind'], line=None, end=None,
                                      section=item['label'], snippet=record_snippet(item['text'], words)))
            exact = [row for row in extra if title_key(row['fragment']) == title_key(query)]
            hits = exact + hits + [row for row in extra if row not in exact]
        if args.show:
            index = args.show+args.offset-1
            require(index < len(hits), f'本页仅命中 {len(hits)} 条')
            if hits[index].get('fragment'):
                focus = self.describe(info['pageid'], anchor=hits[index]['fragment'], data=data)
                return self.excerpt(focus, args, data)
            return self.excerpt(info, args, data, focus=hits[index]['line'])
        return dict(mode='within', page=info, total=len(hits), offset=args.offset, query=query,
                    results=hits[args.offset:args.offset+(args.limit or 8)])

    def excerpt(self, info, args, data, *, focus=None):
        raw = args.raw or 'redirect_to' in info or info['pageid'] in self.t.redirects
        lines = self.raw(info['pageid'], info['sha256']).split('\n') if raw else data['lines']
        start, end = 1, len(lines)
        if args.lines:
            start, end = args.lines
            require(start <= len(lines), f'起始行超过全文长度 {len(lines)}')
            end = min(end, len(lines))
        elif args.section:
            key = args.section
            matches = [s for s in data['sections'] if str(s['number']) == key] if key.isdecimal() else [
                s for s in data['sections'] if normalize(s['name']) == normalize(key)]
            if not matches and not key.isdecimal():
                matches = [s for s in data['sections'] if normalize(key) in normalize(s['name'])]
            require(matches, '未找到章节，使用 --toc 查看章节编号')
            if len(matches) > 1:
                raise ValueError('有多个同名或相近章节，请用 --section 编号：' +
                                 '、'.join(f"{s['number']} {s['name']}" for s in matches[:10]))
            start, end = matches[0]['start'], matches[0]['end']
        elif focus and not args.full:
            start, end = max(1, focus-3), min(end, focus+8)
            # Long preambles must not push the hit past the output limit.
            while start < focus and sum(len(s)+1 for s in lines[start-1:focus]) > args.chars:
                start += 1
        elif not args.full:
            if info.get('fragment_line'):
                start = info['fragment_line']
                section = section_for(data, start)
                if section:
                    end = section['end']
            elif not raw and info.get('entry', {}).get('line'):
                start = info['entry']['line']
                end = min(end, max(start, info['entry'].get('detail_line', start)) + 2)
            elif not raw and info.get('related', {}).get('reference', {}).get('pageid') == info['pageid']:
                start = info['related']['reference'].get('line', intro(data))
            elif not raw:
                start = intro(data)
        end = min(end, len(lines))
        selected = section_for(data, start)
        if not args.full and not args.lines:
            end = min(end, start+39)
        value = '\n'.join(lines[start-1:end])
        partial = False
        if not args.full and len(value) > args.chars:
            stop = value.rfind('\n', 0, args.chars+1)
            if stop < 1:
                stop = args.chars
                partial = True
            value = value[:stop]
            end = start+value.count('\n')
        return dict(mode='raw' if raw else 'read', page=info, section=selected['name'] if selected else '',
                    start=start, end=end, partial_line=partial, more=end<len(lines) or partial, text=value)


    def _variants(self, token, spelling):
        variants = [token]
        matches = self._labels(spelling)
        # A fragment is narrower than its parent, e.g. 超频 → 升压、超频与并行#超频.
        resolved = {self.t.routes[p][:2] for p, _, kind in matches
                    if kind in ('重定向', '属性-英文缩写', '属性-俗称', '别称')}
        if len(resolved) == 1:
            target, fragment = next(iter(resolved))
            if target and not fragment:
                canonical = normalize(self.t.titles[target])
                if canonical != token:
                    variants.append(canonical)
        return variants

    def _name_hits(self, variants, spelling):
        scores = {}
        exact = self._labels(spelling)
        for key, entries in self.t.names.items():
            for idx, term in enumerate(variants):
                if term not in key:
                    continue
                for src, name, kind in entries:
                    if self._weak(name, kind) and (src, name, kind) not in exact:
                        continue
                    target = self.t.routes[src][0] or src
                    base = {'标题': 120, '重定向': 90, '属性-英文维基': 78}.get(kind, 54)
                    if term == key:
                        base += 370
                        if idx == 0 and title_key(spelling) == title_key(name):
                            base += 45
                    elif key.endswith('/'+term) or key.endswith(':'+term):
                        base += 110
                    elif key.startswith(term):
                        base += 28
                    base -= idx*50 + min(len(key)-len(term), 28)
                    if target not in scores or base > scores[target][0]:
                        scores[target] = (base, src, name, kind)
        return scores

    def _body_candidates(self, variants):
        candidates = set()
        for term in variants:
            tokens = grams(term, query=True)
            if not tokens:
                continue
            match = ' AND '.join('"'+token+'"' for token in sorted(tokens)[:64])
            candidates.update(row[0] for row in self.db.execute('SELECT rowid FROM terms WHERE terms MATCH ?', (match,)))
        return candidates

    def _record_hits(self, groups, names):
        """Require all terms outside the page title to match ONE record or its own redirect."""
        best = {}
        counts = defaultdict(int)
        terms = [v for group in groups for v in group]
        for pid, key, item, value in self._records():
            via = None
            score = 0
            targeted = False
            for i, (variants, hits) in enumerate(zip(groups, names)):
                hit = hits.get(pid)
                in_record = any(term in value for term in variants)
                if hit and hit[3] == '重定向' and title_key(self.t.routes[hit[1]][1]) == key:
                    via = max(via, hit) if via else hit
                    targeted = True
                elif not hit or hit[3] != '标题':
                    if not in_record:
                        break
                    hit = None
                    targeted = True
                score += hit[0] if hit else 26
                if not i and hit and hit[0] >= 400:
                    score += 115
                if in_record:
                    score += 9
                    if normalize(key) == variants[0]:
                        score += 55
            else:
                # A page title alone must not select an arbitrary row from the page.
                if not targeted:
                    continue
                counts[pid] += 1
                if pid not in best or score > best[pid][0]:
                    found = dict(line=None, end=None, section=item['label'], section_id=None,
                                 snippet=record_snippet(item['text'], terms), record_fragment=key)
                    best[pid] = (score, pid, via or (0, pid, self.t.titles[pid], '标题'), found)
        for pid, count in counts.items():
            best[pid][3]['matched_records'] = count
        return best

    def _rank(self, pid, data, groups, names, phrase, original, titles_only):
        present = [hits.get(pid) for hits in names]
        # A target title can qualify one alias. Two unrelated aliases cannot qualify each other.
        alias = max((hit for hit in present if hit and hit[3] != '标题'), default=None)
        if alias:
            present = [hit if not hit or hit[3] == '标题' or hit[1:3] == alias[1:3] else None
                       for hit in present]
        needed = {i for i, hit in enumerate(present) if not hit}
        if needed and titles_only:
            return None
        primary = self.t.titles[pid]
        via = alias or max((hit for hit in present if hit), default=None)
        score = sum(hit[0] for hit in present if hit)
        if present[0] and present[0][0] >= 400:
            score += 115
        if len(groups) > 1:
            compact = ''.join(g[0] for g in groups)
            expanded = ''.join(g[-1] for g in groups)
            short_title = normalize(primary).replace(' ', '')
            leaf = short_title.rpartition('/')[-1]
            if len(groups) == 2 and leaf in groups[1] and any(
                    short_title.endswith(term+'/'+leaf) for term in groups[0]):
                score += 640
            if short_title in (compact, expanded):
                score += 780
            elif short_title.endswith((compact, expanded)):
                score += 225
        if phrase == normalize(primary):
            score += 1100 + 20*int(primary == original)
        elif phrase in normalize(primary):
            score += 190
        for src, name, kind in self._labels(original):
            if (self.t.routes[src][0] or src) == pid:
                s = {'重定向': 950, '属性-英文维基': 790}.get(kind, 750) + 20*int(name == original)
                if kind == '标题':
                    s = 1100
                via = max(via, (s, src, name, kind)) if via else (s, src, name, kind)
        if via and via[0] >= 750:
            score += via[0]
        # Penalize historical changelogs for generic queries, keep them directly addressable.
        if primary.startswith(('版本/', 'Changelog:', 'Manifest:')) and phrase not in normalize(primary):
            score -= 130
        if re.search(r'/(?:历史|\d+\.\d+\.\d+)', primary) and phrase not in normalize(primary):
            score -= 55
        best, line, coverage = -1, None, set()
        direct_anchor = None
        if via and via[1] != pid:
            fragment = self.t.routes[via[1]][1]
            if fragment and via[0] >= 400:
                direct_anchor = locate(data, fragment)
        # For an exact title or redirect, show the introduction/target, not a navigation link.
        if not titles_only and (needed or not via or via[0] < 400):
            headings = {s['start']: s['name'] for s in data['sections']}
            for n, text in enumerate(data['lines'], 1):
                title = headings.get(n, '')
                value = normalize((title+' '+text) if title else text)
                if not value:
                    continue
                matched = {i for i, variants in enumerate(groups) if any(t in value for t in variants)}
                if not matched:
                    continue
                coverage.update(matched)
                local = 26*len(matched & needed) + 7*len(matched)
                if phrase in value:
                    local += 22
                if title and any(t in normalize(title) for group in groups for t in group):
                    local += 52
                if value.startswith(('索引-', '控制-', 'guidenh页首', 'navbox')):
                    local -= 15
                if value.startswith(('信息-', '属性-')) and any(t in value.split(' =')[0] for g in groups for t in g):
                    local += 24
                if 24 <= len(value) <= 360:
                    local += 9
                if len(value) > 1000:
                    local -= 10
                if local > best:
                    best, line = local, n
            if not needed <= coverage:
                return None
            score += max(0, best)
        if needed and direct_anchor:
            # This is a keyword match elsewhere on the target, not necessarily the alias section.
            focus_section = section_for(data, direct_anchor)
            if line and focus_section and not focus_section['start'] <= line <= focus_section['end']:
                via = None
        if not needed and direct_anchor:
            line = direct_anchor
        line = line or intro(data)
        if not via or via[3] == '标题':
            via = (0, pid, primary, '标题')
        result = snippet(data, line, [v for group in groups for v in group])
        return (score, pid, via, result)

    def search(self, args):
        original = ' '.join(args.query).strip()
        phrase = normalize(original)
        require((not args.query and args.where) or (phrase and len(phrase) <= 200 and WORDS.search(phrase)), '请输入 1–200 字的标题或关键词')
        words = list(dict.fromkeys(phrase.split()))
        require(len(words) <= 12, '一次最多 12 个检索词')
        if len(words) == 1 and len(phrase) >= 4 and phrase not in self.t.names and not (args.titles or args.literal):
            for k in range(len(phrase)-2, 1, -1):
                prefix = phrase[:k]
                if prefix in self.t.names and any(kind in ('标题','重定向','属性-俗称','属性-英文缩写')
                                                  for _, _, kind in self.t.names[prefix]):
                    if WORDS.search(phrase[k:]):
                        words = [prefix, phrase[k:]]
                        break
        spelling = {normalize(s):s for s in original.split()}
        if len(words) == 2 and ' ' not in phrase:
            spelling = dict(zip(words, [original[:len(words[0])], original[len(words[0]):]]))
        groups = [[w] if args.literal else self._variants(w, spelling.get(w,w)) for w in words]
        names = [self._name_hits(group, spelling.get(w,w)) for w, group in zip(words, groups)]
        candidates = set(self.t.titles)
        for group, hits in zip(groups, names):
            ids = set(hits)
            if not args.titles:
                ids.update(self._body_candidates(group))
            candidates.intersection_update(ids)
        records = self._record_hits(groups, names) if groups and not args.titles else {}
        candidates.update(records)
        if args.ns is not None:
            candidates = {i for i in candidates if self.t.ns[i] == args.ns}
        if args.version:
            candidates.intersection_update(x[0] for x in self.db.execute(
                'SELECT pid FROM pages WHERE version=?', (args.version,)))
        evidence = self.matching_fields(args.where)
        if evidence is not None:
            candidates.intersection_update(evidence)
        ranked = []
        selected = sorted(candidates)
        if not groups:
            for pid in selected:
                first = evidence[pid][0]
                ranked.append((0, pid, (0, pid, self.t.titles[pid], '标题'),
                               dict(line=first['line'], end=first['end'], section='字段', section_id=None,
                                    snippet=clip(first['key']+' = '+first['value']))))
            selected = []
        for i in range(0, len(selected), 500):
            ids = selected[i:i+500]
            query = 'SELECT pid,data FROM reading WHERE pid IN ('+','.join('?'*len(ids))+')'
            for pid, compressed in self.db.execute(query, ids):
                result = self._rank(pid, unpack(compressed), groups, names, phrase, original, args.titles)
                if pid in records:
                    row = records[pid]
                    if not result or row[0] > result[0]:
                        result = row
                    elif row[2][1] != pid and row[2][1] == result[2][1]:
                        # Preserve exact-name priority, but cite the row, not the page introduction.
                        result = (*result[:3], row[3])
                if result:
                    ranked.append(result)
        ranked.sort(key=lambda rank: (-rank[0], len(self.t.titles[rank[1]]), self.t.titles[rank[1]]))
        start = args.offset
        limit = args.limit or 5
        if args.show:
            start += args.show-1
            require(start < len(ranked), f'没有该序号，共命中 {len(ranked)} 页')
            limit = 1
        results = []
        for score, pid, via, found in ranked[start:start+limit]:
            _, src, name, kind = via
            label = None if kind == '标题' else dict(name=name, kind=kind)
            result = self.describe(src, via=label, anchor=found.pop('record_fragment', ''))
            if args.show:
                if 'matched_records' in found:
                    result['matched_records'] = found['matched_records']
                return self.excerpt(result, args, self.read(pid), focus=found['line'])
            if evidence is not None:
                result['matched_fields'] = evidence[pid]
            results.append(dict(result, **found))
        return dict(mode='search', query=original, where=args.where, terms=groups, total=len(ranked), offset=start, results=results)


WORDS = re.compile(r'[^\W_]')


def arguments(argv):
    p = wiki_privacy.Parser(description='本地 GTNH Wiki。空格组合检索词，输出修订号与原文行号。')
    p.add_argument('query', nargs='*', metavar='关键词', help='例如 EBF 线圈。加 --page 可在页内查找')
    p.add_argument('--search', metavar='关键词', help='等同于直接输入带引号的关键词')
    p.add_argument('--store', type=Path, default=DEFAULT, help='原文归档根目录')
    p.add_argument('--json', action='store_true', help='结构化输出')
    p.add_argument('--no-refresh', action='store_true', help='严格只读，索引过期时报错')
    p.add_argument('--limit', type=int, help='1–100，默认搜索 5、列表 30')
    p.add_argument('--offset', type=int, default=0, help='跳过前 N 条结果')
    group = p.add_mutually_exclusive_group()
    group.add_argument('--status', action='store_true', help='索引统计')
    group.add_argument('--page', '--title', metavar='标题', help='可用别名、完整标题或 标题#章节')
    group.add_argument('--pageid', type=int, help='页面 ID')
    search = p.add_argument_group('搜索')
    search.add_argument('--where', action='append', default=[], metavar='条件', help='可重复，用 等级=LV 精确匹配或 结构数据~线圈 包含匹配')
    search.add_argument('--literal', action='store_true', help='保留查询词，不做标题拆词和别名扩展')
    search.add_argument('--titles', action='store_true', help='只匹配标题、重定向和名称字段')
    search.add_argument('--ns', type=namespace, help='目标空间，例如词条、指南、Mod、模板或编号')
    search.add_argument('--version', help='页面标注的内容版本，精确匹配')
    search.add_argument('--show', type=int, metavar='N', help='展开第 N 条结果附近的原文')
    page = p.add_argument_group('阅读')
    page.add_argument('--no-follow', action='store_true', help='保留重定向页本身')
    page.add_argument('--raw', action='store_true', help='读取原始 Wikitext，默认显示整理后的文本')
    page.add_argument('--full', action='store_true', help='取消阅读长度上限（可能很长）')
    page.add_argument('--chars', type=int, default=2200, help='阅读字数上限，默认 2200')
    mode = page.add_mutually_exclusive_group()
    mode.add_argument('--lines', type=line_range, help='原始行号，如 9:12')
    mode.add_argument('--section', help='章节编号或名称')
    mode.add_argument('--field', metavar='字段名', help='按字段名筛选，如 结构数据、阶段、配方池')
    for key, label in [('toc','章节目录'), ('fields','属性与结构字段'), ('aliases','别名及重定向'),
                       ('links','站内引用'), ('backlinks','哪些页提及本页')]:
        mode.add_argument('--'+key, action='store_const', dest='mode', const=key, help=label)
    args = p.parse_args(argv)
    if args.field is not None:
        args.mode = 'fields'
    if args.search is not None:
        if args.query:
            p.usage_error('直接输入关键词或使用 --search，二选一')
        args.query = [args.search]
    reading = args.page is not None or args.pageid is not None
    if len(args.where) > 8 or (args.where and (args.status or reading)):
        p.usage_error('--where 仅用于全库检索，每次最多 8 个条件')
    if not (args.status or reading or args.query or args.where):
        p.usage_error('需要关键词、--page、--pageid 或 --status')
    if (args.mode or args.lines or args.section is not None or args.no_follow) and (not reading or args.query):
        p.usage_error('目录、字段、链接、行号和章节选项需要单独指定 --page 或 --pageid')
    if args.show is not None and (not (args.query or args.where) or args.show < 1):
        p.usage_error('--show 需要检索词和从 1 开始的序号')
    if args.raw and not ((reading and not args.mode) or args.show):
        p.usage_error('--raw 需要指定阅读页或 --show')
    if args.full and not ((reading and not args.mode and not args.query) or args.show):
        p.usage_error('--full 需要指定阅读页或 --show')
    if (args.ns is not None or args.version or args.titles or args.literal) and (not (args.query or args.where) or reading):
        p.usage_error('--ns、--version、--titles 和 --literal 用于全库检索')
    if args.status and args.query:
        p.usage_error('--status 不接受检索词')
    if args.offset < 0 or (args.limit is not None and not 1 <= args.limit <= 100) or args.chars <= 0:
        p.usage_error('请检查 --limit、--offset 和 --chars 的范围')
    return args


def run(args):
    db, record = open_index(args.store, refresh=not args.no_refresh)
    with closing(db):
        if args.status:
            return dict(mode='status', **record)
        library = Library(db)
        if args.page is not None or args.pageid is not None:
            result = library.page(args)
        else:
            result = library.search(args)
        return dict(snapshot=record['view']['snapshot'], **result)


def label(page):
    route = [r['title'] for r in page.get('redirects', [])]
    if route and route[-1] == page['title']:
        route = []
    title = ' → '.join([*route, page['title']])
    if page.get('fragment'):
        title += '#' + page['fragment']
    match = page.get('matched_name')
    if match and not route and match['name'] != page['title']:
        title += f"（{match['kind']} {match['name']}）"
    return title


def cite(page):
    return ' · '.join([f"标注版本 {page['version'] or '未注明'}", f"修订 {page['revid']}",
                       page['timestamp'][:10], *page['flags']])


def print_evidence(page, *, brief=False, snippet=None):
    entry = page.get('entry')
    if entry:
        if 'source' in entry:
            source = entry['source']
            where = f"{source['title']} 第 {entry['row']} 行 · {source['url']}"
        elif entry['kind'] == 'html':
            where = '保存的网页 · 表内第 '+str(entry['row'])+' 行（含表头）'
        else:
            where = f"原文 L{entry['line']}"
            if 'position' in entry:
                where += f" · {entry['key']} 第 {entry['position']} 项"
            if 'detail_line' in entry:
                where += f" · 说明 L{entry['detail_line']}"
        print(f"   {entry['label']}　{where}")
        excerpt = snippet or clip(entry['text'], length=180 if brief else 1600)
        print('   '+excerpt.replace('\n', '\n   '))
        if page.get('matched_records', 0) > 1:
            print(f"   本页共匹配 {page['matched_records']} 条补充记录，显示其中一条。"
                  f"用 --page \"{page['title']}\" 加记录关键词逐条查看。")
    if page.get('related'):
        note = page['related']
        ref = note['reference']
        mark = f"L{ref['line']}" if 'line' in ref else '#'+ref['fragment']
        grade = '相关资料' if note['confidence']=='strong' else '待核候选'
        print(f"   {grade}　{ref['title']} {mark} · {ref['url']}")
        print('   '+note['reason'])
        if not brief:
            print('   '+clip(ref['example'], length=360).replace('\n', '\n   '))
        if 'machine' in ref:
            extra = ref['machine']
            print(f"   对照机器表 · {extra['family']} · {extra['tier']} · {extra['item']} · {extra['url']}")


def output(result):
    mode = result['mode']
    if mode == 'status':
        c = result['counts']
        print(f"本地 Wiki · {result['view']['snapshot']} · {c['pages']:,} 页")
        print(f"正文 {c['articles']:,}　重定向 {c['redirects']:,}（可达目标 {c['resolved_redirects']:,}）"
              f"　补充原件 {c['supplemental_pages']:,}")
        if c['stale_tables'] or c['stale_reviews']:
            print(f"已停用过期证据　表格 {c['stale_tables']} 页、复核建议 {c['stale_reviews']} 条")
        print(f"章节 {c['sections']:,}　字段 {c['fields']:,}　引用 {c['edges']:,}　标注版本 {c['versioned']:,} 页")
        return
    print(f"GTNH 中文 Wiki · 本地快照 {result['snapshot']}")
    if mode == 'search':
        print(f"共匹配 {result['total']} 页　按目标页去重")
        for i, r in enumerate(result['results'], result['offset']+1):
            if r['line'] is None:
                print(f"{i}. {label(r)}")
                print_evidence(r, brief=True, snippet=r['snippet'])
            else:
                section = ' › '+r['section'] if r['section'] else ''
                span = f"L{r['line']}" if r['line'] == r['end'] else f"L{r['line']}–{r['end']}"
                print(f"{i}. {label(r)}{section}　{span}")
                print_evidence(r, brief=True)
                print('   '+(r['snippet'] or '〔本段无可提取文本〕'))
            if 'matched_fields' in r and (result['query'] or len(r['matched_fields'])>1):
                print('   '+' · '.join(f"L{f['line']} {f['key']}={clip(f['value'], length=70)}"
                                        for f in r['matched_fields'][:8]))
            print(f"   {cite(r)} · {r['url']}")
        if result['results']:
            print('用 --show N 展开，或 --page "标题" --toc 查看章节。')
        else:
            print('可拆短关键词、去掉筛选条件或检查 --offset。')
        return
    page = result['page']
    print(f"{label(page)}　·　{cite(page)}")
    print(f"页面 {page['pageid']} · {page['url']}")
    if mode != 'raw' or 'related' in page:
        print_evidence(page)
    if mode in ('raw', 'read'):
        print(f"{'原文' if mode=='raw' else '阅读文本'}　L{result['start']}–{result['end']} / {page['lines']}　{result['section']}")
        for number, line in enumerate(result['text'].split('\n'), result['start']):
            if line.strip() or mode == 'raw' or result['start'] == result['end']:
                print(f'L{number}  {line}')
        if result['partial_line']:
            print('〔本行截断，加 --full 或提高 --chars 查看〕')
        elif result['more']:
            print(f"〔后续从第 {result['end']+1} 行开始，使用 --lines 或 --toc 定位〕")
        return
    print(f"共 {result['total']} 项")
    for r in result['results']:
        if mode == 'within':
            location = r.get('fragment') or f"L{r['line']}"
            print(f"{location}　{r['section']}　{r['snippet']}")
        elif mode == 'toc':
            print(f"{r['number']:>3}  L{r['start']}–{r['end']}  {'  '*(r['level']-1)}{r['name']}")
        elif mode == 'fields':
            print(f"L{r['line']}　{r['key']}　{clip(r['value'], length=320)}")
        else:
            line = f"L{r['line']}　" if 'line' in r else ''
            arrow = ''
            if mode == 'links' and r['resolved_title'] != r['title']:
                arrow = ' → '+(r['resolved_title'] or '目标未收录')
            fragment = '#'+r['fragment'] if r.get('fragment') else ''
            if fragment and mode != 'links':
                fragment = ' → '+page['title']+fragment
            print(f"{line}{r['title']}{fragment}{arrow}　· {r['kind']}")
    next_offset = result['offset']+len(result['results'])
    if next_offset < result['total']:
        print(f"继续查看请加 --offset {next_offset}")


def main(argv=None):
    args = arguments(argv)
    try:
        result = run(args)
        if args.json:
            print(json.dumps(result, ensure_ascii=False, separators=(',', ':')))
        else:
            output(result)
    except READ_ERRORS as error:
        if args.json:
            print(json.dumps(dict(error=wiki_privacy.diagnostic(error)), ensure_ascii=False))
        else:
            print(f'wiki_query: {wiki_privacy.diagnostic(error)}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
