# 环境依赖与一键安装指南 (`REQUIREMENTS`)

本项目采用**零第三方依赖**架构：

- **服务端（`server/`）**：仅依赖 **Node.js >= 18.0.0** 内置标准库，无需执行 `npm install`，离线局域网亦可直接运行。
- **客户端（`client/`）**：纯原生 HTML5 / CSS3 / ES6+，无需构建打包，现代浏览器开箱即用。

---

## 一、运行环境依赖清单

| 组件 | 依赖项 | 最低版本 | 说明 |
| --- | --- | --- | --- |
| 服务端运行时 | **Node.js** | `>= 18.0.0`（推荐 20 LTS / 22 LTS） | 提供以下全部内置能力，无任何外部 npm 包依赖 |
| 服务端内置模块 | `node:http` / `node:os` / `node:fs` / `node:path` | Node 内置 | HTTP 静态托管、REST API、局域网 IPv4 自动发现 |
| 服务端加密模块 | `node:crypto` | Node 内置 | `AES-256-GCM`、`HKDF-SHA256`、`scrypt`、`randomInt` |
| 服务端扫描模块 | `node:zlib` + `TextDecoder` (`utf-8` / `gb18030`) | Node 内置 | 纯文本与 `.docx` / `.xlsx` / `.pptx` 正文全盘提取 |
| 客户端浏览器 | Chrome / Edge / Firefox / Safari | 近 3 年内任意版本 | 支持拖拽上传、`fetch`、`XMLHttpRequest` 上传进度与剪贴板 |
| 可选工具 | `git` | 任意版本 | 用于克隆仓库（也可直接从 GitHub 下载 ZIP 压缩包） |

---

## 二、各操作系统一键安装命令

> 以下所有命令均调用各系统官方包管理器安装 **Node.js LTS**，安装完成后会自动检查版本号。

### 1. Ubuntu / Debian（Linux）

```bash
sudo apt-get update && sudo apt-get install -y nodejs && node -v
```

*(若较老发行版（如 Ubuntu 20.04）默认源中的 Node.js 低于 v18，可通过 `snap` 安装最新 LTS：`sudo snap install node --classic --channel=20/stable && node -v`，或从官网 [https://nodejs.org](https://nodejs.org) 下载官方预编译包。)*

### 2. CentOS / RHEL / Rocky Linux / AlmaLinux / Fedora

```bash
sudo dnf install -y nodejs && node -v
```

*(RHEL 8/9 如需显式启用 Node.js 20 流：`sudo dnf module reset -y nodejs && sudo dnf module enable -y nodejs:20 && sudo dnf install -y nodejs && node -v`)*

### 3. Arch Linux / Manjaro

```bash
sudo pacman -Sy --noconfirm nodejs && node -v
```

### 4. openSUSE

```bash
sudo zypper install -y nodejs20 && node -v
```

### 5. macOS（Homebrew）

```bash
brew update && brew install node@20 && brew link --overwrite node@20 && node -v
```

*(若未安装 Homebrew，可从官网 [https://nodejs.org](https://nodejs.org) 下载 macOS `.pkg` 安装包双击安装)*

### 6. Windows 10 / 11

**方式 A：使用 Windows 自带 `winget`（PowerShell / 终端一键执行，推荐）**

```powershell
winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
```

**方式 B：使用 Chocolatey（管理员 PowerShell）**

```powershell
choco install nodejs-lts -y
```

> **提示**：Windows 安装完 Node.js 后，请**重新打开**一个新的 PowerShell 或终端窗口，再运行 `node -v` 验证是否生效。

---

## 三、项目内置一键安装与环境校验脚本（含完整代码）

项目在 `scripts/` 目录提供了开箱即用的自动检测与安装脚本，会自动判断当前是否已安装满足要求的 Node.js 18+，若未安装则按操作系统自动安装，并校验项目所需的全部加密与扫描内置模块。

### Linux / macOS：`scripts/install.sh`

直接运行：

```bash
chmod +x scripts/install.sh && ./scripts/install.sh
```

完整脚本代码：

```bash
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
    echo "[WARN] 当前 Node.js 版本为 v${ver}，低于最低要求 v${MIN_MAJOR}.0.0，准备升级..."
  else
    echo "[INFO] 未检测到 Node.js，准备自动安装..."
  fi
  return 1
}

install_node() {
  local os_name
  os_name="$(uname -s)"

  if [ "$os_name" = "Darwin" ]; then
    if command -v brew >/dev/null 2>&1; then
      brew update && brew install node@20 && brew link --overwrite node@20 || true
    else
      echo "[ERROR] 未检测到 Homebrew，请先安装 Homebrew 或从 https://nodejs.org 下载 macOS 安装包。" >&2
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
  check_node
fi

verify_runtime
echo "[DONE] 环境准备完成！可执行以下命令启动网盘服务端："
echo "       cd server && node src/index.js"
```

### Windows（PowerShell）：`scripts/install.ps1`

在项目根目录的 PowerShell 中执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

完整脚本代码：

```powershell
$ErrorActionPreference = "Stop"
$MinMajor = 18

function Test-NodeVersion {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) { return $false }
  $ver = (node -v).Trim().TrimStart("v")
  $major = [int]($ver.Split(".")[0])
  if ($major -ge $MinMajor) {
    Write-Host "[OK] 已检测到 Node.js v$ver（满足 >= $MinMajor.0.0）" -ForegroundColor Green
    return $true
  }
  Write-Host "[WARN] 当前 Node.js 版本为 v$ver，低于要求 v$MinMajor.0.0" -ForegroundColor Yellow
  return $false
}

if (-not (Test-NodeVersion)) {
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    Write-Host "[INFO] 正在通过 winget 安装 Node.js LTS..." -ForegroundColor Cyan
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  } elseif (Get-Command choco -ErrorAction SilentlyContinue) {
    Write-Host "[INFO] 正在通过 Chocolatey 安装 Node.js LTS..." -ForegroundColor Cyan
    choco install nodejs-lts -y
  } else {
    Write-Host "[ERROR] 未检测到 winget 或 choco，请前往 https://nodejs.org 下载 Windows LTS 安装包。" -ForegroundColor Red
    exit 1
  }

  # 刷新当前会话 PATH，便于立即验证
  $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" +
              [System.Environment]::GetEnvironmentVariable("Path", "User")

  if (-not (Test-NodeVersion)) {
    Write-Host "[INFO] 安装已完成，请重新打开 PowerShell 窗口后再运行 node -v 验证。" -ForegroundColor Yellow
    exit 0
  }
}

node -e "const c=require('node:crypto'),z=require('node:zlib');if(!c.hkdfSync||!z.inflateRawSync)process.exit(1);console.log('[OK] Node.js 内置加密与扫描模块自检通过！');"
Write-Host "[DONE] 环境准备完成！运行以下命令启动服务端：" -ForegroundColor Green
Write-Host "       cd server; node src/index.js"
```
