#!/usr/bin/env bash
set -euo pipefail

MIN_MAJOR=18

check_node() {
  if command -v node >/dev/null 2>&1; then
    local ver major
    ver="$(node -v | sed 's/^v//')"
    major="${ver%%.*}"
    if [ "${major:-0}" -ge "$MIN_MAJOR" ]; then
      echo "[OK] 已检测到 Node.js v${ver}（满足 >= ${MIN_MAJOR}.0.0）"
      return 0
    fi
    echo "[WARN] 当前 Node.js 版本为 v${ver}，低于最低要求 v${MIN_MAJOR}.0.0"
  else
    echo "[INFO] 未检测到 Node.js，准备通过系统官方包管理器安装..."
  fi
  return 1
}

install_node() {
  local os_name
  os_name="$(uname -s)"

  if [ "$os_name" = "Darwin" ]; then
    if command -v brew >/dev/null 2>&1; then
      brew update
      brew install node@20
      brew link --overwrite node@20 || true
    else
      echo "[ERROR] 未检测到 Homebrew，请先安装 Homebrew 或前往 https://nodejs.org 下载 macOS LTS 安装包。" >&2
      exit 1
    fi
  elif [ "$os_name" = "Linux" ]; then
    if command -v apt-get >/dev/null 2>&1; then
      sudo apt-get update
      sudo apt-get install -y nodejs
    elif command -v dnf >/dev/null 2>&1; then
      sudo dnf install -y nodejs
    elif command -v yum >/dev/null 2>&1; then
      sudo yum install -y nodejs
    elif command -v pacman >/dev/null 2>&1; then
      sudo pacman -Sy --noconfirm nodejs
    elif command -v zypper >/dev/null 2>&1; then
      sudo zypper install -y nodejs20 || sudo zypper install -y nodejs
    else
      echo "[ERROR] 未识别到受支持的 Linux 包管理器，请前往 https://nodejs.org 下载官方二进制包安装 Node.js >= 18。" >&2
      exit 1
    fi
  else
    echo "[ERROR] 不支持的操作系统: ${os_name}" >&2
    exit 1
  fi
}

verify_runtime() {
  node -e "
    const crypto = require('node:crypto');
    const zlib = require('node:zlib');
    const http = require('node:http');
    if (typeof crypto.hkdfSync !== 'function') throw new Error('Missing hkdfSync');
    if (typeof crypto.scryptSync !== 'function') throw new Error('Missing scryptSync');
    if (typeof zlib.inflateRawSync !== 'function') throw new Error('Missing inflateRawSync');
    if (typeof http.createServer !== 'function') throw new Error('Missing http');
    console.log('[OK] 全部 Node.js 内置加密、压缩与网络模块自检通过（零第三方依赖）！');
  "
}

if ! check_node; then
  install_node
  if ! check_node; then
    echo "[WARN] 系统默认软件源提供的 Node.js 低于 v${MIN_MAJOR}，请通过官网 https://nodejs.org 或 nvm 安装 Node.js 20 LTS。" >&2
    exit 1
  fi
fi

verify_runtime
echo "[DONE] 环境准备完成！可执行以下命令启动网盘服务端："
echo "       cd server && node src/index.js"
