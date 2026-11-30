import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { resolve } from 'node:path';

export class Store {
  constructor(directory, clock = () => Date.now()) {
    this.clock = clock;
    this.path = directory === ':memory:' ? directory : resolve(directory, 'dashboard.sqlite');
    this.db = new DatabaseSync(this.path, { timeout: 5000, enableForeignKeyConstraints: true });
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, csrf TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS services(id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cameras(id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS service_status(service_id TEXT PRIMARY KEY REFERENCES services(id) ON DELETE CASCADE, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(1, datetime('now'));`);
    this.migrateV2();
    if (this.path !== ':memory:') chmodSync(this.path, 0o600);
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ? OR last_seen_at < ?').run(this.clock(), this.clock() - 12 * 3600_000);
  }
  migrateV2() {
    if (this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=2').get()) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const cols = new Set(this.db.prepare('PRAGMA table_info(sessions)').all().map(col => col.name));
      if (!cols.has('session_id')) this.db.exec('ALTER TABLE sessions ADD COLUMN session_id TEXT');
      if (!cols.has('label')) this.db.exec("ALTER TABLE sessions ADD COLUMN label TEXT NOT NULL DEFAULT 'Browser session'");
      if (!cols.has('auth_method')) this.db.exec("ALTER TABLE sessions ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'password'");
      this.db.exec(`UPDATE sessions SET session_id = lower(hex(randomblob(16))) WHERE session_id IS NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_session_id ON sessions(session_id);
        CREATE TABLE IF NOT EXISTS passkeys(
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          credential_id TEXT NOT NULL UNIQUE,
          public_key_spki TEXT NOT NULL,
          algorithm INTEGER NOT NULL,
          sign_count INTEGER NOT NULL DEFAULT 0,
          transports TEXT NOT NULL DEFAULT '[]',
          name TEXT NOT NULL,
          backed_up INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS auth_events(
          id TEXT PRIMARY KEY,
          event TEXT NOT NULL,
          detail TEXT NOT NULL DEFAULT '',
          ip TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_auth_events_created ON auth_events(created_at DESC);
        INSERT INTO schema_migrations(version, applied_at) VALUES(2, datetime('now'));`);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  close() { this.db.close(); }
  owner() { return this.db.prepare('SELECT * FROM users LIMIT 1').get(); }
  createOwnerInitial(username, passwordHash) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.owner()) { this.db.exec('ROLLBACK'); return null; }
      const id = randomUUID();
      this.db.prepare('INSERT INTO users VALUES(?,?,?)').run(id, username, passwordHash);
      this.db.exec('COMMIT');
      return { id, username };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  setOwner(username, passwordHash) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM sessions').run();
      this.db.prepare('DELETE FROM passkeys').run();
      const old = this.owner();
      if (old) this.db.prepare('UPDATE users SET username=?, password_hash=? WHERE id=?').run(username, passwordHash, old.id);
      else this.db.prepare('INSERT INTO users VALUES(?,?,?)').run(randomUUID(), username, passwordHash);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  changePassword(passwordHash) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.owner();
      if (!current) throw new Error('No owner configured.');
      this.db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(passwordHash, current.id);
      this.db.prepare('DELETE FROM sessions').run();
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  createSession(tokenHash, csrf, { label = 'Browser session', authMethod = 'password', ttlMs = 7 * 86400_000 } = {}) {
    const now = this.clock(); const owner = this.owner(); const sessionId = randomUUID();
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ? OR last_seen_at < ?').run(now, now - 12 * 3600_000);
    const active = this.db.prepare('SELECT token_hash FROM sessions ORDER BY last_seen_at ASC').all();
    if (active.length >= 20) {
      for (const stale of active.slice(0, active.length - 19)) this.revokeSession(stale.token_hash);
    }
    this.db.prepare('INSERT INTO sessions(token_hash,user_id,csrf,created_at,last_seen_at,expires_at,session_id,label,auth_method) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(tokenHash, owner.id, csrf, now, now, now + ttlMs, sessionId, String(label).slice(0, 80), String(authMethod).slice(0, 24));
    return sessionId;
  }
  session(tokenHash) {
    const row = this.db.prepare('SELECT s.*, u.username FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=?').get(tokenHash);
    if (!row || row.expires_at <= this.clock() || row.last_seen_at < this.clock() - 12 * 3600_000) {
      this.revokeSession(tokenHash); return null;
    }
    if (row.last_seen_at < this.clock() - 60_000) this.db.prepare('UPDATE sessions SET last_seen_at=? WHERE token_hash=?').run(this.clock(), tokenHash);
    return row;
  }
  listSessions(currentTokenHash) {
    const now = this.clock();
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ? OR last_seen_at < ?').run(now, now - 12 * 3600_000);
    return this.db.prepare('SELECT token_hash, session_id, label, auth_method, created_at, last_seen_at, expires_at FROM sessions ORDER BY last_seen_at DESC').all()
      .map(row => ({
        id: row.session_id,
        label: row.label || 'Browser session',
        authMethod: row.auth_method || 'password',
        createdAt: new Date(row.created_at).toISOString(),
        lastSeenAt: new Date(row.last_seen_at).toISOString(),
        expiresAt: new Date(row.expires_at).toISOString(),
        current: row.token_hash === currentTokenHash,
      }));
  }
  revokeSession(tokenHash) { this.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(tokenHash); }
  revokeSessionById(sessionId) { return this.db.prepare('DELETE FROM sessions WHERE session_id=?').run(sessionId).changes > 0; }
  revokeOtherSessions(currentTokenHash) { return this.db.prepare('DELETE FROM sessions WHERE token_hash != ?').run(currentTokenHash).changes; }
  passkeyCount() { return this.db.prepare('SELECT COUNT(*) AS count FROM passkeys').get().count; }
  listPasskeys() {
    return this.db.prepare('SELECT * FROM passkeys ORDER BY created_at DESC').all().map(row => ({
      id: row.id,
      userId: row.user_id,
      credentialId: row.credential_id,
      publicKeySpki: row.public_key_spki,
      algorithm: row.algorithm,
      signCount: row.sign_count,
      transports: JSON.parse(row.transports || '[]'),
      name: row.name,
      backedUp: Boolean(row.backed_up),
      createdAt: new Date(row.created_at).toISOString(),
      lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
    }));
  }
  publicPasskeys() {
    return this.listPasskeys().map(({ id, name, backedUp, createdAt, lastUsedAt }) => ({ id, name, backedUp, createdAt, lastUsedAt }));
  }
  getPasskeyByCredential(credentialId) {
    return this.listPasskeys().find(item => item.credentialId === credentialId) || null;
  }
  addPasskey({ credentialId, publicKeySpki, algorithm, signCount = 0, transports = [], name, backedUp = false }) {
    const owner = this.owner();
    if (!owner) throw new Error('No owner configured.');
    const id = randomUUID();
    const now = this.clock();
    this.db.prepare('INSERT INTO passkeys(id,user_id,credential_id,public_key_spki,algorithm,sign_count,transports,name,backed_up,created_at,last_used_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, owner.id, credentialId, publicKeySpki, algorithm, signCount, JSON.stringify(transports), String(name).slice(0, 80), backedUp ? 1 : 0, now, null);
    return { id, name: String(name).slice(0, 80), backedUp: Boolean(backedUp), createdAt: new Date(now).toISOString(), lastUsedAt: null };
  }
  touchPasskey(id, signCount) {
    this.db.prepare('UPDATE passkeys SET sign_count=?, last_used_at=? WHERE id=?').run(signCount, this.clock(), id);
  }
  deletePasskey(id) {
    return this.db.prepare('DELETE FROM passkeys WHERE id=?').run(id).changes > 0;
  }
  recordEvent(event, detail = '', ip = '') {
    const now = this.clock();
    this.db.prepare('INSERT INTO auth_events(id,event,detail,ip,created_at) VALUES(?,?,?,?,?)')
      .run(randomUUID(), String(event).slice(0, 48), String(detail).slice(0, 160), String(ip).slice(0, 64), now);
    this.db.exec('DELETE FROM auth_events WHERE id NOT IN (SELECT id FROM auth_events ORDER BY created_at DESC LIMIT 200)');
  }
  listEvents(limit = 25) {
    return this.db.prepare('SELECT id, event, detail, created_at FROM auth_events ORDER BY created_at DESC LIMIT ?').all(limit)
      .map(row => ({ id: row.id, event: row.event, detail: row.detail, createdAt: new Date(row.created_at).toISOString() }));
  }
  list(kind) {
    if (!['services', 'cameras'].includes(kind)) throw new Error('Invalid collection');
    return this.db.prepare(`SELECT id, body FROM ${kind}`).all().map(row => ({ id: row.id, ...JSON.parse(row.body) })).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }
  get(kind, id) { return this.list(kind).find(item => item.id === id); }
  save(kind, body, id = randomUUID()) {
    if (!['services', 'cameras'].includes(kind)) throw new Error('Invalid collection');
    this.db.prepare(`INSERT INTO ${kind}(id,body) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`).run(id, JSON.stringify(body));
    return { id, ...body };
  }
  delete(kind, id) {
    if (!['services', 'cameras'].includes(kind)) throw new Error('Invalid collection');
    this.db.prepare(`DELETE FROM ${kind} WHERE id=?`).run(id);
  }
  preferences() { const row = this.db.prepare('SELECT body FROM preferences WHERE id=1').get(); return row ? JSON.parse(row.body) : { homeName: 'My Home', displayName: 'Owner', compact: false }; }
  setPreferences(value) { this.db.prepare('INSERT INTO preferences VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(JSON.stringify(value)); return value; }
  status(id) { const row = this.db.prepare('SELECT body FROM service_status WHERE service_id=?').get(id); return row ? JSON.parse(row.body) : null; }
  setStatus(id, status) { if (this.get('services', id)) this.db.prepare('INSERT INTO service_status VALUES(?,?) ON CONFLICT(service_id) DO UPDATE SET body=excluded.body').run(id, JSON.stringify(status)); }
  export() {
    const clean = kind => this.list(kind).map(({ id, ...body }) => body);
    return { version: 1, exportedAt: new Date(this.clock()).toISOString(), services: clean('services'), cameras: clean('cameras'), preferences: this.preferences() };
  }
  import(config) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM services; DELETE FROM cameras;');
      config.services.forEach(service => this.save('services', service));
      config.cameras.forEach(camera => this.save('cameras', camera));
      this.setPreferences(config.preferences);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
