"""总览真机验证驱动：用 Zotero「执行 JavaScript」改状态，再截图谱窗口。

每个动作都是「开对话框 -> 清空 -> 输入 -> Ctrl+R -> 关对话框 -> 前置图谱窗 -> 截图」。
输入走短脚本（实测 1000 字符会丢字），所以一段脚本只做一件事。
"""
import ctypes
import os
import sys
import time
from ctypes import wintypes

# 按脚本自身位置找 dt，别写死本机路径：换机、换工作区都不用改
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dt  # noqa: E402

GRAPH_GEO = (120, 40, 2100, 1480)     # 截图用几何
DRIVE_GEO = (200, 300, 1900, 1200)    # 驱动用几何：让出主窗菜单栏
TOOL = (480, 100)
DEVELOPER = (470, 322)
RUN_JS = (790, 380)
TEXTAREA = (600, 450)
DIALOG_X = (2168, 114)

user32 = ctypes.windll.user32
user32.SetProcessDPIAware()


def find(sub):
    hits = []

    def cb(hwnd, _):
        if not user32.IsWindowVisible(hwnd):
            return True
        n = user32.GetWindowTextLengthW(hwnd)
        buf = ctypes.create_unicode_buffer(n + 1)
        user32.GetWindowTextW(hwnd, buf, n + 1)
        if sub.lower() in buf.value.lower():
            hits.append(hwnd)
        return True

    user32.EnumWindows(ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)(cb), 0)
    return hits


def place(title, geo):
    x, y, w, h = geo
    for hwnd in find(title):
        user32.ShowWindow(hwnd, 9)
        user32.SetWindowPos(hwnd, 0, x, y, w, h, 0x0004 | 0x0040)


def front(title):
    for hwnd in find(title):
        user32.BringWindowToTop(hwnd)
        user32.SetForegroundWindow(hwnd)
        time.sleep(0.4)


def run_js(code):
    place('Zotero Graph Links', DRIVE_GEO)
    front('Virtual Fixtures - Zotero')
    time.sleep(0.4)
    dt.click(*TOOL)
    time.sleep(0.8)
    dt.click(*DEVELOPER)
    time.sleep(0.8)
    dt.click(*RUN_JS)
    time.sleep(2.0)
    dt.click(*TEXTAREA)
    time.sleep(0.4)
    dt.send_keys('CTRL+A')
    dt.send_keys('DELETE')
    dt.type_text(code)
    time.sleep(0.5)
    dt.send_keys('CTRL+R')
    time.sleep(2.5)
    dt.click(*DIALOG_X)
    time.sleep(1.0)


def shot(path, settle=2.5):
    place('Zotero Graph Links', GRAPH_GEO)
    front('Zotero Graph Links')
    time.sleep(settle)
    dt.shot(path, list(GRAPH_GEO))
    print('saved', path)


def main(argv):
    step = argv[1]
    out = argv[2]
    codes = {
        'timeline': "Services.wm.getMostRecentWindow('zotero-graph-window').ZoteroGraphUI.setLayoutMode('timeline')",
        'force': "Services.wm.getMostRecentWindow('zotero-graph-window').ZoteroGraphUI.setLayoutMode('force')",
        'radial': "Services.wm.getMostRecentWindow('zotero-graph-window').ZoteroGraphUI.setLayoutMode('radial')",
        'light': "Zotero.Prefs.set('browser.theme.toolbar-theme',1,true)",
        'dark': "Zotero.Prefs.set('browser.theme.toolbar-theme',0,true)",
        'library': "var W=Services.wm.getMostRecentWindow('zotero-graph-window'),s=W.document.getElementById('overviewScope');s.value='library';s.dispatchEvent(new W.Event('change'))",
        'collection': "var W=Services.wm.getMostRecentWindow('zotero-graph-window'),s=W.document.getElementById('overviewScope');s.value='collection';s.dispatchEvent(new W.Event('change'))",
        'isolated': "var U=Services.wm.getMostRecentWindow('zotero-graph-window').ZoteroGraphUI;var n=U.state.graph.nodes.filter(function(x){return x.degree===0})[0];U.selectNode(n.id)",
        'csv': "Services.wm.getMostRecentWindow('zotero-graph-window').ZoteroGraphUI.exportCSV()",
        'svg': "Services.wm.getMostRecentWindow('zotero-graph-window').ZoteroGraphUI.exportSVG()",
        'filter-isolated': "var W=Services.wm.getMostRecentWindow('zotero-graph-window'),s=W.document.getElementById('coverageFilter');s.value='isolated';W.ZoteroGraphUI.applyFilters()",
        'filter-all': "var W=Services.wm.getMostRecentWindow('zotero-graph-window'),s=W.document.getElementById('coverageFilter');s.value='all';W.ZoteroGraphUI.applyFilters()",
        'fit': "Services.wm.getMostRecentWindow('zotero-graph-window').ZoteroGraphUI.fitView()",
        'open': "Services.wm.getMostRecentWindow('zotero-graph-window').ZoteroGraphUI.openSelected()",
        'rebuild': "var W=Services.wm.getMostRecentWindow('zotero-graph-window');W.ZoteroGraphUI.render(W.ZoteroGraphUI.state.rawGraph)",
    }
    if step not in codes:
        print('unknown step', step)
        return 2
    run_js(codes[step])
    if out != '-':
        shot(out)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
