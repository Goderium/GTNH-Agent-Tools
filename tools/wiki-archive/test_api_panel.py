"""No real API, credentials, archive or production tray instance is used."""
import json
import os
from pathlib import Path
from queue import Queue
import sys
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError

import api_panel as panel


class PanelTests(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.local = Path(work.name)
        self.enterContext(patch.dict(os.environ, LOCALAPPDATA=str(self.local)))

    def test_local_preferences_and_request_limits(self):
        self.assertEqual(panel.load_options(), {"interval": 2, "max_requests": 10})
        cfg = panel.options(" 2.5 ", "15")
        panel.save_options(cfg)
        self.assertTrue(panel.settings_path().is_relative_to(self.local))
        self.assertEqual(json.loads(panel.settings_path().read_bytes()), cfg)
        self.assertEqual(panel.load_options(), cfg)
        for bad in ["nan", "inf", "-1", "1.999", "86401", "text", ""]:
            with self.assertRaises(ValueError):
                panel.options(bad, 10)
        for bad in ["1.0", "0", "-1", "1e3", "9999999999", ""]:
            with self.assertRaises(ValueError):
                panel.options(2, bad)

    def test_phase_text_includes_namespace_zero(self):
        self.assertIn("词条", panel.phase_text(dict(phase="inventory", namespace=0, scan=2)))
        self.assertEqual(panel.phase_text(dict(phase="retry", namespace=None)), "等待重试")

    def test_real_backend_reports_request_and_http_status(self):
        store = self.local / "archive"
        events = Queue()
        error = HTTPError("https://example.invalid", 403, "denied", {}, None)
        with patch("download.request", side_effect=error) as request:
            panel.sync(store, "test-secret", panel.options(2, 10), events, lambda: False)
        request.assert_called_once()
        action, data = events.get_nowait()
        self.assertEqual((action, data["phase"], data["network_requests"]), ("progress", "siteinfo", 1))
        action, data = events.get_nowait()
        self.assertEqual((action, data["state"], data["http_status"]), ("finish", "http_error", 403))
        self.assertNotIn("test-secret", str(data))

    def test_worker_filters_secrets_and_exception_text(self):
        marker = "test-secret"
        events = Queue()
        backend = Mock()
        self.enterContext(patch.dict(sys.modules, background=backend))
        backend.run.return_value = dict(state="http_error", message="读取失败 " + marker,
                                        http_status=403, network_requests=1, body=marker)
        panel.sync(self.local, marker, panel.options(2, 10), events, lambda: False)
        event, result = events.get_nowait()
        self.assertEqual((event, result["state"], result["http_status"]), ("finish", "http_error", 403))
        self.assertNotIn(marker, str(result))
        backend.run.side_effect = RuntimeError(marker)
        panel.sync(self.local, marker, panel.options(2, 10), events, lambda: False)
        event, result = events.get_nowait()
        self.assertEqual((event, result["state"]), ("finish", "failed"))
        self.assertNotIn(marker, str(result))


@unittest.skipUnless(sys.platform == "win32" and os.getenv("GTNH_PANEL_TEST") == "1",
                     "explicit offscreen Windows tray test")
class WindowsTests(unittest.TestCase):
    def test_interactive_sync(self):
        import tkinter as tk
        import api_tray

        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        local = Path(work.name)
        self.enterContext(patch.dict(os.environ, LOCALAPPDATA=str(local), HUIJI_API_KEY=""))
        self.enterContext(patch.object(Path, "home", return_value=local))
        marker = "test-key-value"
        settings = Mock()
        settings.load_key.return_value = marker

        def fake_sync(root, *, api_key, max_requests, interval, progress, cancelled, interval_getter):
            progress(dict(phase="inventory", scan=1, namespace=0, network_requests=2,
                          checked_pages=12, downloaded_pages=3, reused_pages=9, secret=marker))
            end = time.monotonic() + 5
            while not cancelled() and time.monotonic() < end:
                time.sleep(.01)
            if not cancelled():
                raise AssertionError("missing cancellation")
            return dict(state="cancelled", message="已保存断点。", network_requests=2)

        backend = SimpleNamespace(run=Mock(side_effect=fake_sync))
        self.enterContext(patch.dict(sys.modules, api_settings=settings, background=backend))
        name = "GTNH.Archive.ApiTest." + str(os.getpid())
        self.assertTrue(self.enterContext(api_tray.single_instance(name)))
        root = tk.Tk()
        root.withdraw()
        root.geometry("+25000+25000")
        root.attributes("-alpha", 0)
        app = panel.Panel(root, local / "archive", instance=name)

        def wait(until):
            end = time.monotonic() + 5
            while time.monotonic() < end:
                root.update()
                if until():
                    return
                time.sleep(.02)
            self.fail("timeout waiting for panel")

        try:
            root.deiconify()
            wait(lambda: root.state() == "normal")
            self.assertTrue(app.can_hide())
            app.tray_button.invoke()
            wait(lambda: root.state() == "withdrawn")
            with api_tray.single_instance(name) as duplicate:
                self.assertFalse(duplicate)
            wait(lambda: root.state() == "normal")
            root.iconify()
            wait(lambda: root.state() == "withdrawn")
            api_tray.post(app.tray.hwnd, api_tray.EVENT, 1, 0x0202)
            wait(lambda: root.state() == "normal")
            self.assertFalse(app.key_entry.get())
            self.assertTrue(app.key_entry["show"])
            app.key_entry.insert(0, marker)
            app.start_button.invoke()
            app.save_button.invoke()
            settings.save_key.assert_called_once_with(marker)
            self.assertFalse(app.key_entry.get())
            app.clear_button.invoke()
            settings.save_key.assert_called_with("")
            settings.load_key.return_value = ""
            app.start_button.invoke()
            self.assertEqual(app.badge["text"], "缺少密钥")
            settings.load_key.return_value = marker
            app.interval.set("1")
            app.start_button.invoke()
            self.assertIn("至少", app.message["text"])
            backend.run.assert_not_called()
            app.interval.set("2.5")
            app.budget.set("20")
            self.assertIn("0.020", app.estimate["text"])
            app.start_button.invoke()
            app.start_button.invoke()
            wait(lambda: app.current.get("checked_pages") == 12)
            backend.run.assert_called_once()
            self.assertEqual(backend.run.call_args.kwargs["api_key"], marker)
            self.assertEqual(panel.load_options(), {"interval": 2.5, "max_requests": 20})
            self.assertEqual(app.numbers[1]["text"], "3")
            self.assertIn("0.002", app.detail["text"])
            self.assertNotIn(marker, str(app.current))
            app.interval.set("7")
            app.apply_button.invoke()
            self.assertEqual(backend.run.call_args.kwargs["interval_getter"](), 7)
            self.assertEqual(panel.load_options()["interval"], 7)
            app.stop_button.invoke()
            wait(lambda: not app.busy)
            self.assertEqual(app.current["state"], "cancelled")
            backend.run.side_effect = None
            backend.run.return_value = dict(state="ok", message="已核验。", network_requests=1, pages=123)
            app.start_button.invoke()
            wait(lambda: not app.busy)
            self.assertIn("123", app.message["text"])
            self.assertNotIn(marker, app.history.get("1.0", "end"))
            with patch.object(os, "startfile") as launch:
                app.open("articles")
                launch.assert_called_with(str(app.store / "articles" / "latest.jsonl"))
                app.open("archive")
                launch.assert_called_with(str(app.store))
            self.assertFalse(app.store.exists())
        finally:
            app.quit()
        self.assertFalse(api_tray.find("STATIC", name))


if __name__ == "__main__":
    unittest.main()
