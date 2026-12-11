"""抓取某个进程的主窗口为位图（PrintWindow，含被遮挡窗口）。

用法: python grab_window.py <pid> [输出路径]
  输出路径以 .bmp 结尾时直接落 BMP（约 10MB/张），其它后缀（如 .png）
  会用 Pillow 转成对应格式。
"""
import ctypes
from ctypes import wintypes
import struct
import sys

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
kernel32 = ctypes.windll.kernel32

# 高 DPI 屏幕上必须是 DPI-aware 进程，否则 GetWindowRect 只返回逻辑尺寸，
# 抓到的图只有窗口的左上四分之一。
try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    user32.SetProcessDPIAware()


class RECT(ctypes.Structure):
    _fields_ = [("left", wintypes.LONG), ("top", wintypes.LONG),
                ("right", wintypes.LONG), ("bottom", wintypes.LONG)]


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD), ("biWidth", wintypes.LONG),
        ("biHeight", wintypes.LONG), ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD), ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD), ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG), ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


target_pid = int(sys.argv[1])
out_path = sys.argv[2] if len(sys.argv) > 2 else "build/window.bmp"
found = []


@ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
def enum_cb(hwnd, lparam):
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    if pid.value == target_pid and user32.IsWindowVisible(hwnd):
        n = user32.GetWindowTextLengthW(hwnd)
        if n > 0:
            buf = ctypes.create_unicode_buffer(n + 1)
            user32.GetWindowTextW(hwnd, buf, n + 1)
            r = RECT()
            user32.GetWindowRect(hwnd, ctypes.byref(r))
            w = r.right - r.left
            h = r.bottom - r.top
            if w > 300 and h > 200:
                found.append((hwnd, buf.value, w, h))
    return True


user32.EnumWindows(enum_cb, 0)
print("candidates:", [(f[1], f[2], f[3]) for f in found])
if not found:
    raise SystemExit(1)

dialog = [f for f in found if f[1].startswith("ZG ") or "Graph" in f[1]]
hwnd, title, w, h = (dialog[0] if dialog else max(found, key=lambda x: x[2] * x[3]))
hdc_win = user32.GetWindowDC(hwnd)
hdc_mem = gdi32.CreateCompatibleDC(hdc_win)
hbm = gdi32.CreateCompatibleBitmap(hdc_win, w, h)
gdi32.SelectObject(hdc_mem, hbm)
ok = user32.PrintWindow(hwnd, hdc_mem, 2)
bmi = BITMAPINFOHEADER()
bmi.biSize = ctypes.sizeof(BITMAPINFOHEADER)
bmi.biWidth = w
bmi.biHeight = -h
bmi.biPlanes = 1
bmi.biBitCount = 32
bmi.biCompression = 0
size = w * 4 * h
buf = ctypes.create_string_buffer(size)
gdi32.GetDIBits(hdc_mem, hbm, 0, h, buf, ctypes.byref(bmi), 0)
bmp_path = out_path if out_path.lower().endswith(".bmp") else out_path + ".bmp"
with open(bmp_path, "wb") as f:
    f.write(b"BM")
    f.write(struct.pack("<IHHI", 54 + size, 0, 0, 54))
    f.write(struct.pack("<IiiHHIIiiII", 40, w, -h, 1, 32, 0, size, 0, 0, 0, 0))
    f.write(buf.raw[:size])

if bmp_path != out_path:
    # 非 .bmp 后缀（如 .png）用 Pillow 转一下；BMP 单张 10MB，长跑会吃满磁盘
    from PIL import Image
    Image.open(bmp_path).save(out_path)
    import os
    os.remove(bmp_path)

print("grabbed", title, w, h, "printwindow=", ok, out_path)
