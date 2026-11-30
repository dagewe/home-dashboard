import { icon } from './icons.js';

const secEscape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

export function browserSupportsPasskeys() {
  return Boolean(
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    window.PublicKeyCredential &&
    navigator.credentials?.create &&
    navigator.credentials?.get &&
    location.hostname !== '127.0.0.1' &&
    !location.hostname.startsWith('[')
  );
}

export function defaultPasskeyName() {
  const ua = navigator.userAgent || '';
  if (/iPhone/.test(ua)) return 'iPhone Passkey';
  if (/iPad/.test(ua)) return 'iPad Passkey';
  if (/Macintosh|Mac OS X/.test(ua)) return 'Mac Touch ID';
  if (/Android/.test(ua)) return 'Android Passkey';
  if (/Windows/.test(ua)) return 'Windows Hello';
  return 'Home Passkey';
}

export function b64urlToBytes(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToB64url(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function createPasskeyCredential(publicKeyOptions) {
  const options = {
    ...publicKeyOptions,
    challenge: b64urlToBytes(publicKeyOptions.challenge),
    user: { ...publicKeyOptions.user, id: b64urlToBytes(publicKeyOptions.user.id) },
    excludeCredentials: (publicKeyOptions.excludeCredentials || []).map(item => ({ ...item, id: b64urlToBytes(item.id) })),
  };
  let cred;
  try {
    cred = await navigator.credentials.create({ publicKey: options });
  } catch (error) {
    if (error?.name === 'InvalidStateError') throw new Error('A passkey for this device is already registered.');
    if (error?.name === 'NotAllowedError') throw new Error('Touch ID or passkey setup was cancelled.');
    throw new Error('Could not complete passkey registration in this browser.');
  }
  if (!cred) throw new Error('Passkey registration did not return a credential.');
  return {
    id: cred.id,
    rawId: bytesToB64url(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: bytesToB64url(cred.response.clientDataJSON),
      attestationObject: bytesToB64url(cred.response.attestationObject),
      transports: typeof cred.response.getTransports === 'function' ? cred.response.getTransports() : [],
    },
  };
}

export async function getPasskeyAssertion(publicKeyOptions) {
  const options = {
    ...publicKeyOptions,
    challenge: b64urlToBytes(publicKeyOptions.challenge),
    allowCredentials: (publicKeyOptions.allowCredentials || []).map(item => ({ ...item, id: b64urlToBytes(item.id) })),
  };
  let cred;
  try {
    cred = await navigator.credentials.get({ publicKey: options });
  } catch (error) {
    if (error?.name === 'NotAllowedError') throw new Error('Passkey sign-in was cancelled or timed out.');
    throw new Error('Could not complete passkey sign-in in this browser.');
  }
  if (!cred) throw new Error('No passkey was selected.');
  return {
    id: cred.id,
    rawId: bytesToB64url(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: bytesToB64url(cred.response.clientDataJSON),
      authenticatorData: bytesToB64url(cred.response.authenticatorData),
      signature: bytesToB64url(cred.response.signature),
      userHandle: cred.response.userHandle ? bytesToB64url(cred.response.userHandle) : null,
    },
  };
}

export function evaluatePassword(password = '', username = '') {
  if (!password) return { score: 0, label: '12+ characters required', tone: 'idle' };
  const weakSeq = ['1234567890', 'qwertyuiop', 'password123', 'letmein123', 'admin12345', 'welcome123'];
  const lower = password.toLowerCase();
  const cleanUser = String(username || '').trim().toLowerCase();
  if (password.length < 12) return { score: 1, label: `${12 - password.length} more character${12 - password.length === 1 ? '' : 's'} needed`, tone: 'weak' };
  if (new Set(password).size < 4 || weakSeq.some(seq => lower.includes(seq)) || (cleanUser.length >= 3 && lower.includes(cleanUser) && password.length < cleanUser.length + 10)) {
    return { score: 1, label: 'Avoid common sequences or your username', tone: 'weak' };
  }
  let classes = 0;
  if (/[a-z]/.test(password)) classes++;
  if (/[A-Z]/.test(password)) classes++;
  if (/\d/.test(password)) classes++;
  if (/[^A-Za-z0-9]/.test(password)) classes++;
  if (password.length >= 16 && classes >= 3) return { score: 4, label: 'Strong vault password', tone: 'strong' };
  if (password.length >= 14 || classes >= 3) return { score: 3, label: 'Good password strength', tone: 'good' };
  return { score: 2, label: 'Acceptable · add symbols or length for extra strength', tone: 'fair' };
}

export function passwordFieldHTML({ name, label, autocomplete, placeholder = '', withMeter = false }) {
  return `<div class="field-group"><label>${secEscape(label)}<div class="password-input-wrap"><input name="${secEscape(name)}" type="password" autocomplete="${secEscape(autocomplete)}" placeholder="${secEscape(placeholder)}" required minlength="${name === 'password' && autocomplete === 'current-password' ? 1 : 12}" maxlength="512" ${withMeter ? 'data-password-metered' : ''}><button class="password-toggle" type="button" data-action="toggle-password" aria-label="Show password" aria-pressed="false" title="Show password">${icon('eye')}</button></div></label>${withMeter ? '<div class="strength-meter" data-strength-meter><div class="strength-bars"><span></span><span></span><span></span><span></span></div><small data-strength-label>12+ characters required</small></div>' : ''}</div>`;
}

function secBtn(label, action, kind = 'secondary', symbol = '', extra = '') {
  return `<button class="button ${kind}" data-action="${action}" ${extra}>${symbol ? icon(symbol) : ''}<span>${label}</span></button>`;
}

export function renderAuthScreen({ authStatus, error = '', clockValue = '', previewAvailable = true }) {
  const initialized = authStatus?.initialized !== false;
  const passkeysAvailable = Boolean(authStatus?.passkeysAvailable);
  const setupLocked = Boolean(authStatus?.setupLocked);
  const retryAfter = Number(authStatus?.retryAfter || 0);
  const canUsePasskey = passkeysAvailable && browserSupportsPasskeys();
  const isLoopbackIp = typeof location !== 'undefined' && location.hostname === '127.0.0.1';
  const localhostHref = isLoopbackIp ? `${location.protocol}//localhost:${location.port || '4173'}${location.pathname}` : '';
  const now = new Date();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone.split('/').at(-1).replaceAll('_', ' ');

  const formCard = !initialized
    ? `<section class="card auth-form-card">
        <div class="auth-form-header">
          <span class="auth-badge peach-pill">${icon('key')}<span>First-time owner setup</span></span>
          <h1>Claim your home.</h1>
          <p>Enter the one-time setup code printed in your Terminal window, then choose your private owner username and password.</p>
        </div>
        ${setupLocked ? `<div class="auth-notice danger" role="alert">${icon('alert')}<div><strong>Setup code expired or locked.</strong><p>Restart the dashboard in Terminal to generate a fresh one-time setup code.</p></div></div>` : ''}
        ${isLoopbackIp ? `<div class="auth-notice">${icon('info')}<div><strong>Tip for Touch ID:</strong> Open <a href="${secEscape(localhostHref)}">localhost:${secEscape(location.port || '4173')}</a> so macOS Passkeys work right after setup.</div></div>` : ''}
        <form id="setup-form">
          <label>One-time Terminal setup code
            <input name="setupCode" class="mono-input" autocomplete="off" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX" maxlength="32" required ${setupLocked ? 'disabled' : 'autofocus'}>
            <small>Shown in the Terminal window running your dashboard. Permanently locks after use.</small>
          </label>
          <label>Owner username
            <input name="username" autocomplete="username" placeholder="e.g. admin" maxlength="80" required ${setupLocked ? 'disabled' : ''}>
          </label>
          ${passwordFieldHTML({ name: 'password', label: 'Create password', autocomplete: 'new-password', placeholder: 'At least 12 characters', withMeter: true })}
          ${passwordFieldHTML({ name: 'confirmPassword', label: 'Confirm password', autocomplete: 'new-password', placeholder: 'Re-enter your password' })}
          <p class="caps-warning" data-caps-warning hidden>${icon('alert')}<span>Caps Lock is on</span></p>
          <label class="checkbox-field"><input type="checkbox" name="remember" checked><span>Keep me signed in on this device for 7 days</span></label>
          <p class="form-error" role="alert" ${error ? '' : 'hidden'}>${secEscape(error)}</p>
          ${secBtn('Create owner account', 'submit', 'primary', 'shield', `type="submit" ${setupLocked ? 'disabled' : ''}`)}
        </form>
      </section>`
    : `<section class="card auth-form-card">
        <div class="auth-form-header">
          <p class="eyebrow">WELCOME BACK HOME</p>
          <h1>Sign in to continue.</h1>
          <p>Private access to your cameras, media, and home services.</p>
        </div>
        ${isLoopbackIp && passkeysAvailable ? `<div class="auth-notice">${icon('fingerprint')}<div><strong>Want Touch ID sign-in?</strong> Switch to <a href="${secEscape(localhostHref)}">localhost:${secEscape(location.port || '4173')}</a> to unlock Passkeys in this browser.</div></div>` : ''}
        ${canUsePasskey ? `<div class="passkey-Quick">${secBtn('Sign in with Passkey / Touch ID', 'passkey-login', 'primary passkey-cta', 'fingerprint', 'type="button"')}<div class="auth-divider"><span>or sign in with password</span></div></div>` : ''}
        <form id="login-form">
          <label>Username
            <input name="username" autocomplete="username webauthn" maxlength="80" required ${canUsePasskey ? '' : 'autofocus'}>
          </label>
          ${passwordFieldHTML({ name: 'password', label: 'Password', autocomplete: 'current-password' })}
          <p class="caps-warning" data-caps-warning hidden>${icon('alert')}<span>Caps Lock is on</span></p>
          <label class="checkbox-field"><input type="checkbox" name="remember" checked><span>Keep me signed in on this device for 7 days</span></label>
          <p class="form-error" role="alert" data-login-error ${error || retryAfter ? '' : 'hidden'}>${secEscape(retryAfter ? `Too many failed sign-in attempts. Try again in ${retryAfter}s.` : error)}</p>
          ${secBtn('Sign in', 'submit', canUsePasskey ? 'secondary' : 'primary', 'lock', `type="submit" ${retryAfter ? 'disabled' : ''}`)}
        </form>
        <details class="login-help">
          <summary>Locked out or resetting access?</summary>
          <p>On the host machine, run <code>npm run owner</code> inside the project folder to reset your owner login, clear passkeys, and revoke active sessions.</p>
        </details>
      </section>`;

  return `<main id="main" class="auth-shell">
    <header class="auth-topbar">
      <div class="login-brand">
        <span class="home-logo">${icon('home')}</span>
        <div>
          <strong>HOME DASHBOARD</strong>
          <small>Private local space</small>
        </div>
      </div>
      <span class="auth-status-chip">${icon('shield')}<span>${initialized ? (passkeysAvailable ? 'Passkey + Scrypt protected' : 'Owner protected') : 'Awaiting first-time setup'}</span></span>
    </header>

    <div class="auth-bento">
      <div class="auth-showcase">
        <section class="card auth-hero-card">
          <div class="card-heading">
            <div>
              <p class="eyebrow">PRIVATE HOME GATEWAY</p>
              <h2>Your home, locked to you.</h2>
            </div>
            <span class="round-icon">${icon('lock')}</span>
          </div>
          <div class="auth-orbit">
            <svg class="orbit-ring" viewBox="0 0 220 220" aria-hidden="true">
              <circle cx="110" cy="110" r="90" class="orbit-track"/>
              <circle cx="110" cy="110" r="90" class="orbit-accent"/>
              <circle cx="110" cy="110" r="70" class="orbit-inner"/>
              <circle cx="32" cy="65" r="5.5" class="orbit-dot"/>
            </svg>
            <div class="auth-orbit-core">
              <span class="auth-emblem">${icon(passkeysAvailable ? 'fingerprint' : 'shield')}</span>
              <strong>${initialized ? (passkeysAvailable ? 'TOUCH ID' : 'LOCKED') : 'SETUP'}</strong>
              <small>${initialized ? 'Private session vault' : 'One-time code required'}</small>
            </div>
          </div>
          <ul class="auth-pillars">
            <li><span class="pillar-icon">${icon('fingerprint')}</span><span>Biometric Passkey &amp; Touch ID support</span></li>
            <li><span class="pillar-icon">${icon('shield')}</span><span>Scrypt password vault &amp; brute-force cooldown</span></li>
            <li><span class="pillar-icon">${icon('camera')}</span><span>Authenticated camera &amp; catalog boundaries</span></li>
          </ul>
        </section>

        <div class="auth-mini-row">
          <section class="auth-mini mint">
            <div class="auth-mini-top">
              <span class="eyebrow">${passkeysAvailable ? 'BIOMETRIC READY' : initialized ? 'SINGLE OWNER' : 'SETUP GUARD'}</span>
              <span class="device-icon">${icon(passkeysAvailable ? 'key' : 'shield')}</span>
            </div>
            <strong>${passkeysAvailable ? 'Passkey active' : initialized ? 'No public sign-up' : 'Terminal verified'}</strong>
            <p>${passkeysAvailable ? 'Phishing-resistant hardware or Touch ID key enrolled.' : initialized ? 'Registration is permanently closed once claimed.' : 'Setup unlocks only with the local Terminal code.'}</p>
          </section>

          <section class="card auth-mini auth-clock-tile">
            <div class="auth-mini-top">
              <span class="eyebrow">AT HOME</span>
              <span class="round-icon">${icon(now.getHours() >= 6 && now.getHours() < 19 ? 'sun' : 'clock')}</span>
            </div>
            <div class="auth-clock-value" data-clock>${secEscape(clockValue)}</div>
            <p>${secEscape(now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }))} · ${secEscape(tz)}</p>
          </section>
        </div>
      </div>

      ${formCard}
    </div>

    <footer class="login-footer">
      <span>${icon('lock')} Hosted on your Mac · Zero cloud accounts or analytics</span>
      ${previewAvailable ? '<a href="/preview">Explore design preview</a>' : ''}
    </footer>
  </main>`;
}

const EVENT_LABELS = {
  owner_created: ['Owner account created', 'online'],
  owner_reset_cli: ['Owner credentials reset from Terminal', 'degraded'],
  login_passkey: ['Signed in with Passkey', 'online'],
  login_password: ['Signed in with password', 'online'],
  login_failed: ['Failed password sign-in', 'degraded'],
  login_locked: ['Temporary sign-in lockout triggered', 'offline'],
  passkey_added: ['Passkey registered', 'online'],
  passkey_removed: ['Passkey removed', 'degraded'],
  passkey_failed: ['Failed passkey verification', 'degraded'],
  passkey_stepup_failed: ['Failed password confirmation for passkey', 'degraded'],
  passkey_clone_blocked: ['Blocked suspicious passkey counter', 'offline'],
  password_changed: ['Owner password updated', 'online'],
  password_change_failed: ['Failed password change attempt', 'degraded'],
  logout: ['Signed out', 'unknown'],
  session_revoked: ['Remote session revoked', 'unknown'],
  sessions_revoked: ['Signed out other devices', 'online'],
  cameras_configured: ['Wansview camera streams updated', 'online'],
};

function formatDateTime(iso) {
  if (!iso) return 'Never used';
  const date = new Date(iso);
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function renderSecurityTab({ security, preview }) {
  const passkeys = security?.passkeys || [];
  const sessions = security?.sessions || [];
  const events = security?.events || [];
  const otherSessionCount = sessions.filter(item => !item.current).length;
  const passkeySupported = browserSupportsPasskeys();
  const isLoopbackIp = typeof location !== 'undefined' && location.hostname === '127.0.0.1';
  const localhostHref = isLoopbackIp ? `${location.protocol}//localhost:${location.port || '4173'}/settings` : '';

  return `<div class="security-bento">
    <section class="card settings-panel">
      <div class="panel-title inline">
        <div>
          <h2>Passkeys &amp; Touch ID</h2>
          <p>Sign in with Touch ID, Face ID, or a hardware security key without typing your password.</p>
        </div>
        ${secBtn('Add passkey', 'open-add-passkey', 'primary', 'fingerprint', preview || !passkeySupported ? 'disabled' : '')}
      </div>
      ${preview ? '<p class="small-note">Sign in to your private dashboard to enroll Touch ID and manage passkeys.</p>' : ''}
      ${!preview && isLoopbackIp ? `<div class="auth-notice">${icon('info')}<div>Open <a href="${secEscape(localhostHref)}">localhost:${secEscape(location.port || '4173')}</a> instead of <code>127.0.0.1</code> to enroll Touch ID in this browser.</div></div>` : ''}
      ${passkeys.length ? `<div class="settings-list">${passkeys.map(item => `<div class="settings-row">
        <span class="app-icon camera">${icon('fingerprint')}</span>
        <span class="row-title">
          <strong>${secEscape(item.name)} <span class="inline-chip">${item.backedUp ? 'Synced passkey' : 'Device-bound'}</span></strong>
          <small>Added ${secEscape(formatDateTime(item.createdAt))} · ${item.lastUsedAt ? `Last used ${secEscape(formatDateTime(item.lastUsedAt))}` : 'Not used yet'}</small>
        </span>
        <div class="row-actions">
          <button class="icon-button" type="button" aria-label="Remove ${secEscape(item.name)}" title="Remove passkey" data-action="delete-passkey" data-id="${secEscape(item.id)}" data-name="${secEscape(item.name)}">${icon('trash')}</button>
        </div>
      </div>`).join('')}</div>` : '<div class="inline-empty">No passkeys registered yet. Add Touch ID or a passkey on this device for one-tap sign-in.</div>'}
    </section>

    <section class="card settings-panel">
      <div class="panel-title">
        <h2>Change password</h2>
        <p>Updating your password rotates this session and signs out any other open browsers.</p>
      </div>
      <form id="password-form">
        ${passwordFieldHTML({ name: 'currentPassword', label: 'Current password', autocomplete: 'current-password' })}
        ${passwordFieldHTML({ name: 'newPassword', label: 'New password', autocomplete: 'new-password', placeholder: 'At least 12 characters', withMeter: true })}
        ${passwordFieldHTML({ name: 'confirmPassword', label: 'Confirm new password', autocomplete: 'new-password' })}
        <p class="form-error" role="alert" hidden></p>
        ${secBtn('Update password', 'submit', 'primary', 'check', `type="submit" ${preview ? 'disabled' : ''}`)}
      </form>
    </section>

    <section class="card settings-panel">
      <div class="panel-title inline">
        <div>
          <h2>Active sessions</h2>
          <p>Devices currently signed in to your home dashboard.</p>
        </div>
        ${secBtn('Sign out others', 'revoke-other-sessions', 'secondary', 'logout', preview || !otherSessionCount ? 'disabled' : '')}
      </div>
      ${sessions.length ? `<div class="settings-list">${sessions.map(item => `<div class="settings-row">
        <span class="app-icon">${icon('laptop')}</span>
        <span class="row-title">
          <strong>${secEscape(item.label)} ${item.current ? '<span class="inline-chip mint-chip">This browser</span>' : ''}</strong>
          <small>${item.authMethod === 'passkey' ? 'Passkey sign-in' : item.authMethod === 'setup' ? 'Initial setup' : 'Password sign-in'} · Active ${secEscape(formatDateTime(item.lastSeenAt))}</small>
        </span>
        <div class="row-actions">
          ${item.current ? '' : `<button class="icon-button" type="button" aria-label="Revoke ${secEscape(item.label)}" title="Revoke session" data-action="revoke-session" data-id="${secEscape(item.id)}">${icon('close')}</button>`}
        </div>
      </div>`).join('')}</div>` : '<div class="inline-empty">Sign in to view active device sessions.</div>'}
    </section>

    <section class="card settings-panel">
      <div class="panel-title">
        <h2>Recent security activity</h2>
        <p>Local sign-ins, failed attempts, and credential changes. Passwords and tokens are never logged.</p>
      </div>
      ${events.length ? `<div class="audit-list">${events.slice(0, 12).map(entry => {
        const [title, tone] = EVENT_LABELS[entry.event] || [entry.event, 'unknown'];
        return `<div class="audit-row">
          <span class="status-badge ${tone}"><span class="status-mark"></span>${secEscape(title)}</span>
          <small>${secEscape([entry.detail, formatDateTime(entry.createdAt)].filter(Boolean).join(' · '))}</small>
        </div>`;
      }).join('')}</div>` : '<div class="inline-empty">Security events will appear here once your private dashboard is active.</div>'}
    </section>
  </div>`;
}
