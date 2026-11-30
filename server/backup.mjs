import { backup } from 'node:sqlite';
import { mkdirSync, existsSync, chmodSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { loadConfig } from './config.mjs';
import { Store } from './store.mjs';
const destination = process.argv[2];
if (!destination) { console.error('Usage: npm run backup -- /absolute/path/dashboard-backup.sqlite'); process.exit(1); }
const target = resolve(destination);
if (existsSync(target)) { console.error('The destination already exists. Choose a new backup filename.'); process.exit(1); }
mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
const store = new Store(loadConfig().dataDir);
try { await backup(store.db, target); chmodSync(target, 0o600); console.log('Database backup created. Protect it like a password. Back up server configuration separately.'); } finally { store.close(); }
