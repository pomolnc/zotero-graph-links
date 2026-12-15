"""真机验证：把 build/rjs.js 输入 Zotero「执行 JavaScript」对话框并执行（仅本地验证用）。

对话框保持打开，执行完最小化，不挡后面的真实鼠标操作；下次调用再还原。
写法上先强制抢焦点并核对 GetForegroundWindow()==对话框，抢不到就退出、绝不盲打
（本机有别的程序会时不时抢前台，盲打会把代码敲进无关文档）。

用法：
  python scripts/run_js_real.py [等待秒数] [--check]   --check 首次打开时勾选「作为异步函数执行」
"""
import ctypes
import os
import sys
import time
from ctypes import wintypes

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dt  # noqa: E402

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
user32.SetProcessDPIAware()
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def find(sub):
    hits = []

    def cb(hwnd, _):
        if user32.IsWindowVisible(hwnd):
            n = user32.GetWindowTextLengthW(hwnd)
            buf = ctypes.create_unicode_buffer(n + 1)
            user32.GetWindowTextW(hwnd, buf, n + 1)
            if sub.lower() in buf.value.lower():
                hits.append(hwnd)
        return True

    user32.EnumWindows(ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)(cb), 0)
    return hits


def rect(hwnd):
    r = wintypes.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(r))
    return r.left, r.top, r.right - r.left, r.bottom - r.top


def force_focus(hwnd):
    user32.ShowWindow(hwnd, 9)
    time.sleep(0.4)
    for _ in range(6):
        fg = user32.GetForegroundWindow()
        if fg == hwnd:
            return True
        tf = user32.GetWindowThreadProcessId(fg, None)
        tc = kernel32.GetCurrentThreadId()
        user32.AttachThreadInput(tc, tf, True)
        user32.BringWindowToTop(hwnd)
        user32.SetForegroundWindow(hwnd)
        try:
            user32.SetFocus(hwnd)
        except Exception:
            pass
        user32.AttachThreadInput(tc, tf, False)
        time.sleep(0.35)
    return user32.GetForegroundWindow() == hwnd


def main():
    wait = 3.0
    for a in sys.argv[1:]:
        if a.replace('.', '', 1).isdigit():
            wait = float(a)
    hs = find('执行 JavaScript')
    if not hs:
        print('dialog not found')
        return 1
    hwnd = hs[0]
    if not force_focus(hwnd):
        print('cannot focus dialog; refusing to type')
        return 2
    # 挪回屏幕内再操作
    user32.SetWindowPos(hwnd, 0, 367, 96, 1826, 1471, 0x0004 | 0x0040)
    if not force_focus(hwnd):
        print('cannot focus dialog after move; refusing to type')
        return 2
    x, y, w, h = rect(hwnd)
    if '--check' in sys.argv:
        dt.click(x + int(w * 0.547), y + int(h * 0.121))
        time.sleep(0.2)
    dt.click(x + int(w * 0.28), y + int(h * 0.45))
    time.sleep(0.3)
    if user32.GetForegroundWindow() != hwnd:
        print('focus lost before typing; abort')
        return 2
    dt.send_keys('CTRL+A')
    dt.send_keys('DELETE')
    code = open(os.path.join(ROOT, 'build', 'rjs.js'), encoding='utf-8').read()
    dt.type_text(code)
    time.sleep(0.4)
    dt.send_keys('CTRL+R')
    time.sleep(wait)
    dt.shot(os.path.join(ROOT, 'build', 'js-result.png'), [x, y, w, h])
    # 最小化对话框，让后面的图谱窗口露出来
    user32.ShowWindow(hwnd, 6)
    time.sleep(0.3)
    return 0


if __name__ == '__main__':
    sys.exit(main())
