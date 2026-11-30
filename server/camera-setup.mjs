import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, renameSync, rmSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import net, { isIP } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { Store } from './store.mjs';
import { AppError, cameraInput, text } from './validation.mjs';

export class CameraSetupError extends Error {}
const aliases = ['wansview_d1_1', 'wansview_d1_2'];
const allowedWansviewAliases = ['wansview_d1_1', 'wansview_d1_2', 'wansview_d1_3', 'wansview_d1_4'];

export function cameraRTSP(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u001f]/.test(value)) throw new CameraSetupError('Paste a complete RTSP address copied from the camera app.');
  let url;
  try { url = new URL(value.trim()); } catch { throw new CameraSetupError('The camera address is not a valid RTSP URL.'); }
  if (url.protocol !== 'rtsp:' || !url.username || !url.password || url.hash) throw new CameraSetupError('Use an rtsp:// address containing the camera local-account username and password, with no fragment.');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  let local = false;
  if (isIP(hostname) === 4) {
    const [a, b] = hostname.split('.').map(Number);
    local = a === 10 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31;
  } else if (isIP(hostname) === 6) local = /^f[cd]/i.test(hostname);
  if (!local) throw new CameraSetupError('Use the camera private LAN IP address from the app. This setup command does not accept public addresses or hostnames.');
  return url.href;
}

export function wansviewGatewayFromMap(pathsMap, password, origin, user = 'dashboard') {
  const pathNames = Object.keys(pathsMap);
  return JSON.stringify({
    logLevel: 'error', api: false, metrics: false, pprof: false, playback: false,
    rtsp: false, rtmp: false, webrtc: false, srt: false, moq: false,
    hls: true, hlsAddress: '127.0.0.1:8888', hlsAllowOrigins: [origin],
    hlsVariant: 'fmp4', hlsAlwaysRemux: false,
    authMethod: 'internal',
    authInternalUsers: [{ user, pass: password, ips: ['127.0.0.1'], permissions: pathNames.map(path => ({ action: 'read', path })) }],
    pathDefaults: { sourceOnDemand: true, sourceOnDemandStartTimeout: '15s', rtspTransport: 'tcp', record: false },
    paths: pathsMap,
  }, null, 2) + '\n';
}

export function wansviewGateway(sources, password, origin) {
  // JSON is valid YAML; structured serialization prevents source-string injection.
  return wansviewGatewayFromMap(
    Object.fromEntries(aliases.map((alias, index) => [alias, { source: sources[index] }])),
    password,
    origin
  );
}

export function tcpProbeHost(host, port = 554, timeoutMs = 1500) {
  return new Promise(resolveProbe => {
    const socket = net.connect({ host: host.replace(/^\[|\]$/g, ''), port: Number(port), timeout: timeoutMs });
    const done = reachable => { socket.destroy(); resolveProbe(reachable); };
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export async function inspectWansviewStreams({ configFile, timeoutMs = 1500, probeFn = tcpProbeHost }) {
  const gatewayFile = join(dirname(resolve(configFile)), 'mediamtx-wansview.yml');
  if (!existsSync(gatewayFile)) return { configured: false, streams: {} };
  let parsed;
  try { parsed = JSON.parse(readFileSync(gatewayFile, 'utf8')); } catch { return { configured: false, streams: {} }; }
  const paths = parsed?.paths && typeof parsed.paths === 'object' ? parsed.paths : {};
  const entries = await Promise.all(Object.entries(paths).map(async ([alias, item]) => {
    try {
      const url = new URL(item.source);
      const port = Number(url.port || 554);
      const reachable = await probeFn(url.hostname, port, timeoutMs);
      const streamQuality = url.pathname.includes('ch1') ? 'Substream' : url.pathname.includes('ch0') ? 'Main stream' : 'RTSP';
      return [alias, { alias, configured: true, hostHint: `${url.hostname}:${port}`, streamQuality, reachable }];
    } catch {
      return [alias, { alias, configured: false, hostHint: '', streamQuality: '', reachable: false }];
    }
  }));
  return { configured: true, streams: Object.fromEntries(entries) };
}

export async function saveWansviewStreams({ entries, store, config, configFile, probeFn = tcpProbeHost }) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 4) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Configure between one and four Wansview cameras.');
  }
  const file = resolve(configFile);
  const secretDir = dirname(file);
  const gatewayFile = join(secretDir, 'mediamtx-wansview.yml');
  mkdirSync(secretDir, { recursive: true, mode: 0o700 });

  const existingConfig = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const existingGateway = existsSync(gatewayFile) ? JSON.parse(readFileSync(gatewayFile, 'utf8')) : null;
  const existingPaths = existingGateway?.paths && typeof existingGateway.paths === 'object' ? { ...existingGateway.paths } : {};

  // Retain any non-Wansview paths (e.g. future Wyze streams) while updating Wansview slots.
  const nextPaths = {};
  for (const [alias, value] of Object.entries(existingPaths)) {
    if (!allowedWansviewAliases.includes(alias)) nextPaths[alias] = value;
  }

  const seenAliases = new Set();
  const seenStreams = new Set();
  const preparedRecords = [];
  for (let i = 0; i < entries.length; i++) {
    const raw = entries[i];
    if (!raw || typeof raw !== 'object') throw new AppError(400, 'VALIDATION_ERROR', 'Invalid camera entry.');
    const alias = raw.alias && allowedWansviewAliases.includes(raw.alias) ? raw.alias : allowedWansviewAliases[i];
    if (seenAliases.has(alias)) throw new AppError(400, 'VALIDATION_ERROR', 'Duplicate Wansview camera slot.');
    seenAliases.add(alias);

    const name = text(raw.name || `Wansview D1 ${i + 1}`, 'camera name', 80);
    const location = text(raw.location || '', 'camera location', 80, false);
    const model = text(raw.model || 'D1', 'camera model', 80, false);
    const trimmedUrl = typeof raw.rtspUrl === 'string' ? raw.rtspUrl.trim() : '';

    let validatedSource;
    if (trimmedUrl) {
      try { validatedSource = cameraRTSP(trimmedUrl); }
      catch (error) { throw new AppError(400, 'INVALID_RTSP_URL', `${name}: ${error.message}`); }
    } else if (existingPaths[alias]?.source) {
      validatedSource = cameraRTSP(existingPaths[alias].source);
    } else {
      throw new AppError(400, 'RTSP_REQUIRED', `Paste the RTSP stream URL from the Wansview app for ${name}.`);
    }

    const identityUrl = new URL(validatedSource);
    identityUrl.username = ''; identityUrl.password = '';
    if (seenStreams.has(identityUrl.href)) {
      throw new AppError(400, 'DUPLICATE_STREAM', 'Two camera entries use the exact same RTSP stream address. Copy each camera’s own URL.');
    }
    seenStreams.add(identityUrl.href);
    nextPaths[alias] = { source: validatedSource };
    preparedRecords.push({ alias, name, location, model });
  }

  const gatewayUser = existingConfig.gateway?.username || 'dashboard';
  const gatewayPassword = existingConfig.gateway?.password || randomBytes(32).toString('hex');
  const gatewayOrigin = existingConfig.gateway?.origin || 'http://127.0.0.1:8888';
  const allAliases = Object.keys(nextPaths);

  const nextConfigJson = {
    ...existingConfig,
    cameraAliases: allAliases,
    gateway: { origin: gatewayOrigin, username: gatewayUser, password: gatewayPassword },
  };

  // Write gateway file in-place (0600) so MediaMTX fsnotify hot-reloads immediately without restart.
  writeFileSync(gatewayFile, wansviewGatewayFromMap(nextPaths, gatewayPassword, config.origin, gatewayUser), { mode: 0o600 });
  chmodSync(gatewayFile, 0o600);

  const tempConfig = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tempConfig, JSON.stringify(nextConfigJson, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(tempConfig, file);
  chmodSync(file, 0o600);

  // Sync in-memory runtime config so active server immediately authorizes the aliases.
  config.cameraAliases = [...allAliases];
  config.gateway = { ...nextConfigJson.gateway };

  const currentCameras = store.list('cameras');
  store.db.exec('BEGIN IMMEDIATE');
  try {
    // Remove Wansview records whose slots were intentionally dropped.
    for (const cam of currentCameras) {
      if (cam.provider === 'wansview' && allowedWansviewAliases.includes(cam.streamAlias) && !seenAliases.has(cam.streamAlias)) {
        store.delete('cameras', cam.id);
      }
    }
    preparedRecords.forEach((item, index) => {
      const existingCam = currentCameras.find(cam => cam.streamAlias === item.alias);
      const body = cameraInput({
        name: item.name,
        location: item.location,
        provider: 'wansview',
        model: item.model,
        streamAlias: item.alias,
        enabled: true,
        sortOrder: existingCam ? existingCam.sortOrder : index * 10,
      }, config);
      store.save('cameras', body, existingCam?.id);
    });
    store.db.exec('COMMIT');
  } catch (error) {
    if (store.db.isTransaction) store.db.exec('ROLLBACK');
    throw error;
  }

  return inspectWansviewStreams({ configFile: file, probeFn });
}

export function configureWansview({ sources, configFile, dataDir, origin, port = 4173 }) {
  if (!Array.isArray(sources) || sources.length !== 2) throw new CameraSetupError('Enter one source for each of the two D1 cameras.');
  const validated = sources.map(cameraRTSP);
  const identity = value => { const url = new URL(value); url.username = ''; url.password = ''; return url.href; };
  if (identity(validated[0]) === identity(validated[1])) throw new CameraSetupError('The two entries refer to the same stream. Copy a source from each camera.');
  const file = resolve(configFile);
  const secretDir = dirname(file);
  const gatewayFile = join(secretDir, 'mediamtx-wansview.yml');
  if (existsSync(gatewayFile)) throw new CameraSetupError('The protected Wansview gateway file already exists. Review that file instead of replacing it with this first-time setup command.');
  const original = existsSync(file) ? readFileSync(file) : null;
  let input;
  try { input = original ? JSON.parse(original.toString('utf8')) : {}; } catch { throw new CameraSetupError('The existing protected server configuration is not valid JSON. Fix it before running setup.'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CameraSetupError('The existing server configuration must be an object.');
  if (input.gateway || input.cameraAliases?.length) throw new CameraSetupError('A gateway or camera aliases are already configured. Merge these two sources into that existing gateway instead of running first-time setup.');
  let canonical;
  try {
    const url = new URL(origin || input.origin || `http://127.0.0.1:${port}`);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
    canonical = url.origin;
  } catch { throw new CameraSetupError('Set a valid dashboard HTTP/HTTPS origin before configuring cameras.'); }
  mkdirSync(secretDir, { recursive: true, mode: 0o700 });
  mkdirSync(resolve(dataDir), { recursive: true, mode: 0o700 });
  const store = new Store(resolve(dataDir));
  const temporary = `${file}.${randomUUID()}.tmp`;
  const password = randomBytes(32).toString('hex');
  let wroteGateway = false;
  let replacedConfig = false;
  try {
    if (store.list('cameras').length > 30 || store.list('cameras').some(camera => aliases.includes(camera.streamAlias))) throw new CameraSetupError('The camera catalog is full or already contains these source aliases. Review existing entries first.');
    const offset = Math.max(0, ...store.list('cameras').map(camera => camera.sortOrder + 10));
    const next = { ...input, cameraAliases: [...aliases], gateway: { origin: 'http://127.0.0.1:8888', username: 'dashboard', password } };
    const metadataConfig = { cameraAliases: aliases };
    store.db.exec('BEGIN IMMEDIATE');
    aliases.forEach((streamAlias, index) => store.save('cameras', cameraInput({ name: `Wansview D1 ${index + 1}`, provider: 'wansview', model: 'D1', location: '', streamAlias, enabled: true, sortOrder: offset + index * 10 }, metadataConfig)));
    writeFileSync(gatewayFile, wansviewGateway(validated, password, canonical), { flag: 'wx', mode: 0o600 });
    wroteGateway = true;
    writeFileSync(temporary, JSON.stringify(next, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temporary, file);
    replacedConfig = true;
    store.db.exec('COMMIT');
    return { cameraCount: 2, aliases: [...aliases], gatewayFile, configFile: file };
  } catch (error) {
    if (store.db.isTransaction) store.db.exec('ROLLBACK');
    rmSync(temporary, { force: true });
    if (replacedConfig) {
      if (original) { writeFileSync(temporary, original, { flag: 'wx', mode: 0o600 }); renameSync(temporary, file); }
      else rmSync(file, { force: true });
    }
    if (wroteGateway) rmSync(gatewayFile, { force: true });
    if (error instanceof CameraSetupError) throw error;
    throw new CameraSetupError('Camera setup could not be saved. Check permissions on the protected configuration and data directories.');
  } finally { store.close(); }
}
