import { randomBytes, createHash, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { AppError } from './validation.mjs';

const scrypt = promisify(scryptCallback);
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const SETUP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const WEAK_SUBSTRINGS = ['1234567890', 'qwertyuiop', 'password123', 'letmein123', 'admin12345', 'welcome123'];

export const digest = value => createHash('sha256').update(value).digest('hex');

export function validateOwnerUsername(value) {
  if (typeof value !== 'string') throw new AppError(400, 'VALIDATION_ERROR', 'Enter an owner username.');
  const clean = value.trim();
  if (!/^[a-zA-Z0-9_.-]{3,80}$/.test(clean)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Use 3–80 letters, numbers, dots, underscores, or hyphens for your username.');
  }
  return clean;
}

export function validateStrongPassword(password, username = '') {
  if (typeof password !== 'string' || password.length < 12 || password.length > 512 || /[\u0000-\u001f]/.test(password)) {
    throw new AppError(400, 'WEAK_PASSWORD', 'Use a password between 12 and 512 characters.');
  }
  if (new Set(password).size < 4) {
    throw new AppError(400, 'WEAK_PASSWORD', 'Choose a less repetitive password with varied characters.');
  }
  const lower = password.toLowerCase();
  if (WEAK_SUBSTRINGS.some(pattern => lower.includes(pattern))) {
    throw new AppError(400, 'WEAK_PASSWORD', 'Avoid common keyboard or number sequences in your password.');
  }
  const cleanUser = String(username || '').trim().toLowerCase();
  if (cleanUser.length >= 3 && lower.includes(cleanUser) && password.length < cleanUser.length + 10) {
    throw new AppError(400, 'WEAK_PASSWORD', 'Choose a password that does not simply wrap your username.');
  }
  return password;
}

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const key = await scrypt(password, salt, 64, options);
  return `scrypt$${salt}$${key.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, salt, encoded] = (stored || '').split('$');
  if (scheme !== 'scrypt' || !salt || !encoded) {
    await scrypt(password, '00112233445566778899aabbccddeeff', 64, options);
    return false;
  }
  const expected = Buffer.from(encoded, 'hex');
  const actual = await scrypt(password, salt, 64, options);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function deviceLabel(userAgent = '') {
  const ua = String(userAgent).slice(0, 300);
  const os = /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
    : /Android/.test(ua) ? 'Android'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS'
    : /Windows/.test(ua) ? 'Windows'
    : /Linux/.test(ua) ? 'Linux' : '';
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /OPR\/|Opera/.test(ua) ? 'Opera'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return os ? `${browser} on ${os}` : `${browser} session`;
}

export function newSession(store, { label = 'Browser session', authMethod = 'password', remember = true } = {}) {
  const token = randomBytes(32).toString('hex');
  const csrf = randomBytes(32).toString('hex');
  const ttlMs = remember ? 7 * 86400_000 : 12 * 3600_000;
  const sessionId = store.createSession(digest(token), csrf, { label, authMethod, ttlMs });
  return { token, csrf, sessionId };
}

export function cookieName(config) { return config.production ? '__Host-hd_session' : 'hd_dev_session'; }

export function sessionCookie(config, token, clear = false, remember = true) {
  const age = clear ? '; Max-Age=0' : (remember ? '; Max-Age=604800' : '');
  return `${cookieName(config)}=${clear ? '' : token}; Path=/; HttpOnly; SameSite=Lax${age}${config.production ? '; Secure' : ''}`;
}

export function requestSession(req, store, config) {
  const cookies = (req.headers.cookie || '').split(';').map(part => part.trim());
  const token = cookies.find(part => part.startsWith(`${cookieName(config)}=`))?.split('=')[1];
  return token && /^[a-f0-9]{64}$/.test(token) ? store.session(digest(token)) : null;
}

export class SetupToken {
  constructor(clock = () => Date.now()) {
    this.clock = clock;
    this.hash = null;
    this.expiresAt = 0;
    this.failures = 0;
  }
  issue(customCode = null) {
    let raw = '';
    if (customCode) {
      raw = String(customCode).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    } else {
      const bytes = randomBytes(16);
      for (let i = 0; i < 16; i++) raw += SETUP_ALPHABET[bytes[i] & 31];
    }
    this.hash = Buffer.from(digest(raw), 'hex');
    this.expiresAt = this.clock() + 30 * 60_000;
    this.failures = 0;
    return raw.match(/.{1,4}/g).join('-');
  }
  locked() {
    return !this.hash || this.clock() >= this.expiresAt || this.failures >= 5;
  }
  verifyAndConsume(candidate) {
    if (this.locked()) {
      throw new AppError(403, 'SETUP_LOCKED', 'The one-time setup code has expired or been locked. Restart the dashboard in Terminal for a fresh code.');
    }
    const clean = String(candidate || '').replace(/[\s-]/g, '').toUpperCase();
    if (!/^[A-Z0-9]{12,32}$/.test(clean)) {
      this.failures++;
      throw new AppError(401, 'INVALID_SETUP_CODE', 'Enter the one-time setup code shown in your Terminal window.');
    }
    const actual = Buffer.from(digest(clean), 'hex');
    if (actual.length !== this.hash.length || !timingSafeEqual(actual, this.hash)) {
      this.failures++;
      if (this.failures >= 5) this.hash = null;
      throw new AppError(401, 'INVALID_SETUP_CODE', this.failures >= 5
        ? 'Too many invalid setup code attempts. Restart the dashboard in Terminal for a fresh code.'
        : 'That setup code did not match. Check your Terminal window and try again.');
    }
    this.hash = null;
    this.expiresAt = 0;
    return true;
  }
}

export class LoginThrottle {
  constructor(clock = () => Date.now()) {
    this.clock = clock;
    this.buckets = new Map();
    this.ceremonies = new Map();
  }
  prune(now) {
    for (const [key, entry] of this.buckets) {
      if (now - entry.lastAt > 15 * 60_000 && now >= entry.lockedUntil) this.buckets.delete(key);
    }
    for (const [key, entry] of this.ceremonies) {
      if (now - entry.windowAt > 60_000) this.ceremonies.delete(key);
    }
  }
  retryAfterSeconds(ip) {
    const now = this.clock();
    this.prune(now);
    const ipLock = this.buckets.get(`ip:${ip}`)?.lockedUntil || 0;
    const acctLock = this.buckets.get('account')?.lockedUntil || 0;
    const until = Math.max(ipLock, acctLock);
    return until > now ? Math.ceil((until - now) / 1000) : 0;
  }
  recordFailure(ip) {
    const now = this.clock();
    this.prune(now);
    if (this.buckets.size > 1000) this.buckets.clear();
    let maxLockMs = 0;
    for (const key of [`ip:${ip}`, 'account']) {
      const current = this.buckets.get(key);
      const count = (current && now - current.lastAt <= 15 * 60_000 ? current.count : 0) + 1;
      const lockMs = count >= 12 ? 900_000 : count >= 8 ? 120_000 : count >= 5 ? 30_000 : 0;
      maxLockMs = Math.max(maxLockMs, lockMs);
      this.buckets.set(key, { count, lastAt: now, lockedUntil: lockMs ? now + lockMs : 0 });
    }
    return Math.ceil(maxLockMs / 1000);
  }
  resetSuccess(ip) {
    this.buckets.delete(`ip:${ip}`);
    this.buckets.delete('account');
  }
  allowCeremony(ip, limit = 20) {
    const now = this.clock();
    this.prune(now);
    const key = `ceremony:${ip}`;
    const entry = this.ceremonies.get(key);
    if (!entry || now - entry.windowAt > 60_000) {
      this.ceremonies.set(key, { windowAt: now, count: 1 });
      return true;
    }
    if (entry.count >= limit) return false;
    entry.count++;
    return true;
  }
}
