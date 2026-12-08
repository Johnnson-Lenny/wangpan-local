'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PASS_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const MAX_LOGIN_FAILS = 10;
const LOCK_WINDOW_MS = 5 * 60 * 1000;
const SESSION_TOKEN_RE = /^[0-9a-f]{64}$/;

function hashPassword(password, saltHex) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash: derived };
}

function verifyPassword(password, salt, expectedHashHex) {
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function generateInitialPassword(length = 12) {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += PASS_ALPHABET[crypto.randomInt(0, PASS_ALPHABET.length)];
  }
  return out;
}

function parseCookies(headerValue) {
  const cookies = Object.create(null);
  if (!headerValue) return cookies;
  for (const part of String(headerValue).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        cookies[k] = decodeURIComponent(v);
      } catch {
        cookies[k] = v;
      }
    }
  }
  return cookies;
}

class AuthManager {
  constructor(dataDir, cookieName, sessionTtlMs) {
    this.dataDir = dataDir;
    this.cookieName = cookieName;
    this.sessionTtlMs = sessionTtlMs;
    this.adminPath = path.join(dataDir, 'admin.json');
    this.sessionTable = Object.create(null);
    this.failTable = Object.create(null);
    this.admin = null;
    this.initInfo = this._initAdmin();
  }

  _initAdmin() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const envUser = (process.env.WANGPAN_ADMIN_USER || '').trim();
    const envPass = process.env.WANGPAN_ADMIN_PASS || '';

    if (envPass.length > 0) {
      const username = envUser || 'admin';
      const { salt, hash } = hashPassword(envPass);
      this.admin = { username, salt, hash, updatedAt: new Date().toISOString() };
      this._saveAdmin();
      return { source: 'env', username, initialPassword: null };
    }

    if (fs.existsSync(this.adminPath)) {
      const parsed = JSON.parse(fs.readFileSync(this.adminPath, 'utf8'));
      if (parsed && parsed.username && parsed.salt && parsed.hash) {
        this.admin = parsed;
        return { source: 'file', username: parsed.username, initialPassword: null };
      }
    }

    const username = envUser || 'admin';
    const initialPassword = generateInitialPassword(12);
    const { salt, hash } = hashPassword(initialPassword);
    this.admin = { username, salt, hash, updatedAt: new Date().toISOString() };
    this._saveAdmin();
    return { source: 'generated', username, initialPassword };
  }

  _saveAdmin() {
    const tmp = this.adminPath + '.tmp-' + crypto.randomBytes(6).toString('hex');
    fs.writeFileSync(tmp, JSON.stringify(this.admin, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.adminPath);
  }

  _checkRateLimit(clientIp) {
    const now = Date.now();
    const key = String(clientIp || 'unknown');
    const entry = this.failTable[key];
    if (!entry) return { blocked: false };
    if (now > entry.resetAt) {
      delete this.failTable[key];
      return { blocked: false };
    }
    if (entry.count >= MAX_LOGIN_FAILS) {
      return { blocked: true, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
    }
    return { blocked: false };
  }

  _recordFailure(clientIp) {
    const now = Date.now();
    const key = String(clientIp || 'unknown');
    const entry = this.failTable[key];
    if (!entry || now > entry.resetAt) {
      this.failTable[key] = { count: 1, resetAt: now + LOCK_WINDOW_MS };
    } else {
      entry.count += 1;
    }
  }

  login(username, password, clientIp) {
    const limit = this._checkRateLimit(clientIp);
    if (limit.blocked) {
      return {
        ok: false,
        status: 429,
        error: `登录失败次数过多，请 ${limit.retryAfterSec} 秒后再试`,
      };
    }

    const cleanUser = typeof username === 'string' ? username.trim() : '';
    const userBuf = Buffer.from(cleanUser, 'utf8');
    const adminBuf = Buffer.from(this.admin.username, 'utf8');
    const userMatches =
      userBuf.length > 0 &&
      userBuf.length === adminBuf.length &&
      crypto.timingSafeEqual(userBuf, adminBuf);

    const passMatches =
      typeof password === 'string' &&
      password.length > 0 &&
      verifyPassword(password, this.admin.salt, this.admin.hash);

    if (!userMatches || !passMatches) {
      this._recordFailure(clientIp);
      return { ok: false, status: 401, error: '用户名或密码错误' };
    }

    delete this.failTable[String(clientIp || 'unknown')];
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    this.sessionTable[token] = {
      username: this.admin.username,
      createdAt: now,
      expiresAt: now + this.sessionTtlMs,
    };
    return { ok: true, token, username: this.admin.username };
  }

  getSessionFromRequest(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[this.cookieName];
    if (typeof token !== 'string' || !SESSION_TOKEN_RE.test(token)) {
      return null;
    }
    const sess = this.sessionTable[token];
    if (!sess) return null;
    if (Date.now() > sess.expiresAt) {
      delete this.sessionTable[token];
      return null;
    }
    return { token, ...sess };
  }

  logout(req) {
    const sess = this.getSessionFromRequest(req);
    if (sess) {
      delete this.sessionTable[sess.token];
    }
  }

  changePassword(currentPassword, newPassword, currentToken) {
    if (!verifyPassword(currentPassword, this.admin.salt, this.admin.hash)) {
      return { ok: false, status: 400, error: '当前密码不正确' };
    }
    if (typeof newPassword !== 'string' || newPassword.length < 6 || newPassword.length > 128) {
      return { ok: false, status: 400, error: '新密码长度需在 6 到 128 位之间' };
    }
    const { salt, hash } = hashPassword(newPassword);
    this.admin.salt = salt;
    this.admin.hash = hash;
    this.admin.updatedAt = new Date().toISOString();
    this._saveAdmin();

    for (const key of Object.keys(this.sessionTable)) {
      if (key !== currentToken) {
        delete this.sessionTable[key];
      }
    }
    return { ok: true };
  }

  buildSetCookie(token) {
    const maxAgeSec = Math.floor(this.sessionTtlMs / 1000);
    return `${this.cookieName}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${maxAgeSec}`;
  }

  buildClearCookie() {
    return `${this.cookieName}=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0`;
  }
}

module.exports = {
  AuthManager,
};
