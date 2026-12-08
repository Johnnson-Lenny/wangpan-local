'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const {
  isEncryptedFile,
  encryptBufferToFile,
  decryptFileToBuffer,
} = require('./crypto');
const { sanitizeFileName, resolveSafeUploadPath } = require('./store');

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonl',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte',
  '.py', '.java', '.kt', '.go', '.rs', '.c', '.cpp', '.cc', '.h', '.hpp',
  '.cs', '.rb', '.php', '.swift', '.sh', '.bash', '.zsh', '.bat', '.ps1',
  '.html', '.htm', '.css', '.scss', '.less', '.xml', '.svg',
  '.yml', '.yaml', '.toml', '.ini', '.conf', '.cfg', '.properties', '.log', '.sql',
]);

const OFFICE_ZIP_EXTENSIONS = new Set([
  '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp',
]);

const MAX_ZIP_ENTRIES = 120;
const MAX_ZIP_UNCOMPRESSED_TOTAL = 5 * 1024 * 1024;

function decodeXmlEntities(str) {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Pure-Node lightweight ZIP reader to extract XML text from Office documents
 * (.docx / .xlsx / .pptx / .odt) with strict zip-bomb size & entry caps.
 */
function extractOfficeZipText(buf) {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) {
    return '';
  }

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  const searchStart = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= searchStart; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return '';

  const entryCount = Math.min(buf.readUInt16LE(eocdOffset + 10), MAX_ZIP_ENTRIES);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);

  const chunks = [];
  let totalDecompressed = 0;

  for (let i = 0; i < entryCount && cdOffset + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const uncompSize = buf.readUInt32LE(cdOffset + 24);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);

    const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');
    cdOffset += 46 + nameLen + extraLen + commentLen;

    const isRelevantXml =
      name === 'word/document.xml' ||
      name === 'word/header1.xml' ||
      name === 'word/footer1.xml' ||
      name === 'xl/sharedStrings.xml' ||
      /^xl\/worksheets\/sheet\d+\.xml$/i.test(name) ||
      /^ppt\/slides\/slide\d+\.xml$/i.test(name) ||
      name === 'content.xml';

    if (!isRelevantXml) continue;
    if (uncompSize > MAX_ZIP_UNCOMPRESSED_TOTAL || totalDecompressed + uncompSize > MAX_ZIP_UNCOMPRESSED_TOTAL) {
      continue;
    }
    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      continue;
    }

    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    if (dataStart + compSize > buf.length) continue;

    const compressed = buf.subarray(dataStart, dataStart + compSize);
    try {
      let xmlBuf;
      if (method === 0) {
        xmlBuf = compressed;
      } else if (method === 8) {
        xmlBuf = zlib.inflateRawSync(compressed, { maxOutputLength: MAX_ZIP_UNCOMPRESSED_TOTAL });
      } else {
        continue;
      }
      totalDecompressed += xmlBuf.length;
      const xmlStr = xmlBuf.toString('utf8');
      const stripped = decodeXmlEntities(xmlStr.replace(/<[^>]+>/g, ' '));
      chunks.push(stripped);
    } catch {
      // Skip malformed entry gracefully
    }
  }

  return chunks.join(' ');
}

function decodeTextBuffer(buf) {
  if (buf.length === 0) return '';
  // UTF-8 BOM or strict UTF-8
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return decoder.decode(buf);
  } catch {
    // Fallback for Chinese Windows GB18030/GBK plain text files
    try {
      const gbDecoder = new TextDecoder('gb18030');
      return gbDecoder.decode(buf);
    } catch {
      return buf.toString('utf8');
    }
  }
}

function looksLikeText(buf) {
  const sampleLen = Math.min(buf.length, 4096);
  if (sampleLen === 0) return true;
  let controlCount = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = buf[i];
    if (b === 0) return false;
    if (b < 9 || (b > 13 && b < 32)) controlCount++;
  }
  return controlCount / sampleLen < 0.08;
}

function normalizeText(text, maxChars) {
  return String(text || '')
    .replace(/\u0000/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

/**
 * Extracts searchable text from a decrypted file buffer based on file type.
 */
function extractSearchableText(fileName, plainBuf, maxChars) {
  const ext = path.extname(fileName).toLowerCase();

  if (OFFICE_ZIP_EXTENSIONS.has(ext)) {
    const officeText = normalizeText(extractOfficeZipText(plainBuf), maxChars);
    return {
      status: officeText.length > 0 ? 'indexed' : 'binary',
      text: officeText,
    };
  }

  if (TEXT_EXTENSIONS.has(ext) || looksLikeText(plainBuf)) {
    const rawText = decodeTextBuffer(plainBuf);
    const cleaned = normalizeText(rawText, maxChars);
    return {
      status: cleaned.length > 0 ? 'indexed' : 'empty',
      text: cleaned,
    };
  }

  return {
    status: 'binary',
    text: '',
  };
}

/**
 * Performs a full-disk scan of server/uploadfiles/:
 *  1. Prunes metadata records whose backing files no longer exist on disk.
 *  2. Discovers any unencrypted raw files placed directly in uploadfiles/, encrypts
 *     them with AES-256-GCM, registers metadata & 6-letter codes.
 *  3. Decrypts every file in uploadfiles/ (within scan size limit), extracts
 *     searchable text, and rebuilds the full-text search index.
 */
function runFullDiskScan(store, masterKey, options) {
  const startedAt = Date.now();
  const maxScanFileBytes = options.maxScanFileBytes;
  const maxIndexedCharsPerFile = options.maxIndexedCharsPerFile;

  fs.mkdirSync(store.uploadDir, { recursive: true });
  const diskEntries = fs.readdirSync(store.uploadDir, { withFileTypes: true });
  const diskFileSet = new Set();
  for (const dirent of diskEntries) {
    if (!dirent.isFile()) continue;
    if (dirent.name.startsWith('.') || dirent.name.includes('.tmp-')) continue;
    diskFileSet.add(dirent.name);
  }

  // Step 1: Prune stale metadata whose backing encrypted files were removed on disk
  let removedMissingRecords = 0;
  const existingFiles = store.getAllFiles();
  for (let i = existingFiles.length - 1; i >= 0; i--) {
    const rec = existingFiles[i];
    if (!diskFileSet.has(rec.storedName)) {
      existingFiles.splice(i, 1);
      removedMissingRecords += 1;
    }
  }

  // Step 2: Discover raw files dropped directly into uploadfiles/ without metadata
  let discoveredRawFiles = 0;
  const trackedStoredNames = new Set(store.getAllFiles().map((f) => f.storedName));
  for (const name of diskFileSet) {
    if (trackedStoredNames.has(name)) continue;
    const rawPath = resolveSafeUploadPath(store.uploadDir, name);
    if (isEncryptedFile(rawPath)) {
      // Unknown encrypted container without metadata; skip safely
      continue;
    }
    try {
      const stat = fs.statSync(rawPath);
      if (stat.size > options.maxFileSizeBytes) continue;
      const plainBuf = fs.readFileSync(rawPath);
      const id = store.generateFileId();
      const storedName = `${id}.enc`;
      const destPath = resolveSafeUploadPath(store.uploadDir, storedName);
      const encInfo = encryptBufferToFile(plainBuf, destPath, masterKey);
      fs.unlinkSync(rawPath);

      const cleanName = sanitizeFileName(name);
      const code = store.generateUniqueCode();
      store.addFile({
        id,
        code,
        originalName: cleanName,
        storedName,
        size: encInfo.size,
        encryptedSize: encInfo.encryptedSize,
        sha256: encInfo.sha256,
        mimeType: 'application/octet-stream',
        uploadedAt: stat.mtime.toISOString(),
        downloads: 0,
        lastDownloadAt: null,
        source: 'disk-discovered',
      });
      trackedStoredNames.add(storedName);
      discoveredRawFiles += 1;
    } catch {
      // Skip unreadable file without crashing scan
    }
  }

  if (removedMissingRecords > 0) {
    store.saveMeta();
  }

  // Step 3: Decrypt & extract text for all files in uploadfiles/
  const newEntries = {};
  let indexedTextFiles = 0;
  let binaryOnlyFiles = 0;
  let skippedLargeFiles = 0;
  let totalChars = 0;
  const nowIso = new Date().toISOString();

  for (const file of store.getAllFiles()) {
    const fullPath = resolveSafeUploadPath(store.uploadDir, file.storedName);
    try {
      const plainBuf = decryptFileToBuffer(fullPath, masterKey, maxScanFileBytes);
      const extracted = extractSearchableText(file.originalName, plainBuf, maxIndexedCharsPerFile);
      newEntries[file.id] = {
        status: extracted.status,
        text: extracted.text,
        charCount: extracted.text.length,
        scannedAt: nowIso,
      };
      if (extracted.status === 'indexed') {
        indexedTextFiles += 1;
        totalChars += extracted.text.length;
      } else {
        binaryOnlyFiles += 1;
      }
    } catch (err) {
      if (err && err.code === 'LIMIT_SCAN_SIZE') {
        skippedLargeFiles += 1;
        newEntries[file.id] = {
          status: 'too-large',
          text: '',
          charCount: 0,
          scannedAt: nowIso,
        };
      } else {
        newEntries[file.id] = {
          status: 'error',
          text: '',
          charCount: 0,
          scannedAt: nowIso,
        };
      }
    }
  }

  const stats = {
    totalFiles: store.getAllFiles().length,
    indexedTextFiles,
    binaryOnlyFiles,
    skippedLargeFiles,
    discoveredRawFiles,
    removedMissingRecords,
    totalChars,
    durationMs: Date.now() - startedAt,
  };

  return store.replaceIndex(newEntries, stats);
}

function buildSnippet(text, terms) {
  if (!text) return '';
  const lower = text.toLowerCase();
  let firstPos = -1;
  for (const term of terms) {
    const pos = lower.indexOf(term);
    if (pos !== -1 && (firstPos === -1 || pos < firstPos)) {
      firstPos = pos;
    }
  }
  if (firstPos === -1) return '';
  const start = Math.max(0, firstPos - 42);
  const end = Math.min(text.length, firstPos + 96);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return prefix + text.slice(start, end) + suffix;
}

/**
 * Searches files by title (filename) and/or full-disk-scanned content keywords.
 */
function searchFiles(store, rawQuery, scope = 'all') {
  const query = String(rawQuery || '').trim();
  const validScope = scope === 'title' || scope === 'content' ? scope : 'all';
  const summary = store.getScanSummary();

  if (!query) {
    return {
      query: '',
      scope: validScope,
      total: 0,
      lastScanAt: summary.lastScanAt,
      results: [],
    };
  }

  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);

  const scored = [];
  for (const file of store.getAllFiles()) {
    const titleLower = file.originalName.toLowerCase();
    const indexEntry = store.getIndexEntry(file.id);
    const contentText = indexEntry ? indexEntry.text || '' : '';
    const contentLower = contentText.toLowerCase();

    const titleMatchesAll = terms.every((t) => titleLower.includes(t));
    const contentMatchesAll = contentText.length > 0 && terms.every((t) => contentLower.includes(t));
    const combinedMatchesAll = terms.every((t) => titleLower.includes(t) || contentLower.includes(t));

    let matched = false;
    if (validScope === 'title') matched = titleMatchesAll;
    else if (validScope === 'content') matched = contentMatchesAll;
    else matched = combinedMatchesAll;

    if (!matched) continue;

    const matchInTitle = terms.some((t) => titleLower.includes(t));
    const matchInContent = contentText.length > 0 && terms.some((t) => contentLower.includes(t));

    let score = 0;
    if (titleLower === query.toLowerCase()) score += 100;
    if (titleMatchesAll) score += 50;
    else if (matchInTitle) score += 20;
    if (contentMatchesAll) score += 30;
    else if (matchInContent) score += 10;

    scored.push({
      score,
      uploadedAtMs: Date.parse(file.uploadedAt) || 0,
      item: {
        id: file.id,
        code: file.code,
        originalName: file.originalName,
        size: file.size,
        mimeType: file.mimeType,
        uploadedAt: file.uploadedAt,
        downloads: file.downloads || 0,
        matchInTitle,
        matchInContent,
        snippet: matchInContent ? buildSnippet(contentText, terms) : '',
        scanStatus: indexEntry ? indexEntry.status : 'unscanned',
      },
    });
  }

  scored.sort((a, b) => b.score - a.score || b.uploadedAtMs - a.uploadedAtMs);

  return {
    query,
    scope: validScope,
    total: scored.length,
    lastScanAt: summary.lastScanAt,
    results: scored.slice(0, 100).map((s) => s.item),
  };
}

module.exports = {
  runFullDiskScan,
  searchFiles,
};
