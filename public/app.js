import { icon, cameraArt, serverArt } from './icons.js';
import { startPlayer } from './player.js';
import {
  browserSupportsPasskeys, defaultPasskeyName, createPasskeyCredential, getPasskeyAssertion,
  evaluatePassword, passwordFieldHTML, renderAuthScreen, renderSecurityTab,
} from './security.js';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const filePreview = location.protocol === 'file:';
const preview = filePreview || location.pathname.startsWith('/preview');
const prefix = preview ? '/preview' : '';
const categories = { media: 'Media', security: 'Security', servers: 'Servers', automation: 'Automation', storage: 'Storage', other: 'Other' };
const cameraProviders = { wansview: 'Wansview Cloud', wyze: 'Wyze', generic: 'Other local camera' };
const state = {
  user: null, csrf: '', services: [], cameras: [],
  preferences: { homeName: 'My Home', displayName: 'Owner', compact: false },
  meta: { checkTargets: [], cameraAliases: [], gatewayConfigured: false },
  authStatus: { initialized: true, passkeysAvailable: false, setupLocked: false, retryAfter: 0 },
  security: { passkeys: [], sessions: [], events: [] },
  wansview: { configured: false, gatewayRunning: false, streams: {}, checking: false },
  query: '', filter: 'all', settingsTab: 'general', error: '',
};
const players = new Map();
let modalRestore, toastTimer, hiddenTimer, lockoutTimer;
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const uid = () => crypto.randomUUID();
const page = () => filePreview ? location.hash.slice(1) || '/' : location.pathname.replace(/^\/preview/, '') || '/';
const route = path => filePreview ? `#${path}` : `${prefix}${path === '/' && preview ? '' : path}` || '/';
const button = (label, action, kind = 'secondary', symbol = '', extra = '') => `<button class="button ${kind}" data-action="${action}" ${extra}>${symbol ? icon(symbol) : ''}<span>${label}</span></button>`;
const iconButton = (label, action, symbol, extra = '') => `<button class="icon-button" type="button" aria-label="${escape(label)}" title="${escape(label)}" data-action="${action}" ${extra}>${icon(symbol)}</button>`;
const link = (label, path, symbol = '') => `<a class="button secondary" href="${route(path)}" data-route>${symbol ? icon(symbol) : ''}${label}</a>`;
const external = (service, label = 'Open application', className = 'button secondary') => `<a class="${className}" href="${escape(service.launchUrl)}" target="_blank" rel="noopener noreferrer">${label}<span class="sr-only"> (opens in a new tab)</span></a>`;
function statusBadge(service) {
  const status = service.status || { state: 'unknown' };
  const labels = { online: 'Online', degraded: 'Needs attention', offline: 'Offline', unknown: service.checkEnabled ? 'Not checked' : 'Not monitored' };
  return `<span class="status-badge ${status.state}" data-status-id="${service.id}"><span class="status-mark"></span>${labels[status.state] || 'Unknown'}</span>`;
}
function statusReason(service) {
  const reason = service.status?.reason;
  const labels = { not_configured: 'Status checks are off.', not_checked: 'Waiting for the first check.', stale: 'The last result is out of date.', responding: 'The configured endpoint responded.', timeout: 'The connection timed out.', dns_error: 'The server address could not be resolved.', connection_failed: 'Could not connect to the service.', connection_lost: 'The connection was interrupted.', destination_blocked: 'The destination no longer matches the approved policy.', authentication_required: 'The service responded, but needs authentication.', response_too_large: 'The check response exceeded the size limit.' };
  return labels[reason] || (reason?.startsWith('http_') ? `The endpoint returned HTTP ${reason.slice(5)}.` : 'Status checks are off.');
}
function toast(message) {
  const element = document.querySelector('#toast'); element.textContent = message; element.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { element.hidden = true; }, 4200);
}
async function api(path, { method = 'GET', body } = {}) {
  if (preview) return previewAPI(path, method, body);
  const response = await fetch(`/api/v1${path}`, { method, credentials: 'same-origin', headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'X-CSRF-Token': state.csrf } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  if (!response.ok) {
    const unauthFlow = ['/auth/login', '/auth/setup', '/auth/status', '/auth/passkeys/login/options', '/auth/passkeys/login/verify', '/auth/password', '/auth/passkeys/register/options'].includes(path);
    if (response.status === 401 && !unauthFlow) { stopPlayers(); state.user = null; history.replaceState({}, '', '/login'); await refreshAuthStatus(); renderLogin('Your session ended. Sign in again.'); }
    const err = new Error(data.error?.message || 'Could not complete the request.');
    err.code = data.error?.code;
    err.retryAfter = data.error?.retryAfter;
    throw err;
  }
  return data;
}
function previewAPI(path, method, body) {
  if (path === '/auth/me') return { user: { username: 'design-preview' }, csrf: '' };
  if (path === '/auth/status') return { initialized: true, passkeysAvailable: true, setupLocked: false, retryAfter: 0 };
  if (path === '/auth/security') return { passkeys: [], sessions: [{ id: 'preview-session', label: 'Design preview session', authMethod: 'password', lastSeenAt: new Date().toISOString(), current: true }], events: [] };
  if (path === '/cameras/wansview/status') return { configured: false, gatewayRunning: false, streams: {} };
  if (path === '/auth/logout') return { ok: true };
  if (path === '/meta') return state.meta;
  if (path === '/preferences') { if (method !== 'GET') state.preferences = { ...body }; return state.preferences; }
  if (path === '/status') return { statuses: {} };
  if (path === '/config/export') return { version: 1, exportedAt: new Date().toISOString(), services: state.services.map(({ id, status, ...service }) => service), cameras: [], preferences: state.preferences };
  if (path.startsWith('/config/import')) throw new Error('Use the private dashboard to validate and restore saved configuration.');
  const match = path.match(/^\/(services|cameras)(?:\/([^/]+))?(?:\/(check))?$/);
  if (!match) throw new Error('This action is not available in the design preview.');
  const [, kind, id, action] = match;
  if (action === 'check') throw new Error('Live network checks are disabled in the design preview.');
  if (method === 'GET') return { [kind]: state[kind] };
  if (kind === 'cameras' && method === 'POST') throw new Error('Connect a camera source in your private dashboard first.');
  if (method === 'POST') { const item = { id: uid(), ...body, status: { state: 'unknown', reason: 'not_configured' } }; state[kind].push(item); return item; }
  const index = state[kind].findIndex(item => item.id === id);
  if (index < 0) throw new Error('Item not found.');
  if (method === 'DELETE') { state[kind].splice(index, 1); return { ok: true }; }
  state[kind][index] = { ...state[kind][index], ...body }; return state[kind][index];
}
async function refreshAuthStatus() {
  if (preview) return;
  try { state.authStatus = await api('/auth/status'); } catch { /* keep previous authStatus */ }
}
async function refreshWansviewStatus(rerender = true) {
  if (preview || !state.user) return;
  state.wansview.checking = true;
  try {
    const res = await api('/cameras/wansview/status');
    state.wansview = { ...res, checking: false };
    if (rerender && page() === '/cameras' && !players.size && !dialog.open) render();
  } catch { state.wansview.checking = false; }
}
async function loadData() {
  const [services, cameras, preferences, meta, security] = await Promise.all([api('/services'), api('/cameras'), api('/preferences'), api('/meta'), api('/auth/security')]);
  state.services = services.services.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)); state.cameras = cameras.cameras; state.preferences = preferences; state.meta = meta; state.security = security; state.error = '';
  void refreshWansviewStatus(true);
}
function stopPlayers() { for (const controller of players.values()) controller?.destroy(); players.clear(); }
function navigate(path) { if (dialog.open) dialog.close(); stopPlayers(); if (filePreview) history.pushState({}, '', `#${path}`); else history.pushState({}, '', route(path)); state.error = ''; render(); document.querySelector('#main')?.focus({ preventScroll: true }); window.scrollTo(0, 0); }
function navItem(path, name, symbol) {
  return `<a href="${route(path)}" class="rail-link ${page() === path ? 'active' : ''}" data-route aria-label="${name}" title="${name}" ${page() === path ? 'aria-current="page"' : ''}>${icon(symbol)}<span class="rail-label">${name}</span></a>`;
}
function shell(content) {
  return `${preview ? `<div class="preview-bar"><span>${icon('info')} Design preview · changes reset on reload. Your devices are not connected.</span>${filePreview ? '<button class="preview-help" data-action="preview-info">How to connect</button>' : '<a href="/login">Open private dashboard</a>'}</div>` : ''}
    <div class="workspace ${state.preferences.compact ? 'compact' : ''}">
      <aside class="rail" aria-label="Main navigation"><div class="rail-top">${navItem('/', 'Overview', 'home')}${navItem('/cameras', 'Cameras', 'camera')}${navItem('/media', 'Media', 'play')}${navItem('/services', 'Applications', 'grid')}</div><div class="rail-bottom">${navItem('/settings', 'Settings', 'settings')}${iconButton(preview ? 'About this preview' : 'Sign out', preview ? 'preview-info' : 'logout', preview ? 'info' : 'logout')}</div></aside>
      <div class="dashboard"><header class="topbar"><a class="home-identity" href="${route('/')}" data-route><span class="home-logo">${icon('home')}</span><span><strong>${escape(state.preferences.homeName)}</strong><small>Your personal home dashboard</small></span></a><button class="search-trigger" data-action="search">${icon('search')}<span>Find an application…</span><kbd>⌘ K</kbd></button><div class="header-end"><span class="privacy-note">${icon('shield')}${preview ? 'Local preview' : 'Private space'}</span><button class="profile" data-action="profile"><span class="avatar">${escape(state.preferences.displayName.charAt(0).toUpperCase())}</span><span>Hi, ${escape(state.preferences.displayName)}</span>${icon('chevron')}</button></div></header>
      <main id="main" tabindex="-1">${state.error ? `<div class="connection-banner" role="alert">${icon('info')} ${escape(state.error)} ${button('Retry', 'reload', 'quiet', 'refresh')}</div>` : ''}${content}</main>
      <footer class="dashboard-footer"><span>${icon('lock')}${preview ? 'Preview · no connection to your home network' : 'Made for your home. Hosted by you.'}</span><span>HOME DASHBOARD <span class="version">v0.1</span></span></footer></div>
    </div>`;
}
function pageHeading(title, subtitle, action = '') { return `<div class="page-heading"><div><p class="eyebrow">YOUR CONNECTED HOME</p><h1>${title}</h1><p class="page-subtitle">${subtitle}</p></div>${action}</div>`; }
function homePage() {
  const count = state.services.length;
  const checked = state.services.filter(service => service.checkEnabled);
  const online = checked.filter(service => service.status?.state === 'online').length;
  const favorites = state.services.filter(service => service.favorite);
  const jellyfin = state.services.find(service => service.icon === 'jellyfin');
  const servers = state.services.filter(service => service.category === 'servers');
  const now = new Date();
  const greeting = now.getHours() < 12 ? 'Good morning' : now.getHours() < 18 ? 'Good afternoon' : 'Good evening';
  return `<div class="overview-heading"><div><p class="eyebrow">${greeting.toUpperCase()}, ${escape(state.preferences.displayName.toUpperCase())}</p><h1>A little more connected.</h1></div><span class="date-label">${now.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</span></div>
    <div class="bento-grid">
      <section class="card home-hub"><div class="card-heading"><div><h2>Home overview</h2><p>Everything in its own place.</p></div><span class="round-icon">${icon('home')}</span></div>
        <div class="orbit-widget"><svg class="orbit-ring" viewBox="0 0 250 250" aria-hidden="true"><circle cx="125" cy="125" r="102" class="orbit-track"/><circle cx="125" cy="125" r="102" class="orbit-accent"/><circle cx="125" cy="125" r="84" class="orbit-inner"/><circle cx="36.7" cy="74" r="6" class="orbit-dot"/></svg><div class="orbit-label"><span class="eyebrow">YOUR HOME APPS</span><strong>${count.toString().padStart(2, '0')}</strong><small>${count ? 'applications in your space' : 'Ready for your first app'}</small></div></div>
        <div class="hub-summary"><span>${checked.length ? `${online} of ${checked.length} checked apps responding` : 'A private space. A fresh start.'}</span>${icon('shield')}</div><div class="hub-categories"><a href="${route('/cameras')}" data-route>${icon('camera')}<span>Cameras</span><small>${state.cameras.length} configured</small></a><a href="${route('/media')}" data-route>${icon('play')}<span>Media</span><small>${state.services.filter(service => service.category === 'media').length} apps</small></a><a href="${route('/services')}" data-route>${icon('server')}<span>Servers</span><small>${servers.length} apps</small></a></div>
      </section>
      <section class="card media-feature"><div class="media-art"><div class="media-disc"></div><span class="jellyfin-art">${icon('jellyfin')}</span><span class="art-caption">YOUR MEDIA<br>YOUR WAY</span></div><div class="media-copy"><p class="eyebrow">MOVIE NIGHTS, SORTED</p><h2>${jellyfin ? escape(jellyfin.name) : 'Meet your media corner.'}</h2><p>${jellyfin ? 'Your collection is a click away. Continue watching in Jellyfin.' : 'All your movies, shows, and music. Give Jellyfin a home here.'}</p><div class="media-actions">${jellyfin ? external(jellyfin, 'Open Jellyfin', 'button light') : button('Connect Jellyfin', 'add-jellyfin', 'light', 'plus')}${jellyfin ? statusBadge(jellyfin) : '<span class="small-note">Your server. Your library.</span>'}</div></div></section>
      <section class="device-card mint"><div class="device-heading"><div><h2>Cameras</h2><p>A closer look at home.</p></div><span class="device-icon">${icon('video')}</span></div>${cameraArt}<div class="device-bottom"><span>${state.cameras.length ? `${state.cameras.length} camera${state.cameras.length === 1 ? '' : 's'} configured` : 'No cameras connected'}</span><a href="${route('/cameras')}" class="device-link" data-route aria-label="Open cameras">${icon(state.cameras.length ? 'play' : 'plus')}</a></div></section>
      <section class="device-card peach"><div class="device-heading"><div><h2>Home servers</h2><p>Your home. Your services.</p></div><span class="device-icon">${icon('network')}</span></div>${serverArt}<div class="device-bottom"><span>${servers.length ? `${servers.length} server app${servers.length === 1 ? '' : 's'}` : 'Room for your next idea'}</span><button class="device-link" data-action="add-server" aria-label="Add a server application">${icon('plus')}</button></div></section>
      <section class="card clock-card"><div class="clock-symbol">${icon(now.getHours() >= 6 && now.getHours() < 19 ? 'sun' : 'clock')}</div><div><p class="eyebrow">A MOMENT AT HOME</p><div class="clock-time" data-clock>${clockText()}</div><p>${now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</p></div><span class="timezone">${Intl.DateTimeFormat().resolvedOptions().timeZone.split('/').at(-1).replaceAll('_', ' ')}</span></section>
      <section class="card favorites-card"><div class="card-heading"><div><h2>Your go-to applications</h2><p>Keep the everyday things close.</p></div>${button('Add app', 'add-service', 'quiet', 'plus')}</div>${favorites.length ? `<div class="favorites-list">${favorites.slice(0, 4).map(service => `<div class="favorite-item"><span class="app-icon ${service.icon}">${icon(service.icon)}</span><span class="favorite-name"><strong>${escape(service.name)}</strong><small>${escape(categories[service.category])}</small></span>${external(service, 'Open', 'open-pill')}</div>`).join('')}</div>` : `<button class="favorites-empty" data-action="add-service"><span class="empty-plus">${icon('plus')}</span><span><strong>Your favorites belong here.</strong><small>Add an application and pin it for a quicker way in.</small></span></button>`}</section>
    </div><nav class="bottom-dock" aria-label="Quick views"><a href="${route('/')}" class="selected" data-route>Overview</a><a href="${route('/cameras')}" data-route>Cameras</a><a href="${route('/media')}" data-route>Media</a><a href="${route('/services')}" data-route>Applications</a><button data-action="add-service" aria-label="Add application">${icon('plus')}</button></nav>`;
}
function clockText() { return new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }); }
function serviceCard(service) {
  const last = service.status?.lastCheckedAt;
  return `<article class="card service-card"><div class="service-card-top"><span class="app-icon ${service.icon}">${icon(service.icon)}</span><button class="icon-button favorite-toggle ${service.favorite ? 'is-favorite' : ''}" data-action="favorite" data-id="${service.id}" aria-pressed="${service.favorite}" aria-label="${service.favorite ? 'Unpin' : 'Pin'} ${escape(service.name)}">${icon('star')}</button></div><h2>${escape(service.name)}</h2><p class="service-description">${escape(service.description || categories[service.category] + ' application')}</p><div class="service-meta">${statusBadge(service)}<span>${escape(categories[service.category])}</span></div><p class="check-reason" data-check-reason-id="${service.id}">${escape(statusReason(service))}</p><div class="service-address" title="${escape(service.launchUrl)}">${escape(new URL(service.launchUrl).host)}</div><div class="service-card-actions">${external(service, 'Open app')}${iconButton(`Edit ${service.name}`, 'edit-service', 'edit', `data-id="${service.id}"`)}</div><small class="last-check" data-last-check-id="${service.id}">${last ? `Last checked ${new Date(last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}</small></article>`;
}
function servicesPage() {
  return `${pageHeading('Your applications.', 'One place for the services that make your home yours.', button('Add application', 'add-service', 'primary', 'plus'))}<div class="catalog-controls"><label class="search-field">${icon('search')}<input id="catalog-search" type="search" placeholder="Search apps, categories, or tags" value="${escape(state.query)}" aria-label="Search applications">${iconButton('Clear search', 'clear-search', 'close')}</label><div class="filter-tabs" aria-label="Filter applications">${[['all', 'All apps'], ['media', 'Media'], ['servers', 'Servers'], ['security', 'Security'], ['automation', 'Automation']].map(([value, label]) => `<button data-action="filter" data-filter="${value}" class="${state.filter === value ? 'selected' : ''}" aria-pressed="${state.filter === value}">${label}</button>`).join('')}</div></div><div id="catalog-results">${serviceResults()}</div>`;
}
function serviceResults() {
  const query = state.query.toLowerCase();
  const list = state.services.filter(service => (state.filter === 'all' || service.category === state.filter) && `${service.name} ${service.description} ${categories[service.category]} ${service.tags.join(' ')}`.toLowerCase().includes(query));
  if (!state.services.length) return emptyState('grid', 'Make yourself at home.', 'Jellyfin, storage, home automation, and whatever comes next. Add your first application to get started.', button('Add your first app', 'add-service', 'primary', 'plus'));
  if (!list.length) return emptyState('search', 'No applications found.', 'Try another name, tag, or category.', button('Reset filters', 'reset-filter', 'secondary'));
  return `<p class="result-count" role="status">${list.length} application${list.length === 1 ? '' : 's'}</p><div class="service-grid">${list.map(serviceCard).join('')}</div>`;
}
function emptyState(symbol, title, description, action) { return `<section class="card empty-state"><span class="empty-state-icon">${icon(symbol)}</span><h2>${title}</h2><p>${description}</p>${action}</section>`; }
function mediaPage() {
  const jellyfin = state.services.find(service => service.icon === 'jellyfin');
  const others = state.services.filter(service => service.category === 'media' && service.id !== jellyfin?.id);
  return `${pageHeading('Settle in.', 'Your collection. Your favorites. Your kind of evening.', button('Add media app', 'add-media', 'secondary', 'plus'))}<section class="card media-showcase"><div class="showcase-art"><span class="showcase-orbit"></span>${icon('jellyfin')}</div><div><p class="eyebrow">JELLYFIN · YOUR PERSONAL MEDIA SERVER</p><h2>${jellyfin ? 'Your next movie night awaits.' : 'A home for your collection.'}</h2><p>Movies, shows, music, and all the things you love. Open your Jellyfin server and pick up right where you left off.</p>${jellyfin ? `<div class="media-actions">${external(jellyfin, 'Open Jellyfin', 'button primary')}${statusBadge(jellyfin)}${button('Edit connection', 'edit-service', 'quiet', '', `data-id="${jellyfin.id}"`)}</div>` : button('Connect Jellyfin', 'add-jellyfin', 'primary', 'plus')}<p class="integration-note">${icon('lock')} Playback and sign-in stay in Jellyfin.</p></div></section>${others.length ? `<h2 class="section-heading">More media applications</h2><div class="service-grid">${others.map(serviceCard).join('')}</div>` : ''}<div class="info-strip">${icon('info')}<p>This dashboard opens your existing media server. Add its address to connect it; no media library or viewing history is copied here.</p></div>`;
}
function cameraLanBadge(camera) {
  if (camera.provider !== 'wansview') return '';
  const info = state.wansview.streams?.[camera.streamAlias];
  if (state.wansview.checking && !info) return '<span class="status-badge unknown"><span class="status-mark"></span>Checking Wi-Fi…</span>';
  if (!info?.configured) return '<span class="status-badge unknown"><span class="status-mark"></span>RTSP URL needed</span>';
  return info.reachable
    ? `<span class="status-badge online"><span class="status-mark"></span>Wi-Fi ready · ${escape(info.hostHint)}</span>`
    : `<span class="status-badge degraded"><span class="status-mark"></span>No reply at ${escape(info.hostHint)}</span>`;
}
function camerasPage() {
  return `${pageHeading('A closer look at home.', 'Your Wansview Cloud and Wyze cameras, in one private space.', `<div class="heading-actions">${button('Connect Wansview', 'open-wansview-connect', 'primary', 'camera')}${button('Add camera', 'add-camera', 'secondary', 'plus')}</div>`)}${providerCards()}${state.cameras.length ? `<div class="camera-grid">${state.cameras.map(camera => {
    const info = state.wansview.streams?.[camera.streamAlias];
    const needsUpdate = camera.provider === 'wansview' && info && !info.reachable;
    return `<article class="card camera-card" data-camera-card="${camera.id}"><div class="camera-frame"><div class="camera-placeholder">${icon('video')}<span>${!camera.enabled || !camera.configured ? 'Source not connected' : needsUpdate ? `Waiting for camera at ${escape(info.hostHint)}` : 'Ready when you are.'}</span></div><video controls muted playsinline hidden aria-label="${escape(camera.name)} live camera"></video><span class="camera-state" data-camera-state>Stopped</span></div><div class="camera-details"><div><h2>${escape(camera.name)}</h2><p>${escape([cameraProviders[camera.provider || 'generic'], camera.model, camera.location].filter(Boolean).join(' · '))}</p>${cameraLanBadge(camera)}</div><div class="camera-actions">${needsUpdate ? button('Update RTSP', 'open-wansview-connect', 'quiet', 'key') : ''}${iconButton('Full screen', 'fullscreen-camera', 'expand', `data-id="${camera.id}"`)}${iconButton('Edit camera', 'edit-camera', 'edit', `data-id="${camera.id}"`)}${button('View camera', 'start-camera', needsUpdate ? 'secondary' : 'primary', 'play', `data-id="${camera.id}"`)}</div></div><p class="camera-error" data-camera-error hidden></p></article>`;
  }).join('')}</div><p class="small-note">Up to four feeds at once. Playback pauses after the tab has been hidden for 30 seconds.</p>` : `<div class="camera-onboarding"><section class="camera-intro mint">${cameraArt}<span class="eyebrow">PEACE OF MIND, ON DEMAND</span><h2>Home is worth a look.</h2><p>Connect compatible local RTSP cameras or a self-hosted Wyze Bridge for a private live view.</p>${button('Connect Wansview', 'open-wansview-connect', 'dark', 'plus')}</section><section class="card setup-steps"><h2>Your cameras. One view.</h2><div><span>${icon('camera')}</span><section><h3>Copy RTSP from Wansview Cloud</h3><p>Open Camera Settings → Local Application → RTSP on your phone and copy each camera’s local RTSP URL.</p></section></div><div><span>${icon('shield')}</span><section><h3>Saved privately on the server</h3><p>Credentials stay in mode-0600 server config and are never sent back to browsers or exports.</p></section></div><div><span>${icon('play')}</span><section><h3>View live in any browser</h3><p>MediaMTX and bundled hls.js stream feeds locally in Safari, Edge, Chrome, or Firefox.</p></section></div>${button('Connect Wansview', 'open-wansview-connect', 'primary', 'camera')}</section></div>`}<div class="info-strip">${icon('lock')}<p>Stream credentials stay in protected server files. If your router assigns a camera a new Wi-Fi IP, paste its updated RTSP URL in Connect Wansview.</p></div>`;
}
function providerCards() {
  const d1Cams = state.cameras.filter(camera => camera.provider === 'wansview');
  const configuredD1s = d1Cams.filter(camera => camera.configured).length;
  const reachableD1s = d1Cams.filter(camera => state.wansview.streams?.[camera.streamAlias]?.reachable).length;
  const wansviewDesc = !configuredD1s
    ? 'Open Wansview Cloud → Camera Settings → Local Application → RTSP, copy your camera RTSP URL(s), and connect them here.'
    : reachableD1s === configuredD1s
      ? `${reachableD1s} of ${configuredD1s} saved Wansview camera${configuredD1s === 1 ? '' : 's'} responding on Wi-Fi. Press View camera below to start live video.`
      : `${reachableD1s} of ${configuredD1s} saved Wansview IPs responded on port 554. Make sure the cameras are powered on, or click Connect / Update if their Wi-Fi IP changed.`;
  const descriptions = {
    wansview: wansviewDesc,
    wyze: 'Compatible Wyze cameras can stream locally through a self-hosted Wyze Bridge container feeding MediaMTX without changing stock firmware.',
  };
  return `<div class="provider-grid">${['wansview', 'wyze'].map(provider => {
    const count = state.cameras.filter(camera => camera.provider === provider).length;
    const actions = provider === 'wansview'
      ? `<div class="provider-actions">${button(configuredD1s ? 'Connect / Update' : 'Connect Wansview', 'open-wansview-connect', 'primary', 'camera', preview ? 'disabled' : '')}${button('Check Wi-Fi', 'probe-wansview', 'secondary', 'refresh', preview ? 'disabled' : '')}${button('Guide', 'provider-guide', 'quiet', 'info', 'data-provider="wansview"')}</div>`
      : `<div class="provider-actions">${button('Setup details', 'provider-guide', 'secondary', 'info', 'data-provider="wyze"')}</div>`;
    return `<section class="card provider-card"><span class="app-icon">${icon(provider === 'wyze' ? 'video' : 'camera')}</span><div><h2>${cameraProviders[provider]}</h2><p>${descriptions[provider]}</p><span class="provider-count">${count ? `${count} saved camera ${count === 1 ? 'entry' : 'entries'}` : 'Local connection not configured'}</span></div>${actions}</section>`;
  }).join('')}</div>`;
}
function settingsPage() {
  const tabs = [['general', 'Your space'], ['security', 'Security'], ['services', 'Applications'], ['cameras', 'Cameras'], ['backup', 'Backup & restore']];
  let content = '';
  if (state.settingsTab === 'general') content = `<section class="card settings-panel"><div class="panel-title"><h2>Make it your own.</h2><p>A few small details to make this space feel like home.</p></div><form id="preferences-form"><label>Home name<input name="homeName" value="${escape(state.preferences.homeName)}" maxlength="40" required></label><label>Your display name<input name="displayName" value="${escape(state.preferences.displayName)}" maxlength="40" required></label><label class="checkbox-field"><input type="checkbox" name="compact" ${state.preferences.compact ? 'checked' : ''}><span>Use a more compact application grid</span></label><p class="form-error" role="alert" hidden></p>${button('Save preferences', 'submit', 'primary', 'check', 'type="submit"')}</form></section><section class="card settings-note"><span class="round-icon">${icon('shield')}</span><h2>Your private corner of the internet.</h2><p>No analytics, cloud account, or subscription is required. Your app catalog lives in a local SQLite database.</p><div class="note-divider"></div><p>Manage Touch ID passkeys, active sessions, and password updates in <strong>Security</strong>, or reset from Terminal with <code>npm run owner</code>.</p></section>`;
  if (state.settingsTab === 'security') content = renderSecurityTab({ security: state.security, preview });
  if (state.settingsTab === 'services') content = `<section class="card settings-wide"><div class="panel-title inline"><div><h2>Application catalog</h2><p>Changes here affect dashboard entries, not the applications themselves.</p></div>${button('Add app', 'add-service', 'primary', 'plus')}</div>${state.services.length ? `<div class="settings-list">${state.services.map((service, index) => `<div class="settings-row"><span class="app-icon ${service.icon}">${icon(service.icon)}</span><span class="row-title"><strong>${escape(service.name)}</strong><small>${escape(categories[service.category])} · ${service.checkEnabled ? 'Checks enabled' : 'Checks off'}</small></span><div class="row-actions">${iconButton('Move up', 'move-up', 'up', `data-id="${service.id}" ${index === 0 ? 'disabled' : ''}`)}${iconButton('Move down', 'move-down', 'down', `data-id="${service.id}" ${index === state.services.length - 1 ? 'disabled' : ''}`)}${iconButton('Check now', 'check-service', 'refresh', `data-id="${service.id}" ${service.checkEnabled ? '' : 'disabled'}`)}${iconButton('Edit application', 'edit-service', 'edit', `data-id="${service.id}"`)}${iconButton('Remove application', 'delete-service', 'trash', `data-id="${service.id}"`)}</div></div>`).join('')}</div>` : '<div class="inline-empty">Your application catalog is empty. Add Jellyfin or another home app to get started.</div>'}</section>`;
  if (state.settingsTab === 'cameras') content = `<section class="card settings-wide"><div class="panel-title inline"><div><h2>Camera connections</h2><p>Display names live here. Stream credentials stay in protected server config.</p></div><div class="heading-actions">${button('Connect Wansview', 'open-wansview-connect', 'primary', 'camera', preview ? 'disabled' : '')}${button('Add camera', 'add-camera', 'secondary', 'plus')}</div></div>${state.cameras.length ? state.cameras.map(camera => `<div class="settings-row"><span class="app-icon">${icon('camera')}</span><span class="row-title"><strong>${escape(camera.name)}</strong><small>${escape(camera.location || 'Home camera')} · ${camera.configured ? 'Source configured' : 'Source unavailable'}</small></span><div class="row-actions">${iconButton('Edit camera', 'edit-camera', 'edit', `data-id="${camera.id}"`)}${iconButton('Remove camera', 'delete-camera', 'trash', `data-id="${camera.id}"`)}</div></div>`).join('') : '<div class="inline-empty">No camera display entries yet.</div>'}<div class="settings-help">${icon('info')}<p>Use <strong>Connect Wansview</strong> to paste or update your Wansview D1 RTSP URLs directly, or review ${button('Setup details', 'camera-guide', 'quiet')}.</p></div></section>`;
  if (state.settingsTab === 'backup') content = `<section class="card settings-panel"><div class="panel-title"><h2>Keep your setup close.</h2><p>Save a portable copy of your applications and display preferences.</p></div><div class="backup-option"><span class="round-icon">${icon('download')}</span><h3>Export configuration</h3><p>A small JSON file with your catalog and preferences. Passwords, sessions, and camera source addresses are excluded.</p>${button('Download configuration', 'export', 'primary', 'download')}</div><div class="note-divider"></div><div class="backup-option"><span class="round-icon">${icon('upload')}</span><h3>Restore a configuration</h3><p>Choose an export, review its contents, then confirm before replacing your current catalog.</p><label class="file-label">Choose configuration<input type="file" id="import-file" accept="application/json,.json" ${preview ? 'disabled' : ''}></label>${preview ? '<p class="small-note">Import is available in the private dashboard.</p>' : ''}</div></section><section class="card settings-note"><span class="round-icon">${icon('storage')}</span><h2>A catalog export is a starting point.</h2><p>For full recovery, back up the database and protected server configuration separately. The README includes the backup and restore steps.</p><div class="note-divider"></div><p>Database backup command:</p><code>npm run backup -- /path/to/backup.sqlite</code></section>`;
  return `${pageHeading('Your space, your way.', 'A little setup now. An easier everyday later.')}<nav class="settings-tabs" aria-label="Settings sections">${tabs.map(([id, label]) => `<button data-action="settings-tab" data-tab="${id}" class="${state.settingsTab === id ? 'selected' : ''}" aria-pressed="${state.settingsTab === id}">${label}</button>`).join('')}</nav><div class="settings-grid">${content}</div>`;
}
function render() {
  if (!state.user) { renderLogin(); return; }
  clearInterval(lockoutTimer);
  stopPlayers();
  document.title = `${state.preferences.homeName} — Home Dashboard`;
  const content = { '/': homePage, '/services': servicesPage, '/media': mediaPage, '/cameras': camerasPage, '/settings': settingsPage }[page()] || homePage;
  app.innerHTML = shell(content());
}
function startLockoutCountdown(seconds) {
  clearInterval(lockoutTimer);
  let remaining = Math.max(0, Math.ceil(seconds));
  const updateUI = () => {
    const errorEl = document.querySelector('[data-login-error]');
    const submitEl = document.querySelector('#login-form [type="submit"]');
    if (!errorEl) { clearInterval(lockoutTimer); return; }
    if (remaining <= 0) {
      clearInterval(lockoutTimer);
      state.authStatus.retryAfter = 0;
      errorEl.hidden = true;
      if (submitEl) submitEl.disabled = false;
      return;
    }
    errorEl.hidden = false;
    errorEl.textContent = `Too many failed sign-in attempts. Try again in ${remaining}s.`;
    if (submitEl) submitEl.disabled = true;
  };
  updateUI();
  if (remaining > 0) lockoutTimer = setInterval(() => { remaining--; updateUI(); }, 1000);
}
function renderLogin(error = '') {
  stopPlayers();
  clearInterval(lockoutTimer);
  document.title = state.authStatus.initialized === false ? 'Setup — Home Dashboard' : 'Sign in — Home Dashboard';
  app.innerHTML = renderAuthScreen({
    authStatus: state.authStatus,
    error,
    clockValue: clockText(),
    previewAvailable: location.protocol !== 'https:',
  });
  if (state.authStatus.retryAfter > 0) startLockoutCountdown(state.authStatus.retryAfter);
}
function openModal(title, content, wide = false) {
  modalRestore = document.activeElement;
  dialog.className = wide ? 'wide-dialog' : '';
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">${title}</h2>${iconButton('Close dialog', 'close-dialog', 'close')}</div>${content}`;
  dialog.showModal();
}
dialog.addEventListener('close', () => { if (modalRestore?.isConnected) modalRestore.focus(); });
function openPasskeyModal(freshSetup = false) {
  openModal(freshSetup ? 'Enable Touch ID / Passkey?' : 'Add a passkey', `<form id="passkey-register-form" data-fresh="${freshSetup ? '1' : ''}">
    <p class="dialog-description">${freshSetup ? 'Your owner account is ready. Add Touch ID or a Passkey on this device now so you can sign in with one touch next time.' : 'Register Touch ID, Face ID, or a hardware security key for fast phishing-resistant sign-in.'}</p>
    <label>Device label<input name="name" value="${escape(defaultPasskeyName())}" maxlength="60" required autofocus></label>
    ${freshSetup ? '' : passwordFieldHTML({ name: 'password', label: 'Confirm current password', autocomplete: 'current-password' })}
    <p class="form-error" role="alert" hidden></p>
    <div class="dialog-actions">${button(freshSetup ? 'Skip for now' : 'Cancel', 'close-dialog', 'secondary', '', 'type="button"')}${button(freshSetup ? 'Enable Touch ID' : 'Continue with passkey', 'submit', 'primary', 'fingerprint', 'type="submit"')}</div>
  </form>`);
}
function serviceForm(service = {}) {
  const editing = Boolean(service.id);
  const options = (entries, selected) => entries.map(([value, label]) => `<option value="${value}" ${selected === value ? 'selected' : ''}>${label}</option>`).join('');
  openModal(editing ? 'Edit application' : 'Add an application', `<form id="service-form" data-id="${service.id || ''}"><div class="form-pair"><label>Name<input name="name" value="${escape(service.name || '')}" placeholder="e.g. Jellyfin" maxlength="80" required autofocus></label><label>Category<select name="category">${options(Object.entries(categories), service.category || 'other')}</select></label></div><label>Application address<input name="launchUrl" type="url" value="${escape(service.launchUrl || '')}" placeholder="http://your-server:8096" required maxlength="2048"><small>The address your browser uses. Keep passwords and API keys out of this URL.</small></label><label>Description<input name="description" value="${escape(service.description || '')}" placeholder="A little reminder of what this app does" maxlength="240"></label><div class="form-pair"><label>Icon<select name="icon">${options([['app', 'Application'], ['jellyfin', 'Jellyfin'], ['server', 'Server'], ['camera', 'Camera'], ['home', 'Home'], ['storage', 'Storage'], ['network', 'Network'], ['music', 'Music'], ['code', 'Code']], service.icon || 'app')}</select></label><label>Tags<input name="tags" value="${escape((service.tags || []).join(', '))}" placeholder="home, movies" maxlength="200"></label></div><label class="checkbox-field"><input type="checkbox" name="favorite" ${service.favorite !== false ? 'checked' : ''}><span>Pin to the home overview</span></label><details class="advanced-options"><summary>Optional service check</summary><p>Checks use operator-approved destinations. A shortcut works without a check.</p><label class="checkbox-field"><input type="checkbox" name="checkEnabled" ${service.checkEnabled ? 'checked' : ''} ${state.meta.checkTargets.length ? '' : 'disabled'}><span>Enable reachability checks</span></label><label>Approved destination<select name="checkTargetId"><option value="">Choose a destination</option>${state.meta.checkTargets.map(target => `<option value="${escape(target.id)}" ${target.id === service.checkTargetId ? 'selected' : ''}>${escape(target.label)}</option>`).join('')}</select></label><label>Health path<input name="checkPath" value="${escape(service.checkPath || '/')}" placeholder="/health" maxlength="512"></label>${state.meta.checkTargets.length ? '' : '<p class="small-note">No check destinations are configured. See README to allow specific server destinations.</p>'}</details><p class="form-error" role="alert" hidden></p><div class="dialog-actions">${button('Cancel', 'close-dialog', 'secondary', '', 'type="button"')}${button(editing ? 'Save changes' : 'Add application', 'submit', 'primary', 'check', 'type="submit"')}</div></form>`, true);
}
function cameraGuide(provider = 'generic') {
  const title = provider === 'generic' ? 'Camera connection options' : `${cameraProviders[provider]} setup`;
  const wansview = '<h3>Wansview Cloud RTSP cameras</h3><p>Open <strong>Wansview Cloud</strong> on your phone → tap your camera → <strong>Settings (⚙️) → Local Application → RTSP</strong>. Enable RTSP and copy the generated <code>rtsp://...</code> address (choose the substream if you plan to watch multiple feeds at once).</p><p>Click <strong>Connect Wansview</strong> in the dashboard and paste each camera’s URL. Stream credentials are saved only in mode-0600 server files and hot-reloaded by MediaMTX without restarting.</p>';
  const wyze = '<h3>Wyze cameras</h3><p>Compatible models can feed the private media gateway via a self-hosted Wyze Bridge or native RTSP firmware where supported. Confirm your model generation and firmware compatibility before configuring the bridge.</p><p>Any bridge or stream credentials belong only in protected server-side configuration. This dashboard never signs directly in to vendor cloud accounts.</p>';
  openModal(title, `<div class="guide-content">${provider === 'generic' || provider === 'wansview' ? wansview : ''}${provider === 'generic' || provider === 'wyze' ? wyze : ''}<h3>Connect another local camera</h3><ol><li>Configure the supported stream in the private gateway.</li><li>Add its approved alias to the dashboard server configuration.</li><li>Choose Add camera, select the provider, and enter the display details.</li></ol><p>Passwords and cloud credentials belong only in protected server-side configuration. This page does not sign in to vendor cloud accounts.</p><div class="dialog-actions">${button('Got it', 'close-dialog', 'primary', 'check')}</div></div>`);
}
function openWansviewModal() {
  if (preview) { cameraGuide('wansview'); return; }
  const existing = state.cameras.filter(cam => cam.provider === 'wansview');
  const slot1 = existing.find(cam => cam.streamAlias === 'wansview_d1_1') || existing[0] || { name: 'Camera 1', location: '', model: 'D1', streamAlias: 'wansview_d1_1' };
  const slot2 = existing.find(cam => cam.streamAlias === 'wansview_d1_2') || existing[1] || { name: 'Camera 2', location: '', model: 'D1', streamAlias: 'wansview_d1_2' };
  const hasSecond = existing.length !== 1;
  const renderSlot = (slot, index, alias) => {
    const stream = state.wansview.streams?.[alias];
    const statusNote = stream?.configured
      ? `<span class="status-badge ${stream.reachable ? 'online' : 'degraded'}"><span class="status-mark"></span>${stream.reachable ? `Saved &amp; reachable (${escape(stream.hostHint)})` : `Saved IP ${escape(stream.hostHint)} did not respond on Wi-Fi`}</span>`
      : '<span class="status-badge unknown"><span class="status-mark"></span>Not configured yet</span>';
    return `<div class="wansview-slot" data-slot="${index}">
      <div class="wansview-slot-head">
        <strong>Camera ${index}</strong>
        ${statusNote}
      </div>
      <div class="form-pair">
        <label>Camera name<input name="name_${index}" value="${escape(slot.name)}" placeholder="e.g. Front door" maxlength="80" ${index === 1 ? 'required autofocus' : ''}></label>
        <label>Location<input name="location_${index}" value="${escape(slot.location || '')}" placeholder="e.g. Entrance" maxlength="80"></label>
      </div>
      <label>RTSP stream URL from Wansview Cloud
        <div class="password-input-wrap">
          <input name="rtsp_${index}" type="password" autocomplete="off" spellcheck="false" placeholder="${stream?.configured ? 'Leave blank to keep saved URL, or paste updated rtsp://…' : 'rtsp://local-user:password@192.168.1.XX:554/live/ch0'}" maxlength="2048" ${!stream?.configured && index === 1 ? 'required' : ''}>
          <button class="password-toggle" type="button" data-action="toggle-password" aria-label="Show RTSP URL" aria-pressed="false" title="Show RTSP URL">${icon('eye')}</button>
        </div>
        <small>In Wansview Cloud: Camera Settings → Local Application → RTSP → copy URL. Stored privately on the host server.</small>
      </label>
    </div>`;
  };
  openModal('Connect Wansview cameras', `<form id="wansview-connect-form">
    <p class="dialog-description">Paste the local RTSP stream address generated by the Wansview Cloud app on your phone. Credentials are saved only in protected server files and hot-reloaded immediately.</p>
    ${renderSlot(slot1, 1, 'wansview_d1_1')}
    <label class="checkbox-field"><input type="checkbox" name="includeSecond" id="wansview-include-second" ${hasSecond ? 'checked' : ''}><span>Include second Wansview D1 camera</span></label>
    <div id="wansview-second-wrap" ${hasSecond ? '' : 'hidden'}>${renderSlot(slot2, 2, 'wansview_d1_2')}</div>
    <p class="form-error" role="alert" hidden></p>
    <div class="dialog-actions">${button('Cancel', 'close-dialog', 'secondary', '', 'type="button"')}${button('Save & check Wi-Fi', 'submit', 'primary', 'check', 'type="submit"')}</div>
  </form>`, true);
}
function cameraForm(camera = {}) {
  if (!state.meta.cameraAliases.length || !state.meta.gatewayConfigured) { openWansviewModal(); return; }
  openModal(camera.id ? 'Edit camera' : 'Add a camera', `<form id="camera-form" data-id="${camera.id || ''}"><label>Camera name<input name="name" value="${escape(camera.name || '')}" placeholder="e.g. Front door" maxlength="80" required autofocus></label><div class="form-pair"><label>Camera provider<select name="provider">${Object.entries(cameraProviders).map(([value, label]) => `<option value="${value}" ${(camera.provider || 'generic') === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label><label>Model<input name="model" value="${escape(camera.model || '')}" placeholder="Model shown in the vendor app" maxlength="80"></label></div><label>Location<input name="location" value="${escape(camera.location || '')}" placeholder="e.g. Entrance" maxlength="80"></label><label>Configured source<select name="streamAlias">${state.meta.cameraAliases.map(alias => `<option ${camera.streamAlias === alias ? 'selected' : ''}>${escape(alias)}</option>`).join('')}</select></label><label class="checkbox-field"><input type="checkbox" name="enabled" ${camera.enabled !== false ? 'checked' : ''}><span>Enable this camera in the dashboard</span></label><p class="form-error" role="alert" hidden></p><div class="dialog-actions">${button('Cancel', 'close-dialog', 'secondary', '', 'type="button"')}${button('Save camera', 'submit', 'primary', 'check', 'type="submit"')}</div></form>`);
}
async function saveForm(form, action) {
  const submit = form.querySelector('[type="submit"]'); const error = form.querySelector('.form-error');
  if (submit) submit.disabled = true; if (error) error.hidden = true;
  try { await action(new FormData(form)); }
  catch (cause) {
    if (cause.retryAfter) startLockoutCountdown(cause.retryAfter);
    else if (error) { error.textContent = cause.message; error.hidden = false; }
    else toast(cause.message);
  } finally {
    if (submit?.isConnected && !(form.id === 'login-form' && state.authStatus.retryAfter > 0)) submit.disabled = false;
  }
}
async function reload(message) { await loadData(); render(); if (message) toast(message); }

document.addEventListener('click', async event => {
  const routeLink = event.target.closest('a[data-route]');
  if (routeLink && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); const url = new URL(routeLink.href); navigate(filePreview ? url.hash.slice(1) || '/' : url.pathname.replace(/^\/preview/, '') || '/'); return; }
  const target = event.target.closest('[data-action]');
  if (!target || target.disabled) return;
  const action = target.dataset.action; const id = target.dataset.id;
  try {
    if (action === 'close-dialog') dialog.close();
    if (action === 'toggle-password') {
      const wrap = target.closest('.password-input-wrap'); const input = wrap?.querySelector('input');
      if (input) {
        const reveal = input.type === 'password';
        input.type = reveal ? 'text' : 'password';
        target.setAttribute('aria-pressed', String(reveal));
        target.setAttribute('aria-label', reveal ? 'Hide value' : 'Show value');
        target.setAttribute('title', reveal ? 'Hide value' : 'Show value');
        target.innerHTML = icon(reveal ? 'eyeOff' : 'eye');
      }
      return;
    }
    if (action === 'open-wansview-connect') { openWansviewModal(); return; }
    if (action === 'probe-wansview') {
      target.disabled = true;
      await refreshWansviewStatus(true);
      const list = Object.values(state.wansview.streams || {});
      const ok = list.filter(item => item.reachable).length;
      toast(list.length ? `Wi-Fi check complete: ${ok} of ${list.length} Wansview camera${list.length === 1 ? '' : 's'} reachable.` : 'No Wansview RTSP streams configured yet.');
      return;
    }
    if (action === 'fullscreen-camera') {
      const card = document.querySelector(`[data-camera-card="${id}"]`);
      const frame = card?.querySelector('video:not([hidden])') || card?.querySelector('.camera-frame');
      if (frame?.requestFullscreen) await frame.requestFullscreen();
      return;
    }
    if (action === 'passkey-login') {
      target.disabled = true;
      const errorEl = document.querySelector('[data-login-error]');
      if (errorEl) errorEl.hidden = true;
      try {
        const remember = Boolean(document.querySelector('#login-form input[name="remember"]')?.checked ?? true);
        const options = await api('/auth/passkeys/login/options', { method: 'POST' });
        const credential = await getPasskeyAssertion(options.publicKey);
        const response = await api('/auth/passkeys/login/verify', { method: 'POST', body: { challengeId: options.challengeId, credential, remember } });
        state.user = response.user; state.csrf = response.csrf; await loadData(); history.replaceState({}, '', '/'); render();
      } catch (cause) {
        if (errorEl) { errorEl.textContent = cause.message; errorEl.hidden = false; } else toast(cause.message);
      } finally { if (target.isConnected) target.disabled = false; }
      return;
    }
    if (action === 'open-add-passkey') openPasskeyModal(false);
    if (action === 'delete-passkey') {
      openModal('Remove this passkey?', `<p class="dialog-description">Remove <strong>${escape(target.dataset.name || 'this passkey')}</strong>? You will still be able to sign in with your password.</p><div class="dialog-actions">${button('Keep passkey', 'close-dialog')}${button('Remove passkey', 'confirm-delete-passkey', 'danger', 'trash', `data-id="${escape(id)}"`)}</div>`);
    }
    if (action === 'confirm-delete-passkey') { await api(`/auth/passkeys/${id}`, { method: 'DELETE' }); dialog.close(); await reload('Passkey removed.'); }
    if (action === 'revoke-session') { await api(`/auth/sessions/${id}`, { method: 'DELETE' }); await reload('Remote session ended.'); }
    if (action === 'revoke-other-sessions') { await api('/auth/sessions/revoke-others', { method: 'POST' }); await reload('Signed out other devices.'); }
    if (action === 'preview-info') openModal('Your private dashboard is ready.', '<div class="guide-content"><p>To use persistent settings, open Terminal in the project folder and run <code>npm run start:local</code> (or double-click <code>Start-Dashboard.command</code>).</p><p>Then open <code>http://localhost:4173</code> and enter the one-time setup code shown in Terminal to claim your owner account and optionally add Touch ID.</p><div class="dialog-actions">' + button('Got it', 'close-dialog', 'primary') + '</div></div>');
    if (action === 'add-service') serviceForm();
    if (action === 'add-jellyfin') serviceForm({ name: 'Jellyfin', category: 'media', icon: 'jellyfin', description: 'Movies, shows, and music at home.', favorite: true });
    if (action === 'add-server') serviceForm({ category: 'servers', icon: 'server' });
    if (action === 'add-media') serviceForm({ category: 'media', icon: 'music' });
    if (action === 'edit-service') serviceForm(state.services.find(service => service.id === id));
    if (action === 'camera-guide') cameraGuide();
    if (action === 'provider-guide' && ['wansview', 'wyze'].includes(target.dataset.provider)) cameraGuide(target.dataset.provider);
    if (action === 'add-camera') cameraForm();
    if (action === 'edit-camera') cameraForm(state.cameras.find(camera => camera.id === id));
    if (action === 'profile') { state.settingsTab = 'general'; navigate('/settings'); }
    if (action === 'settings-tab') { state.settingsTab = target.dataset.tab; render(); }
    if (action === 'search') { navigate('/services'); document.querySelector('#catalog-search').focus(); }
    if (action === 'clear-search' || action === 'reset-filter') { state.query = ''; state.filter = 'all'; render(); document.querySelector('#catalog-search')?.focus(); }
    if (action === 'filter') { state.filter = target.dataset.filter; render(); }
    if (action === 'favorite') { const item = state.services.find(service => service.id === id); await api(`/services/${id}`, { method: 'PATCH', body: { favorite: !item.favorite } }); await reload(); }
    if (action === 'reload') await reload('Connection restored.');
    if (action === 'logout') { stopPlayers(); await api('/auth/logout', { method: 'POST' }); state.user = null; state.services = []; state.cameras = []; state.csrf = ''; history.replaceState({}, '', '/login'); await refreshAuthStatus(); renderLogin(); }
    if (action === 'delete-service' || action === 'delete-camera') {
      const kind = action === 'delete-service' ? 'services' : 'cameras'; const item = state[kind].find(item => item.id === id);
      openModal('Remove this dashboard entry?', `<p class="dialog-description">Remove <strong>${escape(item.name)}</strong> from your dashboard? The underlying application or camera will not be changed.</p><div class="dialog-actions">${button('Keep entry', 'close-dialog')}${button('Remove entry', 'confirm-delete', 'danger', 'trash', `data-id="${id}" data-kind="${kind}"`)}</div>`);
    }
    if (action === 'confirm-delete') { await api(`/${target.dataset.kind}/${id}`, { method: 'DELETE' }); dialog.close(); await reload('Dashboard entry removed.'); }
    if (action === 'move-up' || action === 'move-down') {
      const index = state.services.findIndex(service => service.id === id); const other = index + (action === 'move-up' ? -1 : 1);
      const reordered = [...state.services]; [reordered[index], reordered[other]] = [reordered[other], reordered[index]];
      for (let index = 0; index < reordered.length; index++) await api(`/services/${reordered[index].id}`, { method: 'PATCH', body: { sortOrder: index * 10 } });
      await reload('Application order saved.');
    }
    if (action === 'check-service') { target.disabled = true; await api(`/services/${id}/check`, { method: 'POST' }); await reload('Service check finished.'); }
    if (action === 'export') {
      const data = await api('/config/export'); const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const download = document.createElement('a'); download.href = url; download.download = 'home-dashboard.json'; download.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); toast('Configuration exported. Keep it private: it contains application addresses.');
    }
    if (action === 'start-camera') await playCamera(id, target);
    if (action === 'stop-camera') stopCamera(id);
    if (action === 'confirm-import') {
      await api('/config/import', { method: 'POST', body: state.pendingImport }); delete state.pendingImport; dialog.close(); await reload('Configuration restored.');
    }
  } catch (cause) { if (target.isConnected) target.disabled = false; toast(cause.message); }
});
document.addEventListener('input', event => {
  if (event.target.id === 'catalog-search') { state.query = event.target.value; document.querySelector('#catalog-results').innerHTML = serviceResults(); }
  if (event.target.hasAttribute?.('data-password-metered')) {
    const form = event.target.closest('form');
    const meter = event.target.closest('.field-group')?.querySelector('[data-strength-meter]');
    if (meter) {
      const username = form?.querySelector('input[name="username"]')?.value || state.user?.username || '';
      const result = evaluatePassword(event.target.value, username);
      meter.dataset.score = String(result.score);
      meter.dataset.tone = result.tone;
      const label = meter.querySelector('[data-strength-label]');
      if (label) label.textContent = result.label;
    }
  }
});
function syncCapsLock(event) {
  if (typeof event.getModifierState !== 'function') return;
  const active = event.getModifierState('CapsLock');
  document.querySelectorAll('[data-caps-warning]').forEach(el => { el.hidden = !active; });
}
document.addEventListener('keyup', syncCapsLock);
document.addEventListener('submit', event => {
  event.preventDefault(); const form = event.target;
  if (form.id === 'wansview-connect-form') void saveForm(form, async data => {
    const cameras = [{
      alias: 'wansview_d1_1',
      name: String(data.get('name_1') || 'Wansview D1 1'),
      location: String(data.get('location_1') || ''),
      model: 'D1',
      rtspUrl: String(data.get('rtsp_1') || ''),
    }];
    if (data.has('includeSecond')) {
      cameras.push({
        alias: 'wansview_d1_2',
        name: String(data.get('name_2') || 'Wansview D1 2'),
        location: String(data.get('location_2') || ''),
        model: 'D1',
        rtspUrl: String(data.get('rtsp_2') || ''),
      });
    }
    const res = await api('/cameras/wansview/connect', { method: 'POST', body: { cameras } });
    state.wansview = { ...res.wansview, checking: false };
    dialog.close();
    await loadData();
    render();
    const unreachable = cameras.map(item => state.wansview.streams?.[item.alias]).filter(item => item && !item.reachable);
    toast(unreachable.length
      ? `Saved! Note: ${unreachable.map(i => i.hostHint).join(', ')} did not answer on Wi-Fi yet.`
      : 'Wansview cameras connected! Press View camera to watch live.');
  });
  if (form.id === 'setup-form') void saveForm(form, async data => {
    const password = String(data.get('password') || '');
    if (password !== String(data.get('confirmPassword') || '')) throw new Error('Passwords did not match.');
    const response = await api('/auth/setup', {
      method: 'POST',
      body: { setupCode: String(data.get('setupCode') || ''), username: String(data.get('username') || ''), password, remember: data.has('remember') },
    });
    state.user = response.user; state.csrf = response.csrf;
    state.authStatus = { initialized: true, passkeysAvailable: false, setupLocked: false, retryAfter: 0 };
    await loadData(); history.replaceState({}, '', '/'); render();
    if (browserSupportsPasskeys()) openPasskeyModal(true);
    else toast('Owner account ready. Welcome home.');
  });
  if (form.id === 'login-form') void saveForm(form, async data => {
    const response = await api('/auth/login', {
      method: 'POST',
      body: { username: String(data.get('username') || ''), password: String(data.get('password') || ''), remember: data.has('remember') },
    });
    state.user = response.user; state.csrf = response.csrf; await loadData(); history.replaceState({}, '', '/'); render();
  });
  if (form.id === 'passkey-register-form') void saveForm(form, async data => {
    const fresh = form.dataset.fresh === '1';
    const options = await api('/auth/passkeys/register/options', {
      method: 'POST',
      body: { password: fresh ? '' : String(data.get('password') || '') },
    });
    const credential = await createPasskeyCredential(options.publicKey);
    await api('/auth/passkeys/register/verify', {
      method: 'POST',
      body: { challengeId: options.challengeId, name: String(data.get('name') || defaultPasskeyName()), credential },
    });
    state.authStatus.passkeysAvailable = true;
    dialog.close(); await reload('Passkey registered. Touch ID sign-in is ready.');
  });
  if (form.id === 'password-form') void saveForm(form, async data => {
    const newPassword = String(data.get('newPassword') || '');
    if (newPassword !== String(data.get('confirmPassword') || '')) throw new Error('New passwords did not match.');
    const result = await api('/auth/password', {
      method: 'POST',
      body: { currentPassword: String(data.get('currentPassword') || ''), newPassword },
    });
    state.csrf = result.csrf; form.reset(); await reload('Password updated and other sessions signed out.');
  });
  if (form.id === 'service-form') void saveForm(form, async data => {
    const body = Object.fromEntries(data); body.favorite = data.has('favorite'); body.checkEnabled = data.has('checkEnabled'); body.tags = String(data.get('tags')).split(',').map(tag => tag.trim()).filter(Boolean);
    const url = new URL(body.launchUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || [...url.searchParams.keys()].some(key => /key|token|password|secret|auth|credential/i.test(key))) throw new Error('Use an HTTP/HTTPS address without credentials or access tokens.');
    const id = form.dataset.id; body.sortOrder = id ? state.services.find(service => service.id === id).sortOrder : state.services.length * 10;
    if (body.tags.length > 8) throw new Error('Use up to eight tags.');
    await api(id ? `/services/${id}` : '/services', { method: id ? 'PATCH' : 'POST', body }); dialog.close(); await reload(id ? 'Application updated.' : preview ? 'Application added to this preview only.' : 'Application added.');
  });
  if (form.id === 'camera-form') void saveForm(form, async data => {
    const id = form.dataset.id; const body = { ...Object.fromEntries(data), enabled: data.has('enabled'), sortOrder: id ? state.cameras.find(camera => camera.id === id).sortOrder : state.cameras.length * 10 };
    await api(id ? `/cameras/${id}` : '/cameras', { method: id ? 'PATCH' : 'POST', body }); dialog.close(); await reload('Camera saved.');
  });
  if (form.id === 'preferences-form') void saveForm(form, async data => { await api('/preferences', { method: 'PATCH', body: { homeName: data.get('homeName'), displayName: data.get('displayName'), compact: data.has('compact') } }); await reload('Your preferences are saved.'); });
});
document.addEventListener('change', async event => {
  if (event.target.id === 'wansview-include-second') {
    const wrap = document.querySelector('#wansview-second-wrap');
    if (wrap) wrap.hidden = !event.target.checked;
    return;
  }
  if (event.target.id !== 'import-file' || !event.target.files?.[0]) return;
  try {
    const file = event.target.files[0]; if (file.size > 1024 * 1024) throw new Error('Choose a configuration file smaller than 1 MB.');
    const data = JSON.parse(await file.text()); const result = await api('/config/import/validate', { method: 'POST', body: data }); state.pendingImport = data;
    openModal('Restore this configuration?', `<div class="guide-content"><p>This replaces your current application catalog, camera display entries, and preferences with <strong>${result.services} apps and ${result.cameras} cameras</strong>. Your login and protected server configuration stay unchanged.</p>${result.warnings.length ? `<ul>${result.warnings.map(message => `<li>${escape(message)}</li>`).join('')}</ul>` : ''}<p>Export your current configuration first if you want to keep a copy.</p></div><div class="dialog-actions">${button('Cancel', 'close-dialog')}${button('Replace configuration', 'confirm-import', 'danger')}</div>`);
  } catch (cause) { toast(cause.message || 'Could not read this configuration.'); }
  finally { event.target.value = ''; }
});
async function playCamera(id, target) {
  const camera = state.cameras.find(camera => camera.id === id);
  if (!camera?.configured || !camera.enabled) { cameraGuide(); return; }
  if (players.size >= 4) { toast('Stop a camera before opening another. You can view up to four feeds.'); return; }
  if (players.has(id)) return;
  const card = document.querySelector(`[data-camera-card="${id}"]`); const video = card.querySelector('video');
  video.hidden = false; card.querySelector('.camera-placeholder').hidden = true; players.set(id, null);
  target.dataset.action = 'stop-camera'; target.innerHTML = `${icon('stop')}<span>Stop camera</span>`;
  const controller = await startPlayer(video, camera.playbackUrl, (status, message) => {
    card.querySelector('[data-camera-state]').textContent = status === 'error' ? 'Unavailable' : message;
    const error = card.querySelector('[data-camera-error]'); error.hidden = status !== 'error'; error.textContent = status === 'error' ? message : '';
    if (status === 'error') { players.delete(id); target.dataset.action = 'start-camera'; target.innerHTML = `${icon('refresh')}<span>Retry</span>`; }
  });
  if (players.has(id)) players.set(id, controller); else controller.destroy();
}
function stopCamera(id) {
  players.get(id)?.destroy(); players.delete(id);
  const card = document.querySelector(`[data-camera-card="${id}"]`); if (!card) return;
  card.querySelector('video').hidden = true; card.querySelector('.camera-placeholder').hidden = false; card.querySelector('[data-camera-state]').textContent = 'Stopped';
  const target = card.querySelector('[data-action="stop-camera"]'); if (target) { target.dataset.action = 'start-camera'; target.innerHTML = `${icon('play')}<span>View camera</span>`; }
}
window.addEventListener('popstate', () => { if (dialog.open) dialog.close(); render(); });
window.addEventListener('pagehide', stopPlayers);
document.addEventListener('visibilitychange', () => { clearTimeout(hiddenTimer); if (document.hidden) hiddenTimer = setTimeout(() => { for (const id of [...players.keys()]) stopCamera(id); }, 30_000); });
document.addEventListener('keydown', event => {
  syncCapsLock(event);
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && state.user && !dialog.open) { event.preventDefault(); navigate('/services'); document.querySelector('#catalog-search').focus(); }
});
setInterval(() => { document.querySelectorAll('[data-clock]').forEach(element => { element.textContent = clockText(); }); }, 1000);
setInterval(async () => {
  if (preview || !state.user || document.hidden || dialog.open) return;
  try {
    const data = await api('/status');
    for (const service of state.services) {
      service.status = data.statuses[service.id];
      document.querySelectorAll(`[data-status-id="${service.id}"]`).forEach(element => { element.outerHTML = statusBadge(service); });
      document.querySelectorAll(`[data-check-reason-id="${service.id}"]`).forEach(element => { element.textContent = statusReason(service); });
      document.querySelectorAll(`[data-last-check-id="${service.id}"]`).forEach(element => { element.textContent = service.status?.lastCheckedAt ? `Last checked ${new Date(service.status.lastCheckedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''; });
    }
  } catch { if (state.user) { state.error = 'Dashboard connection lost. Saved results may be out of date.'; if (page() !== '/cameras') render(); } }
}, 30_000);
async function boot() {
  if (page() === '/login' && !preview) { await refreshAuthStatus(); renderLogin(); return; }
  try { const result = await api('/auth/me'); state.user = result.user; state.csrf = result.csrf; await loadData(); render(); }
  catch (cause) { state.user = null; if (!preview) { history.replaceState({}, '', '/login'); await refreshAuthStatus(); } renderLogin(cause.message === 'Sign in to your dashboard.' ? '' : cause.message); }
}
void boot();
