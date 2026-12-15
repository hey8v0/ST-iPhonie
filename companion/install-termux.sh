#!/usr/bin/env bash
# ST-iPhonie Companion 一键安装 / 更新脚本（适用于安卓 Termux / Linux / macOS）
# 用法：进入 SillyTavern 根目录后执行：
#   bash install-termux.sh
set -euo pipefail

REPO_URL="${ST_IPHONIE_COMPANION_REPO:-https://github.com/hey8v0/ST-iPhonie-companion.git}"
ST_DIR="${1:-$(pwd)}"
TARGET="$ST_DIR/plugins/st-iphonie-companion"

if [[ ! -f "$ST_DIR/server.js" && ! -f "$ST_DIR/package.json" ]]; then
  echo "请先 cd 到 SillyTavern 根目录，或把 SillyTavern 路径作为第一个参数传入。" >&2
  echo "示例：cd ~/SillyTavern && bash install-termux.sh" >&2
  exit 1
fi

mkdir -p "$ST_DIR/plugins"

if [[ -d "$TARGET/.git" ]]; then
  echo "[ST-iPhonie Companion] 检测到已安装，正在 git pull 更新..."
  git -C "$TARGET" pull --ff-only
else
  echo "[ST-iPhonie Companion] 正在克隆伴侣后端到 $TARGET ..."
  git clone --depth 1 "$REPO_URL" "$TARGET"
fi

CFG="$ST_DIR/config.yaml"
if [[ -f "$CFG" ]]; then
  if grep -Eq '^\s*enableServerPlugins:\s*false' "$CFG"; then
    node -e "
      const fs = require('node:fs');
      const p = process.argv[1];
      let s = fs.readFileSync(p, 'utf8');
      s = s.replace(/^(\s*enableServerPlugins:\s*)false/m, '\$1true');
      fs.writeFileSync(p, s);
    " "$CFG"
    echo "[ST-iPhonie Companion] 已自动将 config.yaml 中的 enableServerPlugins 设为 true。"
  elif ! grep -Eq '^\s*enableServerPlugins:' "$CFG"; then
    printf '\nenableServerPlugins: true\n' >> "$CFG"
    echo "[ST-iPhonie Companion] 已在 config.yaml 末尾添加 enableServerPlugins: true。"
  else
    echo "[ST-iPhonie Companion] config.yaml 中 enableServerPlugins 已开启。"
  fi
else
  echo "[提示] 未找到 config.yaml，请启动一次酒馆后确认 enableServerPlugins: true。"
fi

echo ""
echo "安装完成！请重启 SillyTavern，然后打开小手机「设置 → 伴侣后端」或「浏览器 → 哔哩哔哩」。"
echo "以后升级只需在小手机里点「一键更新后端」，无需再次手动操作。"
