"""Double-click to open the API sync panel. Opening it never starts a sync."""
import sys

sys.dont_write_bytecode = True

if __name__ == "__main__":
    try:
        from api_panel import desktop
        raise SystemExit(desktop())
    except Exception:
        if sys.stderr is not None:
            raise
        if sys.platform == "win32":
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, "无法打开同步面板，请检查 Python 的 Tk 支持和工具目录。",
                                             "GTNH 中文维基", 0x10)
        raise SystemExit(2)
