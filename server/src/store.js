'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const CODE_LENGTH = 6;

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = filePath + '.tmp-' + crypto.randomBytes(6).toString('hex');
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function readJsonSafe(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * Cleans an uploaded filename against path traversal, null bytes, and control characters.
 */
function sanitizeFileName(rawName) {
  const base = path.basename(String(rawName || '').replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  if (!cleaned) return 'unnamed-file';
  return cleaned.slice(0, 180);
}

/**
 * Ensures resolved file path stays strictly inside uploadDir (prevents path traversal).
 */
function resolveSafeUploadPath(uploadDir, storedName) {
  if (!storedName || storedName.includes('/') || storedName.includes('\\') || storedName.includes('..')) {
    throw new Error('Invalid stored file name');
  }
  const base = path.resolve(uploadDir);
  const full = path.resolve(base, storedName);
  if (!full.startsWith(base + path.sep)) {
    throw new Error('Resolved path escapes uploadfiles directory');
  }
  return full;
}

class MetadataStore {
  constructor(dataDir, uploadDir) {
    this.dataDir = dataDir;
    this.uploadDir = uploadDir;
    this.metaPath = path.join(dataDir, 'metadata.json');
    this.indexPath = path.join(dataDir, 'search-index.json');

    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(uploadDir, { recursive: true });

    this.meta = readJsonSafe(this.metaPath, { version: 1, files: [] });
    if (!Array.isArray(this.meta.files)) this.meta.files = [];

    this.index = readJsonSafe(this.indexPath, {
      version: 1,
      lastScanAt: null,
      stats: {
        totalFiles: 0,
        indexedTextFiles: 0,
        binaryOnlyFiles: 0,
        discoveredRawFiles: 0,
        removedMissingRecords: 0,
        totalChars: 0,
      },
      entries: {},
    });
    if (!this.index.entries || typeof this.index.entries !== 'object') {
      this.index.entries = {};
    }
  }

  saveMeta() {
    atomicWriteJson(this.metaPath, this.meta);
  }

  saveIndex() {
    atomicWriteJson(this.indexPath, this.index);
  }

  /** Generates a cryptographically random 6-letter uppercase extraction code. */
  generateUniqueCode() {
    const existing = new Set(this.meta.files.map((f) => f.code));
    for (let attempt = 0; attempt < 200; attempt++) {
      let code = '';
      for (let i = 0; i < CODE_LENGTH; i++) {
        code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
      }
      if (!existing.has(code)) return code;
    }
    throw new Error('Unable to generate a unique 6-letter extraction code');
  }

  generateFileId() {
    return 'f_' + crypto.randomBytes(12).toString('hex');
  }

  addFile(record) {
    this.meta.files.push(record);
    this.saveMeta();
    return record;
  }

  getAllFiles() {
    return this.meta.files;
  }

  findByCode(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!/^[A-Z]{6}$/.test(code)) return null;
    return this.meta.files.find((f) => f.code === code) || null;
  }

  findById(id) {
    return this.meta.files.find((f) => f.id === id) || null;
  }

  findByStoredName(storedName) {
    return this.meta.files.find((f) => f.storedName === storedName) || null;
  }

  incrementDownload(id) {
    const file = this.findById(id);
    if (!file) return null;
    file.downloads = (file.downloads || 0) + 1;
    file.lastDownloadAt = new Date().toISOString();
    this.saveMeta();
    return file;
  }

  deleteFileById(id) {
    const idx = this.meta.files.findIndex((f) => f.id === id);
    if (idx === -1) return null;
    const [removed] = this.meta.files.splice(idx, 1);
    delete this.index.entries[removed.id];
    this.saveMeta();
    this.saveIndex();
    return removed;
  }

  getIndexEntry(fileId) {
    return this.index.entries[fileId] || null;
  }

  getScanSummary() {
    return {
      lastScanAt: this.index.lastScanAt,
      stats: this.index.stats,
    };
  }

  replaceIndex(newEntries, stats) {
    this.index = {
      version: 1,
      lastScanAt: new Date().toISOString(),
      stats,
      entries: newEntries,
    };
    this.saveIndex();
    return this.getScanSummary();
  }
}

module.exports = {
  CODE_LENGTH,
  sanitizeFileName,
  resolveSafeUploadPath,
  MetadataStore,
};
