"""在 Zotero 主窗口的客户区坐标上点一下（用于真机调试时选中条目）。"""
import ctypes
import sys
import time
from ctypes import wintypes

user32 = ctypes.windll.user32
user32.SetProcessDPIAware()

MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004


def main_window():
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def cb(hwnd, lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        n = user32.GetWindowTextLengthW(hwnd)
        if n == 0:
            return True
        buf = ctypes.create_unicode_buffer(n + 1)
        user32.GetWindowTextW(hwnd, buf, n + 1)
        if 'Zotero' in buf.value:
            rect = wintypes.RECT()
            user32.GetClientRect(hwnd, ctypes.byref(rect))
            found.append((hwnd, buf.value, rect.right, rect.bottom))
        return True

    user32.EnumWindows(cb, 0)
    found.sort(key=lambda x: x[2] * x[3], reverse=True)
    return found[0] if found else None


def click(hwnd, cx, cy):
    pt = wintypes.POINT(cx, cy)
    user32.ClientToScreen(hwnd, ctypes.byref(pt))
    user32.SetCursorPos(pt.x, pt.y)
    time.sleep(0.15)
    user32.mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
    time.sleep(0.05)
    user32.mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
    return pt.x, pt.y


if __name__ == '__main__':
    cx = int(sys.argv[1]) if len(sys.argv) > 1 else 400
    cy = int(sys.argv[2]) if len(sys.argv) > 2 else 166
    win = main_window()
    if not win:
        print('no window')
        sys.exit(1)
    hwnd, title, w, h = win
    print('window:', title, 'client', w, 'x', h)
    print('clicked screen at', click(hwnd, cx, cy))
