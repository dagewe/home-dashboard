import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { isIP } from 'node:net';
import { safeIP } from './validation.mjs';

export function loadConfig(env = process.env) {
  const file = resolve(env.HD_CONFIG || 'secrets/config.json');
  const input = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const production = env.NODE_ENV === 'production';
  const host = env.HD_HOST || '127.0.0.1';
  const port = Number(env.HD_PORT || 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid HD_PORT.');
  const origin = env.HD_ORIGIN || input.origin || `http://localhost:${port}`;
  const url = new URL(origin);
  if (url.origin !== origin || url.username || url.password) throw new Error('HD_ORIGIN must be a canonical origin.');
  if (!production && (!['127.0.0.1', '::1'].includes(host) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) throw new Error('Development is loopback-only. Use production HTTPS settings for LAN access.');
  if (production && (!input.origin && !env.HD_ORIGIN || url.protocol !== 'https:')) throw new Error('Production requires an explicit HTTPS origin.');
  const dataDir = resolve(env.HD_DATA_DIR || 'data');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const checkTargets = input.checkTargets || [];
  if (!Array.isArray(checkTargets) || checkTargets.length > 100) throw new Error('Invalid check target list.');
  const ids = new Set();
  for (const target of checkTargets) {
    const endpoint = new URL(target.origin);
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(target.id) || ids.has(target.id)) throw new Error('Check target IDs must be unique.');
    ids.add(target.id);
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.origin !== target.origin || endpoint.username || endpoint.password) throw new Error('Check targets require an HTTP/HTTPS origin.');
    if (!Array.isArray(target.addresses) || !target.addresses.length || target.addresses.some(address => !isIP(address) || !safeIP(address, target.allowLoopback === true))) throw new Error('Check targets need approved, literal IP addresses.');
  }
  const cameraAliases = input.cameraAliases || [];
  if (!Array.isArray(cameraAliases) || cameraAliases.some(alias => !/^[a-zA-Z0-9_-]{1,80}$/.test(alias))) throw new Error('Invalid camera alias.');
  let gateway = null;
  if (input.gateway) {
    const gatewayURL = new URL(input.gateway.origin);
    const ip = gatewayURL.hostname.replace(/^\[|\]$/g, '');
    if (gatewayURL.origin !== input.gateway.origin || !['http:', 'https:'].includes(gatewayURL.protocol) || !isIP(ip) || !safeIP(ip, true) || gatewayURL.username || gatewayURL.password) throw new Error('Gateway requires a fixed HTTP/HTTPS IP origin without URL credentials.');
    const username = input.gateway.username;
    const password = input.gateway.password;
    if ((username !== undefined || password !== undefined) && (typeof username !== 'string' || !username || username.length > 80 || username.includes(':') || typeof password !== 'string' || !password || password.length > 512 || /[\u0000-\u001f]/.test(username + password))) throw new Error('Gateway authentication requires a valid username and password pair.');
    gateway = { origin: gatewayURL.origin, ...(username !== undefined ? { username, password } : {}) };
  }
  return { production, host, port, origin, dataDir, configFile: file, checkTargets, cameraAliases, gateway, preview: !production };
}
