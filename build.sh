#!/usr/bin/env bash
# 打包 Chrome 扩展上传包。
# 用法: ./build.sh
# 产物: dist/quick-bookmark-v<version>.zip

set -euo pipefail

cd "$(dirname "$0")"

# 从 manifest.json 读版本号
VERSION=$(grep '"version"' manifest.json | sed -E 's/.*"version": "([^"]+)".*/\1/')
if [ -z "$VERSION" ]; then
  echo "❌ 无法从 manifest.json 读取 version" >&2
  exit 1
fi

OUT_DIR="dist"
ZIP_NAME="quick-bookmark-v${VERSION}.zip"
ZIP_PATH="${OUT_DIR}/${ZIP_NAME}"

mkdir -p "$OUT_DIR"
rm -f "$ZIP_PATH"

# 只打包 manifest 真正用到的文件，明确白名单更安全
FILES=(
  manifest.json
  newtab.html
  newtab.css
  newtab.js
  icon-16.png
  icon-48.png
  icon-128.png
)

# 检查文件都存在
for f in "${FILES[@]}"; do
  if [ ! -f "$f" ]; then
    echo "❌ 缺少文件: $f" >&2
    exit 1
  fi
done

# 排除 macOS 生成的隐藏文件
zip -X "$ZIP_PATH" "${FILES[@]}" -x "*.DS_Store" "__MACOSX/*" > /dev/null

echo "✅ 打包成功: $ZIP_PATH"
echo ""
echo "📦 包内容:"
unzip -l "$ZIP_PATH" | tail -n +4
