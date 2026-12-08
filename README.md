# 局域网加密网盘 (`wangpan-local`)

一个**零第三方依赖**、客户端与服务端严格分离的局域网加密网盘系统。  
同局域网内任意设备（电脑 / 手机 / 平板）打开浏览器访问 `http://<服务器IP>:<端口>` 即可使用，支持加密存储、6 位字母提取码分享、管理员鉴权后台以及 `uploadfiles` 全盘正文扫描检索。

---

## 核心特性

- **局域网零配置访问**：服务端默认监听 `0.0.0.0:18900`，启动时自动打印本机所有局域网 IPv4 地址。
- **拖拽 / 点击上传 + AES-256-GCM 加密存储**：支持单文件与多文件连续上传（带实时进度条）；文件采用 **AES-256-GCM + HKDF-SHA256**（每文件独立随机盐与 IV）流式加密后存入 `server/uploadfiles/`，并自动生成唯一 **6 位英文字母提取码**。
- **提取码解密下载**：输入 6 位字母提取码（不区分大小写）可先预览文件信息，再从服务器实时流式解密下载。
- **独立管理员后台**：前台提供管理员登录入口，基于 `scrypt` 盐值哈希验证与 `HttpOnly; SameSite=Strict` 会话 Cookie，并内置按 IP 登录防爆破限流；未登录访问 `/admin` 或 `/api/admin/*` 会被服务端直接拦截。
- **后台文件管理 + 全盘扫描检索**：
  - 后台支持按**文件名 / 提取码 / 文件大小 / 上传时间 / 下载次数**升降序排序、筛选、直接解密下载、彻底删除文件以及修改管理员密码。
  - 点击「立即执行全盘扫描」即可解密扫描 `server/uploadfiles/` 下的全部文件（支持 UTF-8 / GB18030 纯文本、代码、Markdown、CSV、JSON、日志，以及 `.docx` / `.xlsx` / `.pptx` Office 文档正文提取），并自动加密纳管直接放入目录的明文文件、清理已失效记录。
  - 扫描后，局域网用户可在网盘首页搜索框进行**标题搜索**与**正文关键词搜索**（带高亮命中片段与一键填入提取码）。

---

## 项目目录结构

```text
wangpan-local/
├── client/                  # 客户端代码（纯原生 HTML / CSS / JS，无构建依赖）
│   ├── index.html           # 网盘主界面（上传、提取码下载、搜索、管理员登录弹窗）
│   ├── admin.html           # 独立管理后台界面（仅管理员可访问）
│   ├── css/style.css        # 响应式界面样式
│   └── js/
│       ├── config.js        # 服务端地址配置（默认同源）
│       ├── api.js           # API 封装、XHR 进度上传、XSS 安全高亮渲染
│       ├── app.js           # 前台网盘逻辑
│       └── admin.js         # 管理后台逻辑
├── server/                  # 服务端代码（纯 Node.js >= 18 内置模块，零 npm 依赖）
│   ├── package.json
│   ├── uploadfiles/         # 加密文件落盘目录（运行时写入 .enc 密文文件）
│   ├── data/                # 运行时自动生成：主密钥、管理员哈希、元数据与搜索索引
│   └── src/
│       ├── config.js        # .env 加载、监听端口、目录与局域网 IP 探测
│       ├── crypto.js        # AES-256-GCM + HKDF-SHA256 流式加解密
│       ├── store.js         # 元数据持久化与 6 位字母提取码生成
│       ├── auth.js          # 管理员密码哈希、会话管理与登录限流
│       ├── scanner.js       # uploadfiles 全盘扫描与关键词/标题检索引擎
│       └── index.js         # HTTP 服务与权限守卫
├── scripts/                 # 跨平台一键环境安装与自检脚本
│   ├── install.sh           # Linux / macOS 一键安装校验脚本
│   └── install.ps1          # Windows PowerShell 一键安装校验脚本
├── .env.example             # 环境变量配置模板（无真实密码/密钥）
├── .gitignore               # 自动忽略密钥、.env、运行时数据与加密文件
├── REQUIREMENTS.md          # 详细依赖清单与各操作系统一键安装命令（含脚本源码）
└── README.md
```

---

## 完整安装与部署步骤

### 第一步：准备运行环境（Node.js >= 18）

本项目服务端**零第三方 npm 依赖**，仅需安装 **Node.js 18+**（客户端仅需现代浏览器）。  
各操作系统详细依赖说明与脚本源码见 [REQUIREMENTS.md](./REQUIREMENTS.md)，也可直接使用下方一键脚本：

- **Linux / macOS**：
  ```bash
  chmod +x scripts/install.sh && ./scripts/install.sh
  ```
- **Windows（PowerShell）**：
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
  ```

或手动校验本机已有 Node.js 版本（输出 `v18.x` 或更高即可）：

```bash
node -v
```

---

### 第二步：获取项目代码

```bash
git clone <你的仓库地址>
cd wangpan-local
```

*(或者直接点击 GitHub 页面的 `Code -> Download ZIP` 下载并解压后进入 `wangpan-local` 目录。)*

---

### 第三步：配置服务端（可选，支持 `.env` 或环境变量）

开箱即用无需任何配置；如需自定义端口、管理员密码或单文件上限，推荐复制模板文件 `.env.example` 为 `.env`：

- **Linux / macOS**：
  ```bash
  cp .env.example .env
  ```
- **Windows（PowerShell）**：
  ```powershell
  Copy-Item .env.example .env
  ```

用任意文本编辑器打开 `.env` 按需修改（`.env` 已被加入 `.gitignore`，不会被提交到 Git）：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `WANGPAN_HOST` | `0.0.0.0` | 监听地址。`0.0.0.0` 表示允许局域网设备访问；仅限本机测试可改为 `127.0.0.1` |
| `WANGPAN_PORT` | `18900` | 服务端口（默认避开常见的 `8080` / `3000` 冲突，可改为任意空闲端口） |
| `WANGPAN_ADMIN_USER` | `admin` | 管理员登录用户名 |
| `WANGPAN_ADMIN_PASS` | 首次随机生成 | 留空则在首次启动时随机生成 12 位初始密码并打印在终端；填写则会设置为指定密码 |
| `WANGPAN_MASTER_KEY` | 自动生成 `.master.key` | 自定义加密主密钥。**警告：存入文件后切勿随意变更，否则旧加密文件无法解密** |
| `WANGPAN_MAX_FILE_MB` | `200` | 单文件上传大小上限（单位：MB） |
| `WANGPAN_MAX_SCAN_MB` | `20` | 全盘扫描提取正文的单个文件上限（单位：MB，超出仅索引文件名标题） |
| `WANGPAN_UPLOAD_DIR` | `server/uploadfiles` | 自定义加密文件存放路径 |
| `WANGPAN_DATA_DIR` | `server/data` | 自定义元数据、索引、管理员信息与主密钥存放路径 |

> 服务端启动时会自动依次加载 `server/.env` 与根目录 `.env`；命令行直接传入的环境变量优先级高于 `.env` 文件。

---

### 第四步：启动服务端

进入 `server` 目录启动服务：

```bash
cd server
node src/index.js
```

也可以不写 `.env`，直接通过命令行临时指定端口和密码启动：

- **Linux / macOS**：
  ```bash
  cd server
  WANGPAN_PORT=18900 WANGPAN_ADMIN_PASS="YourStrongPass123" node src/index.js
  ```
- **Windows（PowerShell）**：
  ```powershell
  cd server
  $env:WANGPAN_PORT="18900"; $env:WANGPAN_ADMIN_PASS="YourStrongPass123"; node src/index.js
  ```

启动成功后，终端会输出类似信息（**首次运行请记下随机生成的管理员初始密码**）：

```text
============================================================
  局域网加密网盘服务端 (wangpan-local) 已启动
============================================================
  本机访问:   http://127.0.0.1:18900
  局域网访问: http://192.168.1.100:18900
  加密存储目录: .../wangpan-local/server/uploadfiles
  前端资源目录: .../wangpan-local/client
------------------------------------------------------------
  [首次初始化] 已自动生成管理员账号（仅本次显示，请妥善保存）：
    用户名:   admin
    初始密码: <随机生成的12位密码>
============================================================
```

#### 后台常驻运行（可选）

- **Linux / macOS（`nohup` 简单后台运行）**：
  ```bash
  cd server
  nohup node src/index.js > wangpan.log 2>&1 &
  ```
- 如需开机自启与进程守护，也可配合 `systemd` 或 `pm2` 运行 `server/src/index.js`。

---

### 第五步：防火墙放行端口（局域网其他设备访问必看）

若本机能打开 `http://127.0.0.1:18900`，但局域网内其他电脑或手机打不开 `http://<服务器IP>:18900`，请放行对应 TCP 端口（默认 `18900`）：

- **Ubuntu / Debian (`ufw`)**：
  ```bash
  sudo ufw allow 18900/tcp
  ```
- **CentOS / RHEL / Rocky / Fedora (`firewalld`)**：
  ```bash
  sudo firewall-cmd --permanent --add-port=18900/tcp && sudo firewall-cmd --reload
  ```
- **Windows（管理员 PowerShell）**：
  ```powershell
  New-NetFirewallRule -DisplayName "Wangpan Local 18900" -Direction Inbound -Protocol TCP -LocalPort 18900 -Action Allow
  ```
- **macOS**：首次启动弹出网络权限提示时点击「允许」，或在「系统设置 → 网络 → 防火墙」中允许 `node` 接受传入连接。

---

### 第六步：功能使用指南

1. **打开网盘界面**：局域网内任意设备浏览器访问 `http://<服务器IP>:18900`。
2. **上传并加密文件**：
   - 将文件直接拖拽到上传区域，或点击上传区域选择文件（支持多选）。
   - 上传完成后，文件已使用 AES-256-GCM 加密写入 `server/uploadfiles/<id>.enc`，页面会展示生成的 **6 位字母提取码**，点击即可一键复制。
3. **提取码解密下载**：
   - 在右侧「提取码下载」输入框填入 6 位英文字母提取码，可先点击「查询文件信息」确认文件名与大小，再点击「解密并下载」获取原始明文文件。
4. **管理员登录与后台管理**：
   - 点击页面右上角「🔐 管理员登录」，输入用户名与密码登录进入 `/admin` 后台。
   - **文件排序 / 下载 / 删除**：点击表头或下拉框可按文件名、提取码、大小、上传时间、下载次数升降序排列，支持直接解密下载或彻底删除磁盘密文与索引。
   - **修改密码**：点击右上角「🔑 修改密码」即可更新管理员密码并自动注销其他旧会话。
5. **全盘扫描与前台检索**：
   - 在管理后台点击「🚀 立即执行全盘扫描」，服务端会对 `server/uploadfiles/` 内所有文件解密扫描并建立全文关键词索引。
   - 返回网盘首页，在下方搜索框输入**文件名标题**或**文档正文关键词**（支持空格分隔多词、切换「全部 / 仅标题 / 仅正文关键词」），即可看到高亮片段并直接填入提取码或下载。

---

## 安全与隐私说明

- **加密机制**：每个文件使用随机 16 字节盐与 12 字节 IV，通过 `HKDF-SHA256` 从服务器主密钥派生独立 256 位密钥，采用 `AES-256-GCM` 认证加密存储（自定义 `WPL1` 文件头），任何篡改都会在解密时被拦截。
- **密钥与敏感数据隔离**：
  - 仓库中**不包含任何硬编码密码、密钥或个人路径**；
  - 首次运行时才会自动在 `server/data/` 下生成 `0600` 权限的 `.master.key` 和 `admin.json`（仅存 `scrypt` 盐值哈希，不存明文密码）；
  - `.gitignore` 已默认排除 `server/data/`、`server/uploadfiles/*.enc`、`.env` 与 `*.key`，避免敏感数据被误推送到 GitHub。
- **务必备份主密钥**：长期使用时请离线备份 `server/data/.master.key`；一旦丢失，已加密存放在 `server/uploadfiles/` 中的文件将无法解密恢复。

---

## 常见问题排查 (FAQ)

- **Q1：启动提示端口被占用（`EADDRINUSE`）？**  
  修改 `.env` 中的 `WANGPAN_PORT`（例如改为 `19800`）或命令行指定 `WANGPAN_PORT=19800 node src/index.js` 即可。
- **Q2：忘记管理员密码怎么办？**  
  在 `.env` 或命令行临时设置 `WANGPAN_ADMIN_PASS=你的新密码` 重启一次服务即可重置密码（生效后建议从 `.env` 中删除明文密码行）；或删除 `server/data/admin.json` 后重启重新随机生成。
- **Q3：为什么前台搜不到刚上传文档里的正文关键词？**  
  文件名标题支持即时搜索；文档正文内容需要管理员登录后台点击一次「🚀 立即执行全盘扫描」后建立索引，扫描完成后即可搜到。
- **Q4：前端和后端需要部署在不同地址吗？**  
  默认由服务端直接托管 `client/` 静态文件，访问 `http://<服务器IP>:<端口>` 即可同源使用（最简单且兼容 `HttpOnly; SameSite=Strict` Cookie）；若需调整前端请求前缀，可修改 `client/js/config.js` 中的 `apiBase`。
