"""报告插件在 profile 里的注册/启用状态（只读，不改任何文件）。

把 xpi 直接放进 profile 的 extensions/ 属于 sideload，Zotero 7+ 会把这类「外来安装」
登记成 userDisabled（页面上看得见、但没在跑）；而且扫描新投放的 xpi 只在宿主版本
变化时发生，所以「cp 完重启却没反应」多半是这两种情况之一。

deploy.sh 用它决定下一步提示什么。用法：
    python scripts/addon_state.py <profile> <plugin-id>
输出：active / disabled / missing
"""

import json
import os
import sys


def main(argv):
    if len(argv) != 3:
        print('usage: addon_state.py <profile> <plugin-id>', file=sys.stderr)
        return 2
    _, profile, plugin_id = argv

    path = os.path.join(profile, 'extensions.json')
    if not os.path.exists(path):
        print('missing')
        return 0

    with open(path, encoding='utf-8') as fh:
        data = json.load(fh)

    for addon in data.get('addons', []):
        if addon.get('id') != plugin_id:
            continue
        enabled = addon.get('active') and not addon.get('userDisabled') and not addon.get('appDisabled')
        print('active' if enabled else 'disabled')
        return 0

    print('missing')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
