"""按标题定位窗口并摆到指定位置/尺寸（Win32 SetWindowPos）。

用途：真机截图时把窗口收进屏幕可见区域。高 DPI 下窗口按物理像素报告，
默认最大化尺寸会超出屏幕下沿，最后一行按钮会被截掉半截。

用法：
  python scripts/move.py <标题子串> <x> <y> <w> <h>
  python scripts/move.py "Zotero Graph Links" 120 40 2100 1480
"""
import ctypes
import sys
from ctypes import wintypes

user32 = ctypes.windll.user32
user32.SetProcessDPIAware()

SWP_NOZORDER = 0x0004
SWP_SHOWWINDOW = 0x0040


def find(sub):
    hits = []

    def cb(hwnd, _):
        if not user32.IsWindowVisible(hwnd):
            return True
        n = user32.GetWindowTextLengthW(hwnd)
        if n == 0:
            return True
        buf = ctypes.create_unicode_buffer(n + 1)
        user32.GetWindowTextW(hwnd, buf, n + 1)
        if sub.lower() in buf.value.lower():
            hits.append((hwnd, buf.value))
        return True

    user32.EnumWindows(ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)(cb), 0)
    return hits


def main(argv):
    if len(argv) < 6:
        print(__doc__)
        return 2
    sub, x, y, w, h = argv[1], int(argv[2]), int(argv[3]), int(argv[4]), int(argv[5])
    hits = find(sub)
    if not hits:
        print('未找到窗口：' + sub)
        return 1
    # 同名窗口取第一个：验证脚本一次只开一个图谱窗口
    hwnd, title = hits[0]
    user32.SetWindowPos(hwnd, 0, x, y, w, h, SWP_NOZORDER | SWP_SHOWWINDOW)
    rect = wintypes.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(rect))
    print('moved', title, rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
