#!/bin/sh
# 打包 + 部署到本机 Zotero 配置文件目录（覆盖同名 xpi）
#
# 换机不用再改代码：默认从 profiles.ini 自动挑 Default=1 的 profile。
# 需要指定时用环境变量覆盖，优先于自动探测：
#   ZOTERO_PROFILE=/c/Users/xxx/AppData/Roaming/Zotero/Zotero/Profiles/abcd.default sh scripts/deploy.sh
#   ZOTERO_PROFILE_DIR=/c/Users/xxx/AppData/Roaming/Zotero/Zotero sh scripts/deploy.sh
#
# 部署后必须「完全退出并重启」Zotero，仅在插件管理器里禁用/启用通常不生效。
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# 版本号与插件 ID 从 manifest.json 取，避免升版本后 xpi 文件名对不上
MANIFEST_FIELDS=$(python - "$ROOT/manifest.json" <<'PY'
import json
import sys

with open(sys.argv[1], encoding='utf-8') as fh:
    manifest = json.load(fh)
print(manifest['version'], manifest['applications']['zotero']['id'])
PY
)
VERSION=${MANIFEST_FIELDS% *}
PLUGIN_ID=${MANIFEST_FIELDS#* }
XPI="$ROOT/build/zotero-graph-$VERSION.xpi"

# Zotero 数据根目录（含 profiles.ini）。Windows 走 APPDATA，其余按发行版常见路径依次探测。
find_zotero_dir() {
  for dir in \
    "$ZOTERO_PROFILE_DIR" \
    "$APPDATA/Zotero/Zotero" \
    "$HOME/.zotero/zotero" \
    "$HOME/Library/Application Support/Zotero" \
    "$HOME/.var/app/org.zotero.Zotero/data/Zotero"
  do
    if [ -n "$dir" ] && [ -f "$dir/profiles.ini" ]; then
      printf '%s\n' "$dir"
      return 0
    fi
  done
  return 1
}

# 解析 profiles.ini：优先 [ProfileN] 的 Default=1，否则退回第一个带 Path 的段
parse_profile() {
  python - "$1" <<'PY'
import configparser
import os
import sys

root = sys.argv[1]
parser = configparser.ConfigParser()
parser.read(os.path.join(root, 'profiles.ini'), encoding='utf-8')


def resolve(section):
    path = parser[section].get('Path')
    if not path:
        return None
    if parser[section].get('IsRelative', '1') == '1':
        # [ProfileN] 的 Path 相对 Profiles/，[InstallXXX] 的 Default 相对 Zotero 根目录
        candidates = [os.path.join(root, 'Profiles', path), os.path.join(root, path)]
    else:
        candidates = [path]
    for candidate in candidates:
        if os.path.isdir(candidate):
            return candidate
    return candidates[0]


chosen = None
for section in parser.sections():
    if parser[section].get('Default', '0') == '1' and parser[section].get('Path'):
        chosen = section
        break
if chosen is None:
    for section in parser.sections():
        if parser[section].get('Path'):
            chosen = section
            break

print(resolve(chosen).replace('\\', '/') if chosen else '')
PY
}

if [ -n "$ZOTERO_PROFILE" ]; then
  PROFILE=$ZOTERO_PROFILE
else
  ZOTERO_DIR=$(find_zotero_dir || true)
  if [ -z "$ZOTERO_DIR" ]; then
    echo "未找到 Zotero 的 profiles.ini。" >&2
    echo "请用 ZOTERO_PROFILE=<profile 目录> 或 ZOTERO_PROFILE_DIR=<Zotero 数据根目录> 指定后重试。" >&2
    exit 1
  fi
  PROFILE=$(parse_profile "$ZOTERO_DIR")
  if [ -z "$PROFILE" ]; then
    echo "profiles.ini 里没有可用的 profile：$ZOTERO_DIR/profiles.ini" >&2
    exit 1
  fi
fi

if [ ! -d "$PROFILE" ]; then
  echo "profile 目录不存在：$PROFILE" >&2
  exit 1
fi

python "$ROOT/scripts/build.py"
mkdir -p "$PROFILE/extensions"
# 运行中的 Zotero 会锁住已加载的 xpi，cp 直接报 Permission denied，这里换成可读的提示
if ! cp "$XPI" "$PROFILE/extensions/$PLUGIN_ID.xpi" 2>/dev/null; then
  echo "写入失败：$PROFILE/extensions/$PLUGIN_ID.xpi" >&2
  echo "多半是 Zotero 正在运行、xpi 被占用。完全退出 Zotero 后重跑本脚本。" >&2
  exit 1
fi

echo "deployed -> $PROFILE/extensions/$PLUGIN_ID.xpi"

# 开发模式下 profile 里还会有无扩展名的同名文件；两者共存时以 xpi 为准，容易误判"改了没生效"
if [ -f "$PROFILE/extensions/$PLUGIN_ID" ]; then
  echo "提示：检测到开发模式文件 extensions/$PLUGIN_ID，本次以 xpi 为准。" >&2
fi

# 投放 xpi 属于 sideload：Zotero 7+ 会把外来安装登记成禁用态，且只有宿主版本变化才重扫
# extensions/。这里只报告状态并给出对应动作，不去改 profile 的注册表——手改 extensions.json
# 属于绕过宿主行为，换台机器/升个版本就不可靠。
STATE=$(python "$ROOT/scripts/addon_state.py" "$PROFILE" "$PLUGIN_ID")
case "$STATE" in
  active)
    echo "插件已注册并启用，覆盖 xpi 后重启 Zotero 即生效。" >&2
    ;;
  disabled)
    echo "插件已注册但处于禁用状态：到 Zotero「工具 → 插件」里点一次「启用」，重启后生效。" >&2
    ;;
  *)
    echo "首次安装：到 Zotero「工具 → 插件 → 齿轮 → Install Add-on From File…」选中" >&2
    echo "  $XPI" >&2
    echo "（直接投放的 xpi 会被 Zotero 默认禁用，这一步只需做一次；之后本脚本覆盖 xpi 即可）" >&2
    ;;
esac

echo "下一步：完全退出并重启 Zotero 后验证。" >&2
