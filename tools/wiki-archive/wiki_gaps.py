"""Offline redirect reconciliation. Never fetch a page or modify the original articles."""
import wiki_privacy
from collections import Counter
from contextlib import closing
from html import escape
import json
from pathlib import Path
import sys
from xml.etree.ElementTree import ParseError

if __name__ == '__main__':
    sys.dont_write_bytecode = True

from archive_store import atomic_file, encode, load_snapshot
from raw_pages import SITE, SPACES, require, title_key
import wiki
import wiki_fragments as fragments
import wiki_index as index
import wiki_supplement as supplement
from wiki_markup import destination, locate

LABELS = {**fragments.KINDS, 'static': '原文章节或锚点', 'supplement': '补充原件',
          'missing': '目标未收录', 'unresolved': '片段未定位', 'cycle': '跳转异常'}


def collect(db, record):
    titles = index.Titles(db)
    versions = dict(db.execute('SELECT pid,rev FROM pages'))
    data = {}
    issues = []
    for src in sorted(titles.redirects, key=titles.titles.get):
        target, fragment, chain, error = titles.routes[src]
        if not error and not fragment and titles.ns[target] in SPACES:
            continue
        item = dict(source=titles.titles[src], source_id=src, source_rev=versions[src],
                    original=titles.redirects[src], fragment=fragment)
        if error:
            item.update(kind='missing' if error == '目标未收录' else 'cycle',
                        target=destination(titles.redirects[chain[-1]])[0], error=error)
        else:
            item.update(target=titles.titles[target], target_id=target, target_rev=versions[target])
            if not fragment:
                item['kind'] = 'supplement'
            else:
                if target not in data:
                    data[target] = index.unpack(db.execute(
                        'SELECT data FROM reading WHERE pid=?', (target,)).fetchone()[0])
                line = locate(data[target], fragment)
                if line:
                    item.update(kind='static', line=line)
                else:
                    entry = fragments.describe_match(db, target, fragment)
                    if entry:
                        item.update(kind=entry['kind'], entry=entry)
                    else:
                        item.update(kind='unresolved')
        note = db.execute('SELECT data FROM reviews WHERE pid=?', (src,)).fetchone()
        if note and item['kind'] in ('unresolved', 'missing', 'cycle'):
            item['related'] = index.unpack(note[0])
        issues.append(item)
    return dict(format=1, snapshot=record['view']['snapshot'], index_sha256=record['sha256'],
                counts=record['counts'], by_kind=dict(Counter(r['kind'] for r in issues)),
                suggestions=dict(Counter(r['related']['confidence'] for r in issues if 'related' in r)),
                cases=issues)


def _link(name, rev, fragment=''):
    from urllib.parse import quote
    url = SITE+'/index.php?oldid='+str(rev)
    if fragment:
        url += '#'+quote(title_key(fragment).replace(' ', '_'), safe='')
    return f'<a target="_blank" rel="noopener noreferrer" href="{escape(url)}">{escape(name)}</a>'


def _explain(item):
    v = item.get('entry')
    if item['kind'] == 'static':
        return '原文 L'+str(item['line'])
    if item['kind'] == 'supplement':
        return '当前修订 '+str(item['target_rev'])
    if v:
        if v['kind'] == 'html':
            row = f"表内第 {v['row']} 行（含表头）"
            return '<details><summary>'+row+'</summary>'+escape(v['text']).replace('\n', '<br>')+'</details>'
        if v.get('source'):
            src = v['source']
            return escape(v['text'])+'<br><small>'+_link(src['title'], src['revid'])+f" · 第 {v['row']} 行</small>"
        place = f"原文 L{v['line']}"
        if v.get('detail_line'):
            place += f"、L{v['detail_line']}"
        return escape(place+' · '+v['text'][:220])
    note = item.get('related')
    if not note:
        return escape(item.get('error', '缺少可核实的对应内容'))
    ref = note['reference']
    loc = f"L{ref['line']}" if 'line' in ref else '#'+ref['fragment']
    msg = _link(ref['title'], ref['revid'], ref.get('fragment', ''))+' '+escape(loc)
    if ref.get('machine'):
        m = ref['machine']
        msg += '<br>'+_link(m['family']+' · '+m['tier']+' · '+m['item'], m['revid'])
    return msg+'<br>'+escape(note['reason'])


def report_html(report):
    cases, counts = report['cases'], report['by_kind']
    page = ['''<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>GTNH Wiki · 跳转核对</title>
<style>
*{box-sizing:border-box}body{background:#f4f6f7;margin:0;color:#193540;font:15px/1.6 "Segoe UI","Microsoft YaHei",sans-serif}
main{max-width:1260px;margin:auto;padding:30px 22px}h1{font-size:27px;line-height:1.3;margin:8px 0}
a,summary{color:#006763;text-decoration:none}summary{cursor:pointer}a:hover{text-decoration:underline}
small,.dim{color:#59707b}.metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:24px 0 16px}
.metric{border:1px solid #d6e2e4;background:#fff;border-radius:12px;padding:16px 18px}
.metric b{display:block;font-size:28px;line-height:1.3;color:#075952;font-variant-numeric:tabular-nums}
.bar{position:sticky;top:0;padding:14px 0;display:flex;gap:10px;background:#f4f6f7;align-items:center;flex-wrap:wrap}
select,input{border:1px solid #c5d6da;padding:9px;border-radius:8px;font:inherit;color:inherit;background:#fff}
input{flex:1;min-width:180px}table{width:100%;border-collapse:collapse;table-layout:fixed;background:#fff}
th,td{padding:12px 13px;border-bottom:1px solid #e1e8ea;text-align:left;vertical-align:top;overflow-wrap:anywhere}
th{background:#e5eeee;color:#294d54;font-weight:600}tr:hover td{background:#f4faf9}.pending{color:#944707}
@media(max-width:750px){.metrics{grid-template-columns:1fr 1fr}.bar{position:static}th,td{padding:7px;font-size:13px}main{padding:14px 9px}}
</style><main><small>GTNH 中文 Wiki　 /　 离线对账　 /　 ''' + escape(report['snapshot']) + '''</small>
<h1>重定向与章节定位</h1>
<p>保留原始跳转。表内行号从表头数起，原文行号从 1 数起。关联字段和机器表记录可查到对象，不能证明网站有同名锚点。相关资料和待核候选均不改变跳转目标。</p>
<div class="metrics">''']
    if report.get('scope'):
        page.append('<div style="grid-column:1/-1">'+escape(report['scope'])+'</div>')
    for label, keys in [('已接通补充原件', ['supplement']), ('可定位原文或网页锚点', ['static','html']),
                        ('能查到对应记录', ['machine','tier','field','definition']),
                        ('目标或片段待核', ['missing','cycle','unresolved'])]:
        total = sum(counts.get(k, 0) for k in keys)
        page.append(f'<div class="metric"><b>{total:,}</b>{label}</div>')
    page.append('''</div><div class="bar"><input type="search" placeholder="查标题、片段、证据或物品" aria-label="搜索">
    <select aria-label="类型"><option value="">所有类型</option><option value="pending">全部待核</option>''')
    for key, label in LABELS.items():
        if counts.get(key):
            page.append(f'<option value="{key}">{label} · {counts[key]}</option>')
    for key, text in [('strong', '相关资料'), ('possible', '待核候选')]:
        if report['suggestions'].get(key):
            page.append(f'<option value="{key}">{text} · {report["suggestions"][key]}</option>')
    page.append('''</select><span id="summary" class="dim"></span></div>
<table><thead><tr><th style="width:20%">来源页</th><th style="width:25%">原始跳转</th>
<th style="width:16%">核对结果</th><th>定位依据或阅读建议</th></tr></thead><tbody>''')
    priority = {'missing': 0, 'cycle': 1, 'unresolved': 2, 'supplement': 3}
    for item in sorted(cases, key=lambda r: (priority.get(r['kind'], 4), r['target'], r['source'])):
        kind = item['kind']
        grade = {'strong': '相关资料', 'possible': '待核候选'}.get(item.get('related', {}).get('confidence'))
        target = escape(item['original'])
        if 'target_rev' in item:
            frag = item['fragment'] if kind in ('html','static') else ''
            target = _link(item['original'], item['target_rev'], frag)
        label = LABELS[kind]+('<br><small>'+grade+'</small>' if grade else '')
        warning = 'pending' if kind in ('unresolved','cycle','missing') else ''
        choice = item.get('related', {}).get('confidence', '')
        page.append(f'<tr data-kind="{kind}" class="{warning} {choice}"><td>'+_link(item['source'], item['source_rev'])+
                    f'</td><td>{target}</td><td>{label}</td><td>'+_explain(item)+'</td></tr>')
    page.append('''</tbody></table><script>
const rows=[...document.querySelectorAll("tbody tr")].map(tr=>[tr,tr.textContent.toLowerCase()]);
const box=document.querySelector("input"),sel=document.querySelector("select");
function filter(){
 const term=box.value.toLowerCase().trim(),k=sel.value;
 let n=0;
 for(const [tr,s] of rows){
  tr.hidden=!(s.includes(term)&&(!k||tr.dataset.kind===k||tr.classList.contains(k)));
  if(!tr.hidden)n++;
 }
 document.getElementById("summary").textContent=n+" / "+rows.length+" 条";
}
box.addEventListener("input",filter);sel.addEventListener("change",filter);filter();
</script></main></html>''')
    return ''.join(page)


def report_files(report, out):
    """Write only to a new or previously generated report directory."""
    marker = out/'wiki-gaps.json'
    files = ('wiki-gaps.html', 'missing-targets.txt', 'review-queue.json')
    if marker.exists():
        old = json.loads(marker.read_bytes())
        require(old.get('format') == 1 and 'cases' in old and 'index_sha256' in old, '不是本工具生成的报告')
    else:
        require(not any((out/p).exists() for p in files), '输出目录同名文件已存在')
    missing = sorted({r['target'] for r in report['cases'] if r['kind'] == 'missing'})
    queue = [dict(source=r['source'], source_rev=r['source_rev'], target=destination(r['original'])[0],
                  target_rev=r.get('target_rev'), fragment=destination(r['original'])[1],
                  suggest_title='', suggest_rev=None, line=None, reason='',
                  confidence='possible') for r in report['cases'] if
             r['kind'] in ('missing','unresolved') and 'related' not in r]
    payloads = {marker: encode(report)+'\n', out/files[0]: report_html(report),
                out/files[1]: ''.join(t+'\n' for t in missing),
                out/files[2]: json.dumps(queue, ensure_ascii=False, indent=2)+'\n'}
    for path, value in payloads.items():
        atomic_file(path, lambda stream: stream.write(value.encode('utf-8')))


def run(args):
    root = args.store
    result = {}
    if args.xml:
        require(load_snapshot(root), '请先建立原文归档')
        reply = wiki.run(['--store', str(root/'supplement'), 'ingest', *map(str, args.xml)])
        result['xml'] = dict(snapshot=reply['snapshot'], changes=reply.get('changes', {}))
    if args.html:
        result['html'] = supplement.import_html(root, args.html)
    if args.reviews:
        notes = json.loads(args.reviews.read_text(encoding='utf-8-sig'))
        require(isinstance(notes, list) and notes, '请提供非空的复核清单')
        db, record = index.open_index(root)
        with closing(db):
            layers = supplement.sources(root, record['view']['supplement'])
            frozen = fragments.bind_reviews(db, index.Titles(db), notes, layers)
        result['reviews_updated'] = supplement.import_reviews(root, frozen)
    db, record = index.open_index(root, refresh=not args.no_refresh)
    with closing(db):
        report = collect(db, record)
    if args.report:
        report_files(report, args.report)
        result['report'] = str(args.report/'wiki-gaps.html')
    result.update({k: report[k] for k in ('snapshot','counts','by_kind','suggestions')})
    return result


def main(argv=None):
    p = wiki_privacy.Parser(description='核对本地 Wiki 重定向，导入补充证据或生成离线报告')
    p.add_argument('--store', type=Path, default=index.DEFAULT, help='主归档目录')
    p.add_argument('--xml', nargs='+', type=Path, help='补充 XML 原件，保存在独立的 supplement 归档')
    p.add_argument('--html', nargs='+', type=Path, help='已保存的文章 HTML，只提取当前修订的正文表格')
    p.add_argument('--reviews', type=Path, help='经人工复核的关联资料清单 JSON')
    p.add_argument('--report', type=Path, help='输出文件夹，包含 HTML、JSON、待核清单与缺页标题')
    p.add_argument('--no-refresh', action='store_true', help='只读当前索引，过期即报错')
    args = p.parse_args(argv)
    if args.no_refresh and (args.html or args.xml or args.reviews):
        p.usage_error('--no-refresh 不能与导入参数同时使用')
    try:
        print(json.dumps(wiki_privacy.summary(run(args)), ensure_ascii=False, indent=2))
    except index.READ_ERRORS + (EOFError, ParseError) as error:
        print(f'wiki_gaps: {wiki_privacy.diagnostic(error)}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
