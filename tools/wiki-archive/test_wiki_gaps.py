"""Synthetic site exports, browser tables and versioned redirects. No live site needed."""
from contextlib import closing, redirect_stdout
import io
import json
from pathlib import Path
import tempfile
import unittest
from urllib.parse import quote
import zlib

import archive_store as store
import wiki
import wiki_fragments as fragments
import wiki_gaps as gaps
import wiki_index as index
import wiki_query as query
import wiki_supplement as supplement
from test_archive import export, revision

SOURCE = '{{Version|1.0.0}}\n== 清单 ==\n{{#invoke:示例|table}}'
FAMILY = '{{条目/可获得对象\n|控制-电压族=是\n|索引-主关联=炉\n|章节-指南====点燃===\n正文\n}}'
TEMPLATE = '{{只显示原始文字}}\n== 帮助 ==\n这是一个样例。'
ITEMS = [(1, '清单', SOURCE), (2, '图鉴', '#重定向 [[清单#red_match]]'),
         (3, '帮助', '#重定向 [[模板:测试_说明]]'), (4, '炉', FAMILY),
         (5, '低压炉', '#重定向 [[炉#低压炉]]'), (6, '旧说明', '#重定向 [[清单#已迁移]]'),
         (7, '开火', '#重定向 [[炉#点燃]]'), (8, '破损', '#重定向 [[找不到]]'),
         (9, 'LV炉', '#重定向 [[炉#LV炉]]'), (10, '假型号', '#重定向 [[炉#高温炉]]'),
         (11, '电阻', '#重定向 [[列表#电阻]]'), (12, '列表', '|索引-副关联=电容,电阻\n|信息-页签说明=储能,阻碍\n* 野猪：在森林生活。'),
         (13, '野猪', '#重定向 [[列表#野猪]]'), (14, '控制', '#重定向 [[清单#missing_id]]')]


def html(rev=101, cell='第一行', key='red&#95;match'):
    return f'''<!doctype html><html><head>
    <link rel="canonical" href="https://gtnh.huijiwiki.com/wiki/{quote('清单')}">
    <script>cfg={{"wgPageName":"清单","wgArticleId":1,"wgRevisionId":{rev},"wgUserName":"DO_NOT_SAVE"}}</script>
    </head><body><aside>DO_NOT_SAVE</aside><div id="mw-content-text"><div class="mw-parser-output">
    <table><tr><th>名称</th><th>说明</th></tr><tr id="{key}">
    <td data-json="DO_NOT_SAVE"><b>{cell}</b></td><td>甲<br>乙
    <script>DO_NOT_SAVE</script><span hidden>DO_NOT_SAVE</span><a href="DO_NOT_SAVE">· 好</a></td></tr>
    <tr id="multiple"><td>一</td></tr><tr id="multiple"><td>二</td></tr>
    <tr><td><a href="#missing_id">链接不能代替锚点</a></td></tr></table></div></div>
    <table><tr id="missing_id"><td>DO_NOT_SAVE</td></tr></table></body></html>'''


def table(item='低压炉'):
    return json.dumps(dict(schema=dict(fields=[{'name': 'LV'}, {'name': 'type'}, {'name': 'HV'}]),
                           data=[[item, '炉', None], ['高温炉', '其他', '特殊']]), ensure_ascii=False)


def support_file(path, new=False):
    src = export((21, '模板:测试 说明', revision(121, TEMPLATE)),
                 (22, fragments.MACHINES, revision(222 if new else 122, table('普通炉' if new else '低压炉'))),
                 (23, '模板:无关', revision(123, '未引用的模板')))
    for pid, ns in ((21,10), (22,3500), (23,10)):
        src = src.replace(f'<ns>0</ns><id>{pid}</id>'.encode(), f'<ns>{ns}</ns><id>{pid}</id>'.encode())
    path.write_bytes(src)


class GapTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.root = self.base/'示例 # 归档'
        self.xml = self.base/'extra.xml'
        self.saved = self.base/'offline.html'
        self.saved.write_text(html(), encoding='utf-8')
        support_file(self.xml)
        self.add_main(ITEMS, 100)

    def add_main(self, items, start):
        path = self.base/'main.xml'
        path.write_bytes(export(*[(i, name, revision(start+i, text)) for i,name,text in items]))
        wiki.run(['--store',str(self.root),'ingest',str(path)])
        wiki.run(['--store',str(self.root),'latest'])

    def cli(self, *args):
        result = io.StringIO()
        with redirect_stdout(result):
            rc = gaps.main(['--store',str(self.root),*map(str,args)])
        self.assertEqual(rc, 0)
        return json.loads(result.getvalue())

    def ask(self, *args):
        return query.run(query.arguments(['--store',str(self.root),*args]))

    def test_auxiliary_xml_only_targets_and_article_hash(self):
        primary = self.root/'articles/latest.jsonl'
        digest = store.checksum(primary)
        first = self.ask('--page', '帮助')
        self.assertIn('目标未收录',str(first['page']['flags']))
        report = self.cli('--xml',self.xml)
        self.assertEqual(report['counts']['primary_pages'],len(ITEMS))
        self.assertEqual(report['counts']['supplemental_pages'],1)
        self.assertEqual(report['by_kind']['supplement'],1)
        article = self.ask('--page', '帮助','--raw','--full')
        self.assertEqual(article['text'], TEMPLATE)
        self.assertEqual(article['page']['archive'],'supplement')
        self.assertEqual(self.ask('--page','帮助','--no-follow','--raw','--full')['text'],ITEMS[2][2])
        self.assertEqual(self.ask('帮助','--ns','模板')['results'][0]['title'],'模板:测试 说明')
        self.assertEqual(self.ask('无关')['total'],0)
        self.assertEqual(store.checksum(primary),digest)
        self.assertEqual(index.check(self.root)['verified'],len(ITEMS)+1)

    def test_identity_sanitization_table_and_no_fabricated_raw_line(self):
        v = self.cli('--html',self.saved)
        self.assertEqual(v['html']['changed'],1)
        self.assertEqual(self.cli('--html',self.saved)['html']['changed'],0)
        layer = supplement.sources(self.root,supplement.signature(self.root))['rendered']['1-101']
        self.assertNotIn('DO_NOT_SAVE',str(layer))
        self.assertEqual(layer['duplicate_ids'],['multiple'])
        self.assertEqual(list(layer['rows']),['red match'])
        result = self.ask('--page','图鉴')
        page = result['page']
        self.assertIsNone(page['fragment_line'])
        self.assertEqual(page['entry']['kind'],'html')
        self.assertEqual(page['entry']['headers'],['名称','说明'])
        self.assertIn('甲 / 乙',page['entry']['text'])
        self.assertTrue(page['url'].endswith('#red_match'))
        self.assertEqual(self.ask('图鉴')['results'][0]['entry'],page['entry'])
        self.assertNotIn('entry',self.ask('--page','控制')['page'])
        self.assertEqual(self.ask('--page','图鉴','--raw','--full')['text'],SOURCE)
        self.assertEqual(self.ask('--page','图鉴','--no-follow')['text'],ITEMS[1][2])
        self.assertEqual(index.check(self.root)['fragment_evidence']['html'],1)

    def test_reject_partial_stale_wrong_site_and_conflicting_html(self):
        self.cli('--html',self.saved)
        before = supplement.signature(self.root)
        for data in (html(99),html().replace('gtnh.huijiwiki.com','invalid.example'),
                     html().replace('"wgArticleId":1','"wgArticleId":4'),
                     html().split('</table>',1)[0], '<title>需要登录</title>'):
            self.saved.write_text(data,encoding='utf8')
            with self.assertRaises(ValueError):
                supplement.import_html(self.root,[self.saved])
            self.assertEqual(supplement.signature(self.root),before)
        self.saved.write_text(html(),encoding='utf8')
        other = self.base/'two.html'
        other.write_text(html(cell='第二行'),encoding='utf8')
        with self.assertRaisesRegex(ValueError,'两种不同'):
            supplement.import_html(self.root,[self.saved,other])
        self.assertEqual(supplement.signature(self.root),before)

    def test_change_never_reuses_previous_table(self):
        self.cli('--html',self.saved)
        self.add_main([(1,'清单',SOURCE+'\n新增')],200)
        with self.assertRaisesRegex(ValueError,'过期'):
            self.ask('--page','图鉴','--no-refresh')
        self.assertNotIn('entry',self.ask('--page','图鉴')['page'])
        self.assertEqual(index.check(self.root)['counts']['stale_tables'],1)
        self.saved.write_text(html(201,cell='新版'),encoding='utf8')
        self.cli('--html',self.saved)
        self.assertIn('新版',self.ask('--page','图鉴')['page']['entry']['text'])
        self.assertNotIn('第一行',self.ask('--page','图鉴')['page']['entry']['text'])

    def test_distinguish_static_field_machine_and_absent(self):
        self.cli('--xml',self.xml)
        self.assertEqual(self.ask('--page','开火')['page']['fragment_line'],4)
        a = self.ask('--page','低压炉')['page']
        self.assertEqual(a['entry']['tier'],'LV')
        self.assertEqual(a['entry']['source']['revid'],122)
        self.assertNotIn('#',a['url'])
        self.assertIsNone(a['fragment_line'])
        self.assertEqual(self.ask('--page','LV炉')['page']['entry']['kind'],'tier')
        self.assertNotIn('entry',self.ask('--page','假型号')['page'])
        self.assertEqual(self.ask('--page','电阻')['page']['entry']['text'],'电阻 · 阻碍')
        self.assertEqual(self.ask('--page','野猪')['page']['entry']['line'],3)
        support_file(self.xml,True)
        self.cli('--xml',self.xml)
        self.assertNotIn('entry',self.ask('--page','低压炉')['page'])
        self.assertIn('普通炉',self.ask('--page','LV炉')['page']['entry']['text'])
        self.assertEqual(index.check(self.root)['changes']['reused'],len(ITEMS)+1)

    def test_omitted_and_empty_primary_are_different(self):
        for key,match in [('',True),('|索引-主关联=',False),('|索引-主关联=其他',False)]:
            lines = FAMILY.replace('|索引-主关联=炉',key).splitlines()
            cols = fragments._columns(lines,'炉')
            page = dict(title=fragments.MACHINES,ns=3500,pageid=22,revid=122,sha256='x',wikitext=table())
            result = fragments._machine('低压炉',cols,fragments.machine_table(page),page)
            self.assertEqual(bool(result),match)

    def review(self,**change):
        value = dict(source='旧说明',source_rev=106,target='清单',target_rev=101,fragment='已迁移',
                     suggest_title='炉',suggest_rev=104,line=4,confidence='strong',reason='相关章节')
        return dict(value,**change)

    def freeze(self,notes):
        db,record = index.open_index(self.root)
        with closing(db):
            layers = supplement.sources(self.root,record['view']['supplement'])
            clean = fragments.bind_reviews(db,index.Titles(db),notes,layers)
        supplement.import_reviews(self.root,clean)

    def test_review_bound_to_all_revisions_including_old_target(self):
        rev = self.review()
        self.freeze([rev])
        self.assertEqual(self.ask('--page','旧说明')['page']['related']['reference']['line'],4)
        self.assertNotIn('related',self.ask('--page','旧说明','--no-follow')['page'])
        self.assertNotIn('related',self.ask('--page','旧说明#清单')['page'])
        self.add_main([(1,'清单',SOURCE+'\n==已迁移==\n新内容')],200)
        current = self.ask('--page','旧说明')
        self.assertNotIn('related',current['page'])
        self.assertEqual(current['page']['fragment_line'],4)
        self.assertEqual(index.check(self.root)['counts']['stale_reviews'],1)
        with self.assertRaisesRegex(ValueError,'修订'):
            self.freeze([rev])

    def test_fallback_is_a_hint_until_primary_exists(self):
        note = self.review(source='破损',source_rev=108,target='找不到',target_rev=None,fragment='',
                           confidence='possible',reason='印刷错字？')
        self.freeze([note])
        result = self.ask('--page','破损')
        self.assertEqual(result['text'],ITEMS[7][2])
        self.assertEqual(result['page']['related']['reference']['title'],'炉')
        self.add_main([(35,'找不到','找到了')],300)
        page = self.ask('--page','破损')
        self.assertEqual(page['text'],'找到了')
        self.assertNotIn('related',page['page'])

    def test_malformed_or_inconsistent_note_rejected(self):
        for change in (dict(source_rev=12345),dict(target='炉'),dict(line=0),dict(line=999),
                       dict(suggest_rev=100),dict(confidence='maybe'),dict(line=None,suggest_fragment='假')):
            with self.assertRaises(ValueError):
                self.freeze([self.review(**change)])

    def test_replaced_table_with_same_page_revision_invalidates_suggestion(self):
        self.cli('--html',self.saved)
        entry=self.ask('--page','图鉴')['page']['entry']
        note=self.review(suggest_title='清单',suggest_rev=101,line=None,suggest_fragment='red match',
                         rendered_sha256=entry['object_sha256'])
        self.freeze([note])
        self.assertEqual(self.ask('--page','旧说明')['page']['related']['reference']['fragment'],'red match')
        self.saved.write_text(html(cell='修订不变但表改变'),encoding='utf8')
        self.cli('--html',self.saved)
        self.assertNotIn('related',self.ask('--page','旧说明')['page'])
        with self.assertRaisesRegex(ValueError,'证据已变化'):
            self.freeze([note])

    def test_report_escapes_html_and_does_not_overwrite_unknown_file(self):
        self.saved.write_text(html(cell='&lt;script&gt;bad()&lt;/script&gt;'),encoding='utf8')
        out = self.base/'results'
        self.cli('--html',self.saved,'--report',out)
        doc=(out/'wiki-gaps.html').read_text(encoding='utf8')
        self.assertIn('&lt;script&gt;bad()',doc)
        self.assertNotIn('<script>bad()',doc)
        self.assertIn('找不到',(out/'missing-targets.txt').read_text(encoding='utf8'))
        result=self.cli('--no-refresh','--report',out)
        self.assertEqual(result['by_kind']['html'],1)
        path=self.base/'outside'
        path.mkdir()
        (path/'wiki-gaps.html').write_text('手写',encoding='utf8')
        with self.assertRaisesRegex(ValueError,'已存在'):
            gaps.report_files({},path)
        self.assertEqual((path/'wiki-gaps.html').read_text(encoding='utf8'),'手写')

    def test_corrupted_projection_fails_rebuild_and_keeps_published_pointer(self):
        self.cli('--html',self.saved)
        before=(self.root/'search/current.json').read_bytes()
        path=next((self.root/'supplement/rendered').glob('*.json.z'))
        path.write_bytes(zlib.compress(b'{}'))
        with self.assertRaisesRegex(ValueError,'校验失败'):
            index.check(self.root)
        with self.assertRaisesRegex(ValueError,'校验失败'):
            index.build(self.root,rebuild=True)
        self.assertEqual((self.root/'search/current.json').read_bytes(),before)

    def test_search_page_cells_and_keep_raw_search_separate(self):
        self.cli('--html',self.saved)
        result = self.ask('--page','清单','第一行')
        self.assertEqual(result['results'][0]['fragment'],'red match')
        self.assertIsNone(result['results'][0]['line'])
        expanded = self.ask('--page','清单','第一行','--show','1')
        self.assertEqual(expanded['page']['entry']['kind'],'html')
        self.assertEqual(self.ask('--page','清单','第一行','--raw')['total'],0)
        self.assertNotIn('entry',self.ask('--page','清单#没有的行')['page'])

    def test_title_and_redirect_are_compatible_in_either_order(self):
        self.cli('--html', self.saved)
        for terms in ('图鉴 清单', '清单 图鉴'):
            for options in ([], ['--titles'], ['--literal']):
                with self.subTest(terms=terms, options=options):
                    result = self.ask(terms, *options)
                    self.assertEqual(result['total'], 1)
                    hit = result['results'][0]
                    self.assertEqual((hit['title'], hit['redirects'][0]['title']), ('清单', '图鉴'))
                    self.assertEqual(hit['entry']['row'], 2)
        self.assertEqual(self.ask('图鉴 旧说明', '--titles')['total'], 0)

    def test_search_rendered_cells_globally_and_show_the_matching_row(self):
        self.saved.write_text(html().replace('</table>', '<tr id="other"><td>另一名称</td>'
                                              '<td>另一条件</td></tr></table>'), encoding='utf-8')
        self.cli('--html', self.saved)
        for terms in ('第一行 甲', '清单 第一行', '图鉴 乙', '另一名称 另一条件'):
            with self.subTest(terms=terms):
                result = self.ask(terms)
                self.assertEqual(result['total'], 1)
                hit = result['results'][0]
                self.assertEqual(hit['title'], '清单')
                self.assertEqual(hit['entry']['kind'], 'html')
                self.assertIsNone(hit['line'])
                self.assertIsNone(hit['end'])
                self.assertIsNone(hit['fragment_line'])
                self.assertIn('另一名称' if '另一' in terms else '第一行', hit['snippet'])
                expanded = self.ask(terms, '--show', '1')
                self.assertEqual(expanded['page']['entry'], hit['entry'])
                self.assertEqual(expanded['page']['url'], hit['url'])
                self.assertEqual(self.ask(terms, '--show', '1', '--raw', '--full')['text'], SOURCE)
                output = io.StringIO()
                with redirect_stdout(output):
                    query.output(result)
                self.assertNotIn('LNone', output.getvalue())
                self.assertEqual(output.getvalue().count('网页表格行　保存的网页'), 1)
        self.assertEqual(self.ask('图鉴 乙')['results'][0]['redirects'][0]['title'], '图鉴')
        self.assertEqual(self.ask('清单 另一条件')['results'][0]['fragment'], 'other')
        self.assertEqual(self.ask('第一行 另一条件')['total'], 0)
        self.assertEqual(self.ask('图鉴 另一条件')['total'], 0)
        self.assertEqual(self.ask('第一行', '--titles')['total'], 0)
        self.assertEqual(self.ask('第一行', '--version', '9.9.9')['total'], 0)
        self.assertEqual(self.ask('第一行', '--ns', '指南')['total'], 0)
        self.assertEqual(self.ask('第一行', '--where', '等级=LV')['total'], 0)
        self.assertEqual(self.ask('DO_NOT_SAVE')['total'], 0)
        self.assertNotIn('entry', self.ask('清单')['results'][0])
        combined = self.ask('名称')
        self.assertEqual(combined['total'], 1)
        self.assertEqual(combined['results'][0]['matched_records'], 2)
        self.assertEqual(self.ask('名称', '--show', '1')['page']['matched_records'], 2)
        self.assertEqual(self.ask('--page', '清单', '名称')['total'], 2)
        self.assertIsNone(self.ask('图鉴')['results'][0]['line'])
        before = (self.root/'search/current.json').read_bytes()
        self.add_main([(1, '清单', SOURCE+'更新')], 500)
        with self.assertRaisesRegex(ValueError, '过期'):
            self.ask('清单 第一行', '--no-refresh')
        self.assertEqual(before, (self.root/'search/current.json').read_bytes())
        self.assertEqual(self.ask('清单 第一行')['total'], 0)

    def test_search_long_row_shows_matching_cells_and_refreshes_them(self):
        self.saved.write_text(html().replace('甲<br>乙', '前言'+'长'*200+'</td><td>另一条件')
                              .replace('<th>说明</th>', '<th>说明</th><th>后记</th>'), encoding='utf-8')
        self.cli('--html', self.saved)
        for args in ([], ['--page', '清单']):
            hit = self.ask(*args, '第一行 另一条件')['results'][0]
            self.assertIn('第一行', hit['snippet'])
            self.assertIn('另一条件', hit['snippet'])
            self.assertNotIn('长'*20, hit['snippet'])
        self.saved.write_text(html(cell='替换内容'), encoding='utf-8')
        self.cli('--html', self.saved)
        self.assertEqual(self.ask('第一行 另一条件')['total'], 0)
        self.assertEqual(self.ask('清单 替换内容')['total'], 1)

    def test_search_machine_record_uses_the_data_source(self):
        self.cli('--xml', self.xml)
        result = self.ask('低压炉 LV')
        self.assertEqual(result['total'], 1)
        hit = result['results'][0]
        self.assertEqual(hit['entry']['source']['revid'], 122)
        self.assertEqual(hit['entry']['tier'], 'LV')
        self.assertIsNone(hit['line'])
        self.assertNotIn('#', hit['url'])
        self.assertEqual(self.ask('低压炉 LV', '--titles')['total'], 0)
        self.assertEqual(self.ask('假型号 LV')['total'], 0)

    def test_machine_revision_change_hides_old_suggestion(self):
        self.cli('--xml',self.xml)
        review = self.review(machine=['炉','LV'],machine_rev=122)
        self.freeze([review])
        related = self.ask('--page','旧说明')['page']['related']
        self.assertEqual(related['reference']['machine']['item'],'低压炉')
        support_file(self.xml,True)
        self.cli('--xml',self.xml)
        self.assertNotIn('related',self.ask('--page','旧说明')['page'])
        with self.assertRaisesRegex(ValueError,'机器表修订'):
            self.freeze([review])

    def test_supplement_repeated_and_redirect_repointed(self):
        self.cli('--xml',self.xml)
        pointer = self.root/'search/current.json'
        before = pointer.read_bytes()
        self.cli('--xml',self.xml)
        self.assertEqual(pointer.read_bytes(),before)
        self.add_main([(3,'帮助','#重定向 [[清单]]')],300)
        self.assertEqual(self.ask('--page','帮助')['page']['title'],'清单')
        self.assertEqual(index.check(self.root)['counts']['supplemental_pages'],0)
        with self.assertRaises(ValueError):
            self.ask('--page','模板:测试 说明')

    def test_bound_review_import_and_repeat_use(self):
        path = self.base/'review.json'
        path.write_text(json.dumps([self.review()],ensure_ascii=False),encoding='utf8')
        result = self.cli('--reviews',path)
        self.assertEqual(result['reviews_updated'],1)
        self.assertEqual(result['suggestions'],{'strong':1})
        self.assertEqual(self.cli('--reviews',path)['reviews_updated'],0)
        self.add_main([(4,'炉',FAMILY+'\n变更')],300)
        self.assertEqual(self.cli()['suggestions'],{})
        self.assertNotIn('related',self.ask('--page','旧说明')['page'])

    def test_new_table_row_takes_precedence_over_related_page(self):
        self.freeze([self.review()])
        self.assertIn('related',self.ask('--page','旧说明')['page'])
        self.saved.write_text(html(key='已迁移'),encoding='utf8')
        self.cli('--html',self.saved)
        result = self.ask('--page','旧说明')['page']
        self.assertEqual(result['entry']['kind'],'html')
        self.assertNotIn('related',result)
        self.assertEqual(index.check(self.root)['counts']['stale_reviews'],1)


if __name__ == '__main__':
    unittest.main()
