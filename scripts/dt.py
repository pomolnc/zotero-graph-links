"""桌面自动化小工具（Win32，无第三方依赖）。

用途：无浏览器扩展时，用"截图 + 鼠标 + 键盘"操作已在登录态的 Edge 窗口。
仅用于本地调试/一次性运维脚本，不随插件打包。

用法：
  python dt.py list                     列出可见顶层窗口
  python dt.py focus <标题子串>          还原并前置窗口
  python dt.py shot <输出png> [x y w h]  整屏或指定区域截图
  python dt.py click <x> <y> [--double] 屏幕坐标（物理像素）单击/双击
  python dt.py wheel <x> <y> <n>         在 (x,y) 处滚轮，正数向上、负数向下
  python dt.py drag <x1> <y1> <x2> <y2>  按下左键从起点拖到终点（拖拽平移/拖节点）
  python dt.py type "<文本>"             以 Unicode 键入（支持中文）
  python dt.py key <KEY> [<KEY> ...]     发送按键，如 CTRL+L / CTRL+V / ENTER / TAB
"""
import ctypes
import struct
import sys
import time
import zlib
from ctypes import wintypes

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
user32.SetProcessDPIAware()

# ---------- 输入 ----------
INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_WHEEL = 0x0800

ULONG_PTR = ctypes.c_ulonglong if ctypes.sizeof(ctypes.c_void_p) == 8 else ctypes.c_ulong


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [('dx', wintypes.LONG), ('dy', wintypes.LONG), ('mouseData', wintypes.DWORD),
                ('dwFlags', wintypes.DWORD), ('time', wintypes.DWORD),
                ('dwExtraInfo', ULONG_PTR)]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [('wVk', wintypes.WORD), ('wScan', wintypes.WORD), ('dwFlags', wintypes.DWORD),
                ('time', wintypes.DWORD), ('dwExtraInfo', ULONG_PTR)]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [('uMsg', wintypes.DWORD), ('wParamL', wintypes.WORD), ('wParamH', wintypes.WORD)]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [('mi', MOUSEINPUT), ('ki', KEYBDINPUT), ('hi', HARDWAREINPUT)]


class INPUT(ctypes.Structure):
    _anonymous_ = ('u',)
    _fields_ = [('type', wintypes.DWORD), ('u', _INPUT_UNION)]


def _send(*inputs):
    n = len(inputs)
    arr = (INPUT * n)(*inputs)
    user32.SendInput(n, ctypes.byref(arr), ctypes.sizeof(INPUT))


def _ki(vk=0, scan=0, flags=0):
    i = INPUT()
    i.type = INPUT_KEYBOARD
    i.ki = KEYBDINPUT(vk, scan, flags, 0, 0)
    return i


def type_text(text):
    for ch in text:
        if ch == '\n':
            _send(_ki(0x0D, 0, 0), _ki(0x0D, 0, KEYEVENTF_KEYUP))
            continue
        code = ord(ch)
        _send(_ki(0, code, KEYEVENTF_UNICODE), _ki(0, code, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP))
        time.sleep(0.012)


VK = {
    'CTRL': 0x11, 'SHIFT': 0x10, 'ALT': 0x12, 'ENTER': 0x0D, 'TAB': 0x09, 'ESC': 0x1B,
    'BACKSPACE': 0x08, 'DELETE': 0x2E, 'HOME': 0x24, 'END': 0x23, 'PAGEUP': 0x21,
    'PAGEDOWN': 0x22, 'UP': 0x26, 'DOWN': 0x28, 'LEFT': 0x25, 'RIGHT': 0x27, 'SPACE': 0x20,
}
for _c in 'ABCDEFGHIJKLMNOPQRSTUVWXYZ':
    VK[_c] = ord(_c)
for _d in '0123456789':
    VK[_d] = ord(_d)


def send_keys(spec):
    parts = [p.strip().upper() for p in spec.split('+') if p.strip()]
    mods = [p for p in parts if p in ('CTRL', 'SHIFT', 'ALT')]
    main = [p for p in parts if p not in ('CTRL', 'SHIFT', 'ALT')]
    for m in mods:
        _send(_ki(VK[m], 0, 0))
    for k in main:
        if len(k) == 1 and k not in VK:
            type_text(k)
            continue
        vk = VK.get(k)
        if vk is None:
            raise SystemExit('unknown key: ' + k)
        _send(_ki(vk, 0, 0), _ki(vk, 0, KEYEVENTF_KEYUP))
        time.sleep(0.03)
    for m in reversed(mods):
        _send(_ki(VK[m], 0, KEYEVENTF_KEYUP))


def click(x, y, double=False, settle=0.18, right=False):
    down = MOUSEEVENTF_RIGHTDOWN if right else MOUSEEVENTF_LEFTDOWN
    up = MOUSEEVENTF_RIGHTUP if right else MOUSEEVENTF_LEFTUP
    user32.SetCursorPos(int(x), int(y))
    time.sleep(0.12)
    for i in range(2 if double else 1):
        user32.mouse_event(down, 0, 0, 0, 0)
        time.sleep(0.04)
        user32.mouse_event(up, 0, 0, 0, 0)
        if double:
            time.sleep(0.06)
    time.sleep(settle)


def drag(x1, y1, x2, y2, steps=14, settle=0.3):
    """按下左键从 (x1,y1) 拖到 (x2,y2) 再松开。用于验证"拖拽平移/拖拽节点"。"""
    user32.SetCursorPos(int(x1), int(y1))
    time.sleep(0.15)
    user32.mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
    time.sleep(0.1)
    for i in range(1, steps + 1):
        user32.SetCursorPos(
            int(x1 + (x2 - x1) * i / steps),
            int(y1 + (y2 - y1) * i / steps),
        )
        time.sleep(0.02)
    time.sleep(0.12)
    user32.mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
    time.sleep(settle)


# ---------- 窗口 ----------
SW_RESTORE = 9


def list_windows():
    out = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def cb(hwnd, _):
        if not user32.IsWindowVisible(hwnd):
            return True
        n = user32.GetWindowTextLengthW(hwnd)
        if not n:
            return True
        buf = ctypes.create_unicode_buffer(n + 1)
        user32.GetWindowTextW(hwnd, buf, n + 1)
        r = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        out.append((hwnd, buf.value, r.left, r.top, r.right - r.left, r.bottom - r.top))
        return True

    user32.EnumWindows(cb, 0)
    return out


def find_window(sub):
    cands = [w for w in list_windows() if sub.lower() in w[1].lower()]
    if not cands:
        return None
    cands.sort(key=lambda w: (w[4] * w[5]), reverse=True)
    return cands[0]


def focus(sub):
    w = find_window(sub)
    if not w:
        raise SystemExit('window not found: ' + sub)
    hwnd = w[0]
    user32.ShowWindow(hwnd, SW_RESTORE)
    time.sleep(0.35)
    user32.SetForegroundWindow(hwnd)
    time.sleep(0.25)
    # SetForegroundWindow 被前台锁拒绝时（全屏游戏/另一个 app 正持锁）会静默失败，
    # 表现为"窗口没前置、截图还是别人"。用 TOPMOST 往返把 Z 序强行顶上来再验一次。
    if user32.GetForegroundWindow() != hwnd:
        HWND_TOPMOST, HWND_NOTOPMOST = -1, -2
        SWP_NOMOVE, SWP_NOSIZE = 0x0002, 0x0001
        flags = SWP_NOMOVE | SWP_NOSIZE
        user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags)
        user32.SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, flags)
        user32.SetForegroundWindow(hwnd)
        time.sleep(0.3)
    return w


# ---------- 截图 ----------
SRCCOPY = 0x00CC0020
BI_RGB = 0


def _png(path, width, height, bgra):
    raw = bytearray()
    stride = width * 4
    for y in range(height - 1, -1, -1):
        row = bgra[y * stride:(y + 1) * stride]
        raw.append(0)
        raw.extend(b''.join(row[i:i + 3][::-1] for i in range(0, len(row), 4)))

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack(
            '>I', zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)
    with open(path, 'wb') as fh:
        fh.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr)
                 + chunk(b'IDAT', zlib.compress(bytes(raw), 6)) + chunk(b'IEND', b''))


def shot(path, box=None):
    if box:
        x, y, width, height = [int(v) for v in box]
    else:
        x, y = 0, 0
        width = user32.GetSystemMetrics(78)
        height = user32.GetSystemMetrics(79)
    screen = user32.GetDC(0)
    mem = gdi32.CreateCompatibleDC(screen)
    bmp = gdi32.CreateCompatibleBitmap(screen, width, height)
    gdi32.SelectObject(mem, bmp)
    gdi32.BitBlt(mem, 0, 0, width, height, screen, x, y, SRCCOPY)

    class BIH(ctypes.Structure):
        _fields_ = [('biSize', wintypes.DWORD), ('biWidth', wintypes.LONG),
                    ('biHeight', wintypes.LONG), ('biPlanes', wintypes.WORD),
                    ('biBitCount', wintypes.WORD), ('biCompression', wintypes.DWORD),
                    ('biSizeImage', wintypes.DWORD), ('biXPelsPerMeter', wintypes.LONG),
                    ('biYPelsPerMeter', wintypes.LONG), ('biClrUsed', wintypes.DWORD),
                    ('biClrImportant', wintypes.DWORD)]

    bi = BIH()
    bi.biSize = ctypes.sizeof(BIH)
    bi.biWidth = width
    bi.biHeight = height
    bi.biPlanes = 1
    bi.biBitCount = 32
    bi.biCompression = BI_RGB
    buf = ctypes.create_string_buffer(width * height * 4)
    gdi32.GetDIBits(mem, bmp, 0, height, buf, ctypes.byref(bi), 0)
    _png(path, width, height, buf.raw)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mem)
    user32.ReleaseDC(0, screen)
    print('saved', path, width, height)


def wheel(x, y, notches, settle=0.3):
    """在 (x, y) 处滚轮：notches>0 向上，<0 向下；一个 notch = 120 单位。"""
    user32.SetCursorPos(int(x), int(y))
    time.sleep(0.1)
    step = 120 if notches > 0 else -120
    for _ in range(abs(int(notches))):
        user32.mouse_event(MOUSEEVENTF_WHEEL, 0, 0, step, 0)
        time.sleep(0.06)
    time.sleep(settle)


def main(argv):
    cmd = argv[1] if len(argv) > 1 else 'list'
    if cmd == 'list':
        for w in list_windows():
            print(w)
    elif cmd == 'focus':
        print(focus(argv[2]))
    elif cmd == 'shot':
        box = argv[3:7] if len(argv) >= 7 else None
        shot(argv[2], box)
    elif cmd == 'click':
        click(int(argv[2]), int(argv[3]), double='--double' in argv, right='--right' in argv)
        print('clicked', argv[2], argv[3])
    elif cmd == 'type':
        type_text(argv[2])
        print('typed', len(argv[2]), 'chars')
    elif cmd == 'key':
        for spec in argv[2:]:
            send_keys(spec)
            time.sleep(0.12)
        print('keys', argv[2:])
    elif cmd == 'wheel':
        wheel(int(argv[2]), int(argv[3]), int(argv[4]))
        print('wheel', argv[2], argv[3], argv[4])
    elif cmd == 'drag':
        drag(int(argv[2]), int(argv[3]), int(argv[4]), int(argv[5]))
        print('dragged', argv[2], argv[3], '->', argv[4], argv[5])
    elif cmd == 'active':
        hwnd = user32.GetForegroundWindow()
        n = user32.GetWindowTextLengthW(hwnd)
        b = ctypes.create_unicode_buffer(n + 1)
        user32.GetWindowTextW(hwnd, b, n + 1)
        print('foreground:', b.value)
    else:
        raise SystemExit(__doc__)


if __name__ == '__main__':
    main(sys.argv)
