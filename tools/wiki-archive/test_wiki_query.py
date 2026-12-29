"""Synthetic UTF-8 MediaWiki exports. No network, account, user data or shared cache."""
from contextlib import closing, redirect_stdout
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import archive_store as store
import latest_view
from test_archive import export, revision, page, Fake
import wiki
import wiki_index as index
import wiki_markup as markup
import wiki_query as query


BODY = """{{条目/多方块结构
|索引-内容版本=2.9.0
|索引-主关联=@sample:item:123
|信息-尺寸=3×3×4
|信息-结构数据-1={{Item|加热线圈|icon=线圈}},6,中间层
|属性-等级=LV
|属性-俗称=金炉、试炉
|属性-英文维基=[https://example.org/Sample Sample Furnace]
|章节-简介='''{{SUBPAGENAME}}'''用于加工[[钨酸锂|钨矿]]。
|章节-用途=
== 线圈与温度 ==
基础炉温升高，<ref>示例</ref>线圈有不同等级。
=== 说明 ===
每次输入 1 个。
== 输出 ==
加工完毕。<!--隐藏的批注
仍是注释-->末行。
}}
"""

FIXTURE = [
    (1, '测试高炉', BODY),
    (2, 'EBF', '#重定向 [[:测试高炉]]\n'),
    (3, '小炉', ' <!--...--> #REDIRECT [[EBF#线圈与温度]]'),
    (4, '钨酸锂', '{{Version|2.8.4}}\n一段罕见正文。\n{{查看更多|小炉}}'),
    (5, '指南:高炉方案', '{{工艺/页眉\n  |版本=2.9.1\n  |出现阶段=EV\n}}\n== 开始 ==\n原文开头 [[EBF]]'),
    (6, 'Mod:Test/独立', '{{DISPLAYTITLE:示例模组}}\n这里有独立的正文。'),
    (7, '缺失', '#重定向[[模板:未采集]]'),
    (8, '环甲', '#重定向 [[环乙]]'),
    (9, '环乙', '#重定向 [[环甲]]'),
    (10, '动态', '#重定向[[后端#动态生成]]'),
    (11, '后端', '{{AIGC|测试}}\n{{#invoke:示例|raw}}'),
    (12, '空白', ''),
    (13, '示例 A', '两字匹配与重复数据\n== 子标题 ==\n第二次匹配\n== 子标题 ==\n再次匹配。'),
    (14, 'Mg', '镁'),
    (15, 'MG', '标识符'),
]


class QueryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)/'space # 中文'
        self.root.mkdir()
        self.summary = self.publish(FIXTURE, 100)
        self.jsonl = self.root/'articles/latest.jsonl'
        self.pointer = self.root/'search/current.json'

    def publish(self, items, revision_base):
        xml = export(*[(i, name, revision(i+revision_base, value)) for i, name, value in items])
        for i, name, _ in items:
            ns = 16 if name.startswith('指南:') else 1000 if name.startswith('Mod:') else 0
            xml = xml.replace(f'<ns>0</ns><id>{i}</id>'.encode(), f'<ns>{ns}</ns><id>{i}</id>'.encode())
        file = self.root/'sample.xml'
        file.write_bytes(xml)
        with store.catalog(self.root) as archive:
            archive.ingest(file, 'xml', {})
            summary = archive.publish(dict(kind='xml'))
        latest_view.refresh_current(self.root, summary)
        return summary

    def ask(self, *args):
        return query.run(query.arguments(['--store', str(self.root), *args]))

    def test_exact_priority_chinese_and_alias(self):
        for term in ('EBF', 'ebf 线圈', '金炉', 'Sample Furnace', '测试高炉线圈', '@sample:item:123'):
            with self.subTest(term=term):
                results = self.ask(term)['results']
                self.assertEqual(results[0]['title'], '测试高炉')
                self.assertEqual(len(set(r['pageid'] for r in results)), len(results))
                self.assertTrue(results[0]['url'].endswith('oldid=101'))
        self.assertEqual(self.ask('小炉')['results'][0]['line'], 11)
        self.assertEqual(self.ask('隐藏的批注')['total'], 0)
        self.assertEqual(self.ask('罕见')['results'][0]['title'], '钨酸锂')
        self.assertIn('钨酸锂', [r['title'] for r in self.ask('钨')['results']])
        self.assertEqual(self.ask('不存在的词条')['total'], 0)

    def test_redirect_to_anchor_and_raw_exactness(self):
        data = self.ask('--page', '小炉')
        self.assertEqual([s['title'] for s in data['page']['redirects']], ['小炉', 'EBF'])
        self.assertEqual((data['start'], data['end']), (11, 14))
        self.assertEqual(self.ask('--page', 'EBF', '--no-follow', '--raw', '--full')['text'], FIXTURE[1][2])
        self.assertEqual(self.ask('--pageid', '1', '--raw', '--full')['text'], BODY)
        self.assertEqual(self.ask('--page', 'EBF', '--raw', '--lines', '8:10')['text'],
                         '\n'.join(BODY.split('\n')[7:10]))
        self.assertIn('末行', self.ask('--page', '测试高炉', '--section', '输出')['text'])

    def test_short_names_and_case_sensitive_elements(self):
        self.publish([(31, '工作站', '|属性-英文缩写=AL'), (32, 'Al', '#重定向[[铝]]'),
                      (33, '铝', '元素'), (34, '行星', '|索引-主关联=Me')], 500)
        self.assertEqual(self.ask('--page', 'AL')['page']['title'], '工作站')
        self.assertEqual(self.ask('--page', 'Al')['page']['title'], '铝')
        self.assertEqual(self.ask('AL')['results'][0]['title'], '工作站')
        self.assertEqual(self.ask('Al')['results'][0]['title'], '铝')
        with self.assertRaisesRegex(ValueError, '多个页面'):
            self.ask('--page', 'al')
        self.assertEqual(self.ask('--page', 'Me')['page']['title'], '行星')
        with self.assertRaisesRegex(ValueError, '标题'):
            self.ask('--page', 'ME')

    def test_item_markup_and_version_warnings(self):
        info, data = markup.parse('例', '{{Item|旧名称|link=新名称#用途}} {{Item|线圈|nolink|noabbr}}\n'
                                  '|索引-内容版本=2.8.0\n|索引-失效版本=2.9.0\n{{Version|2.8.4}}')
        self.assertIn('旧名称 线圈', data['lines'][0])
        self.assertNotIn('nolink', data['lines'][0])
        self.assertEqual(data['links'][0][:2], ('新名称', '用途'))
        self.assertIn('标注失效版本 2.9.0', info['flags'])
        self.assertIn('多个版本', str(info['flags']))

    def test_scope_and_fields(self):
        result = self.ask('--where', '等级=lv', '--where', '结构数据~加热线圈', '--version', '2.9.0')
        self.assertEqual(result['total'], 1)
        self.assertEqual([f['line'] for f in result['results'][0]['matched_fields']], [6, 5])
        self.assertEqual(self.ask('高炉', '--where', '等级=HV')['total'], 0)
        self.assertEqual(self.ask('--page', 'EBF', '--field', '结构')['results'][0]['value'], '加热线圈,6,中间层')
        self.assertEqual(self.ask('高炉', '--ns', '指南')['results'][0]['version'], '2.9.1')
        self.assertEqual(self.ask('示例模组', '--ns', 'Mod')['results'][0]['ns'], 1000)
        self.assertEqual(self.ask('示例模组', '--ns', '词条')['total'], 0)
        self.assertEqual(self.ask('--where', '等级~%')['total'], 0)
        self.assertEqual(self.ask('--where', '等级=LV" OR 1=1 --')['total'], 0)

    def test_page_local_hits_and_toc(self):
        items = self.ask('--page', '示例_A', '匹配', '--limit', '1', '--offset', '1')
        self.assertEqual(items['total'], 3)
        self.assertEqual(items['results'][0]['line'], 3)
        toc = self.ask('--page', '示例 A', '--toc')
        self.assertEqual(toc['total'], 2)
        with self.assertRaisesRegex(ValueError, '多个'):
            self.ask('--page', '示例 A', '--section', '子标题')
        self.assertEqual(self.ask('--page', '示例 A', '--section', '2')['start'], 4)
        self.assertIn('再次匹配', self.ask('--page', '示例 A', '匹配', '--show', '3')['text'])
        self.assertEqual(self.ask('--page', 'EBF', '--raw', '隐藏的批注')['total'], 1)
        self.assertEqual(self.ask('--page', 'EBF', '隐藏的批注')['total'], 0)

    def test_missing_cycle_dynamic_and_empty(self):
        self.assertIn('未收录', str(self.ask('--page', '缺失')['page']['flags']))
        self.assertIn('循环', str(self.ask('--page', '环甲')['page']['flags']))
        dyn = self.ask('--page', '动态')['page']
        self.assertIsNone(dyn['fragment_line'])
        self.assertIn('AIGC', dyn['flags'])
        self.assertIn('模块', str(dyn['flags']))
        self.assertIn('原文为空', self.ask('--page', '空白')['page']['flags'])
        self.assertEqual(self.ask('--page', 'Mg')['page']['title'], 'Mg')
        self.assertEqual(self.ask('--page', 'MG')['page']['title'], 'MG')
        with self.assertRaisesRegex(ValueError, '多个页面'):
            self.ask('--page', 'mg')

    def test_incoming_outgoing_and_aliases(self):
        self.assertEqual(self.ask('--page', '钨酸锂', '--links')['results'][0]['resolved_title'], '测试高炉')
        self.assertEqual(self.ask('--page', '测试高炉', '--backlinks')['total'], 2)
        self.assertIn('小炉', {r['title'] for r in self.ask('--page', '测试高炉', '--aliases')['results']})

    def test_readonly_reuse_json_and_paging(self):
        original = store.checksum(self.jsonl)
        with self.assertRaisesRegex(ValueError, '过期'):
            self.ask('EBF', '--no-refresh')
        self.assertFalse(self.pointer.exists())
        index.build(self.root)
        before = self.pointer.read_bytes()
        with patch.object(index, 'build', side_effect=AssertionError):
            result = io.StringIO()
            with redirect_stdout(result):
                self.assertEqual(query.main(['--store', str(self.root), '--page', 'EBF',
                                             '--json', '--raw', '--full']), 0)
            self.assertEqual(json.loads(result.getvalue())['text'], BODY)
            self.assertEqual(self.ask('高炉', '--limit', '1', '--offset', '100')['results'], [])
        self.assertEqual(original, store.checksum(self.jsonl))
        self.assertEqual(before, self.pointer.read_bytes())
        self.assertEqual(index.check(self.root)['verified'], len(FIXTURE))

    def test_reusable_redirect_and_range_audit(self):
        index.build(self.root)
        before = self.pointer.read_bytes()
        result = index.check(self.root)
        self.assertEqual(result['redirect_audit'], dict(missing_targets=1, cycles=2, overlong_chains=0,
                                                       multi_hop=1, located_anchors=1, unlocated_anchors=1))
        self.assertEqual(before, self.pointer.read_bytes())

    def test_incremental_retarget_update_new_and_removal(self):
        first = index.build(self.root)
        db, _ = index.open_index(self.root)
        with closing(db):
            latest = self.publish([(1, '测试高炉', '完全不同的磁约束'),
                                   (2, 'EBF', '#重定向[[新炉]]'), (16, '新炉', '小型测试')], 200)
            with self.assertRaisesRegex(ValueError, '过期'):
                self.ask('EBF', '--no-refresh')
            with patch.object(index, 'parse', wraps=markup.parse) as parse:
                self.assertEqual(self.ask('--page', '小炉')['page']['title'], '新炉')
                self.assertEqual(parse.call_count, 3)
            self.assertEqual(self.ask('基础炉温')['total'], 0)
            self.assertEqual(self.ask('磁约束')['total'], 1)
            self.assertEqual(self.ask('--where', '等级=LV')['total'], 0)
            self.assertEqual(self.ask('--page', '新炉', '--backlinks')['total'], 2)
            self.assertEqual(query.Library(db).resolve('EBF')[0], 2)
            self.assertEqual(query.Library(db).t.routes[2][0], 1)
            self.assertEqual(first['counts']['pages'], len(FIXTURE))
            # A complete selection explicitly retires a page but must keep the old raw export.
            selection = {r['pageid']:r['title'] for r in store.rows(self.root, latest, 'pages') if r['pageid'] != 4}
            latest_view.refresh_current(self.root, latest, complete=selection)
            new = index.build(self.root)
            self.assertEqual(new['changes']['removed'], 1)
            self.assertEqual(self.ask('罕见')['total'], 0)
            self.assertEqual(index.check(self.root)['verified'], len(FIXTURE))
            self.assertTrue(store.load_snapshot(self.root, first['view']['snapshot']))

    def test_corrupt_source_and_interrupted_build(self):
        index.build(self.root)
        pointer = self.pointer.read_bytes()
        self.publish([(16, '新页面', '新内容')], 300)
        with patch.object(index, 'parse', side_effect=RuntimeError('interrupted')):
            with self.assertRaises(RuntimeError):
                index.build(self.root)
        self.assertEqual(self.pointer.read_bytes(), pointer)
        source = self.jsonl.read_bytes()
        self.jsonl.write_bytes(source+b'\n')
        with self.assertRaises(ValueError):
            index.build(self.root)
        self.assertEqual(self.pointer.read_bytes(), pointer)
        self.jsonl.write_bytes(source)
        self.assertEqual(self.ask('新内容')['total'], 1)

    def test_corrupt_index_explicit_rebuild(self):
        record = index.build(self.root)
        path = index.database(self.root, record)
        path.write_bytes(b'bad')
        with self.assertRaisesRegex(ValueError, '没有可用'):
            index.check(self.root)
        index.build(self.root, rebuild=True)
        self.assertEqual(self.ask('EBF')['results'][0]['title'], '测试高炉')

    def test_mock_api_reuses_moved_xml_and_repoints_alias(self):
        class ArticleAPI(Fake):
            def query(self, params):
                reply = json.loads(super().query(params))
                if 'meta' in params:
                    reply['query']['namespaces'] = [{'id': n} for n in (0, 16, 1000)]
                return json.dumps(reply).encode('utf-8')

        index.build(self.root)
        # A MediaWiki move can keep the same page ID, revision and raw object.
        current = [page(1, '新高炉', 101, BODY), page(2, 'EBF', 302, '#重定向 [[新高炉]]'),
                   page(5, FIXTURE[4][1], 105, FIXTURE[4][2], 16),
                   page(6, FIXTURE[5][1], 106, FIXTURE[5][2], 1000)]
        api = ArticleAPI(current)
        with patch.object(wiki, 'Client', return_value=api):
            result = wiki.run(['--store', str(self.root), 'sync', '--articles', '--max-requests', '60'])
        self.assertEqual(api.bodies, [2])
        self.assertEqual(result['latest']['pages'], 4)
        self.assertEqual(self.ask('--page', 'EBF')['page']['title'], '新高炉')
        self.assertIn('新高炉用于加工', self.ask('--pageid', '1')['text'])
        self.assertEqual(self.ask('测试高炉', '--titles')['total'], 0)
        self.assertEqual(index.check(self.root)['verified'], 4)

    def test_metadata_scan_unchanged_uses_same_db(self):
        first = index.build(self.root)
        self.publish([FIXTURE[0]], 100)
        with patch.object(index, 'parse', side_effect=AssertionError):
            new = index.build(self.root)
        self.assertNotEqual(first['view']['snapshot'], new['view']['snapshot'])
        self.assertEqual(first['sha256'], new['sha256'])
        self.assertEqual(new['changes']['reused'], len(FIXTURE))
        self.assertEqual(self.ask('--page', 'EBF')['snapshot'], new['view']['snapshot'])
        self.assertEqual(index.check(self.root)['verified'], len(FIXTURE))

    def test_generation_retention_is_local_and_bounded(self):
        first = index.build(self.root)
        extra = self.pointer.parent/('a'*64+'.sqlite3')
        extra.write_bytes(b'unrelated')
        self.publish([(16, '独立测试', '测试页')], 200)
        middle = index.build(self.root)
        self.publish([(17, '第二页', '新内容')], 300)
        current = index.build(self.root)
        self.assertEqual(extra.read_bytes(), b'unrelated')
        self.assertFalse(index.database(self.root, first).exists())
        self.assertTrue(index.database(self.root, middle).exists())
        self.assertTrue(index.database(self.root, current).exists())
        self.assertEqual(store.load_snapshot(self.root, first['view']['snapshot'])['snapshot'], first['view']['snapshot'])

    def test_terminal_uses_raw_line_numbers_and_json_does_not_inject_numbers(self):
        rendered = io.StringIO()
        with redirect_stdout(rendered):
            self.assertEqual(query.main(['--store', str(self.root), '--page', 'EBF', '--lines', '10:12']), 0)
        self.assertIn('L11  线圈与温度', rendered.getvalue())
        self.assertIn('L12  基础炉温', rendered.getvalue())
        self.assertEqual(self.ask('--search', 'EBF 线圈')['results'][0]['title'], '测试高炉')
        self.assertNotIn('L11  ', self.ask('--page', 'EBF', '--lines', '10:12')['text'])

    def test_schema_and_pending_snapshot_fail_safe(self):
        index.build(self.root)
        existing = self.pointer.read_bytes()
        state_path = self.jsonl.with_name('latest.state.json')
        state = json.loads(state_path.read_bytes())
        state['pending'] = state['current']
        state_path.write_text(json.dumps(state), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, '发布完毕'):
            self.ask('--status')
        self.assertEqual(existing, self.pointer.read_bytes())


if __name__ == '__main__':
    unittest.main()
