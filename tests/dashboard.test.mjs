import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes, createHash, generateKeyPairSync, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Readable, Writable } from 'node:stream';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { Store } from '../server/store.mjs';
import { createApp } from '../server/index.mjs';
import { hashPassword, verifyPassword, digest } from '../server/auth.mjs';
import { serviceInput, cameraInput, exportInput, safeIP } from '../server/validation.mjs';
import { nextStatus, publicStatus, approvedAddress, checkHTTP } from '../server/checks.mjs';
import { rewritePlaylist, mediaPath, mediaQuery } from '../server/media.mjs';
import { startPlayer } from '../public/player.js';
import { cameraRTSP, configureWansview } from '../server/camera-setup.mjs';
import { loadConfig } from '../server/config.mjs';
import { verifyArchive, download } from '../scripts/install-mediamtx.mjs';

const service = { name: 'Jellyfin', launchUrl: 'http://media.home.arpa:8096/', category: 'media', icon: 'jellyfin', tags: ['movies'], favorite: true, description: 'My media', sortOrder: 0, checkEnabled: false, checkTargetId: '', checkPath: '/' };
const configFor = directory => ({ production: false, host: '127.0.0.1', port: 0, origin: 'http://127.0.0.1:0', dataDir: directory, preview: true, checkTargets: [], cameraAliases: [], gateway: null });

async function inject(server, config, path, options = {}) {
  const headers = Object.fromEntries(Object.entries(options.headers || {}).map(([key, value]) => [key.toLowerCase(), value]));
  const req = Readable.from(options.body ? [Buffer.from(options.body)] : []);
  req.method = options.method || 'GET'; req.url = path; req.headers = { host: new URL(config.origin).host, ...headers }; req.socket = { remoteAddress: '127.0.0.1' };
  const chunks = []; const responseHeaders = new Map();
  const res = new Writable({ write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); } });
  res.statusCode = 200; res.headersSent = false;
  res.setHeader = (key, value) => responseHeaders.set(key.toLowerCase(), value);
  res.writeHead = (status, extra = {}) => { res.statusCode = status; res.headersSent = true; for (const [key, value] of Object.entries(extra)) res.setHeader(key, value); return res; };
  await new Promise((resolve, reject) => { res.once('finish', resolve); res.once('error', reject); server.emit('request', req, res); });
  return new Response(Buffer.concat(chunks), { status: res.statusCode, headers: Object.fromEntries(responseHeaders) });
}

test('catalog rejects active schemes, credentials, secret tokens, and unapproved checks', () => {
  const config = configFor(':memory:');
  for (const launchUrl of ['javascript:alert(1)', 'ftp://files.home.arpa', 'http://owner:secret@media.home.arpa', 'http://media.home.arpa?api_key=private']) assert.throws(() => serviceInput({ ...service, launchUrl }, config));
  assert.throws(() => serviceInput({ ...service, checkEnabled: true, checkTargetId: 'unapproved' }, config));
  assert.throws(() => serviceInput({ ...service, unexpected: true }, config));
  assert.equal(serviceInput(service, config).launchUrl, service.launchUrl);
});

test('camera provider metadata persists and exports without allowing cloud credentials', () => {
  const config = { ...configFor(':memory:'), cameraAliases: ['front_door'] };
  const base = { name: 'Front door', streamAlias: 'front_door', provider: 'wansview', model: 'User-supplied model' };
  const store = new Store(':memory:');
  try {
    for (const provider of ['wansview', 'wyze']) {
      const item = store.save('cameras', cameraInput({ ...base, provider }, config));
      assert.equal(store.get('cameras', item.id).provider, provider);
    }
    assert.equal(cameraInput({ name: 'Legacy camera', streamAlias: 'front_door' }, config).provider, 'generic');
    assert.throws(() => cameraInput({ ...base, provider: 'unknown' }, config));
    assert.throws(() => cameraInput({ ...base, password: 'never-accepted' }, config));
    const exported = store.export();
    const restored = exportInput(exported, config);
    assert.equal(restored.cameras[0].model, 'User-supplied model');
    assert.deepEqual(new Set(restored.cameras.map(camera => camera.provider)), new Set(['wansview', 'wyze']));
    const unmapped = exportInput(exported, configFor(':memory:'));
    assert.equal(unmapped.cameras[0].enabled, false);
    assert.equal(unmapped.cameras[0].provider, 'wansview');
    assert.throws(() => exportInput({ ...exported, cameras: [{ ...exported.cameras[0], cloudToken: 'never-exported' }] }, configFor(':memory:')));
  } finally { store.close(); }
});

test('status thresholds distinguish stale, failed, disabled, and reachable responses', () => {
  let value = nextStatus(null, { ok: false, reason: 'timeout' }, 1000);
  assert.equal(value.state, 'unknown');
  value = nextStatus(value, { ok: false, reason: 'timeout' }, 2000);
  value = nextStatus(value, { ok: false, reason: 'timeout' }, 3000);
  assert.equal(value.state, 'offline');
  value = nextStatus(value, { ok: true, latencyMs: 10 }, 4000);
  assert.equal(value.state, 'online');
  assert.equal(nextStatus(value, { ok: false, reason: 'timeout' }, 5000).state, 'degraded');
  assert.equal(nextStatus(value, { ok: false, responded: true, reason: 'authentication_required' }, 5000).state, 'degraded');
  assert.equal(publicStatus({ checkEnabled: true }, value, 95000).reason, 'stale');
  assert.equal(publicStatus({ checkEnabled: false }, value, 5000).reason, 'not_configured');
});

test('destination validation pins every DNS answer and rejects metadata and mapped addresses', async () => {
  const target = { origin: 'http://media.home.arpa:8096', addresses: ['192.168.20.5'] };
  assert.equal((await approvedAddress(target, async () => [{ address: '192.168.20.5', family: 4 }])).address, '192.168.20.5');
  await assert.rejects(approvedAddress(target, async () => [{ address: '192.168.20.5', family: 4 }, { address: '169.254.169.254', family: 4 }]), /destination_blocked/);
  assert.equal(safeIP('169.254.169.254'), false);
  assert.equal(safeIP('127.0.0.1'), false);
  assert.equal(safeIP('127.0.0.1', true), true);
  assert.equal(safeIP('::ffff:127.0.0.1'), false);
  assert.equal(safeIP('0:0:0:0:0:0:0:1'), false);
});

test('playlist references remain inside the authenticated camera route', () => {
  const source = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXT-X-PART:DURATION=0.2,URI="part0.mp4"\nstream.m3u8?_HLS_msn=4\nsegment0.mp4\n';
  const output = rewritePlaylist(source, '/api/v1/cameras/camera-id/hls/');
  assert.ok(output.includes('URI="/api/v1/cameras/camera-id/hls/init.mp4"'));
  assert.ok(output.includes('/api/v1/cameras/camera-id/hls/stream.m3u8?_HLS_msn=4'));
  for (const uri of ['http://outside.test/stream.m3u8', '../other/segment.mp4', '%2e%2e%2finit.mp4', 'segment.mp4?api_key=secret']) assert.throws(() => rewritePlaylist(`#EXTM3U\n${uri}`, '/safe/'));
  assert.throws(() => mediaPath('../init.mp4'));
  assert.throws(() => mediaQuery(new URLSearchParams('src=outside')));
});

test('catalog persists after reopening; secret-free import is validated before replacement', () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-dashboard-store-'));
  let store = new Store(dir);
  try {
    const entry = store.save('services', service);
    store.setPreferences({ homeName: 'Test Home', displayName: 'Tester', compact: true });
    store.close(); store = new Store(dir);
    assert.equal(store.get('services', entry.id).name, 'Jellyfin');
    assert.equal(store.preferences().homeName, 'Test Home');
    const exported = store.export();
    assert.equal(JSON.stringify(exported).includes('password'), false);
    const imported = exportInput(exported, configFor(dir));
    store.import(imported);
    assert.equal(store.list('services').length, 1);
    assert.throws(() => exportInput({ ...exported, services: [{ ...service, password: 'never-allowed' }] }, configFor(dir)));
    assert.equal(store.list('services').length, 1);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('sessions expire with inactivity and reset revokes active sessions', async () => {
  let now = Date.now(); const store = new Store(':memory:', () => now);
  try {
    const hashed = await hashPassword('temporary-fixture-password');
    assert.equal(await verifyPassword('temporary-fixture-password', hashed), true);
    assert.equal(await verifyPassword('wrong', hashed), false);
    store.setOwner('fixture-owner', hashed); store.createSession(digest('opaque-test-token'), 'csrf');
    assert.ok(store.session(digest('opaque-test-token')));
    now += 12 * 3600_000 + 1;
    assert.equal(store.session(digest('opaque-test-token')), null);
    store.createSession(digest('second-token'), 'csrf'); store.setOwner('fixture-owner', hashed);
    assert.equal(store.session(digest('second-token')), null);
  } finally { store.close(); }
});

test('API protects catalog, CSRF, camera media, and revoked sessions', async t => {
  const store = new Store(':memory:'); const config = configFor(':memory:');
  const password = randomBytes(20).toString('hex');
  store.setOwner('fixture-owner', await hashPassword(password));
  const instance = createApp({ config, store, runChecks: false });
  const request = (path, options = {}) => inject(instance.server, config, path, options);
  try {
    assert.equal((await request('/api/v1/services')).status, 401);
    for (const name of ['index.m3u8', 'init.mp4', 'segment0.mp4']) assert.equal((await request(`/api/v1/cameras/11111111-1111-1111-1111-111111111111/hls/${name}`)).status, 401);
    assert.equal((await request('/healthz', { headers: { Origin: 'https://outside.test' } })).status, 403);
    const login = await request('/api/v1/auth/login', { method: 'POST', headers: { Origin: config.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'fixture-owner', password }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0]; const { csrf } = await login.json();
    assert.ok(login.headers.get('set-cookie').includes('HttpOnly'));
    const headers = { Cookie: cookie, Origin: config.origin, 'Content-Type': 'application/json' };
    assert.equal((await request('/api/v1/services', { method: 'POST', headers, body: JSON.stringify(service) })).status, 403);
    assert.equal((await request('/api/v1/services', { method: 'POST', headers: { ...headers, 'X-CSRF-Token': 'é'.repeat(64) }, body: JSON.stringify(service) })).status, 403);
    headers['X-CSRF-Token'] = csrf;
    const created = await request('/api/v1/services', { method: 'POST', headers, body: JSON.stringify(service) });
    assert.equal(created.status, 201); const saved = await created.json();
    assert.equal((await request(`/api/v1/services/${saved.id}`, { method: 'PATCH', headers, body: JSON.stringify({ favorite: false }) })).status, 200);
    const catalog = await (await request('/api/v1/services', { headers })).json();
    assert.equal(catalog.services[0].favorite, false);
    assert.equal((await request('/api/v1/config/import/validate', { method: 'POST', headers, body: JSON.stringify({ version: 2 }) })).status, 400);
    assert.equal((await request('/api/v1/services', { headers })).status, 200);
    config.gateway = { origin: 'http://127.0.0.1:8888', username: 'dashboard', password: 'gateway-fixture-secret' };
    config.cameraAliases = ['wansview_d1_1'];
    const camera = store.save('cameras', cameraInput({ name: 'Fixture D1', provider: 'wansview', model: 'D1', streamAlias: 'wansview_d1_1' }, config));
    t.mock.method(http, 'get', (url, options, callback) => {
      assert.equal(url.pathname, '/wansview_d1_1/index.m3u8');
      assert.equal(options.headers.Authorization, `Basic ${Buffer.from('dashboard:gateway-fixture-secret').toString('base64')}`);
      const request = new EventEmitter(); request.destroy = () => {};
      queueMicrotask(() => { const response = Readable.from([Buffer.from('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\nsegment0.mp4\n')]); response.statusCode = 200; callback(response); });
      return request;
    });
    const media = await request(`/api/v1/cameras/${camera.id}/hls/index.m3u8`, { headers });
    assert.equal(media.status, 200);
    const playlist = await media.text();
    assert.ok(playlist.includes(`/api/v1/cameras/${camera.id}/hls/init.mp4`));
    assert.equal(playlist.includes('gateway-fixture-secret'), false);
    assert.equal((await (await request('/api/v1/meta', { headers })).text()).includes('gateway-fixture-secret'), false);
    await request('/api/v1/auth/logout', { method: 'POST', headers });
    assert.equal((await request('/api/v1/services', { headers })).status, 401);
  } finally { await instance.close(); }
});

test('Wansview setup accepts authenticated private streams and rejects unsafe destinations', () => {
  assert.equal(cameraRTSP('rtsp://local-user:fixture-password@192.168.50.21:554/live/ch1'), 'rtsp://local-user:fixture-password@192.168.50.21:554/live/ch1');
  for (const source of ['https://local-user:fixture-password@192.168.50.21/live', 'rtsp://192.168.50.21/live', 'rtsp://local-user:fixture-password@127.0.0.1/live', 'rtsp://local-user:fixture-password@169.254.169.254/live', 'rtsp://local-user:fixture-password@8.8.8.8/live', 'rtsp://local-user:fixture-password@camera.example/live', 'rtsp://local-user:fixture-password@192.168.50.21/live#unexpected']) assert.throws(() => cameraRTSP(source));
});

test('Wansview setup keeps stream credentials in private files, preserves the catalog, and refuses overwrite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-dashboard-camera-setup-'));
  const secretDir = join(dir, 'secrets'); const dataDir = join(dir, 'data'); const configFile = join(secretDir, 'config.json');
  mkdirSync(secretDir); mkdirSync(dataDir);
  writeFileSync(configFile, JSON.stringify({ origin: 'http://127.0.0.1:4173', checkTargets: [], cameraAliases: [], customSetting: 'preserved' }));
  let store = new Store(dataDir); store.save('services', service); store.close(); store = null;
  const sources = ['rtsp://camera1:fixture-source-one@192.168.50.21:554/live/ch1', 'rtsp://camera2:fixture-source-two@192.168.50.22:554/live/ch1'];
  try {
    const result = configureWansview({ sources, configFile, dataDir });
    assert.equal(result.cameraCount, 2);
    const saved = JSON.parse(readFileSync(configFile, 'utf8'));
    const gateway = JSON.parse(readFileSync(result.gatewayFile, 'utf8'));
    assert.equal(saved.customSetting, 'preserved');
    assert.deepEqual(saved.cameraAliases, ['wansview_d1_1', 'wansview_d1_2']);
    assert.equal(gateway.paths.wansview_d1_1.source, sources[0]);
    assert.equal(gateway.authInternalUsers[0].user, saved.gateway.username);
    assert.equal(gateway.authInternalUsers[0].pass, saved.gateway.password);
    assert.deepEqual(gateway.authInternalUsers[0].permissions, saved.cameraAliases.map(path => ({ action: 'read', path })));
    assert.equal(gateway.pathDefaults.record, false);
    if (process.platform !== 'win32') {
      assert.equal(statSync(configFile).mode & 0o777, 0o600);
      assert.equal(statSync(result.gatewayFile).mode & 0o777, 0o600);
    }
    const loaded = loadConfig({ HD_CONFIG: configFile, HD_DATA_DIR: dataDir });
    assert.equal(loaded.gateway.password, saved.gateway.password);
    store = new Store(dataDir);
    assert.equal(store.list('services').length, 1);
    assert.equal(store.list('cameras').length, 2);
    assert.equal(store.export().cameras[0].provider, 'wansview');
    const exported = JSON.stringify(store.export());
    for (const secret of [sources[0], sources[1], 'fixture-source-one', 'fixture-source-two', saved.gateway.password]) assert.equal(exported.includes(secret), false);
    store.close(); store = null;
    const before = readFileSync(configFile, 'utf8');
    assert.throws(() => configureWansview({ sources, configFile, dataDir }), /already exists/);
    assert.equal(readFileSync(configFile, 'utf8'), before);
  } finally { store?.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('Wansview setup rejects existing gateway configuration before changing files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-dashboard-existing-gateway-'));
  const configFile = join(dir, 'config.json'); const body = JSON.stringify({ gateway: { origin: 'http://127.0.0.1:9999' }, cameraAliases: ['existing'] });
  writeFileSync(configFile, body);
  try {
    assert.throws(() => configureWansview({ sources: ['rtsp://a:fixture@192.168.1.2/live', 'rtsp://b:fixture@192.168.1.3/live'], configFile, dataDir: join(dir, 'data') }), /already configured/);
    assert.equal(readFileSync(configFile, 'utf8'), body);
    assert.equal(existsSync(join(dir, 'mediamtx-wansview.yml')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Mac installer requires a unique matching official checksum and rejects corrupted bytes', () => {
  const bytes = Buffer.from('synthetic archive fixture'); const filename = 'mediamtx_fixture.tar.gz';
  const hash = createHash('sha256').update(bytes).digest('hex');
  const manifest = `${hash}  ${filename}\n`;
  assert.doesNotThrow(() => verifyArchive(bytes, manifest, filename));
  assert.throws(() => verifyArchive(Buffer.from('corrupted'), manifest, filename), /verification failed/);
  assert.throws(() => verifyArchive(bytes, manifest, 'other.tar.gz'), /exactly once/);
  assert.throws(() => verifyArchive(bytes, manifest + manifest, filename), /exactly once/);
});

test('Mac installer rejects HTTP failures and oversized release responses', async () => {
  await assert.rejects(download('https://example.invalid/fixture', 8, async () => ({ ok: false })), /could not be downloaded/);
  const fetchFn = async () => ({ ok: true, body: Readable.from([Buffer.alloc(5), Buffer.alloc(5)]) });
  await assert.rejects(download('https://example.invalid/fixture', 8, fetchFn), /size limit/);
});

test('Mac launcher exits on invalid protected configuration without printing private content', () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-dashboard-launcher-'));
  const configFile = join(dir, 'config.json');
  const secret = 'fixture-private-source-password';
  writeFileSync(configFile, `{"gateway": ${secret}}`);
  try {
    const result = spawnSync(process.execPath, [resolve('scripts/start-local.mjs')], { cwd: dir, env: { ...process.env, HD_CONFIG: configFile, HD_DATA_DIR: join(dir, 'data') }, encoding: 'utf8', timeout: 3000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Check the protected configuration/);
    assert.equal((result.stdout + result.stderr).includes(secret), false);
    assert.equal(existsSync(join(dir, 'data')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('camera player teardown is immediately available while playback is still pending', async () => {
  class VideoFixture extends EventTarget {
    constructor() { super(); this.paused = false; this.loads = 0; this.readyState = 0; }
    canPlayType() { return 'probably'; }
    play() { return new Promise(resolve => { this.finishPlay = resolve; }); }
    pause() { this.paused = true; }
    removeAttribute(name) { delete this[name]; }
    load() { this.loads++; }
  }
  const video = new VideoFixture(); const states = [];
  const controller = startPlayer(video, '/approved/index.m3u8', state => states.push(state));
  assert.equal(typeof controller.destroy, 'function');
  assert.equal(video.src, '/approved/index.m3u8');
  controller.destroy();
  assert.equal(video.paused, true); assert.equal(video.src, undefined); assert.equal(video.loads, 1);
  controller.destroy(); assert.equal(video.loads, 1);
  video.finishPlay(); await Promise.resolve();
  assert.deepEqual(states, ['connecting']);
});

test('health checks do not follow redirects or accept oversized responses', async () => {
  const requests = [];
  const requestFn = (url, _options, callback) => {
    const req = new EventEmitter(); req.destroy = () => {};
    req.end = () => {
      requests.push(url.pathname);
      const response = Readable.from([Buffer.from(url.pathname === '/large' ? 'x'.repeat(70000) : '')]);
      response.statusCode = url.pathname === '/redirect' ? 302 : 200; response.headers = { location: '/secret' };
      callback(response);
    };
    return req;
  };
  const target = { origin: 'http://127.0.0.1:12345', addresses: ['127.0.0.1'], allowLoopback: true };
  const response = await checkHTTP(target, '/redirect', { requestFn }); assert.equal(response.reason, 'http_302'); assert.deepEqual(requests, ['/redirect']);
  assert.equal((await checkHTTP(target, '/large', { requestFn })).reason, 'response_too_large');
});

function cborBytes(buf) {
  if (buf.length < 24) return Buffer.concat([Buffer.from([0x40 | buf.length]), buf]);
  if (buf.length < 256) return Buffer.concat([Buffer.from([0x58, buf.length]), buf]);
  const head = Buffer.alloc(3); head[0] = 0x59; head.writeUInt16BE(buf.length, 1);
  return Buffer.concat([head, buf]);
}
function cborText(str) {
  const buf = Buffer.from(str, 'utf8');
  return Buffer.concat([Buffer.from([0x60 | buf.length]), buf]);
}
function buildES256Attestation({ rpId, signCount = 1, flags = 0x45, credId, publicKey }) {
  const jwk = publicKey.export({ format: 'jwk' });
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');
  // COSE_Key map(5): { 1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y }
  const coseKey = Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21]), cborBytes(x),
    Buffer.from([0x22]), cborBytes(y),
  ]);
  const rpHash = createHash('sha256').update(rpId).digest();
  const countBuf = Buffer.alloc(4); countBuf.writeUInt32BE(signCount);
  const aaguid = Buffer.alloc(16, 0);
  const lenBuf = Buffer.alloc(2); lenBuf.writeUInt16BE(credId.length);
  const authData = Buffer.concat([rpHash, Buffer.from([flags]), countBuf, aaguid, lenBuf, credId, coseKey]);
  // AttestationObject map(3): { "fmt": "none", "attStmt": {}, "authData": authData }
  return Buffer.concat([
    Buffer.from([0xa3]),
    cborText('fmt'), cborText('none'),
    cborText('attStmt'), Buffer.from([0xa0]),
    cborText('authData'), cborBytes(authData),
  ]);
}

test('guided first-time setup requires valid one-time code, locks after guesses, and permanently closes after claim', async () => {
  const config = { ...configFor(':memory:'), origin: 'http://localhost:4173' };
  const badStore = new Store(':memory:');
  const badApp = createApp({ config, store: badStore, runChecks: false });
  const reqBad = (path, opts = {}) => inject(badApp.server, config, path, opts);
  try {
    const status0 = await (await reqBad('/api/v1/auth/status')).json();
    assert.equal(status0.initialized, false);
    assert.equal(status0.setupLocked, false);
    assert.equal(JSON.stringify(status0).includes(badApp.setupCode.replaceAll('-', '')), false);
    for (let i = 0; i < 5; i++) {
      const attempt = await reqBad('/api/v1/auth/setup', {
        method: 'POST',
        headers: { Origin: config.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ setupCode: 'WRNG-WRNG-WRNG-WRNG', username: 'owner', password: 'Strong#Vault$Pass99' }),
      });
      assert.equal(attempt.status, 401);
    }
    const statusLocked = await (await reqBad('/api/v1/auth/status')).json();
    assert.equal(statusLocked.setupLocked, true);
  } finally { await badApp.close(); }

  const store = new Store(':memory:');
  const instance = createApp({ config, store, runChecks: false });
  const request = (path, opts = {}) => inject(instance.server, config, path, opts);
  const code = instance.setupCode;
  try {
    // Weak password should fail validation without consuming the one-time setup code.
    const weak = await request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { Origin: config.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ setupCode: code, username: 'owner', password: 'owner123456' }),
    });
    assert.equal(weak.status, 400);

    const claimed = await request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { Origin: config.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ setupCode: code, username: 'owner', password: 'Strong#Vault$Pass99', remember: false }),
    });
    assert.equal(claimed.status, 201);
    assert.equal(claimed.headers.get('set-cookie').includes('Max-Age='), false);
    assert.equal(instance.setupCode, null);

    // Any subsequent setup attempt is permanently rejected with 409.
    const repeat = await request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { Origin: config.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ setupCode: code, username: 'attacker', password: 'Another#Strong$Pass88' }),
    });
    assert.equal(repeat.status, 409);
  } finally { await instance.close(); }
});

test('progressive brute-force lockout throttles password guessing and recovers after cooldown', async () => {
  let now = Date.now();
  const store = new Store(':memory:', () => now);
  const config = { ...configFor(':memory:'), origin: 'http://localhost:4173' };
  const realPassword = 'Correct#Horse$Battery9';
  store.setOwner('owner', await hashPassword(realPassword));
  const instance = createApp({ config, store, runChecks: false });
  const request = (path, opts = {}) => inject(instance.server, config, path, opts);
  try {
    for (let i = 0; i < 5; i++) {
      const fail = await request('/api/v1/auth/login', {
        method: 'POST',
        headers: { Origin: config.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'owner', password: `WrongPassAttempt#${i}999` }),
      });
      assert.equal(fail.status, 401);
    }
    const locked = await request('/api/v1/auth/login', {
      method: 'POST',
      headers: { Origin: config.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: realPassword }),
    });
    assert.equal(locked.status, 429);
    assert.equal(locked.headers.get('retry-after'), '30');

    now += 31_000;
    const unlocked = await request('/api/v1/auth/login', {
      method: 'POST',
      headers: { Origin: config.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: realPassword }),
    });
    assert.equal(unlocked.status, 200);
  } finally { await instance.close(); }
});

test('WebAuthn passkey registration and login verify ES256 signatures and block origin mismatch, UV bypass, replay, and clones', async () => {
  const store = new Store(':memory:');
  const config = { ...configFor(':memory:'), origin: 'http://localhost:4173' };
  const password = 'Owner#Initial$Pass77';
  store.setOwner('owner', await hashPassword(password));
  const instance = createApp({ config, store, runChecks: false });
  const request = (path, opts = {}) => inject(instance.server, config, path, opts);
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const credId = randomBytes(32);
  const credIdB64 = credId.toString('base64url');
  try {
    const loginRes = await request('/api/v1/auth/login', {
      method: 'POST',
      headers: { Origin: config.origin, 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Version/18.0 Safari/605.1.15' },
      body: JSON.stringify({ username: 'owner', password }),
    });
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];
    const { csrf } = await loginRes.json();
    const authHeaders = { Cookie: cookie, Origin: config.origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf };

    // Step-up password check is required when adding a passkey from an ordinary session.
    assert.equal((await request('/api/v1/auth/passkeys/register/options', { method: 'POST', headers: authHeaders, body: JSON.stringify({ password: 'wrong-password' }) })).status, 401);

    const regOptsRes = await request('/api/v1/auth/passkeys/register/options', { method: 'POST', headers: authHeaders, body: JSON.stringify({ password }) });
    assert.equal(regOptsRes.status, 200);
    const regOpts = await regOptsRes.json();
    const clientDataCreate = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: regOpts.publicKey.challenge, origin: config.origin })).toString('base64url');
    const attestationObject = buildES256Attestation({ rpId: 'localhost', signCount: 1, flags: 0x45, credId, publicKey }).toString('base64url');

    const regVerify = await request('/api/v1/auth/passkeys/register/verify', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        challengeId: regOpts.challengeId,
        name: 'Mac Touch ID',
        credential: { id: credIdB64, rawId: credIdB64, type: 'public-key', response: { clientDataJSON: clientDataCreate, attestationObject, transports: ['internal'] } },
      }),
    });
    assert.equal(regVerify.status, 201);

    const secView = await (await request('/api/v1/auth/security', { headers: authHeaders })).text();
    assert.equal(secView.includes('BEGIN PUBLIC KEY'), false);
    assert.equal(secView.includes(credIdB64), false);

    // Helper to sign an assertion
    const makeAssertion = (challenge, origin, flags, signCount) => {
      const rpHash = createHash('sha256').update('localhost').digest();
      const countBuf = Buffer.alloc(4); countBuf.writeUInt32BE(signCount);
      const authData = Buffer.concat([rpHash, Buffer.from([flags]), countBuf]);
      const clientBytes = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin }));
      const sig = sign('sha256', Buffer.concat([authData, createHash('sha256').update(clientBytes).digest()]), privateKey);
      return {
        id: credIdB64, rawId: credIdB64, type: 'public-key',
        response: { clientDataJSON: clientBytes.toString('base64url'), authenticatorData: authData.toString('base64url'), signature: sig.toString('base64url'), userHandle: Buffer.from(store.owner().id).toString('base64url') },
      };
    };

    // 1. Reject wrong origin in clientDataJSON
    const opt1 = await (await request('/api/v1/auth/passkeys/login/options', { method: 'POST', headers: { Origin: config.origin } })).json();
    const badOrigin = await request('/api/v1/auth/passkeys/login/verify', {
      method: 'POST',
      headers: { Origin: config.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: opt1.challengeId, credential: makeAssertion(opt1.publicKey.challenge, 'https://phishing.example', 0x05, 2) }),
    });
    assert.equal(badOrigin.status, 403);

    // 2. Reject missing User Verification (UV bit 0x04 missing -> flags = 0x01)
    const opt2 = await (await request('/api/v1/auth/passkeys/login/options', { method: 'POST', headers: { Origin: config.origin } })).json();
    const noUV = await request('/api/v1/auth/passkeys/login/verify', {
      method: 'POST',
      headers: { Origin: config.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: opt2.challengeId, credential: makeAssertion(opt2.publicKey.challenge, config.origin, 0x01, 2) }),
    });
    assert.equal(noUV.status, 403);

    // 3. Valid Passkey login succeeds and Replay of same challengeId fails
    const opt3 = await (await request('/api/v1/auth/passkeys/login/options', { method: 'POST', headers: { Origin: config.origin } })).json();
    const assertion3 = makeAssertion(opt3.publicKey.challenge, config.origin, 0x05, 2);
    const okLogin = await request('/api/v1/auth/passkeys/login/verify', {
      method: 'POST',
      headers: { Origin: config.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: opt3.challengeId, credential: assertion3 }),
    });
    assert.equal(okLogin.status, 200);
    const replay = await request('/api/v1/auth/passkeys/login/verify', {
      method: 'POST',
      headers: { Origin: config.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: opt3.challengeId, credential: assertion3 }),
    });
    assert.equal(replay.status, 403);

    // 4. Reject non-increasing signCount (clone detection)
    const opt4 = await (await request('/api/v1/auth/passkeys/login/options', { method: 'POST', headers: { Origin: config.origin } })).json();
    const cloned = await request('/api/v1/auth/passkeys/login/verify', {
      method: 'POST',
      headers: { Origin: config.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: opt4.challengeId, credential: makeAssertion(opt4.publicKey.challenge, config.origin, 0x05, 2) }),
    });
    assert.equal(cloned.status, 403);
    assert.equal(store.listEvents(5)[0].event, 'passkey_clone_blocked');
  } finally { await instance.close(); }
});

test('schema v1 migrates cleanly to v2 and password update rotates session while revoking other devices', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-dashboard-v1-migrate-'));
  try {
    const dbPath = join(dir, 'dashboard.sqlite');
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE users(id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL);
      CREATE TABLE sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, csrf TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE services(id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE cameras(id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE service_status(service_id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE preferences(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES(1, datetime('now'));
      INSERT INTO cameras VALUES('11111111-1111-1111-1111-111111111111', '{"name":"Wansview D1 1","provider":"wansview","model":"D1","location":"","streamAlias":"wansview_d1_1","enabled":true,"sortOrder":0}');`);
    rawDb.close();

    const store = new Store(dir);
    assert.equal(store.list('cameras').length, 1);
    const oldPass = 'Initial#Vault$Pass11';
    const nextPass = 'Updated#Vault$Pass22';
    store.setOwner('owner', await hashPassword(oldPass));
    const config = { ...configFor(dir), origin: 'http://localhost:4173' };
    const instance = createApp({ config, store, runChecks: false });
    const request = (path, opts = {}) => inject(instance.server, config, path, opts);
    try {
      const s1 = await request('/api/v1/auth/login', { method: 'POST', headers: { Origin: config.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: oldPass }) });
      const s2 = await request('/api/v1/auth/login', { method: 'POST', headers: { Origin: config.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: oldPass }) });
      const cookie1 = s1.headers.get('set-cookie').split(';')[0]; const csrf1 = (await s1.json()).csrf;
      const cookie2 = s2.headers.get('set-cookie').split(';')[0];

      const changed = await request('/api/v1/auth/password', {
        method: 'POST',
        headers: { Cookie: cookie1, Origin: config.origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf1 },
        body: JSON.stringify({ currentPassword: oldPass, newPassword: nextPass }),
      });
      assert.equal(changed.status, 200);
      const rotatedCookie = changed.headers.get('set-cookie').split(';')[0];

      // Both old sessions (cookie1 and cookie2) are revoked; rotatedCookie remains active.
      assert.equal((await request('/api/v1/services', { headers: { Cookie: cookie1 } })).status, 401);
      assert.equal((await request('/api/v1/services', { headers: { Cookie: cookie2 } })).status, 401);
      assert.equal((await request('/api/v1/services', { headers: { Cookie: rotatedCookie } })).status, 200);
    } finally { await instance.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('authenticated Wansview connect updates private gateway files, supports partial updates, and never leaks RTSP credentials', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-dashboard-wansview-api-'));
  const secretDir = join(dir, 'secrets');
  const dataDir = join(dir, 'data');
  const configFile = join(secretDir, 'config.json');
  mkdirSync(secretDir, { mode: 0o700 });
  mkdirSync(dataDir, { mode: 0o700 });
  const store = new Store(dataDir);
  const password = 'Owner#Camera$Pass88';
  store.setOwner('owner', await hashPassword(password));
  const config = { ...configFor(dataDir), origin: 'http://localhost:4173', configFile };
  const probeFn = async host => host === '192.168.1.88';
  const instance = createApp({ config, store, runChecks: false, probeFn });
  const request = (path, opts = {}) => inject(instance.server, config, path, opts);
  const secretPass1 = 'cam1-super-private-token';
  const secretPass2 = 'cam2-super-private-token';
  try {
    assert.equal((await request('/api/v1/cameras/wansview/status')).status, 401);
    const login = await request('/api/v1/auth/login', {
      method: 'POST',
      headers: { Origin: config.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const { csrf } = await login.json();
    const headers = { Cookie: cookie, Origin: config.origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf };

    // Connect two Wansview cameras
    const saved = await request('/api/v1/cameras/wansview/connect', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        cameras: [
          { alias: 'wansview_d1_1', name: 'Front Door', location: 'Porch', rtspUrl: `rtsp://local1:${secretPass1}@192.168.1.88:554/live/ch0` },
          { alias: 'wansview_d1_2', name: 'Backyard', location: 'Patio', rtspUrl: `rtsp://local2:${secretPass2}@192.168.1.89:554/live/ch1` },
        ],
      }),
    });
    assert.equal(saved.status, 200);
    const body1 = await saved.json();
    assert.equal(body1.wansview.streams.wansview_d1_1.reachable, true);
    assert.equal(body1.wansview.streams.wansview_d1_2.reachable, false);
    assert.equal(JSON.stringify(body1).includes(secretPass1), false);

    // Partial update: rename Camera 1 without re-entering its RTSP URL
    const partial = await request('/api/v1/cameras/wansview/connect', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        cameras: [
          { alias: 'wansview_d1_1', name: 'Front Entrance', location: 'Porch', rtspUrl: '' },
          { alias: 'wansview_d1_2', name: 'Backyard', location: 'Patio', rtspUrl: '' },
        ],
      }),
    });
    assert.equal(partial.status, 200);

    const mtx = JSON.parse(readFileSync(join(secretDir, 'mediamtx-wansview.yml'), 'utf8'));
    assert.equal(mtx.pathDefaults.rtspTransport, 'tcp');
    assert.ok(mtx.paths.wansview_d1_1.source.includes(secretPass1));

    const statusText = await (await request('/api/v1/cameras/wansview/status', { headers })).text();
    const exportText = await (await request('/api/v1/config/export', { headers })).text();
    for (const secret of [secretPass1, secretPass2]) {
      assert.equal(statusText.includes(secret), false);
      assert.equal(exportText.includes(secret), false);
    }
  } finally {
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


