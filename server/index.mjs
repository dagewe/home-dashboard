import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { loadConfig } from './config.mjs';
import { Store } from './store.mjs';
import { AppError, object, text, boolean, serviceInput, cameraInput, preferencesInput, exportInput } from './validation.mjs';
import {
  hashPassword, verifyPassword, validateOwnerUsername, validateStrongPassword,
  deviceLabel, newSession, sessionCookie, requestSession, SetupToken, LoginThrottle,
} from './auth.mjs';
import { WebAuthnChallenges, registrationOptions, verifyRegistration, authenticationOptions, verifyAuthentication } from './webauthn.mjs';
import { Checker, publicStatus } from './checks.mjs';
import { proxyMedia } from './media.mjs';
import { inspectWansviewStreams, saveWansviewStreams, tcpProbeHost } from './camera-setup.mjs';
import { mediaBinary } from '../scripts/install-mediamtx.mjs';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../public');
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const staticPaths = new Set(['/app.js', '/security.js', '/styles.css', '/icons.js', '/player.js', '/favicon.svg', '/vendor/hls.min.js']);
const pagePaths = new Set(['/', '/login', '/cameras', '/media', '/services', '/settings', '/preview', '/preview/cameras', '/preview/media', '/preview/services', '/preview/settings']);

function securityHeaders(res, config) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), publickey-credentials-get=(self), publickey-credentials-create=(self)');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; media-src 'self' blob:; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  res.setHeader('Cache-Control', 'no-store');
  if (config.production) res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
}

function send(res, status, body, extra = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extra });
  res.end(JSON.stringify(body));
}

async function readJSON(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new AppError(415, 'JSON_REQUIRED', 'Send JSON content.');
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 1024 * 1024) throw new AppError(413, 'REQUEST_TOO_LARGE', 'The file or request is too large.'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new AppError(400, 'INVALID_JSON', 'The request is not valid JSON.'); }
}

function csrfMatches(a, b) {
  return typeof a === 'string' && typeof b === 'string' && /^[a-f0-9]{64}$/.test(a) && /^[a-f0-9]{64}$/.test(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function createApp({ config = loadConfig(), store = new Store(config.dataDir), runChecks = true, setupCode = null, probeFn = tcpProbeHost } = {}) {
  const checker = new Checker(store, config);
  const throttle = new LoginThrottle(store.clock);
  const setupToken = new SetupToken(store.clock);
  const challenges = new WebAuthnChallenges(store.clock);
  let initialSetupCode = null;
  let managedGatewayChild = null;
  if (!store.owner()) initialSetupCode = setupToken.issue(setupCode);
  let activeLogins = 0;
  const originUrl = new URL(config.origin);
  if (runChecks) checker.start();

  const server = createServer(async (req, res) => {
    securityHeaders(res, config);
    const requestId = randomUUID();
    res.setHeader('X-Request-Id', requestId);
    const fail404 = () => { throw new AppError(404, 'NOT_FOUND', 'This page or item could not be found.'); };
    try {
      if (!config.production && ['GET', 'HEAD'].includes(req.method) && req.url?.startsWith('/') && !req.url.startsWith('//') && !req.url.startsWith('/api/') && originUrl.hostname === 'localhost' && req.headers.host === `127.0.0.1:${config.port}`) {
        res.writeHead(302, { Location: `${config.origin}${req.url}` });
        res.end();
        return;
      }
      if (req.headers.host !== originUrl.host) throw new AppError(403, 'INVALID_HOST', 'Use the configured dashboard address.');
      if (req.headers.origin && req.headers.origin !== config.origin) throw new AppError(403, 'INVALID_ORIGIN', 'This request came from another website.');
      const url = new URL(req.url, config.origin);
      const path = url.pathname;
      const method = req.method;
      const address = req.socket.remoteAddress || 'local';
      const uaLabel = deviceLabel(req.headers['user-agent']);

      if (method === 'GET' && path === '/healthz') { send(res, 200, { status: 'ok' }); return; }

      if (method === 'GET' && path === '/api/v1/auth/status') {
        const initialized = Boolean(store.owner());
        send(res, 200, {
          initialized,
          passkeysAvailable: initialized && store.passkeyCount() > 0,
          setupLocked: !initialized && setupToken.locked(),
          retryAfter: throttle.retryAfterSeconds(address),
        });
        return;
      }

      if (method === 'POST' && path === '/api/v1/auth/setup') {
        if (req.headers.origin !== config.origin) throw new AppError(403, 'INVALID_ORIGIN', 'Open the setup page at the dashboard address.');
        if (store.owner()) throw new AppError(409, 'ALREADY_INITIALIZED', 'An owner account is already configured. Sign in instead.');
        if (!throttle.allowCeremony(address, 10)) throw new AppError(429, 'SETUP_RATE_LIMIT', 'Too many setup attempts. Wait a minute and try again.');
        const input = object(await readJSON(req), ['setupCode', 'username', 'password', 'remember']);
        const username = validateOwnerUsername(input.username);
        const password = validateStrongPassword(input.password, username);
        const remember = boolean(input.remember, true);
        setupToken.verifyAndConsume(input.setupCode);
        const hashed = await hashPassword(password);
        const created = store.createOwnerInitial(username, hashed);
        if (!created) throw new AppError(409, 'ALREADY_INITIALIZED', 'An owner account is already configured.');
        initialSetupCode = null;
        store.recordEvent('owner_created', uaLabel, address);
        const session = newSession(store, { label: uaLabel, authMethod: 'setup', remember });
        send(res, 201, { user: { username: created.username }, csrf: session.csrf, authMethod: 'setup' }, { 'Set-Cookie': sessionCookie(config, session.token, false, remember) });
        return;
      }

      if (method === 'POST' && path === '/api/v1/auth/login') {
        if (req.headers.origin !== config.origin) throw new AppError(403, 'INVALID_ORIGIN', 'Open the login page at the dashboard address.');
        const wait = throttle.retryAfterSeconds(address);
        if (wait > 0) {
          send(res, 429, { error: { code: 'LOGIN_LOCKED', message: `Too many failed sign-in attempts. Try again in ${wait}s.`, retryAfter: wait, requestId } }, { 'Retry-After': String(wait) });
          return;
        }
        if (activeLogins >= 2) throw new AppError(429, 'LOGIN_RATE_LIMIT', 'Sign-in is busy. Try again in a moment.');
        const input = object(await readJSON(req), ['username', 'password', 'remember']);
        const username = text(input.username, 'username', 80);
        if (typeof input.password !== 'string' || !input.password.length || input.password.length > 512) throw new AppError(400, 'VALIDATION_ERROR', 'Enter your password.');
        const remember = boolean(input.remember, true);
        const owner = store.owner();
        let valid = false;
        activeLogins++;
        try { valid = await verifyPassword(input.password, owner?.password_hash); } finally { activeLogins--; }
        if (!valid || username !== owner?.username) {
          const lockedSeconds = throttle.recordFailure(address);
          store.recordEvent(lockedSeconds > 0 ? 'login_locked' : 'login_failed', uaLabel, address);
          throw new AppError(401, 'LOGIN_FAILED', 'The username or password is incorrect.');
        }
        throttle.resetSuccess(address);
        store.recordEvent('login_password', uaLabel, address);
        const session = newSession(store, { label: uaLabel, authMethod: 'password', remember });
        send(res, 200, { user: { username: owner.username }, csrf: session.csrf, authMethod: 'password' }, { 'Set-Cookie': sessionCookie(config, session.token, false, remember) });
        return;
      }

      if (method === 'POST' && path === '/api/v1/auth/passkeys/login/options') {
        if (req.headers.origin !== config.origin) throw new AppError(403, 'INVALID_ORIGIN', 'Open the login page at the dashboard address.');
        if (!throttle.allowCeremony(address, 20)) throw new AppError(429, 'LOGIN_RATE_LIMIT', 'Too many passkey requests. Wait a minute and try again.');
        send(res, 200, authenticationOptions({ passkeys: store.listPasskeys(), origin: config.origin, challenges }));
        return;
      }

      if (method === 'POST' && path === '/api/v1/auth/passkeys/login/verify') {
        if (req.headers.origin !== config.origin) throw new AppError(403, 'INVALID_ORIGIN', 'Open the login page at the dashboard address.');
        if (!throttle.allowCeremony(address, 20)) throw new AppError(429, 'LOGIN_RATE_LIMIT', 'Too many passkey requests. Wait a minute and try again.');
        const input = object(await readJSON(req), ['challengeId', 'credential', 'remember']);
        const remember = boolean(input.remember, true);
        const expectedChallenge = challenges.consume(input.challengeId, 'get');
        const owner = store.owner();
        let verified;
        try {
          verified = verifyAuthentication({
            assertion: input.credential,
            lookupPasskey: credentialId => store.getPasskeyByCredential(credentialId),
            owner,
            expectedChallenge,
            origin: config.origin,
          });
        } catch (error) {
          store.recordEvent(error?.code === 'PASSKEY_CLONE_DETECTED' ? 'passkey_clone_blocked' : 'passkey_failed', uaLabel, address);
          throw error;
        }
        store.touchPasskey(verified.passkey.id, verified.signCount);
        store.recordEvent('login_passkey', `${verified.passkey.name} · ${uaLabel}`, address);
        const session = newSession(store, { label: uaLabel, authMethod: 'passkey', remember });
        send(res, 200, { user: { username: owner.username }, csrf: session.csrf, authMethod: 'passkey' }, { 'Set-Cookie': sessionCookie(config, session.token, false, remember) });
        return;
      }

      if (path.startsWith('/api/')) {
        const session = requestSession(req, store, config);
        if (!session) throw new AppError(401, 'LOGIN_REQUIRED', 'Sign in to your dashboard.');
        if (!['GET', 'HEAD'].includes(method) && (req.headers.origin !== config.origin || !csrfMatches(req.headers['x-csrf-token'], session.csrf))) throw new AppError(403, 'CSRF_REJECTED', 'Refresh the dashboard and try again.');
        if (method === 'GET' && path === '/api/v1/auth/me') { send(res, 200, { user: { username: session.username }, csrf: session.csrf, authMethod: session.auth_method || 'password' }); return; }
        if (method === 'POST' && path === '/api/v1/auth/logout') {
          store.revokeSession(session.token_hash);
          store.recordEvent('logout', uaLabel, address);
          send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(config, '', true) });
          return;
        }
        if (method === 'GET' && path === '/api/v1/auth/security') {
          send(res, 200, {
            passkeys: store.publicPasskeys(),
            sessions: store.listSessions(session.token_hash),
            events: store.listEvents(25),
            webauthnReady: originUrl.hostname !== '127.0.0.1' && !originUrl.hostname.startsWith('['),
          });
          return;
        }
        if (method === 'POST' && path === '/api/v1/auth/password') {
          const wait = throttle.retryAfterSeconds(address);
          if (wait > 0) throw new AppError(429, 'LOGIN_LOCKED', `Too many failed attempts. Try again in ${wait}s.`);
          if (activeLogins >= 2) throw new AppError(429, 'LOGIN_RATE_LIMIT', 'Verification is busy. Try again in a moment.');
          const input = object(await readJSON(req), ['currentPassword', 'newPassword']);
          if (typeof input.currentPassword !== 'string' || !input.currentPassword.length || input.currentPassword.length > 512) {
            throw new AppError(400, 'VALIDATION_ERROR', 'Enter your current password.');
          }
          const owner = store.owner();
          const newPassword = validateStrongPassword(input.newPassword, owner?.username);
          let valid = false;
          activeLogins++;
          try { valid = await verifyPassword(input.currentPassword, owner?.password_hash); } finally { activeLogins--; }
          if (!valid) {
            throttle.recordFailure(address);
            store.recordEvent('password_change_failed', uaLabel, address);
            throw new AppError(401, 'LOGIN_FAILED', 'Your current password was incorrect.');
          }
          throttle.resetSuccess(address);
          store.changePassword(await hashPassword(newPassword));
          store.recordEvent('password_changed', uaLabel, address);
          const rotated = newSession(store, { label: uaLabel, authMethod: 'password', remember: true });
          send(res, 200, { ok: true, csrf: rotated.csrf }, { 'Set-Cookie': sessionCookie(config, rotated.token, false, true) });
          return;
        }
        if (method === 'POST' && path === '/api/v1/auth/passkeys/register/options') {
          if (store.passkeyCount() >= 10) throw new AppError(409, 'CATALOG_LIMIT', 'You can register up to 10 passkeys.');
          const input = object(await readJSON(req), ['password']);
          const owner = store.owner();
          const freshSetup = session.auth_method === 'setup' && (store.clock() - session.created_at) < 5 * 60_000;
          if (!freshSetup) {
            if (typeof input.password !== 'string' || !input.password.length || input.password.length > 512) {
              throw new AppError(400, 'PASSWORD_REQUIRED', 'Confirm your current password to register a new passkey.');
            }
            const wait = throttle.retryAfterSeconds(address);
            if (wait > 0) throw new AppError(429, 'LOGIN_LOCKED', `Too many failed attempts. Try again in ${wait}s.`);
            let valid = false;
            activeLogins++;
            try { valid = await verifyPassword(input.password, owner?.password_hash); } finally { activeLogins--; }
            if (!valid) {
              throttle.recordFailure(address);
              store.recordEvent('passkey_stepup_failed', uaLabel, address);
              throw new AppError(401, 'LOGIN_FAILED', 'Your password was incorrect.');
            }
            throttle.resetSuccess(address);
          }
          send(res, 200, registrationOptions({
            owner,
            existingPasskeys: store.listPasskeys(),
            rpName: store.preferences().homeName || 'Home Dashboard',
            origin: config.origin,
            challenges,
          }));
          return;
        }
        if (method === 'POST' && path === '/api/v1/auth/passkeys/register/verify') {
          if (store.passkeyCount() >= 10) throw new AppError(409, 'CATALOG_LIMIT', 'You can register up to 10 passkeys.');
          const input = object(await readJSON(req), ['challengeId', 'name', 'credential']);
          const name = text(input.name || uaLabel, 'passkey name', 60);
          const owner = store.owner();
          const expectedChallenge = challenges.consume(input.challengeId, 'create', owner.id);
          const verified = verifyRegistration({ credential: input.credential, expectedChallenge, origin: config.origin });
          if (store.getPasskeyByCredential(verified.credentialId)) throw new AppError(409, 'PASSKEY_EXISTS', 'This passkey is already registered.');
          const saved = store.addPasskey({ ...verified, name });
          store.recordEvent('passkey_added', name, address);
          send(res, 201, { passkey: saved });
          return;
        }
        const passkeyDelete = method === 'DELETE' && path.match(/^\/api\/v1\/auth\/passkeys\/([a-f0-9-]{36})$/);
        if (passkeyDelete) {
          const target = store.publicPasskeys().find(item => item.id === passkeyDelete[1]);
          if (!target || !store.deletePasskey(passkeyDelete[1])) fail404();
          store.recordEvent('passkey_removed', target.name, address);
          send(res, 200, { ok: true });
          return;
        }
        if (method === 'POST' && path === '/api/v1/auth/sessions/revoke-others') {
          const revoked = store.revokeOtherSessions(session.token_hash);
          store.recordEvent('sessions_revoked', `${revoked} other session${revoked === 1 ? '' : 's'}`, address);
          send(res, 200, { ok: true, revoked });
          return;
        }
        const sessionDelete = method === 'DELETE' && path.match(/^\/api\/v1\/auth\/sessions\/([a-f0-9-]{32,36})$/);
        if (sessionDelete) {
          const currentId = session.session_id;
          if (sessionDelete[1] === currentId) throw new AppError(400, 'CURRENT_SESSION', 'Use Sign out to end your current session.');
          if (!store.revokeSessionById(sessionDelete[1])) fail404();
          store.recordEvent('session_revoked', 'Ended remote session', address);
          send(res, 200, { ok: true });
          return;
        }
        if (method === 'GET' && path === '/api/v1/meta') {
          send(res, 200, { checkTargets: config.checkTargets.map(target => ({ id: target.id, label: target.label || target.id })), cameraAliases: config.cameraAliases, gatewayConfigured: Boolean(config.gateway), hlsLibraryAvailable: await stat(resolve(publicDir, 'vendor/hls.min.js')).then(() => true, () => false) }); return;
        }
        if (method === 'GET' && path === '/api/v1/status') {
          send(res, 200, { statuses: Object.fromEntries(store.list('services').map(service => [service.id, publicStatus(service, store.status(service.id))])) }); return;
        }
        if (method === 'GET' && path === '/api/v1/cameras/wansview/status') {
          const cfgPath = config.configFile || resolve('secrets/config.json');
          const status = await inspectWansviewStreams({ configFile: cfgPath, probeFn });
          const gatewayRunning = Boolean(config.gateway) && await probeFn('127.0.0.1', Number(new URL(config.gateway.origin).port || 8888), 600);
          send(res, 200, { ...status, gatewayRunning });
          return;
        }
        if (method === 'POST' && path === '/api/v1/cameras/wansview/connect') {
          const input = object(await readJSON(req), ['cameras']);
          const cfgPath = config.configFile || resolve('secrets/config.json');
          const wansview = await saveWansviewStreams({ entries: input.cameras, store, config, configFile: cfgPath, probeFn });
          if (!config.production && runChecks && existsSync(mediaBinary) && !(await probeFn('127.0.0.1', 8888, 500))) {
            const gatewayFile = join(dirname(resolve(cfgPath)), 'mediamtx-wansview.yml');
            if (existsSync(gatewayFile)) {
              managedGatewayChild = spawn(mediaBinary, [gatewayFile], { stdio: 'ignore' });
              managedGatewayChild.on('exit', () => { managedGatewayChild = null; });
            }
          }
          store.recordEvent('cameras_configured', `${input.cameras.length} Wansview camera${input.cameras.length === 1 ? '' : 's'}`, address);
          send(res, 200, { ok: true, wansview });
          return;
        }
        for (const kind of ['services', 'cameras']) {
          const base = `/api/v1/${kind}`;
          const validate = kind === 'services' ? serviceInput : cameraInput;
          if (path === base && method === 'GET') {
            const rows = store.list(kind).map(item => kind === 'services' ? { ...item, status: publicStatus(item, store.status(item.id)) } : { ...item, configured: Boolean(config.gateway && config.cameraAliases.includes(item.streamAlias)), playbackUrl: `/api/v1/cameras/${item.id}/hls/index.m3u8` });
            send(res, 200, { [kind]: rows }); return;
          }
          if (path === base && method === 'POST') {
            if (store.list(kind).length >= (kind === 'services' ? 100 : 32)) throw new AppError(409, 'CATALOG_LIMIT', 'The catalog is full.');
            const body = validate(await readJSON(req), config);
            send(res, 201, store.save(kind, body)); return;
          }
          const match = path.match(new RegExp(`^${base}/([a-f0-9-]{36})(?:/(.*))?$`));
          if (match) {
            const item = store.get(kind, match[1]); if (!item) fail404();
            if (kind === 'cameras' && method === 'GET' && match[2]?.startsWith('hls/')) { await proxyMedia(req, res, item, match[2].slice(4), url.searchParams, config); return; }
            if (kind === 'services' && method === 'POST' && match[2] === 'check') {
              if (!item.checkEnabled) throw new AppError(409, 'CHECK_NOT_CONFIGURED', 'Configure an approved check target first.');
              await checker.check(item.id); send(res, 200, { status: publicStatus(item, store.status(item.id)) }); return;
            }
            if (!match[2] && method === 'PATCH') {
              const { id, ...old } = item; const body = validate(await readJSON(req), config, old);
              const saved = store.save(kind, body, id);
              if (kind === 'services' && (old.checkTargetId !== body.checkTargetId || old.checkPath !== body.checkPath || old.checkEnabled !== body.checkEnabled)) store.db.prepare('DELETE FROM service_status WHERE service_id=?').run(id);
              send(res, 200, saved); return;
            }
            if (!match[2] && method === 'DELETE') { store.delete(kind, item.id); send(res, 200, { ok: true }); return; }
          }
        }
        if (path === '/api/v1/preferences' && method === 'GET') { send(res, 200, store.preferences()); return; }
        if (path === '/api/v1/preferences' && method === 'PATCH') { send(res, 200, store.setPreferences(preferencesInput(await readJSON(req)))); return; }
        if (path === '/api/v1/config/export' && method === 'GET') { send(res, 200, store.export(), { 'Content-Disposition': 'attachment; filename="home-dashboard.json"' }); return; }
        if (method === 'POST' && ['/api/v1/config/import/validate', '/api/v1/config/import'].includes(path)) {
          const input = exportInput(await readJSON(req), config);
          if (path.endsWith('/validate')) send(res, 200, { services: input.services.length, cameras: input.cameras.length, warnings: input.warnings });
          else { store.import(input); send(res, 200, { ok: true, warnings: input.warnings }); }
          return;
        }
        fail404();
      }
      if (method !== 'GET' && method !== 'HEAD') fail404();
      if (path.startsWith('/preview') && !config.preview) fail404();
      let filename;
      if (pagePaths.has(path)) filename = 'index.html';
      else if (staticPaths.has(path)) filename = path.slice(1);
      else fail404();
      let content;
      try { content = await readFile(resolve(publicDir, filename)); } catch { fail404(); }
      const extension = `.${filename.split('.').at(-1)}`;
      res.writeHead(200, { 'Content-Type': mime[extension] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(method === 'HEAD' ? undefined : content);
    } catch (error) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) { res.destroy(); return; }
      const known = error instanceof AppError;
      if (!known) console.error(JSON.stringify({ requestId, code: 'INTERNAL_ERROR' }));
      send(res, known ? error.status : 500, { error: { code: known ? error.code : 'INTERNAL_ERROR', message: known ? error.message : 'Something went wrong. Please try again.', requestId } });
    }
  });
  server.requestTimeout = 30_000; server.headersTimeout = 10_000; server.maxHeadersCount = 40;
  return {
    server, store, checker, config,
    get setupCode() { return initialSetupCode; },
    async close() {
      if (managedGatewayChild) managedGatewayChild.kill('SIGTERM');
      await new Promise(resolveClose => server.close(resolveClose));
      await checker.stop();
      store.close();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const app = createApp();
  app.server.listen(app.config.port, app.config.host, () => {
    console.log(`Home Dashboard: ${app.config.origin}`);
    if (app.config.preview) console.log(`Design preview: ${app.config.origin}/preview`);
    if (app.setupCode) {
      console.log('');
      console.log('┌──────────────────────────────────────────────────────────┐');
      console.log('│  FIRST-TIME OWNER SETUP                                  │');
      console.log(`│  Open ${app.config.origin.padEnd(50, ' ')} │`);
      console.log(`│  One-time setup code: ${app.setupCode.padEnd(34, ' ')} │`);
      console.log('│  (Valid for 30 minutes · permanently locks once used)    │');
      console.log('└──────────────────────────────────────────────────────────┘');
      console.log('');
    }
  });
  app.server.on('error', error => { console.error(`Could not start dashboard (${error.code || 'startup error'}).`); process.exitCode = 1; });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await app.close(); });
}
