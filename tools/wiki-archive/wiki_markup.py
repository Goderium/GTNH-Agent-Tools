"""Conservative, line-aligned reading view of the GTNH wiki. Never expand or run code."""
import html
import re
import unicodedata

from raw_pages import title_key

REDIRECT = re.compile(r'^\s*#(?:redirect|重定向|重新導向|重新定向|重定向至)\s*[:：]?\s*\[\[([^|\]\n]+)', re.I)
COMMENT = re.compile(r'<!--.*?(?:-->|\Z)', re.S)
HEADING = re.compile(r'^\s*(={1,6})\s*([^=].*?)\s*\1\s*$')
FIELD = re.compile(r'^\s*\|\s*((?:索引|属性|信息|章节|控制|结构)-[^|={}\n]{1,48}?)\s*=\s*(.*)$')
LINK = re.compile(r'\[\[([^\[\]|\n]+)(?:\|([^\[\]\n]*))?\]\]')
TEMPLATE = re.compile(r'\{\{([^{}\n]*)\}\}')
EXTERNAL = re.compile(r'\[https?://[^\s\]]+(?:\s+([^\]\n]*))?\]', re.I)
TAG = re.compile(r'</?[a-zA-Z][\w:-]*(?:\s+[^<>]*?)?\s*/?>')
DISPLAY_TITLE = re.compile(r'{{\s*DISPLAYTITLE\s*:([^{}|\n]+)}}', re.I)
VERSION = re.compile(r'{{\s*Version\s*\|\s*([^{}|\n]{1,64})\s*(?:\||}})', re.I)
ANCHOR = re.compile(r'(?:\bid\s*=\s*["\']([^"\']+)["\']|{{\s*anchor\s*\|([^{}]+)}})', re.I)
PROTECTED = re.compile(r'<(syntaxhighlight|nowiki|pre|source)\b[^>]*>', re.I)
SKIP_LINK = re.compile(r'^(?:文件|图像|图片|分类|特殊|模板|用户|讨论|file|image|category|help|special|template|user|https?)\s*:', re.I)
LABELS = {'属性-英文缩写', '属性-英文名', '属性-英文维基', '属性-俗称', '别称', '索引-主关联', '索引-副关联'}
TARGET_TEMPLATES = {'主条目', '查看更多', 'main', '另见'}
HEADER_FIELD = re.compile(r'^\s*\|\s*(名称|版本|类型|别称|出现阶段|相关机器|重要原料|重要产物|量子操纵者等级)\s*=\s*(.*)$')
INLINE_FIELD = re.compile(r'\|((?:索引|属性|信息|结构)-[^|=\n{}]+)=([^|{}\n]+)')
GUIDE_VERSION = re.compile(r'\{\{教程\|[^\n{}]*\|(?:版本=)?(v?\d+\.\d+[^|{}\n]{0,25})\s*}}')
SPACE = re.compile(r'[\s_]+')
STRUCTURE = ('信息-尺寸', '结构-', '信息-结构数据', '信息-允许投影仪')


def normalize(value):
    """Fold search strings, never use this key as the identity of a page."""
    return SPACE.sub(' ', unicodedata.normalize('NFKC', value).casefold()).strip()


def locate(data, name):
    """Return an exact heading/explicit anchor only. Never guess a dynamic anchor."""
    anchor = title_key(name)
    if anchor in data['anchors']:
        return data['anchors'][anchor]
    for s in data['sections']:
        if title_key(s['name']) == anchor:
            return s['start']
    for s in data['sections']:
        if normalize(s['name']) == normalize(anchor):
            return s['start']
    return None


def destination(value):
    name, _, anchor = html.unescape(value).strip().lstrip(':').partition('#')
    return title_key(name), title_key(anchor)


def _label(m):
    target, _, fragment = m[1].lstrip(':').partition('#')
    if target.lower().startswith(('file:', 'image:', '文件:', '图像:', '图片:')):
        return ''
    return m[2] or target or fragment


def _template(m, title):
    name, *args = [x.strip() for x in m[1].split('|')]
    key = name.casefold()
    if key == 'subpagename':
        return title.split(':', 1)[-1].rsplit('/', 1)[-1]
    if key in ('pagename', 'fullpagename'):
        return title if key == 'fullpagename' else title.split(':', 1)[-1]
    if key.startswith('displaytitle:'):
        return name.split(':', 1)[1]
    if key.startswith('#invoke:'):
        return '〔模块未展开：' + name.split(':', 1)[1] + '〕'
    if key == '!':
        return '|'
    if key == 'anchor' or key.startswith(('navbox', 'sidebar')):
        return ''
    if key in {'item', '物品', 'dbicon', '阶段', 'key', 'math', 'mcolor', 'color', 'nowrap', 'link'}:
        values = [v for v in args if '=' not in v or re.match(r'^\d+=', v)]
        if key in ('item', '物品'):
            values = [v for v in values if v.casefold() not in ('nolink', 'noabbr', 'selflink', 'onlink')]
        values = [re.sub(r'^\d+=', '', v) for v in values]
        if values:
            return values[-1] if key in ('color', 'mcolor') else ' '.join(values)
    if key in ('version', 'versionlabel'):
        name = '版本'
    if key in ('aigc', '警告提醒', '过时'):
        return '〔' + ' · '.join([name, *args]) + '〕'
    return ' · '.join(x for x in [name, *args] if x)


def readable(line, title):
    """Lossy display only. Unrecognised template parameters stay searchable."""
    if not line:
        return ''
    if '<' in line:
        line = re.sub(r'<ref\b[^>]*/>', '', line, flags=re.I)
        line = re.sub(r'<ref\b[^>]*>', '〔注：', line, flags=re.I)
        line = re.sub(r'</ref\s*>', '〕', line, flags=re.I)
        line = re.sub(r'<sup\b[^>]*>', '^', line, flags=re.I)
        line = re.sub(r'<sub\b[^>]*>', '_', line, flags=re.I)
        line = re.sub(r'</?(?:td|th|tr|br|li)\b[^>]*>', ' ', line, flags=re.I)
        line = TAG.sub('', line)
    if '[' in line or '{' in line:
        for _ in range(5):
            old = line
            line = LINK.sub(_label, line)
            line = TEMPLATE.sub(lambda m: _template(m, title), line)
            if line == old or ('[[' not in line and '{{' not in line):
                break
        line = EXTERNAL.sub(lambda m: m[1] or m[0][1:-1], line)
    line = line.replace("'''", '').replace("''", '')
    line = re.sub(r'^\s*\{\{(?:条目/|DatabaseWrapper\b|GuideNH页首\b).*$', '', line)
    line = re.sub(r'^\s*(?:\}\}|\{\||\|\}|\|-|__\w+__)\s*$', '', line)
    line = re.sub(r'^\s*(?:\{\{|[|!]+(?!=))\s*', '', line)
    line = line.removesuffix('}}').replace('||', ' · ').replace('!!', ' · ')
    return ' '.join(html.unescape(line).split())


def _links(line, number):
    for match in LINK.finditer(line):
        name, anchor = destination(match[1])
        if name and not SKIP_LINK.match(name) and '{' not in name:
            yield name, anchor, number, '链接'
    for match in TEMPLATE.finditer(line):
        name, *args = [part.strip() for part in match[1].split('|')]
        if name.casefold() in TARGET_TEMPLATES or name.casefold() in ('item', '物品'):
            if name.casefold() in ('item', '物品'):
                explicit = [v.split('=', 1)[1] for v in args if v.casefold().startswith('link=')]
                args = explicit[:1] or args[:1]
            for arg in args:
                arg = re.sub(r'^\d+=', '', arg)
                dest, anchor = destination(arg)
                if dest and '=' not in arg and '[' not in arg and not SKIP_LINK.match(dest):
                    yield dest, anchor, number, name


def redirect_target(raw):
    match = REDIRECT.match(COMMENT.sub('', raw) if '<!--' in raw else raw)
    return match[1].strip() if match else None


def parse(title, raw):
    """Return searchable metadata and a reading view with 1:1 raw line numbers."""
    source = COMMENT.sub(lambda m: '\n' * m[0].count('\n'), raw)
    info = dict(target=redirect_target(source), names=[], version='', flags=[])
    lines = source.split('\n')
    headings, fields, links, anchors, display = [], [], [], {}, []
    article = dict(lines=display, sections=headings, fields=fields, links=links, anchors=anchors)
    if info['target'] is not None:
        display.extend(lines)
        return info, article
    if not raw.strip():
        info['flags'].append('原文为空')
    for pattern, flag in ((r'{{\s*AIGC\b', 'AIGC'), (r'{{\s*#invoke:', '含未展开模块'),
                          (r'{{\s*(?:警告提醒|过时|待更新)\s*[|}]', '原页有提醒')):
        if re.search(pattern, source, re.I):
            info['flags'].append(flag)
    label = DISPLAY_TITLE.search(source)
    if label:
        info['names'].append([label[1].strip(), '显示标题'])
    # Page declarations and per-section badges carry different scopes.
    head = '\n'.join(lines[:24])
    release = re.search(r'(?m)^\|\s*版本号=([^\n|{}]+)', head)
    guide_rev = re.search(r'{{GuideNH页首\|[^\n]*?\|版本=([a-f0-9]{7,40})\b', head)
    if release and title.startswith('版本/'):
        info['version'] = release[1].strip()
    if guide_rev:
        info['flags'].append('GuideNH 修订 '+guide_rev[1])
    badges = {m[1].strip() for m in VERSION.finditer(source)}
    header = VERSION.search(head) or GUIDE_VERSION.search(head)
    if header and '=' not in header[1] and len(badges) <= 1 and '.' in header[1]:
        info['version'] = header[1].strip()
    if '历史版本' in head[:50]:
        info['flags'].append('历史版本')
    if '{{需要扩展' in source:
        info['flags'].append('需要扩展')
    if '{{消歧义页' in source:
        info['flags'].append('消歧义页')
    stack = []

    def section(start, level, name):
        while stack and stack[-1]['level'] >= level:
            stack.pop()['end'] = start - 1
        entry = dict(number=len(headings)+1, name=name, level=level, start=start, end=len(lines))
        headings.append(entry)
        stack.append(entry)

    def add_field(key, value, n, end):
        cleaned = readable(value, title)
        if key in ('索引-内容版本', '版本') and cleaned:
            info['version'] = cleaned
        if key == '索引-失效版本' and cleaned:
            info['flags'].append('标注失效版本 '+cleaned)
        if key in LABELS and cleaned and '{{#' not in value:
            for item in re.split('[、,，;；]', cleaned):
                item = item.strip()
                if 1 <= len(item) <= 128 and item != title and item not in ('无', '暂无', '未知', '-'):
                    if key != '属性-英文维基' or re.fullmatch(r"[A-Za-z0-9 &:'()_+.,/-]+", item):
                        info['names'].append([item, key])
        fields.append(dict(key=key, value=cleaned, line=n, end=end))
        return cleaned

    protect = None
    guide = False
    for n, line in enumerate(lines, 1):
        if protect:
            display.append(line)
            if protect in line.lower():
                protect = None
            continue
        tag = PROTECTED.search(line) if '<' in line else None
        if tag and not tag[0].endswith('/>') and '</'+tag[1].lower()+'>' not in line.lower():
            protect = '</'+tag[1].lower()+'>'
        if '[[' in line or '{{' in line:
            links.extend(_links(line, n))
        if 'id' in line.lower() or 'anchor' in line.lower():
            for m in ANCHOR.finditer(line):
                for key in (m[1] or m[2]).split('|'):
                    anchors.setdefault(title_key(key), n)
        heading = HEADING.match(line)
        if line.strip().startswith('{{工艺/页眉'):
            guide = True
        elif line.strip().startswith('}}'):
            guide = False
        field = FIELD.match(line) or (HEADER_FIELD.match(line) if guide else None)
        if line.startswith('{{条目/') and '|索引-' in line:
            for entry in INLINE_FIELD.finditer(line):
                add_field(entry[1], entry[2], n, n)
        if heading:
            name = readable(heading[2], title) or heading[2]
            section(n, len(heading[1]), name)
            display.append(name)
        elif field:
            key, value = field[1], field[2]
            if key.startswith('章节-') and not key.endswith('-自动生成'):
                name = key[3:]
                section(n, 1, name)
                # Templates often start the first subheading right after the '='.
                subheading = HEADING.match(value)
                if subheading:
                    label = readable(subheading[2], title) or subheading[2]
                    section(n, max(2, len(subheading[1])), label)
                    display.append(label)
                else:
                    display.append(readable(value, title))
                continue
            group = '工艺信息' if guide else '结构参数' if key.startswith(STRUCTURE) else '条目属性'
            if not stack or stack[-1]['name'] != group:
                section(n, 1, group)
            if not value and n < len(lines) and not re.match(r'^\s*(?:\||}}|=)', lines[n]):
                value = lines[n].strip()
            cleaned = add_field(key, value, n, n+int(bool(value and not field[2])))
            display.append(key + ' = ' + (cleaned if field[2] else ''))
        else:
            display.append(readable(line, title))
    if len(badges | ({info['version']} if info['version'] else set())) > 1:
        info['flags'].append('含多个版本标记，请核对所在章节')
    if raw.strip() and not any(display):
        info['flags'].append('无静态阅读文本，请查原文')
    return info, article
