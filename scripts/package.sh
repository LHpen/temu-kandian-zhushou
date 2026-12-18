#!/bin/bash
# 打包给粉丝的安装包：先跑测试、编译中控台，再把插件和安装说明打成 zip，放 dist/。
set -euo pipefail
cd "$(dirname "$0")/.."

node --test tests/*.test.cjs
rm -rf extension/assets
npm --prefix dashboard run build

VERSION=$(node -p "require('./extension/manifest.json').version")
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/插件" dist
rsync -a --exclude '.DS_Store' extension/ "$STAGE/插件/"
cp docs/安装说明.txt LICENSE "$STAGE/"

OUT="$PWD/dist/Temu看店助手-v$VERSION.zip"
rm -f "$OUT"
# 用 Python 打包：文件名标成 UTF-8，Windows 解压中文名不乱码
python3 - "$STAGE" "$OUT" <<'PY'
import os, sys, zipfile
stage, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk(stage):
        for name in sorted(files):
            path = os.path.join(root, name)
            z.write(path, os.path.relpath(path, stage))
PY
echo "打包好了：$OUT"
