'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/**
 * Binary container header for encrypted files stored in uploadfiles/:
 *   [0..3]   Magic: "WPL1" (4 bytes)
 *   [4..19]  Per-file random HKDF salt (16 bytes)
 *   [20..31] Random AES-256-GCM IV / nonce (12 bytes)
 *   [32..47] AES-256-GCM authentication tag (16 bytes)
 *   [48..]   Encrypted ciphertext payload
 */
const MAGIC = Buffer.from('WPL1', 'ascii');
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = MAGIC.length + SALT_LEN + IV_LEN + TAG_LEN; // 48 bytes
const HKDF_INFO = Buffer.from('wangpan-local-file-aes256gcm-v1', 'ascii');

function loadOrCreateMasterKey(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const envKey = process.env.WANGPAN_MASTER_KEY;
  if (envKey && envKey.trim().length > 0) {
    return crypto.scryptSync(envKey.trim(), 'wangpan-local-master-key-v1', 32);
  }

  const keyFile = path.join(dataDir, '.master.key');
  if (fs.existsSync(keyFile)) {
    const hex = fs.readFileSync(keyFile, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      return Buffer.from(hex, 'hex');
    }
    throw new Error('Existing .master.key is malformed; refusing to overwrite to protect stored files.');
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, generated.toString('hex') + '\n', { mode: 0o600 });
  return generated;
}

function deriveFileKey(masterKey, salt) {
  return Buffer.from(crypto.hkdfSync('sha256', masterKey, salt, HKDF_INFO, 32));
}

function isEncryptedFile(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(MAGIC.length);
    const bytesRead = fs.readSync(fd, buf, 0, MAGIC.length, 0);
    return bytesRead === MAGIC.length && buf.equals(MAGIC);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

/**
 * Encrypts an in-memory Buffer to destPath using AES-256-GCM.
 */
function encryptBufferToFile(plainBuf, destPath, masterKey) {
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const fileKey = deriveFileKey(masterKey, salt);

  const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  const sha256 = crypto.createHash('sha256').update(plainBuf).digest('hex');

  const tmpPath = destPath + '.tmp-' + crypto.randomBytes(6).toString('hex');
  try {
    const out = Buffer.concat([MAGIC, salt, iv, tag, ciphertext]);
    fs.writeFileSync(tmpPath, out, { mode: 0o600 });
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }

  return {
    size: plainBuf.length,
    encryptedSize: HEADER_LEN + ciphertext.length,
    sha256,
  };
}

/**
 * Streams a Readable input through AES-256-GCM directly into destPath,
 * enforcing maxBytes without buffering the whole file in RAM.
 */
function encryptStreamToFile(readable, destPath, masterKey, maxBytes) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(SALT_LEN);
    const iv = crypto.randomBytes(IV_LEN);
    const fileKey = deriveFileKey(masterKey, salt);
    const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
    const hash = crypto.createHash('sha256');

    const tmpPath = destPath + '.tmp-' + crypto.randomBytes(6).toString('hex');
    const out = fs.createWriteStream(tmpPath, { mode: 0o600 });

    let totalPlainBytes = 0;
    let totalCipherBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      readable.destroy();
      out.destroy();
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      reject(err);
    };

    // Reserve 48-byte header (auth tag bytes 32..47 will be filled in-place on finish)
    const placeholderHeader = Buffer.concat([MAGIC, salt, iv, Buffer.alloc(TAG_LEN)]);
    out.write(placeholderHeader);

    readable.on('data', (chunk) => {
      if (settled) return;
      totalPlainBytes += chunk.length;
      if (totalPlainBytes > maxBytes) {
        const err = new Error(`File exceeds maximum allowed size (${Math.round(maxBytes / 1024 / 1024)} MB)`);
        err.code = 'LIMIT_FILE_SIZE';
        fail(err);
        return;
      }
      hash.update(chunk);
      const enc = cipher.update(chunk);
      if (enc.length > 0) {
        totalCipherBytes += enc.length;
        if (!out.write(enc)) {
          readable.pause();
          out.once('drain', () => readable.resume());
        }
      }
    });

    readable.on('error', fail);
    out.on('error', fail);

    readable.on('end', () => {
      if (settled) return;
      try {
        const finalEnc = cipher.final();
        if (finalEnc.length > 0) {
          totalCipherBytes += finalEnc.length;
          out.write(finalEnc);
        }
        const tag = cipher.getAuthTag();
        out.end(() => {
          if (settled) return;
          try {
            const fd = fs.openSync(tmpPath, 'r+');
            try {
              fs.writeSync(fd, tag, 0, TAG_LEN, MAGIC.length + SALT_LEN + IV_LEN);
            } finally {
              fs.closeSync(fd);
            }
            fs.renameSync(tmpPath, destPath);
            settled = true;
            resolve({
              size: totalPlainBytes,
              encryptedSize: HEADER_LEN + totalCipherBytes,
              sha256: hash.digest('hex'),
            });
          } catch (writeErr) {
            fail(writeErr);
          }
        });
      } catch (encErr) {
        fail(encErr);
      }
    });
  });
}

function readHeader(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size < HEADER_LEN) {
    throw new Error('Encrypted file is truncated or invalid');
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(HEADER_LEN);
    const bytesRead = fs.readSync(fd, header, 0, HEADER_LEN, 0);
    if (bytesRead < HEADER_LEN || !header.subarray(0, 4).equals(MAGIC)) {
      throw new Error('File does not carry a valid WPL1 encryption header');
    }
    const salt = header.subarray(4, 20);
    const iv = header.subarray(20, 32);
    const tag = header.subarray(32, 48);
    return { salt, iv, tag, totalSize: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Decrypts a WPL1 file into memory and verifies its GCM authentication tag.
 */
function decryptFileToBuffer(filePath, masterKey, maxBytes) {
  const { salt, iv, tag, totalSize } = readHeader(filePath);
  const cipherLen = totalSize - HEADER_LEN;
  if (maxBytes && cipherLen > maxBytes) {
    const err = new Error('File exceeds scan buffer limit');
    err.code = 'LIMIT_SCAN_SIZE';
    throw err;
  }

  const raw = fs.readFileSync(filePath);
  const ciphertext = raw.subarray(HEADER_LEN);
  const fileKey = deriveFileKey(masterKey, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', fileKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * Creates a streaming AES-256-GCM decryption pipe for downloading large files.
 */
function createDecryptedReadStream(filePath, masterKey) {
  const { salt, iv, tag } = readHeader(filePath);
  const fileKey = deriveFileKey(masterKey, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', fileKey, iv);
  decipher.setAuthTag(tag);
  const source = fs.createReadStream(filePath, { start: HEADER_LEN });
  source.on('error', (err) => decipher.destroy(err));
  return source.pipe(decipher);
}

module.exports = {
  MAGIC,
  HEADER_LEN,
  loadOrCreateMasterKey,
  isEncryptedFile,
  encryptBufferToFile,
  encryptStreamToFile,
  decryptFileToBuffer,
  createDecryptedReadStream,
};
