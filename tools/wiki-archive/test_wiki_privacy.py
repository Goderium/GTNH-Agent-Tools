"""Offline regression cases using only invented markers."""
import io
import json
import os
from contextlib import redirect_stderr
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

import api_panel
import download
import manual_panel
import wiki
import wiki_privacy
from test_archive import Response


class PrivacyTests(TestCase):
    def test_diagnostics(self):
        token = 'not-a-real-secret'
        for text in [r'C:\Users\Example Name\private', r'\\server\private', 'https://example.invalid/?sig=private',
                     'X-Huiji-Key: private', 'Authorization: Bearer private', 'token=private',
                     OSError(2, 'private', '/tmp/private')]:
            self.assertNotIn('private', wiki_privacy.diagnostic(text))
        with patch.dict(os.environ, HUIJI_API_KEY=token):
            self.assertNotIn(token, wiki_privacy.diagnostic('error '+token))
        self.assertEqual(wiki_privacy.diagnostic('索引过期'), '索引过期')

    def test_no_argument_echo(self):
        for argv in [['bad-secret'], ['sync', '--max-requests', 'bad-secret'],
                     ['status', '--key', 'bad-secret']]:
            err = io.StringIO()
            with self.assertRaises(SystemExit), redirect_stderr(err):
                wiki.run(argv)
            self.assertNotIn('bad-secret', err.getvalue())

    def test_output_summary(self):
        result = dict(directory=r'\\private\folder\snapshot', latest=dict(output=r'C:\private\file.txt'))
        self.assertEqual(wiki_privacy.summary(result), dict(directory='snapshot', latest=dict(output='file.txt')))
        self.assertIn('private', result['latest']['output'])

    def test_manual_report(self):
        report = dict(errors=['https://example.invalid/?sig=private'], retry=[], review=[],
                      spaces=[dict(backlinks=[], label='Mod', file='private')], root='private')
        result = manual_panel.view(report, dict(batches=[]), dict(batches=[]), '/private/inbox')
        self.assertNotIn('private', json.dumps(result))
        self.assertIn('private', report['errors'][0])

    def test_panel_preferences_allowlist(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, LOCALAPPDATA=folder):
            api_panel.save_options(dict(interval=2,max_requests=10,api_key='must-not-persist'))
            self.assertEqual(json.loads(api_panel.settings_path().read_bytes()),dict(interval=2,max_requests=10))

    def test_reflected_key(self):
        for value in [b'synthetic/sample', br'synthetic\/sample', br'synthetic\u002fsample', b'synthetic%2Fsample']:
            response = Response(b'{"query":{"header":"'+value+b'"}}')
            with patch.object(download, 'request', return_value=response):
                with self.assertRaisesRegex(ValueError, 'includes credentials'):
                    download.Client(1, 2, [], key='synthetic/sample').query({})
