"""Test the optional local manual-export UI without contacting the wiki."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from manual_panel import Monitor, incoming, render, view


class ManualPanelTests(unittest.TestCase):
    def test_stable_download_and_duplicate(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            calls = []
            m = Monitor(lambda: incoming(root, [root]), calls.append, {})
            for n in ['GTNH-AllPages-0-1234567890123.html', 'unrelated.xml', 'new.xml.crdownload']:
                (root/n).write_bytes(b'partial')
            m.step()
            (root/'GTNH-AllPages-0-1234567890123.html').write_bytes(b'complete')
            m.step()
            self.assertEqual(calls, [])
            m.step()
            m.step()
            self.assertEqual(calls, [False])
            (root/'GTNH中文维基-20261227000000 (1).xml').write_bytes(b'xml')
            m.step()
            m.step()
            self.assertEqual(calls, [False, True])
            self.assertEqual(len(m.accepted), 2)

    def test_failure_does_not_consume_checkpoint(self):
        def fail(xml):
            raise ValueError('locked')
        m = Monitor(lambda: [], fail, {'old': True})
        m.step()
        m.step()
        self.assertIsNone(m.accepted)
        self.assertTrue(m.result['data']['old'])
        self.assertIn('locked', m.result['error'])
        m.refresh = lambda xml: {'new': True}
        m.retry_at = 0
        m.step()
        self.assertEqual(m.accepted, frozenset())
        self.assertEqual(m.result['error'], '')

    def test_retry_is_limited_to_confirmed_titles(self):
        report = dict(spaces=[], errors=[], retry=['复核'], review=[])
        plan = dict(batches=[dict(batch=1, titles=['复核','已收','红链']),
                             dict(batch=2, titles=['新标题'], label='待导出')])
        receipt = dict(batches=[dict(batch=1, received=1), dict(batch=2, received=0)])
        data = view(report, plan, receipt, 'local')
        self.assertEqual([g['titles'] for g in data['forms']], [['复核'], ['新标题']])
        data['warnings'].append('</script><img src=x>')
        page = render(data)
        self.assertNotIn('</script><img', page)
        self.assertIn('javascript:', page)
        self.assertIn("['curonly','wpDownload']", page)
        self.assertNotIn('@@INITIAL@@', page)
        self.assertNotIn('@@BOOKMARK@@', page)
