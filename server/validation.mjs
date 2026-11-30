import { isIP } from 'node:net';

export class AppError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export const fail = (message) => { throw new AppError(400, 'VALIDATION_ERROR', message); };
export function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Expected a JSON object.');
  if (Object.keys(value).some(key => !keys.includes(key))) fail('An unrecognized field was included.');
  return value;
}
export function text(value, label, max = 160, required = true) {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f]/.test(value)) fail(`Enter a valid ${label}.`);
  const result = value.trim();
  if (required && !result) fail(`Enter a ${label}.`);
  return result;
}
export function boolean(value, fallback = false) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail('Expected true or false.');
  return value;
}
export function order(value = 0) {
  if (!Number.isInteger(value) || value < 0 || value > 10000) fail('Enter a valid display order.');
  return value;
}
export function applicationURL(value) {
  const raw = text(value, 'application address', 2048);
  let url;
  try { url = new URL(raw); } catch { fail('Enter a complete http:// or https:// application address.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[\\]/.test(raw)) fail('Use an HTTP/HTTPS address without a username or password.');
  if ([...url.searchParams.keys()].some(key => /key|token|password|secret|auth|credential/i.test(key))) fail('Keep access keys and authentication tokens out of application addresses.');
  return url.href;
}
export function relativePath(value = '/') {
  if (typeof value !== 'string' || value.length > 512 || !/^\/[a-zA-Z0-9_./~-]*$/.test(value) || value.startsWith('//') || value.includes('..')) fail('Use a simple relative check path, for example /health.');
  return value;
}
export function serviceInput(value, config, old = {}) {
  object(value, ['name', 'description', 'launchUrl', 'category', 'icon', 'tags', 'favorite', 'sortOrder', 'checkEnabled', 'checkTargetId', 'checkPath']);
  const input = { ...old, ...value };
  const category = input.category || 'other';
  if (!['media', 'security', 'servers', 'automation', 'storage', 'other'].includes(category)) fail('Choose a valid category.');
  const icon = input.icon || 'app';
  if (!['app', 'jellyfin', 'server', 'camera', 'home', 'storage', 'network', 'music', 'code'].includes(icon)) fail('Choose an available icon.');
  if (!Array.isArray(input.tags || []) || (input.tags || []).length > 8) fail('Use up to eight tags.');
  const tags = (input.tags || []).map(tag => text(tag, 'tag', 24));
  const checkEnabled = boolean(input.checkEnabled);
  const checkTargetId = text(input.checkTargetId || '', 'check target', 80, false);
  if (checkEnabled && !config.checkTargets.some(target => target.id === checkTargetId)) fail('Choose an operator-approved check target, or leave checks disabled.');
  return {
    name: text(input.name, 'service name', 80), description: text(input.description || '', 'description', 240, false),
    launchUrl: applicationURL(input.launchUrl), category, icon, tags, favorite: boolean(input.favorite), sortOrder: order(input.sortOrder),
    checkEnabled, checkTargetId, checkPath: relativePath(input.checkPath || '/'),
  };
}
export function cameraIdentity(input) {
  const provider = input.provider ?? 'generic';
  if (!['generic', 'wansview', 'wyze'].includes(provider)) fail('Choose Wansview Cloud, Wyze, or another local camera.');
  return { provider, model: text(input.model ?? '', 'camera model', 80, false) };
}
export function cameraInput(value, config, old = {}) {
  object(value, ['name', 'location', 'provider', 'model', 'streamAlias', 'enabled', 'sortOrder']);
  const input = { ...old, ...value };
  const streamAlias = text(input.streamAlias, 'configured stream alias', 80);
  if (!config.cameraAliases.includes(streamAlias)) fail('This stream alias must first be configured on the server.');
  return { name: text(input.name, 'camera name', 80), location: text(input.location || '', 'camera location', 80, false), ...cameraIdentity(input), streamAlias, enabled: boolean(input.enabled, true), sortOrder: order(input.sortOrder) };
}
export function preferencesInput(value) {
  object(value, ['homeName', 'displayName', 'compact']);
  return { homeName: text(value.homeName || 'My Home', 'home name', 40), displayName: text(value.displayName || 'Owner', 'display name', 40), compact: boolean(value.compact) };
}
export function safeIP(address, explicitLoopback = false) {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    if (a === 127) return explicitLoopback;
    return a !== 0 && a !== 169 && a < 224 && !(a === 100 && b >= 64 && b <= 127);
  }
  if (isIP(address) === 6) {
    const ip = new URL(`http://[${address}]`).hostname.slice(1, -1).toLowerCase();
    if (ip === '::1') return explicitLoopback;
    return !ip.startsWith('::') && !/^fe[89ab]/.test(ip) && !ip.startsWith('ff');
  }
  return false;
}
export function exportInput(value, config) {
  object(value, ['version', 'exportedAt', 'services', 'cameras', 'preferences']);
  if (value.version !== 1 || !Array.isArray(value.services) || !Array.isArray(value.cameras)) fail('Choose a version 1 Home Dashboard export.');
  if (value.services.length > 100 || value.cameras.length > 32) fail('This export has too many entries.');
  const warnings = [];
  const services = value.services.map(entry => {
    const copy = { ...entry };
    if (copy.checkEnabled && !config.checkTargets.some(target => target.id === copy.checkTargetId)) {
      copy.checkEnabled = false; copy.checkTargetId = ''; warnings.push(`Checks disabled for ${String(copy.name).slice(0, 80)}: target unavailable.`);
    }
    return serviceInput(copy, config);
  });
  const cameras = value.cameras.map(entry => {
    const alias = entry.streamAlias;
    if (!config.cameraAliases.includes(alias)) {
      // Retain display metadata, but never activate an unknown source after import.
      object(entry, ['name', 'location', 'provider', 'model', 'streamAlias', 'enabled', 'sortOrder']);
      if (typeof alias !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(alias)) fail('Invalid stream alias.');
      warnings.push(`Camera disabled for ${String(entry.name).slice(0, 80)}: stream alias unavailable.`);
      return { name: text(entry.name, 'camera name', 80), location: text(entry.location || '', 'location', 80, false), ...cameraIdentity(entry), streamAlias: alias, enabled: false, sortOrder: order(entry.sortOrder) };
    }
    return cameraInput(entry, config);
  });
  return { services, cameras, preferences: preferencesInput(value.preferences || {}), warnings };
}
