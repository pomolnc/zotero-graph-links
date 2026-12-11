#!/bin/sh
# 打包 + 部署到本机 Zotero 配置目录（覆盖同名 xpi）
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROFILE="/c/Users/yangzhixiong/AppData/Roaming/Zotero/Zotero/Profiles/ctii3l4u.default"
python "$ROOT/scripts/build.py"
cp "$ROOT/build/zotero-graph-0.1.0.xpi" "$PROFILE/extensions/zotero-graph@example.com.xpi"
echo "deployed -> $PROFILE/extensions/zotero-graph@example.com.xpi"
