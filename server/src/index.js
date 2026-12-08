'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { config, getLanAddresses } = require('./config');
const {
  loadOrCreateMasterKey,
  encryptBufferToFile,
  encryptStreamToFile,
  createDecryptedReadStream,
} = require('./crypto');
const { sanitizeFileName, resolveSafeUploadPath, MetadataStore } = require('./store');
const { AuthManager } = require('./auth');
const { runFullDiskScan, searchFiles } = require('./scanner');

const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload, extraHeaders) {
  const body = JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  };
  res.writeHead(statusCode, headers);
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('Request JSON body too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        reject(err);
      }
    });
  });
}

/**
 * Lightweight multipart/form-data single-file parser so curl -F or standard HTML
 * FormData uploads work in addition to raw binary streaming uploads.
 */
function parseMultipartFile(req, boundary, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const hardLimit = maxBytes + 256 * 1024;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > hardLimit) {
        const err = new Error(`File exceeds maximum allowed size (${Math.round(maxBytes / 1024 / 1024)} MB)`);
        err.code = 'LIMIT_FILE_SIZE';
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const delim = Buffer.from(`--${boundary}`);
      const firstIdx = body.indexOf(delim);
      if (firstIdx === -1) {
        reject(new Error('Invalid multipart payload'));
        return;
      }

      let cursor = firstIdx + delim.length;
      while (cursor < body.length) {
        if (body[cursor] === 45 && body[cursor + 1] === 45) break; // -- closing
        if (body[cursor] === 13 && body[cursor + 1] === 10) cursor += 2;

        const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'), cursor);
        if (headerEnd === -1) break;
        const headerStr = body.subarray(cursor, headerEnd).toString('utf8');
        const dataStart = headerEnd + 4;
        const nextDelim = body.indexOf(delim, dataStart);
        if (nextDelim === -1) break;

        // Strip trailing \r\n before next boundary
        const dataEnd = body[nextDelim - 2] === 13 && body[nextDelim - 1] === 10 ? nextDelim - 2 : nextDelim;

        const filenameMatch =
          headerStr.match(/filename\*=UTF-8''([^;\r\n]+)/i) ||
          headerStr.match(/filename="([^"\r\n]*)"/i);

        if (filenameMatch) {
          let filename = filenameMatch[1];
          try {
            filename = decodeURIComponent(filename);
          } catch {
            // keep raw
          }
          const mimeMatch = headerStr.match(/Content-Type:\s*([^\r\n]+)/i);
          const content = body.subarray(dataStart, dataEnd);
          if (content.length > maxBytes) {
            const err = new Error(`File exceeds maximum allowed size (${Math.round(maxBytes / 1024 / 1024)} MB)`);
            err.code = 'LIMIT_FILE_SIZE';
            reject(err);
            return;
          }
          resolve({
            filename,
            mimeType: mimeMatch ? mimeMatch[1].trim() : 'application/octet-stream',
            buffer: content,
          });
          return;
        }
        cursor = nextDelim + delim.length;
      }
      reject(new Error('No uploaded file field found in multipart payload'));
    });
  });
}

function buildContentDisposition(originalName) {
  const safeAscii = originalName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(originalName);
  return `attachment; filename="${safeAscii}"; filename*=UTF-8''${encoded}`;
}

function serveStaticFile(res, baseDir, relativePath, noStore) {
  const safeBase = path.resolve(baseDir);
  const target = path.resolve(safeBase, relativePath);
  if (!target.startsWith(safeBase + path.sep) && target !== safeBase) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  const ext = path.extname(target).toLowerCase();
  const mime = STATIC_MIME_TYPES[ext] || 'application/octet-stream';
  const stat = fs.statSync(target);
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': stat.size,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Cache-Control': noStore ? 'no-store' : 'no-cache',
  });
  fs.createReadStream(target).pipe(res);
}

function streamDecryptedDownload(res, store, file, masterKey) {
  let filePath;
  try {
    filePath = resolveSafeUploadPath(store.uploadDir, file.storedName);
  } catch {
    sendJson(res, 404, { ok: false, error: '文件存储路径无效' });
    return;
  }
  if (!fs.existsSync(filePath)) {
    sendJson(res, 404, { ok: false, error: '加密文件在服务器上已不存在' });
    return;
  }

  let decryptedStream;
  try {
    decryptedStream = createDecryptedReadStream(filePath, masterKey);
  } catch {
    sendJson(res, 500, { ok: false, error: '文件解密初始化失败，可能已损坏' });
    return;
  }

  store.incrementDownload(file.id);

  res.writeHead(200, {
    'Content-Type': file.mimeType || 'application/octet-stream',
    'Content-Length': file.size,
    'Content-Disposition': buildContentDisposition(file.originalName),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });

  decryptedStream.on('error', () => {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: '文件完整性校验或解密失败' });
    } else {
      res.destroy();
    }
  });

  decryptedStream.pipe(res);
}

function sortFiles(list, sortKey, order) {
  const dir = order === 'asc' ? 1 : -1;
  const copy = list.slice();
  copy.sort((a, b) => {
    switch (sortKey) {
      case 'originalName':
        return a.originalName.localeCompare(b.originalName, 'zh-CN') * dir;
      case 'size':
        return ((a.size || 0) - (b.size || 0)) * dir;
      case 'downloads':
        return ((a.downloads || 0) - (b.downloads || 0)) * dir;
      case 'code':
        return a.code.localeCompare(b.code) * dir;
      case 'uploadedAt':
      default:
        return ((Date.parse(a.uploadedAt) || 0) - (Date.parse(b.uploadedAt) || 0)) * dir;
    }
  });
  return copy;
}

function createAppServer() {
  fs.mkdirSync(config.uploadDir, { recursive: true });
  fs.mkdirSync(config.dataDir, { recursive: true });

  const masterKey = loadOrCreateMasterKey(config.dataDir);
  const store = new MetadataStore(config.dataDir, config.uploadDir);
  const auth = new AuthManager(config.dataDir, config.cookieName, config.sessionTtlMs);

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    let urlObj;
    try {
      urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid request URL' });
      return;
    }

    const pathname = urlObj.pathname;
    const clientIp = req.socket.remoteAddress || 'unknown';

    // Handle CORS preflight cleanly if client is hosted on a separate origin
    const origin = req.headers.origin;
    if (origin && method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-File-Name, X-File-Mime, X-Requested-With',
      });
      res.end();
      return;
    }

    try {
      // -----------------------------------------------------------
      // 1. PUBLIC HEALTH & SERVER STATUS
      // -----------------------------------------------------------
      if (method === 'GET' && pathname === '/api/health') {
        const lanUrls = getLanAddresses().map((ip) => `http://${ip}:${config.port}`);
        const scan = store.getScanSummary();
        sendJson(res, 200, {
          ok: true,
          serverTime: new Date().toISOString(),
          port: config.port,
          lanUrls,
          uploadFolderName: path.basename(config.uploadDir),
          maxFileSizeBytes: config.maxFileSizeBytes,
          totalFiles: store.getAllFiles().length,
          lastScanAt: scan.lastScanAt,
        });
        return;
      }

      // -----------------------------------------------------------
      // 2. FILE UPLOAD (Encrypt AES-256-GCM -> uploadfiles/ + 6-letter code)
      // -----------------------------------------------------------
      if (method === 'POST' && pathname === '/api/files/upload') {
        const contentType = String(req.headers['content-type'] || '');
        const multipartMatch = contentType.match(/multipart\/form-data;.*boundary=(?:"([^"]+)"|([^\s;]+))/i);

        const id = store.generateFileId();
        const storedName = `${id}.enc`;
        const destPath = resolveSafeUploadPath(config.uploadDir, storedName);

        let rawFileName = '';
        let mimeType = 'application/octet-stream';
        let encResult;

        if (multipartMatch) {
          const boundary = multipartMatch[1] || multipartMatch[2];
          const parsed = await parseMultipartFile(req, boundary, config.maxFileSizeBytes);
          rawFileName = parsed.filename;
          mimeType = parsed.mimeType;
          encResult = encryptBufferToFile(parsed.buffer, destPath, masterKey);
        } else {
          const headerName = req.headers['x-file-name'];
          if (!headerName) {
            sendJson(res, 400, { ok: false, error: '缺少文件名（X-File-Name 或 multipart 表单）' });
            return;
          }
          try {
            rawFileName = decodeURIComponent(String(headerName));
          } catch {
            rawFileName = String(headerName);
          }
          mimeType = String(req.headers['x-file-mime'] || 'application/octet-stream').slice(0, 120);
          encResult = await encryptStreamToFile(req, destPath, masterKey, config.maxFileSizeBytes);
        }

        const originalName = sanitizeFileName(rawFileName);
        const code = store.generateUniqueCode();
        const record = store.addFile({
          id,
          code,
          originalName,
          storedName,
          size: encResult.size,
          encryptedSize: encResult.encryptedSize,
          sha256: encResult.sha256,
          mimeType,
          uploadedAt: new Date().toISOString(),
          downloads: 0,
          lastDownloadAt: null,
          source: 'upload',
        });

        sendJson(res, 201, {
          ok: true,
          file: {
            id: record.id,
            code: record.code,
            originalName: record.originalName,
            size: record.size,
            uploadedAt: record.uploadedAt,
            encrypted: true,
            algorithm: 'AES-256-GCM',
          },
        });
        return;
      }

      // -----------------------------------------------------------
      // 3. FILE INFO & DECRYPTED DOWNLOAD BY 6-LETTER CODE
      // -----------------------------------------------------------
      const infoMatch = pathname.match(/^\/api\/files\/info\/([A-Za-z0-9]+)$/);
      if (method === 'GET' && infoMatch) {
        const rawCode = infoMatch[1];
        if (!/^[A-Za-z]{6}$/.test(rawCode)) {
          sendJson(res, 400, { ok: false, error: '提取码必须为 6 位英文字母' });
          return;
        }
        const file = store.findByCode(rawCode);
        if (!file) {
          sendJson(res, 404, { ok: false, error: '未找到该提取码对应的文件' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          file: {
            code: file.code,
            originalName: file.originalName,
            size: file.size,
            mimeType: file.mimeType,
            uploadedAt: file.uploadedAt,
            downloads: file.downloads || 0,
          },
        });
        return;
      }

      const dlMatch = pathname.match(/^\/api\/files\/download\/([A-Za-z0-9]+)$/);
      if (method === 'GET' && dlMatch) {
        const rawCode = dlMatch[1];
        if (!/^[A-Za-z]{6}$/.test(rawCode)) {
          sendJson(res, 400, { ok: false, error: '提取码必须为 6 位英文字母' });
          return;
        }
        const file = store.findByCode(rawCode);
        if (!file) {
          sendJson(res, 404, { ok: false, error: '未找到该提取码对应的文件' });
          return;
        }
        streamDecryptedDownload(res, store, file, masterKey);
        return;
      }

      // -----------------------------------------------------------
      // 4. KEYWORD & TITLE SEARCH (Powered by full-disk scan index)
      // -----------------------------------------------------------
      if (method === 'GET' && pathname === '/api/search') {
        const q = urlObj.searchParams.get('q') || '';
        const scope = urlObj.searchParams.get('scope') || 'all';
        const data = searchFiles(store, q, scope);
        sendJson(res, 200, { ok: true, ...data });
        return;
      }

      // -----------------------------------------------------------
      // 5. ADMIN AUTHENTICATION (Login / Me / Logout)
      // -----------------------------------------------------------
      if (method === 'GET' && pathname === '/api/admin/me') {
        const sess = auth.getSessionFromRequest(req);
        sendJson(res, 200, {
          ok: true,
          authenticated: !!sess,
          username: sess ? sess.username : null,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/login') {
        const body = await readJsonBody(req);
        const result = auth.login(body.username, body.password, clientIp);
        if (!result.ok) {
          sendJson(res, result.status, { ok: false, error: result.error });
          return;
        }
        sendJson(
          res,
          200,
          { ok: true, username: result.username },
          { 'Set-Cookie': auth.buildSetCookie(result.token) }
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/logout') {
        auth.logout(req);
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.buildClearCookie() });
        return;
      }

      // -----------------------------------------------------------
      // 6. PROTECTED ADMIN APIs (Strictly require admin session)
      // -----------------------------------------------------------
      if (pathname.startsWith('/api/admin/')) {
        const sess = auth.getSessionFromRequest(req);
        if (!sess) {
          sendJson(res, 401, { ok: false, error: '未登录或管理员会话已过期' });
          return;
        }
        if (method !== 'GET' && req.headers['x-requested-with'] !== 'WangpanClient') {
          sendJson(res, 403, { ok: false, error: '缺少安全请求头校验' });
          return;
        }

        // List & sort all files
        if (method === 'GET' && pathname === '/api/admin/files') {
          const sortKey = urlObj.searchParams.get('sort') || 'uploadedAt';
          const order = urlObj.searchParams.get('order') || 'desc';
          const filterQ = (urlObj.searchParams.get('q') || '').trim().toLowerCase();

          let list = store.getAllFiles().map((f) => {
            const idx = store.getIndexEntry(f.id);
            return {
              id: f.id,
              code: f.code,
              originalName: f.originalName,
              storedName: f.storedName,
              size: f.size,
              encryptedSize: f.encryptedSize,
              mimeType: f.mimeType,
              uploadedAt: f.uploadedAt,
              downloads: f.downloads || 0,
              lastDownloadAt: f.lastDownloadAt || null,
              source: f.source || 'upload',
              scanStatus: idx ? idx.status : 'unscanned',
              indexedChars: idx ? idx.charCount || 0 : 0,
              scannedAt: idx ? idx.scannedAt : null,
            };
          });

          if (filterQ) {
            list = list.filter(
              (f) =>
                f.originalName.toLowerCase().includes(filterQ) ||
                f.code.toLowerCase().includes(filterQ)
            );
          }

          list = sortFiles(list, sortKey, order);
          const totalBytes = store.getAllFiles().reduce((acc, f) => acc + (f.size || 0), 0);

          sendJson(res, 200, {
            ok: true,
            username: sess.username,
            uploadFolderName: path.basename(config.uploadDir),
            totalFiles: store.getAllFiles().length,
            totalBytes,
            scan: store.getScanSummary(),
            files: list,
          });
          return;
        }

        // Admin direct decrypted download by file ID
        const adminDlMatch = pathname.match(/^\/api\/admin\/files\/(f_[0-9a-f]+)\/download$/);
        if (method === 'GET' && adminDlMatch) {
          const file = store.findById(adminDlMatch[1]);
          if (!file) {
            sendJson(res, 404, { ok: false, error: '文件不存在' });
            return;
          }
          streamDecryptedDownload(res, store, file, masterKey);
          return;
        }

        // Admin delete file by ID
        const adminDelMatch = pathname.match(/^\/api\/admin\/files\/(f_[0-9a-f]+)$/);
        if (method === 'DELETE' && adminDelMatch) {
          const file = store.findById(adminDelMatch[1]);
          if (!file) {
            sendJson(res, 404, { ok: false, error: '文件不存在' });
            return;
          }
          try {
            const fullPath = resolveSafeUploadPath(config.uploadDir, file.storedName);
            if (fs.existsSync(fullPath)) {
              fs.unlinkSync(fullPath);
            }
          } catch {
            // proceed with metadata cleanup
          }
          store.deleteFileById(file.id);
          sendJson(res, 200, { ok: true, deletedId: file.id, originalName: file.originalName });
          return;
        }

        // Admin full-disk scan of uploadfiles/
        if (method === 'POST' && pathname === '/api/admin/scan') {
          const scanSummary = runFullDiskScan(store, masterKey, config);
          sendJson(res, 200, { ok: true, scan: scanSummary });
          return;
        }

        // Admin change password
        if (method === 'POST' && pathname === '/api/admin/password') {
          const body = await readJsonBody(req);
          const result = auth.changePassword(body.currentPassword, body.newPassword, sess.token);
          if (!result.ok) {
            sendJson(res, result.status, { ok: false, error: result.error });
            return;
          }
          sendJson(res, 200, { ok: true });
          return;
        }

        sendJson(res, 404, { ok: false, error: '未知的管理接口' });
        return;
      }

      // -----------------------------------------------------------
      // 7. STATIC CLIENT FILES (Admin page strictly guarded!)
      // -----------------------------------------------------------
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        serveStaticFile(res, config.clientDir, 'index.html', false);
        return;
      }

      if (method === 'GET' && (pathname === '/admin' || pathname === '/admin.html')) {
        const sess = auth.getSessionFromRequest(req);
        if (!sess) {
          res.writeHead(302, { Location: '/?needAdmin=1', 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        serveStaticFile(res, config.clientDir, 'admin.html', true);
        return;
      }

      if (method === 'GET' && (pathname.startsWith('/css/') || pathname.startsWith('/js/'))) {
        serveStaticFile(res, config.clientDir, pathname.slice(1), false);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not Found' });
    } catch (err) {
      if (err && err.code === 'LIMIT_FILE_SIZE') {
        sendJson(res, 413, { ok: false, error: err.message });
        return;
      }
      const status = err && err.statusCode ? err.statusCode : 500;
      sendJson(res, status, { ok: false, error: err && err.message ? err.message : '服务器内部错误' });
    }
  });

  return { server, auth, store };
}

function start() {
  const { server, auth } = createAppServer();
  server.listen(config.port, config.host, () => {
    const lanAddresses = getLanAddresses();
    console.log('============================================================');
    console.log('  局域网加密网盘服务端 (wangpan-local) 已启动');
    console.log('============================================================');
    console.log(`  本机访问:   http://127.0.0.1:${config.port}`);
    if (lanAddresses.length > 0) {
      for (const ip of lanAddresses) {
        console.log(`  局域网访问: http://${ip}:${config.port}`);
      }
    } else {
      console.log(`  局域网访问: http://<本机局域网IP>:${config.port}`);
    }
    console.log(`  加密存储目录: ${config.uploadDir}`);
    console.log(`  前端资源目录: ${config.clientDir}`);
    console.log('------------------------------------------------------------');
    if (auth.initInfo.source === 'generated') {
      console.log('  [首次初始化] 已自动生成管理员账号（仅本次显示，请妥善保存）：');
      console.log(`    用户名:   ${auth.initInfo.username}`);
      console.log(`    初始密码: ${auth.initInfo.initialPassword}`);
      console.log('    (也可通过环境变量 WANGPAN_ADMIN_PASS 自定义密码)');
    } else if (auth.initInfo.source === 'env') {
      console.log(`  管理员账号: ${auth.initInfo.username} (来自环境变量 WANGPAN_ADMIN_PASS)`);
    } else {
      console.log(`  管理员账号: ${auth.initInfo.username} (已从 server/data/admin.json 加载)`);
    }
    console.log('============================================================');
  });
}

if (require.main === module) {
  start();
}

module.exports = {
  createAppServer,
  start,
};
