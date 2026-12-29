"""Local Windows control panel for explicitly budgeted API syncs."""
from contextlib import nullcontext
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
from queue import Empty, Queue
import sys
import threading
import time
import tkinter as tk
from tkinter import ttk

from archive_store import atomic_file
from raw_pages import SPACES
from wiki import DEFAULT

BG, PAPER, INK, DIM = "#edf2f3", "#ffffff", "#123342", "#506a76"
TEAL, DARK, LINE = "#006e64", "#103342", "#dae5e8"
FONT = "Microsoft YaHei UI"
TITLE = "GTNH 中文维基 · API 同步"
INSTANCE = "GTNH.WikiArchive.ApiPanel." + hashlib.sha256(
    os.path.normcase(str(DEFAULT.resolve())).encode("utf-8")).hexdigest()[:16]
ICON = Path(__file__).with_name("api-icon.png")
PHASES = {"siteinfo": "读取站点信息", "inventory": "核对目录", "content": "下载原文",
          "verify": "校验归档", "latest": "更新本地文章", "retry": "等待重试", "index": "更新离线查询索引"}
STATES = {"ready": "就绪", "starting": "正在启动", "running": "同步中", "stopping": "正在停止",
          "ok": "同步完成", "cancelled": "已停止", "budget_reached": "已达请求上限",
          "stale_scan": "目录有变动", "different_scan": "断点不匹配", "http_error": "请求失败",
          "api_error": "API 错误", "verification": "需要验证", "connection_error": "连接失败",
          "needs_key": "缺少密钥", "failed": "操作失败", "index_failed": "索引更新失败"}
NORMAL = {"ready", "starting", "running", "ok"}
WARN = {"cancelled", "budget_reached", "stopping", "needs_key"}


def settings_path():
    local = Path(os.environ.get("LOCALAPPDATA", ""))
    if not local.is_absolute():
        local = Path.home() / ".local" / "share"
    return Path(local) / "GTNH-Agent-Tools" / "wiki-archive" / "api-panel.json"


def options(interval, budget):
    try:
        seconds = float(interval)
    except ValueError:
        seconds = 0
    if not 2 <= seconds <= 86400:
        raise ValueError("请求间隔至少为 2 秒，最多为 86400 秒。")
    budget = str(budget).strip()
    if not budget.isascii() or not budget.isdecimal() or len(budget) > 9 or int(budget) < 1:
        raise ValueError("每轮请求上限须为 1 至 999999999 的整数。")
    return dict(interval=seconds, max_requests=int(budget))


def load_options(store=None):
    try:
        cfg = json.loads(settings_path().read_bytes())
    except FileNotFoundError:
        # Only prefill the interactive panel. Unattended starts retain their previous cap.
        if store is not None:
            return options(2, 100 if (store / "current.json").is_file() else 500)
        return options(2, 10)
    return options(cfg["interval"], cfg["max_requests"])


def save_options(cfg):
    cfg = options(cfg["interval"], cfg["max_requests"])
    data = (json.dumps(cfg) + "\n").encode("utf-8")
    atomic_file(settings_path(), lambda out: out.write(data))


def phase_text(data):
    parts = [PHASES.get(data.get("phase"), "处理归档")]
    if data.get("scan"):
        parts.append(f"第 {data['scan']} 次扫描")
    ns = data.get("namespace")
    if ns is not None:
        parts.append(SPACES.get(ns, f"空间 {ns}"))
    return "   ·   ".join(parts)


def sync(store, key, cfg, events, cancelled):
    """Only pass display fields back to Tk. Never log exceptions or request data."""
    def progress(update):
        fields = ("phase", "network_requests", "scan", "namespace", "checked_pages",
                  "downloaded_pages", "reused_pages")
        events.put(("progress", {k: update[k] for k in fields if k in update}))

    try:
        from background import run
        status = run(store, api_key=key, **cfg, progress=progress, cancelled=cancelled)
        result = {k: status[k] for k in ("state", "network_requests", "pages", "http_status") if k in status}
        result["message"] = str(status.get("message", "")).replace(key, "••••")
    except Exception:
        result = dict(state="failed", message="无法完成同步，请检查归档是否被占用、网络连接及写入权限。")
    events.put(("finish", result))


class Panel:
    def __init__(self, root, store=DEFAULT, *, instance=INSTANCE):
        self.root, self.store = root, Path(store)
        self.events = Queue()
        self.stop_requested = threading.Event()
        self.busy = self.exiting = self.hidden = False
        self.tray = self.last_log = self.start_time = None
        self.elapsed = 0
        self.current = {}
        self.build()
        if sys.platform == "win32":
            try:
                from api_tray import Tray
                self.tray = Tray(instance, lambda action: self.events.put(("tray", action)), ICON.read_bytes())
            except (OSError, AttributeError):
                pass
        if not self.can_hide():
            self.tray_button.configure(state="disabled")
            self.log("系统托盘暂不可用，最小化后可从任务栏恢复。", True)
        root.bind("<Unmap>", self.unmapped, add="+")
        root.protocol("WM_DELETE_WINDOW", self.quit)
        root.after(70, self.drain)
        root.after(250, self.clock)
        try:
            cfg = load_options(self.store)
        except (OSError, ValueError, KeyError, TypeError, OverflowError):
            cfg = options(2, 10)
            self.log("无法读取本机设置，已恢复默认间隔和请求上限。", True)
        self.interval.set(str(cfg["interval"]).removesuffix(".0"))
        self.budget.set(str(cfg["max_requests"]))
        self.buttons(False)
        self.refresh_key()
        self.render("ready", "点击「开始同步」后才会访问站点。可从已有断点继续。")

    @staticmethod
    def text(parent, value, size=10, color=INK, bold=False, **opts):
        return tk.Label(parent, text=value, font=(FONT, size, "bold" if bold else "normal"),
                        bg=parent["bg"], fg=color, bd=0, padx=0, pady=0, anchor="w", **opts)

    @staticmethod
    def button(parent, name, cmd, primary=False):
        return tk.Button(parent, text=name, command=cmd, font=(FONT, 10, "bold" if primary else "normal"),
                         bg=TEAL if primary else "#e8eff1", fg="white" if primary else INK,
                         activebackground="#005e56" if primary else "#d5e6e6",
                         activeforeground="white" if primary else DARK,
                         disabledforeground="#8fa7af", padx=13, pady=6, relief="flat", bd=0, cursor="hand2")

    def build(self):
        root = self.root
        root.title(TITLE)
        root.configure(bg=BG)
        self.logo = tk.PhotoImage(file=str(ICON))
        root.iconphoto(True, self.logo)
        self.scale = scale = max(1, root.winfo_fpixels("1i") / 96)
        top = tk.Frame(root, bg=DARK, padx=22, pady=15)
        top.pack(fill="x")
        tk.Label(top, image=self.logo, bg=DARK, bd=0).pack(side="left", padx=(0, 10))
        self.text(top, "GTNH 中文维基", 15, "white", True).pack(side="left")
        self.text(top, "API 同步", 10, "#99c6c6").pack(side="left", padx=14)
        self.tray_button = self.button(top, "最小化到托盘", self.hide)
        self.tray_button.configure(bg="#254b59", fg="white", activebackground="#38606c",
                                   activeforeground="white", font=(FONT, 9))
        self.tray_button.pack(side="right")
        body = tk.Frame(root, bg=BG, padx=18, pady=14)
        body.pack(fill="both", expand=True)
        self.banner = tk.Frame(body, bg=PAPER, padx=14, pady=10)
        self.banner.pack(fill="x")
        self.badge = self.text(self.banner, "读取中", 10, TEAL, True)
        self.badge.pack(side="left", anchor="n", padx=(0, 15))
        self.message = self.text(self.banner, "", 10, justify="left", wraplength=int(508*scale))
        self.message.pack(side="left", fill="x", expand=True)
        self.banner.bind("<Configure>", lambda e: self.message.configure(
            wraplength=max(200, e.width - self.badge.winfo_reqwidth() - 52)))
        card = tk.Frame(body, bg=PAPER, padx=17, pady=14)
        card.pack(fill="x", pady=(12, 0))
        row = tk.Frame(card, bg=PAPER)
        row.pack(fill="x")
        self.heading = self.text(row, "本轮请求", 11, INK, True)
        self.heading.pack(side="left")
        self.ratio = self.text(row, "", 10, TEAL, True)
        self.ratio.pack(side="right")
        self.bar = tk.Canvas(card, height=7, highlightthickness=0, bd=0, bg="#e4eeef")
        self.bar.pack(fill="x", pady=(10, 7))
        self.fraction = 0
        self.bar.bind("<Configure>", self.paint_bar)
        self.detail = self.text(card, "", 9, DIM)
        self.detail.pack(fill="x")
        tk.Frame(card, height=1, bg=LINE).pack(fill="x", pady=12)
        row = tk.Frame(card, bg=PAPER)
        row.pack(fill="x")
        self.numbers = []
        for i, title in enumerate(["本次扫描 / 页", "本轮下载 / 页", "已复用 / 页", "本轮用时"]):
            row.columnconfigure(i, weight=1, uniform="stats")
            cell = tk.Frame(row, bg=PAPER)
            cell.grid(row=0, column=i, sticky="ew")
            self.text(cell, title, 9, DIM).pack(anchor="w")
            value = self.text(cell, "—", 16, INK, True)
            value.pack(anchor="w")
            self.numbers.append(value)
        tools = tk.Frame(body, bg=PAPER, padx=16, pady=11)
        tools.pack(fill="x", pady=(10, 0))
        row = tk.Frame(tools, bg=PAPER)
        row.pack(fill="x")
        self.text(row, "间隔 / 秒", 10, INK, True).pack(side="left")
        self.interval, self.budget = tk.StringVar(), tk.StringVar()
        self.spin = ttk.Spinbox(row, from_=2, to=86400, width=7, font=(FONT, 10),
                                textvariable=self.interval, justify="center")
        self.spin.pack(side="left", padx=(8, 4))
        self.apply_button = self.button(row, "应用", self.apply_interval)
        self.apply_button.configure(padx=7)
        self.apply_button.pack(side="left", padx=(0, 12))
        self.text(row, "每轮上限 / 次", 10, INK, True).pack(side="left")
        self.limit = ttk.Spinbox(row, from_=1, to=999999999, width=10, font=(FONT, 10),
                                 textvariable=self.budget, justify="center")
        self.limit.pack(side="left", padx=(9, 12))
        self.start_button = self.button(row, "开始同步", self.start, True)
        self.start_button.pack(side="right")
        self.stop_button = self.button(row, "停止并保留断点", self.stop)
        self.stop_button.pack(side="right", padx=(0, 9))
        self.estimate = self.text(tools, "", 9, DIM)
        self.estimate.pack(anchor="w", pady=(7, 0))
        self.budget.trace_add("write", self.estimate_budget)
        tk.Frame(tools, height=1, bg=LINE).pack(fill="x", pady=10)
        row = tk.Frame(tools, bg=PAPER)
        row.pack(fill="x")
        self.text(row, "API Key", 10, INK, True).pack(side="left")
        self.key_entry = ttk.Entry(row, show="•", font=(FONT, 10), exportselection=False)
        self.key_entry.pack(side="left", fill="x", expand=True, padx=(10, 10))
        self.save_button = self.button(row, "保存到本机", self.change_key)
        self.save_button.pack(side="left")
        self.clear_button = self.button(row, "清除本机密钥", lambda: self.change_key(clear=True))
        self.clear_button.pack(side="left", padx=(8, 0))
        self.key_note = self.text(tools, "", 9, DIM)
        self.key_note.pack(anchor="w", pady=(5, 0))
        foot = tk.Frame(body, bg=BG)
        foot.pack(side="bottom", fill="x", pady=(10, 0))
        for name, kind in [("打开本地文章", "articles"), ("打开归档目录", "archive"), ("操作说明", "guide")]:
            link = self.button(foot, name, lambda k=kind: self.open(k))
            link.configure(bg=BG, fg=TEAL, padx=4, pady=2, font=(FONT, 9))
            link.pack(side="left", padx=(0, 9))
        history = tk.Frame(body, bg=PAPER, padx=16, pady=11)
        history.pack(fill="both", expand=True, pady=(10, 0))
        row = tk.Frame(history, bg=PAPER)
        row.pack(fill="x", pady=(0, 6))
        self.text(row, "运行记录", 10, INK, True).pack(side="left")
        self.text(row, "仅保留本次窗口的最近 300 条", 9, DIM).pack(side="right")
        sb = ttk.Scrollbar(history)
        sb.pack(side="right", fill="y")
        self.history = tk.Text(history, font=(FONT, 9), width=55, height=4, relief="flat", wrap="word",
                               state="disabled", fg=INK, bg=PAPER, spacing3=4, yscrollcommand=sb.set)
        sb.configure(command=self.history.yview)
        self.history.tag_configure("time", foreground=DIM)
        self.history.tag_configure("error", foreground="#a52d28")
        self.history.pack(fill="both", expand=True)
        root.update_idletasks()
        width = max(int(700*scale), body.winfo_reqwidth() + 30)
        height = min(root.winfo_screenheight()-65, max(int(590*scale), root.winfo_reqheight()+12))
        root.minsize(width, min(height, root.winfo_reqheight()))
        root.geometry(f"{width}x{height}")

    def log(self, text, error=False):
        if text == self.last_log:
            return
        self.last_log = text
        widget = self.history
        widget.configure(state="normal")
        widget.insert("end", datetime.now().strftime("%H:%M:%S   "), "time")
        widget.insert("end", text.replace("\n", " ") + "\n", "error" if error else "")
        count = int(widget.index("end-1c").split(".")[0])
        if count > 301:
            widget.delete("1.0", f"{count-300}.0")
        widget.see("end")
        widget.configure(state="disabled")

    def paint_bar(self, event=None):
        self.bar.delete("all")
        if self.fraction:
            self.bar.create_rectangle(0, 0, self.bar.winfo_width()*self.fraction,
                                      self.bar.winfo_height(), width=0, fill="#118778")

    def estimate_budget(self, *_):
        try:
            cap = options(2, self.budget.get())["max_requests"]
            amount = f"本轮最多约 {cap / 1000:,.3f} 点"
        except ValueError:
            amount = "请输入有效的请求上限"
        self.estimate.configure(text=f"间隔至少 2 秒，请求含重试。{amount}，按每千次 1 点估算，实际以账单为准。")

    def apply_interval(self):
        try:
            cfg = options(self.interval.get(), self.budget.get())
            save_options(cfg)
        except (ValueError, OSError):
            self.log("应用失败，请检查间隔、请求上限和设置目录权限。", True)
            return
        self.active_interval = cfg["interval"]
        self.log(f"请求间隔已调整为 {self.active_interval:g} 秒，站点要求的额外等待仍生效。")

    def buttons(self, busy):
        self.busy = busy
        for control in (self.start_button, self.limit, self.key_entry, self.save_button, self.clear_button):
            control.configure(state="disabled" if busy else "normal")
        self.stop_button.configure(state="normal" if busy else "disabled")

    def refresh_key(self):
        try:
            from api_settings import load_key
            if os.environ.get("HUIJI_API_KEY", "").strip():
                note = "当前使用环境变量 HUIJI_API_KEY。保存或清除本机密钥不会改变本轮使用的密钥。"
            elif load_key():
                note = "已配置本机密钥。如需更换，请输入新密钥并保存。"
            else:
                note = "尚未配置密钥。请粘贴后保存，或设置环境变量 HUIJI_API_KEY。"
        except Exception:
            note = "无法读取密钥，请检查本机凭据或重新保存。"
        self.key_note.configure(text=note)

    def change_key(self, clear=False):
        if self.busy:
            return
        value = "" if clear else self.key_entry.get().strip()
        if not clear and not value:
            self.render("needs_key", "请先粘贴密钥，再保存到本机。")
            return
        try:
            from api_settings import save_key
            save_key(value)
        except Exception:
            self.render("failed", "本机密钥更新失败，请检查密钥格式和本机凭据权限。")
            return
        self.key_entry.delete(0, "end")
        self.refresh_key()
        self.render("ready", "已清除本机密钥。" if clear else "已将密钥保存到本机。")

    def render(self, state, note):
        label = STATES.get(state, "操作失败")
        error = state not in NORMAL | WARN
        color, bg = ("#a52d28", "#fff0ed") if error else (
            ("#8c5106", "#fff4da") if state in WARN else (TEAL, "#def4ed"))
        self.banner.configure(bg=bg)
        self.badge.configure(text=label, fg=color, bg=bg)
        self.message.configure(text=note, fg=color, bg=bg)
        used = self.current.get("network_requests", 0)
        cap = self.current.get("max_requests")
        self.ratio.configure(text=f"{used:,} / {cap:,} 次" if cap else "尚未开始")
        self.fraction = min(1, used / cap) if cap else 0
        self.paint_bar()
        self.detail.configure(text=f"已用约 {used / 1000:,.3f} 点（理论估算）")
        for widget, field in zip(self.numbers, ("checked_pages", "downloaded_pages", "reused_pages")):
            value = self.current.get(field)
            widget.configure(text="—" if value is None else f"{value:,}")
        self.log(label + "    " + note, error)
        if self.tray:
            self.tray.update(f"GTNH · {label}  |  本轮已请求 {used:,} 次")
            if self.hidden and not self.can_hide():
                self.show()

    def clock(self):
        if self.start_time is not None:
            self.elapsed = int(time.monotonic() - self.start_time)
        minutes, seconds = divmod(self.elapsed, 60)
        self.numbers[3].configure(text=f"{minutes // 60:02}:{minutes % 60:02}:{seconds:02}")
        self.root.after(400, self.clock)

    def start(self):
        if self.busy or self.exiting:
            return
        try:
            cfg = options(self.interval.get(), self.budget.get())
        except ValueError as exc:
            self.render("failed", str(exc))
            return
        if self.key_entry.get():
            self.render("needs_key", "有尚未保存的密钥。请先保存或删去输入框中的内容。")
            return
        try:
            from api_settings import load_key
            key = load_key()
        except Exception:
            self.render("failed", "本机密钥读取失败，请检查凭据或重新保存。")
            return
        if not key:
            self.render("needs_key", "请先配置有效的 API Key。")
            return
        try:
            save_options(cfg)
        except OSError:
            self.render("failed", "无法保存本机请求设置，请检查配置目录权限。")
            return
        self.current = cfg.copy()
        self.active_interval = cfg["interval"]
        cfg["interval_getter"] = lambda: self.active_interval
        self.stop_requested.clear()
        self.start_time = time.monotonic()
        self.buttons(True)
        self.render("starting", "正在检查归档和断点。")
        threading.Thread(target=sync, args=(self.store, key, cfg, self.events, self.stop_requested.is_set)).start()

    def drain(self):
        try:
            while True:
                action, data = self.events.get_nowait()
                if action == "tray":
                    {"show": self.show, "archive": lambda: self.open("archive"), "quit": self.quit}[data]()
                elif action == "progress":
                    self.current.update(data)
                    if self.stop_requested.is_set():
                        self.render("stopping", "正在等待当前操作结束。")
                    else:
                        self.render("running", phase_text(data))
                elif action == "finish":
                    self.elapsed = int(time.monotonic() - self.start_time)
                    self.start_time = None
                    self.buttons(False)
                    self.current.update(data)
                    note = data["message"]
                    if data.get("http_status") and f"HTTP {data['http_status']}" not in note:
                        note += f"  HTTP {data['http_status']}"
                    if data.get("pages") is not None:
                        note += f"  本地文章 {data['pages']:,} 页。"
                    self.render(data["state"], note)
                    if self.exiting:
                        self.quit()
                        return
                if self.exiting and not self.busy:
                    return
        except Empty:
            pass
        self.root.after(120, self.drain)

    def stop(self):
        if self.busy:
            self.stop_requested.set()
            self.stop_button.configure(state="disabled")
            self.render("stopping", "正在等待当前操作结束。")

    def open(self, kind):
        target = {"guide": Path(__file__).with_name("README.md"), "archive": self.store,
                  "articles": self.store / "articles" / "latest.jsonl"}[kind]
        try:
            os.startfile(str(target))
        except OSError:
            self.log("无法打开所选位置。请确认归档或文章已生成，并检查文件关联。", True)

    def can_hide(self):
        return bool(self.tray and self.tray.available)

    def unmapped(self, event):
        if event.widget is self.root and not self.hidden and not self.exiting:
            self.root.after_idle(self.check_minimized)

    def check_minimized(self):
        if self.root.state() == "iconic" and self.can_hide():
            self.hide()

    def hide(self):
        if self.can_hide():
            self.hidden = True
            self.root.withdraw()
        else:
            self.root.iconify()

    def show(self):
        self.hidden = False
        self.root.deiconify()
        self.root.state("normal")
        self.root.lift()

    def quit(self):
        self.exiting = True
        if self.busy:
            self.stop()
            self.log("等待操作安全结束后退出。")
            return
        if self.tray:
            self.tray.close()
        self.root.destroy()


def desktop():
    guard = nullcontext(True)
    if sys.platform == "win32":
        from api_tray import single_instance, user
        guard = single_instance(INSTANCE)
        user.SetProcessDPIAware()
    with guard as first:
        if first:
            root = tk.Tk()
            Panel(root)
            root.mainloop()
    return 0
