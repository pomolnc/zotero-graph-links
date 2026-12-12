"""抓 Zotero 窗口：先强制前置，再分别用 PrintWindow 与屏幕 BitBlt 各存一张。

用法：python scripts/grab_zotero.py build/shot.png
两路都存（shot.png / shot-print.png），哪张有内容用哪张——Win11 的 DWM 下
PrintWindow 对硬件加速窗口经常返回纯色，BitBlt 又受遮挡影响，只能都试。
"""
import ctypes
import sys
import time
import zlib
from ctypes import wintypes

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
user32.SetProcessDPIAware()

HWND_TOPMOST = -1
HWND_NOTOPMOST = -2
SWP_FLAGS = 0x0001 | 0x0002 | 0x0040


def title_of(hwnd):
    n = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    user32.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def find(sub):
    best = [None]

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def cb(hwnd, _):
        if user32.IsWindowVisible(hwnd):
            t = title_of(hwnd)
            if sub in t:
                r = wintypes.RECT()
                user32.GetWindowRect(hwnd, ctypes.byref(r))
                area = (r.right - r.left) * (r.bottom - r.top)
                if best[0] is None or area > best[0][1]:
                    best[0] = (hwnd, area, (r.left, r.top, r.right, r.bottom), t)
        return True

    user32.EnumWindows(cb, 0)
    return best[0]


def force_foreground(hwnd):
    fg = user32.GetForegroundWindow()
    tid_fg = user32.GetWindowThreadProcessId(fg, None)
    tid_me = ctypes.windll.kernel32.GetCurrentThreadId()
    user32.AttachThreadInput(tid_me, tid_fg, True)
    user32.ShowWindow(hwnd, 9)
    user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_FLAGS)
    user32.SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_FLAGS)
    user32.BringWindowToTop(hwnd)
    user32.SetForegroundWindow(hwnd)
    user32.SetFocus(hwnd)
    user32.AttachThreadInput(tid_me, tid_fg, False)


def png(path, width, height, bgra):
    raw = b''
    stride = width * 4
    for y in range(height - 1, -1, -1):
        row = bgra[y * stride:(y + 1) * stride]
        raw += b'\x00' + bytes(row[i] for i in range(len(row) - 1, -1, -1) if True)[0:0]
        px = bytearray()
        for x in range(0, stride, 4):
            b, g, r = row[x], row[x + 1], row[x + 2]
            px += bytes((r, g, b))
        raw += b'\x00' + bytes(px)

    def chunk(tag, data):
        return (len(data).to_bytes(4, 'big') + tag + data
                + (zlib.crc32(tag + data) & 0xffffffff).to_bytes(4, 'big'))

    out = b'\x89PNG\r\n\x1a\n'
    out += chunk(b'IHDR', width.to_bytes(4, 'big') + height.to_bytes(4, 'big')
                 + bytes((8, 2, 0, 0, 0)))
    out += chunk(b'IDAT', zlib.compress(raw, 6))
    out += chunk(b'IEND', b'')
    with open(path, 'wb') as fh:
        fh.write(out)


def capture_print(hwnd, w, h, path):
    hdc = user32.GetDC(hwnd)
    mem = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    gdi32.SelectObject(mem, bmp)
    user32.PrintWindow(hwnd, mem, 2)  # PW_RENDERFULLCONTENT

    class BIH(ctypes.Structure):
        _fields_ = [('biSize', wintypes.DWORD), ('biWidth', wintypes.LONG),
                    ('biHeight', wintypes.LONG), ('biPlanes', wintypes.WORD),
                    ('biBitCount', wintypes.WORD), ('biCompression', wintypes.DWORD),
                    ('biSizeImage', wintypes.DWORD), ('biXPelsPerMeter', wintypes.LONG),
                    ('biYPelsPerMeter', wintypes.LONG), ('biClrUsed', wintypes.DWORD),
                    ('biClrImportant', wintypes.DWORD)]

    bi = BIH(ctypes.sizeof(BIH), w, -h, 1, 32, 0, 0, 0, 0, 0, 0)
    buf = ctypes.create_string_buffer(w * h * 4)
    gdi32.GetDIBits(mem, bmp, 0, h, buf, ctypes.byref(bi), 0)
    png(path, w, h, buf.raw)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mem)
    user32.ReleaseDC(hwnd, hdc)


def capture_screen(x, y, w, h, path):
    hdc = user32.GetDC(0)
    mem = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    gdi32.SelectObject(mem, bmp)
    gdi32.BitBlt(mem, 0, 0, w, h, hdc, x, y, 0x00CC0020 | 0x40000000)

    class BIH(ctypes.Structure):
        _fields_ = [('biSize', wintypes.DWORD), ('biWidth', wintypes.LONG),
                    ('biHeight', wintypes.LONG), ('biPlanes', wintypes.WORD),
                    ('biBitCount', wintypes.WORD), ('biCompression', wintypes.DWORD),
                    ('biSizeImage', wintypes.DWORD), ('biXPelsPerMeter', wintypes.LONG),
                    ('biYPelsPerMeter', wintypes.LONG), ('biClrUsed', wintypes.DWORD),
                    ('biClrImportant', wintypes.DWORD)]

    bi = BIH(ctypes.sizeof(BIH), w, -h, 1, 32, 0, 0, 0, 0, 0, 0)
    buf = ctypes.create_string_buffer(w * h * 4)
    gdi32.GetDIBits(mem, bmp, 0, h, buf, ctypes.byref(bi), 0)
    png(path, w, h, buf.raw)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mem)
    user32.ReleaseDC(0, hdc)


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else 'build/zotero.png'
    sub = sys.argv[2] if len(sys.argv) > 2 else 'Zotero'
    hit = find(sub)
    if not hit:
        raise SystemExit('没找到窗口：' + sub)
    hwnd, _, (l, t, r, b), title = hit
    force_foreground(hwnd)
    time.sleep(1.0)
    print('foreground:', title_of(user32.GetForegroundWindow()))
    w, h = r - l, b - t
    capture_print(hwnd, w, h, out.replace('.png', '-print.png'))
    capture_screen(l, t, w, h, out)
    print('saved', out, w, h)


main()
