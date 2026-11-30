import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { AppError } from './validation.mjs';

const VALID_TRANSPORTS = new Set(['internal', 'hybrid', 'usb', 'nfc', 'ble']);
const ALLOWED_ALGS = new Set([-7, -8, -257]); // ES256 (P-256), EdDSA (Ed25519), RS256

export function fromBase64Url(value, label = 'credential data', maxBytes = 8192) {
  if (typeof value !== 'string' || !value.length || value.length > maxBytes * 2 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new AppError(400, 'INVALID_WEBAUTHN', `Invalid ${label}.`);
  }
  const bytes = Buffer.from(value, 'base64url');
  if (!bytes.length || bytes.length > maxBytes) throw new AppError(400, 'INVALID_WEBAUTHN', `Invalid ${label} length.`);
  return bytes;
}

export function decodeCBOR(buffer, start = 0, depth = 0) {
  if (depth > 6 || start >= buffer.length) throw new AppError(400, 'INVALID_CBOR', 'Unsupported authenticator data.');
  const initial = buffer[start];
  const major = initial >> 5;
  const info = initial & 0x1f;
  if (info === 31) throw new AppError(400, 'INVALID_CBOR', 'Indefinite CBOR lengths are not accepted.');
  let cursor = start + 1;
  let length = info;
  if (info === 24) { if (cursor + 1 > buffer.length) throw new AppError(400, 'INVALID_CBOR', 'Truncated CBOR.'); length = buffer[cursor++]; }
  else if (info === 25) { if (cursor + 2 > buffer.length) throw new AppError(400, 'INVALID_CBOR', 'Truncated CBOR.'); length = buffer.readUInt16BE(cursor); cursor += 2; }
  else if (info === 26) { if (cursor + 4 > buffer.length) throw new AppError(400, 'INVALID_CBOR', 'Truncated CBOR.'); length = buffer.readUInt32BE(cursor); cursor += 4; }
  else if (info > 26) throw new AppError(400, 'INVALID_CBOR', 'Unsupported CBOR integer size.');

  if (major === 0) return { value: length, offset: cursor };
  if (major === 1) return { value: -1 - length, offset: cursor };
  if (major === 2 || major === 3) {
    if (length > 16384 || cursor + length > buffer.length) throw new AppError(400, 'INVALID_CBOR', 'Oversized CBOR value.');
    const slice = buffer.subarray(cursor, cursor + length);
    return { value: major === 2 ? Buffer.from(slice) : slice.toString('utf8'), offset: cursor + length };
  }
  if (major === 4) {
    if (length > 64) throw new AppError(400, 'INVALID_CBOR', 'CBOR array too large.');
    const items = [];
    for (let i = 0; i < length; i++) {
      const next = decodeCBOR(buffer, cursor, depth + 1);
      items.push(next.value); cursor = next.offset;
    }
    return { value: items, offset: cursor };
  }
  if (major === 5) {
    if (length > 64) throw new AppError(400, 'INVALID_CBOR', 'CBOR map too large.');
    const map = new Map();
    for (let i = 0; i < length; i++) {
      const key = decodeCBOR(buffer, cursor, depth + 1);
      const val = decodeCBOR(buffer, key.offset, depth + 1);
      map.set(key.value, val.value); cursor = val.offset;
    }
    return { value: map, offset: cursor };
  }
  if (major === 7) {
    if (info === 20) return { value: false, offset: cursor };
    if (info === 21) return { value: true, offset: cursor };
    if (info === 22) return { value: null, offset: cursor };
  }
  throw new AppError(400, 'INVALID_CBOR', 'Unsupported CBOR type.');
}

function coseToPublicKey(cose) {
  if (!(cose instanceof Map)) throw new AppError(400, 'INVALID_COSE_KEY', 'Invalid passkey public key.');
  const kty = cose.get(1);
  const alg = cose.get(3);
  if (!ALLOWED_ALGS.has(alg)) throw new AppError(400, 'UNSUPPORTED_PASSKEY_ALG', 'Unsupported passkey algorithm.');
  let keyObject;
  try {
    if (alg === -7) {
      const crv = cose.get(-1); const x = cose.get(-2); const y = cose.get(-3);
      if (kty !== 2 || crv !== 1 || !Buffer.isBuffer(x) || x.length !== 32 || !Buffer.isBuffer(y) || y.length !== 32) throw new Error();
      keyObject = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: x.toString('base64url'), y: y.toString('base64url') }, format: 'jwk' });
    } else if (alg === -8) {
      const crv = cose.get(-1); const x = cose.get(-2);
      if (kty !== 1 || crv !== 6 || !Buffer.isBuffer(x) || x.length !== 32) throw new Error();
      keyObject = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: x.toString('base64url') }, format: 'jwk' });
    } else if (alg === -257) {
      const n = cose.get(-1); const e = cose.get(-2);
      if (kty !== 3 || !Buffer.isBuffer(n) || n.length < 256 || n.length > 1024 || !Buffer.isBuffer(e) || e.length < 1 || e.length > 8) throw new Error();
      keyObject = createPublicKey({ key: { kty: 'RSA', n: n.toString('base64url'), e: e.toString('base64url') }, format: 'jwk' });
    }
  } catch {
    throw new AppError(400, 'INVALID_COSE_KEY', 'Could not read passkey public key.');
  }
  return { algorithm: alg, publicKeySpki: keyObject.export({ type: 'spki', format: 'pem' }) };
}

function verifyClientData(rawBase64Url, expectedType, expectedChallenge, expectedOrigin) {
  const bytes = fromBase64Url(rawBase64Url, 'client data', 4096);
  let parsed;
  try { parsed = JSON.parse(bytes.toString('utf8')); } catch { throw new AppError(400, 'INVALID_CLIENT_DATA', 'Invalid WebAuthn client data.'); }
  if (!parsed || parsed.type !== expectedType || typeof parsed.challenge !== 'string' || parsed.origin !== expectedOrigin || parsed.crossOrigin === true) {
    throw new AppError(403, 'WEBAUTHN_REJECTED', 'Passkey verification failed for this address.');
  }
  const actual = Buffer.from(parsed.challenge);
  const expected = Buffer.from(expectedChallenge);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new AppError(403, 'WEBAUTHN_CHALLENGE_MISMATCH', 'Passkey challenge expired or did not match. Try again.');
  }
  return { bytes, hash: createHash('sha256').update(bytes).digest() };
}

function verifyRpAndFlags(authData, rpId, requireAttested = false) {
  if (!Buffer.isBuffer(authData) || authData.length < (requireAttested ? 56 : 37)) {
    throw new AppError(400, 'INVALID_AUTH_DATA', 'Invalid authenticator response.');
  }
  const expectedRpHash = createHash('sha256').update(rpId).digest();
  if (!timingSafeEqual(authData.subarray(0, 32), expectedRpHash)) {
    throw new AppError(403, 'WEBAUTHN_RP_MISMATCH', 'This passkey belongs to a different domain.');
  }
  const flags = authData[32];
  // Require both User Present (0x01) and User Verified / biometric / PIN (0x04).
  if ((flags & 0x01) === 0 || (flags & 0x04) === 0) {
    throw new AppError(403, 'WEBAUTHN_UV_REQUIRED', 'Biometric or device passcode verification is required.');
  }
  if (requireAttested && (flags & 0x40) === 0) {
    throw new AppError(400, 'INVALID_AUTH_DATA', 'Missing passkey credential data.');
  }
  return {
    flags,
    signCount: authData.readUInt32BE(33),
    backedUp: (flags & 0x10) !== 0,
    hasExtensions: (flags & 0x80) !== 0,
  };
}

export function rpIdFromOrigin(origin) {
  const hostname = new URL(origin).hostname;
  if (!hostname || hostname === '127.0.0.1' || hostname.startsWith('[')) {
    throw new AppError(400, 'WEBAUTHN_DOMAIN_REQUIRED', 'Open the dashboard using localhost or your HTTPS domain to use Passkeys and Touch ID.');
  }
  return hostname;
}

export class WebAuthnChallenges {
  constructor(clock = () => Date.now()) {
    this.clock = clock;
    this.pending = new Map();
  }
  issue(type, userId = null) {
    const now = this.clock();
    for (const [id, entry] of this.pending) if (entry.expiresAt <= now) this.pending.delete(id);
    if (this.pending.size >= 32) {
      const oldest = this.pending.keys().next().value;
      if (oldest) this.pending.delete(oldest);
    }
    const challengeId = randomBytes(16).toString('hex');
    const challenge = randomBytes(32).toString('base64url');
    this.pending.set(challengeId, { type, userId, challenge, expiresAt: now + 5 * 60_000 });
    return { challengeId, challenge };
  }
  consume(challengeId, expectedType, expectedUserId = null) {
    const now = this.clock();
    if (typeof challengeId !== 'string' || !/^[a-f0-9]{32}$/.test(challengeId)) {
      throw new AppError(400, 'INVALID_CHALLENGE', 'Passkey session expired. Try again.');
    }
    const entry = this.pending.get(challengeId);
    this.pending.delete(challengeId); // Always single-use to prevent replay.
    if (!entry || entry.expiresAt <= now || entry.type !== expectedType || (expectedUserId && entry.userId !== expectedUserId)) {
      throw new AppError(403, 'CHALLENGE_EXPIRED', 'Passkey prompt expired. Please try again.');
    }
    return entry.challenge;
  }
}

export function registrationOptions({ owner, existingPasskeys, rpName, origin, challenges }) {
  const rpId = rpIdFromOrigin(origin);
  const { challengeId, challenge } = challenges.issue('create', owner.id);
  return {
    challengeId,
    publicKey: {
      rp: { id: rpId, name: rpName || 'Home Dashboard' },
      user: {
        id: Buffer.from(owner.id, 'utf8').toString('base64url'),
        name: owner.username,
        displayName: owner.username,
      },
      challenge,
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -8 },
        { type: 'public-key', alg: -257 },
      ],
      timeout: 60_000,
      attestation: 'none',
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'required',
      },
      excludeCredentials: existingPasskeys.map(item => ({
        type: 'public-key',
        id: item.credentialId,
        transports: item.transports,
      })),
    },
  };
}

export function verifyRegistration({ credential, expectedChallenge, origin }) {
  const rpId = rpIdFromOrigin(origin);
  if (!credential || typeof credential !== 'object' || credential.type !== 'public-key' || !credential.response || typeof credential.response !== 'object') {
    throw new AppError(400, 'INVALID_WEBAUTHN', 'Invalid passkey registration payload.');
  }
  const rawId = fromBase64Url(credential.rawId || credential.id, 'credential ID', 512);
  const credentialId = rawId.toString('base64url');
  if (credential.id !== credentialId) throw new AppError(400, 'INVALID_WEBAUTHN', 'Mismatched passkey identifier.');
  verifyClientData(credential.response.clientDataJSON, 'webauthn.create', expectedChallenge, origin);

  const attestationBytes = fromBase64Url(credential.response.attestationObject, 'attestation object', 16384);
  const decoded = decodeCBOR(attestationBytes);
  if (decoded.offset !== attestationBytes.length || !(decoded.value instanceof Map)) {
    throw new AppError(400, 'INVALID_WEBAUTHN', 'Malformed attestation object.');
  }
  const authData = decoded.value.get('authData');
  const { signCount, backedUp, hasExtensions } = verifyRpAndFlags(authData, rpId, true);
  const credLen = authData.readUInt16BE(53);
  if (credLen < 16 || credLen > 512 || 55 + credLen >= authData.length) {
    throw new AppError(400, 'INVALID_WEBAUTHN', 'Invalid attested credential length.');
  }
  const attestedId = authData.subarray(55, 55 + credLen);
  if (attestedId.length !== rawId.length || !timingSafeEqual(attestedId, rawId)) {
    throw new AppError(400, 'INVALID_WEBAUTHN', 'Attested credential ID mismatch.');
  }
  const coseDecoded = decodeCBOR(authData, 55 + credLen);
  if (hasExtensions) {
    const ext = decodeCBOR(authData, coseDecoded.offset);
    if (ext.offset !== authData.length) throw new AppError(400, 'INVALID_WEBAUTHN', 'Trailing authenticator bytes.');
  } else if (coseDecoded.offset !== authData.length) {
    throw new AppError(400, 'INVALID_WEBAUTHN', 'Trailing authenticator bytes.');
  }
  const { algorithm, publicKeySpki } = coseToPublicKey(coseDecoded.value);
  const transports = Array.isArray(credential.response.transports)
    ? credential.response.transports.filter(item => typeof item === 'string' && VALID_TRANSPORTS.has(item)).slice(0, 5)
    : [];
  return { credentialId, publicKeySpki, algorithm, signCount, backedUp, transports };
}

export function authenticationOptions({ passkeys, origin, challenges }) {
  const rpId = rpIdFromOrigin(origin);
  if (!passkeys.length) throw new AppError(404, 'NO_PASSKEYS', 'No passkeys are registered yet. Sign in with your password first.');
  const { challengeId, challenge } = challenges.issue('get');
  return {
    challengeId,
    publicKey: {
      rpId,
      challenge,
      timeout: 60_000,
      userVerification: 'required',
      allowCredentials: passkeys.map(item => ({
        type: 'public-key',
        id: item.credentialId,
        ...(item.transports?.length ? { transports: item.transports } : {}),
      })),
    },
  };
}

export function verifyAuthentication({ assertion, lookupPasskey, owner, expectedChallenge, origin }) {
  const rpId = rpIdFromOrigin(origin);
  if (!assertion || typeof assertion !== 'object' || assertion.type !== 'public-key' || !assertion.response || typeof assertion.response !== 'object') {
    throw new AppError(400, 'INVALID_WEBAUTHN', 'Invalid passkey sign-in payload.');
  }
  const rawId = fromBase64Url(assertion.rawId || assertion.id, 'credential ID', 512);
  const credentialId = rawId.toString('base64url');
  const stored = lookupPasskey(credentialId);
  if (!stored || stored.userId !== owner?.id) {
    throw new AppError(401, 'PASSKEY_UNKNOWN', 'This passkey is not recognized by your dashboard.');
  }
  if (assertion.response.userHandle) {
    const handle = fromBase64Url(assertion.response.userHandle, 'user handle', 128).toString('utf8');
    if (handle !== owner.id) throw new AppError(401, 'PASSKEY_UNKNOWN', 'Passkey account mismatch.');
  }
  const clientData = verifyClientData(assertion.response.clientDataJSON, 'webauthn.get', expectedChallenge, origin);
  const authData = fromBase64Url(assertion.response.authenticatorData, 'authenticator data', 4096);
  const { signCount } = verifyRpAndFlags(authData, rpId, false);
  const signature = fromBase64Url(assertion.response.signature, 'signature', 1024);
  const signedBytes = Buffer.concat([authData, clientData.hash]);
  const keyObject = createPublicKey(stored.publicKeySpki);
  const digestAlg = stored.algorithm === -8 ? null : 'sha256';
  if (!ALLOWED_ALGS.has(stored.algorithm) || !verify(digestAlg, signedBytes, keyObject, signature)) {
    throw new AppError(401, 'PASSKEY_INVALID_SIGNATURE', 'Passkey verification failed.');
  }
  if ((stored.signCount > 0 || signCount > 0) && signCount <= stored.signCount) {
    throw new AppError(403, 'PASSKEY_CLONE_DETECTED', 'Passkey counter anomaly detected. Sign in with your password and replace this passkey.');
  }
  return { passkey: stored, signCount };
}
