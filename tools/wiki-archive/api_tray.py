"""Native Windows notification icon for the Tk message loop, with no extra dependencies."""
import ctypes as c
from ctypes import wintypes as w
from contextlib import contextmanager
import time

user = c.WinDLL("user32", use_last_error=True)
shell = c.WinDLL("shell32", use_last_error=True)
LONG_PTR = c.c_ssize_t
PROC = c.WINFUNCTYPE(LONG_PTR, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
EVENT = 0x8001
RESTORE = 0x8002


class IconData(c.Structure):
    _fields_ = [("cbSize", w.DWORD), ("hWnd", w.HWND), ("uID", w.UINT), ("uFlags", w.UINT),
                ("uCallbackMessage", w.UINT), ("hIcon", w.HICON), ("szTip", w.WCHAR * 128),
                ("dwState", w.DWORD), ("dwStateMask", w.DWORD), ("szInfo", w.WCHAR * 256),
                ("uTimeout", w.UINT), ("szInfoTitle", w.WCHAR * 64), ("dwInfoFlags", w.DWORD),
                ("guidItem", c.c_byte * 16), ("hBalloonIcon", w.HICON)]


def api(dll, name, result, *args):
    fn = getattr(dll, name)
    fn.argtypes = args
    fn.restype = result
    return fn


notify = api(shell, "Shell_NotifyIconW", w.BOOL, w.DWORD, c.POINTER(IconData))
create = api(user, "CreateWindowExW", w.HWND, w.DWORD, w.LPCWSTR, w.LPCWSTR, w.DWORD, c.c_int, c.c_int,
             c.c_int, c.c_int, w.HWND, w.HMENU, w.HINSTANCE, w.LPVOID)
subclass = api(user, "SetWindowLongPtrW" if c.sizeof(w.HWND) == 8 else "SetWindowLongW",
               LONG_PTR, w.HWND, c.c_int, LONG_PTR)
forward = api(user, "CallWindowProcW", LONG_PTR, LONG_PTR, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
find = api(user, "FindWindowW", w.HWND, w.LPCWSTR, w.LPCWSTR)
post = api(user, "PostMessageW", w.BOOL, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
destroy = api(user, "DestroyWindow", w.BOOL, w.HWND)
create_icon = api(user, "CreateIconFromResourceEx", w.HICON, c.c_char_p, w.DWORD, w.BOOL, w.DWORD,
                  c.c_int, c.c_int, w.UINT)
destroy_icon = api(user, "DestroyIcon", w.BOOL, w.HICON)
make_menu = api(user, "CreatePopupMenu", w.HMENU)
add_item = api(user, "AppendMenuW", w.BOOL, w.HMENU, w.UINT, c.c_size_t, w.LPCWSTR)
track = api(user, "TrackPopupMenu", w.UINT, w.HMENU, w.UINT, c.c_int, c.c_int, c.c_int, w.HWND, w.LPVOID)
destroy_menu = api(user, "DestroyMenu", w.BOOL, w.HMENU)
foreground = api(user, "SetForegroundWindow", w.BOOL, w.HWND)


def restore_existing(name):
    hwnd = find("STATIC", name)
    return bool(hwnd and post(hwnd, RESTORE, 0, 0))


@contextmanager
def single_instance(name):
    """Serialize even simultaneous double-clicks before the first Tk window exists."""
    kernel = c.WinDLL("kernel32", use_last_error=True)
    create_mutex = api(kernel, "CreateMutexW", w.HANDLE, w.LPVOID, w.BOOL, w.LPCWSTR)
    close = api(kernel, "CloseHandle", w.BOOL, w.HANDLE)
    handle = create_mutex(None, False, "Local\\" + name)
    if not handle:
        raise c.WinError(c.get_last_error())
    try:
        if c.get_last_error() == 183:  # ERROR_ALREADY_EXISTS
            for _ in range(60):
                if restore_existing(name):
                    break
                time.sleep(.05)
            yield False
        else:
            yield True
    finally:
        close(handle)


class Tray:
    def __init__(self, name, dispatch, raw):
        self.dispatch = dispatch
        self.name = name
        self.available = False
        self.restart = user.RegisterWindowMessageW("TaskbarCreated")
        self.hwnd = create(0, "STATIC", name, 0, 0, 0, 0, 0, None, None, None, None)
        if not self.hwnd:
            raise c.WinError(c.get_last_error())
        self.proc = PROC(self._event)
        self.previous = subclass(self.hwnd, -4, c.cast(self.proc, c.c_void_p).value)
        if not self.previous:
            destroy(self.hwnd)
            raise c.WinError(c.get_last_error())
        data = IconData()
        data.cbSize = c.sizeof(data)
        data.hWnd, data.uID = self.hwnd, 1
        data.uFlags, data.uCallbackMessage = 7, EVENT
        data.szTip = "GTNH 中文维基 · API 同步"
        data.hIcon = create_icon(raw, len(raw), True, 0x00030000, 0, 0, 0)
        self.data = data
        self.available = bool(data.hIcon and notify(0, c.byref(data)))

    def _event(self, hwnd, message, wp, lp):
        if message == self.restart:
            self.available = bool(notify(0, c.byref(self.data)))
            if not self.available:
                self.dispatch("show")
        elif message == RESTORE or (message == EVENT and lp == 0x0202):
            self.dispatch("show")
        elif message == EVENT and lp == 0x0205:
            self.menu()
        else:
            return forward(self.previous, hwnd, message, wp, lp)
        return 0

    def menu(self):
        items = [("show", "打开同步面板"), ("archive", "打开归档目录"), ("quit", "退出")]
        menu = make_menu()
        try:
            for i, (_, title) in enumerate(items, 1):
                add_item(menu, 0, i, title)
            pos = w.POINT()
            user.GetCursorPos(c.byref(pos))
            foreground(self.hwnd)
            picked = track(menu, 0x102, pos.x, pos.y, 0, self.hwnd, None)
            post(self.hwnd, 0, 0, 0)
            if 1 <= picked <= len(items):
                self.dispatch(items[picked - 1][0])
        finally:
            destroy_menu(menu)

    def update(self, text):
        if self.available and self.data.szTip != text[:120]:
            self.data.szTip = text[:120]
            self.available = bool(notify(1, c.byref(self.data)) or notify(0, c.byref(self.data)))

    def close(self):
        if self.hwnd:
            notify(2, c.byref(self.data))
            subclass(self.hwnd, -4, self.previous)
            destroy(self.hwnd)
            if self.data.hIcon:
                destroy_icon(self.data.hIcon)
            self.hwnd = None
            self.available = False
