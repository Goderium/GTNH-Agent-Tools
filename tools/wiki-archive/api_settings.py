"""Optional per-Windows-user DPAPI storage for the GTNH API panel only."""
import ctypes
from ctypes import wintypes
import os
from pathlib import Path

from archive_store import atomic_file


def key_path():
    base = os.environ.get("LOCALAPPDATA")
    if not base or not Path(base).is_absolute():
        raise OSError("找不到本机应用数据目录。")
    return Path(base) / "GTNH-Agent-Tools" / "wiki-archive" / "gtnh-key.dpapi"


def _protect(data, *, decrypt=False):
    if os.name != "nt":
        raise OSError("本机加密保存仅支持 Windows。")

    class Blob(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("data", ctypes.c_void_p)]

    dll = ctypes.WinDLL("crypt32", use_last_error=True)
    fn = dll.CryptUnprotectData if decrypt else dll.CryptProtectData
    ref = ctypes.POINTER(Blob)
    fn.argtypes = [ref, ctypes.c_void_p, ref, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ref]
    fn.restype = wintypes.BOOL
    free = ctypes.WinDLL("kernel32").LocalFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = ctypes.c_void_p
    buffer = ctypes.create_string_buffer(data)
    src = Blob(len(data), ctypes.addressof(buffer))
    dest = Blob()
    # CRYPTPROTECT_UI_FORBIDDEN. No machine-wide flag, no interactive fallback.
    if not fn(ctypes.byref(src), None, None, None, None, 1, ctypes.byref(dest)):
        raise OSError("Windows 无法处理本机凭据，请用当前账户重新保存。")
    try:
        return ctypes.string_at(dest.data, dest.size)
    finally:
        ctypes.memset(dest.data, 0, dest.size)
        free(dest.data)


def load_key():
    supplied = os.environ.get("HUIJI_API_KEY", "").strip()
    if supplied or os.name != "nt":
        return supplied
    try:
        data = key_path().read_bytes()
    except FileNotFoundError:
        return ""
    return _protect(data, decrypt=True).decode("ascii")


def save_key(value):
    path = key_path()
    value = value.strip()
    if not value:
        path.unlink(missing_ok=True)
        return
    if not value.isascii() or not value.isprintable() or any(ch.isspace() for ch in value):
        raise ValueError("Key 格式无效，请检查是否包含空格或多余字符。")
    data = _protect(value.encode("ascii"))
    atomic_file(path, lambda f: f.write(data))
