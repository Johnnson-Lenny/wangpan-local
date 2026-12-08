'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SERVER_ROOT = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(SERVER_ROOT, '..');

/**
 * Lightweight zero-dependency .env loader (loads server/.env or project-root .env
 * without overriding already-set system environment variables).
 */
function loadDotEnvFiles() {
  const candidates = [
    path.join(SERVER_ROOT, '.env'),
    path.join(PROJECT_ROOT, '.env'),
  ];
  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    try {
      const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        let val = line.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (/^[A-Z0-9_]+$/.test(key) && process.env[key] === undefined) {
          process.env[key] = val;
        }
      }
    } catch {
      // Ignore unreadable .env file gracefully
    }
  }
}

loadDotEnvFiles();

function parsePositiveInt(raw, fallback) {
  const n = Number.parseInt(String(raw || ''), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const config = {
  host: process.env.WANGPAN_HOST || '0.0.0.0',
  port: parsePositiveInt(process.env.WANGPAN_PORT || process.env.PORT, 18900),
  serverRoot: SERVER_ROOT,
  uploadDir: path.resolve(process.env.WANGPAN_UPLOAD_DIR || path.join(SERVER_ROOT, 'uploadfiles')),
  dataDir: path.resolve(process.env.WANGPAN_DATA_DIR || path.join(SERVER_ROOT, 'data')),
  clientDir: path.resolve(process.env.WANGPAN_CLIENT_DIR || path.join(PROJECT_ROOT, 'client')),
  maxFileSizeBytes: parsePositiveInt(process.env.WANGPAN_MAX_FILE_MB, 200) * 1024 * 1024,
  maxScanFileBytes: parsePositiveInt(process.env.WANGPAN_MAX_SCAN_MB, 20) * 1024 * 1024,
  maxIndexedCharsPerFile: 200000,
  sessionTtlMs: 12 * 60 * 60 * 1000,
  cookieName: 'wangpan_sid',
};

/**
 * Returns non-internal IPv4 addresses so operators can immediately share LAN URLs.
 */
function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        addresses.push(info.address);
      }
    }
  }
  return addresses;
}

module.exports = {
  config,
  getLanAddresses,
};
