#!/usr/bin/env bash
# 把本扩展安装（复制）到 VS Code 扩展目录。
# 用法：bash tools/ros2-one-click/install.sh
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERSION="$(grep -m1 '"version"' "${SRC}/package.json" | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')"
EXT_ROOT="${HOME}/.vscode/extensions"
DEST="${EXT_ROOT}/lin.ros2-one-click-${VERSION}"

if [ ! -d "${EXT_ROOT}" ]; then
  echo "找不到 ${EXT_ROOT}，请确认装的是 VS Code 桌面版（不是 code-server）。" >&2
  exit 1
fi

# 清掉其它版本（包括之前用软链接装的那些）
shopt -s nullglob
for old in "${EXT_ROOT}"/lin.ros2-one-click-*; do
  if [ "$old" = "$DEST" ]; then continue; fi
  rm -rf "$old"
  echo "已移除旧版本: $(basename "$old")"
done
shopt -u nullglob

rm -rf "$DEST"
mkdir -p "$DEST"
cp -r "${SRC}"/. "$DEST"/
rm -rf "$DEST/.vscode" "$DEST/test" "$DEST/dist"

echo "已安装到: $DEST"
echo "接下来：VS Code 里按 Ctrl+Shift+P → 输入 Reload Window 回车。"
