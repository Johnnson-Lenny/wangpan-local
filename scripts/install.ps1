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
