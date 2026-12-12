"""把 Zotero 主窗抬到最前，并可选把挡住它的窗口最小化（仅本地验证用）。

用法：
  python scripts/raise.py              抬到最前并打印前台窗口标题
  python scripts/raise.py --clear     顺带最小化与它相交、但不在它之下的其他窗口
"""
import ctypes
import sys
from ctypes import wintypes

user32 = ctypes.windll.user32
user32.SetProcessDPIAware()

HWND_TOPMOST = -1
HWND_NOTOPMOST = -2
SWP_NOMOVE = 0x0002
SWP_NOSIZE = 0x0001
SWP_SHOWWINDOW = 0x0040
SW_MINIMIZE = 6


def title_of(hwnd):
    n = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    user32.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def rect_of(hwnd):
    r = wintypes.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(r))
    return (r.left, r.top, r.right, r.bottom)


def visible_windows():
    out = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def cb(hwnd, _):
        if user32.IsWindowVisible(hwnd):
            t = title_of(hwnd)
            if t:
                out.append((hwnd, t))
        return True

    user32.EnumWindows(cb, 0)
    return out


def main():
    clear = '--clear' in sys.argv
    only = None
    if '--minimize' in sys.argv:
        only = sys.argv[sys.argv.index('--minimize') + 1]
    wins = visible_windows()
    zot = [(h, t) for h, t in wins if 'Zotero' in t and t != 'Zotero']
    if not zot:
        raise SystemExit('没有找到 Zotero 窗口')
    hwnd, title = max(zot, key=lambda x: (rect_of(x[0])[2] - rect_of(x[0])[0]))
    zr = rect_of(hwnd)

    if only:
        for h, t in wins:
            if h != hwnd and only in t:
                user32.ShowWindow(h, SW_MINIMIZE)
                print('minimized:', t)
    elif clear:
        for h, t in wins:
            if h == hwnd:
                continue
            r = rect_of(h)
            overlap = not (r[2] <= zr[0] or r[0] >= zr[2] or r[3] <= zr[1] or r[1] >= zr[3])
            if overlap and r[2] - r[0] > 200 and r[3] - r[1] > 200:
                user32.ShowWindow(h, SW_MINIMIZE)
                print('minimized:', t)

    user32.ShowWindow(hwnd, 9)
    user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW)
    user32.SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW)
    user32.SetForegroundWindow(hwnd)
    fg = user32.GetForegroundWindow()
    print('target:', title, rect_of(hwnd))
    print('foreground:', title_of(fg))


main()
