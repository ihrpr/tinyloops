/**
 * Passkey (WebAuthn) sign-in — dependency-free, WebCrypto only.
 *
 * A caregiver who joined by link has no Google account, and the
 * home-screen web app keeps its own cookie jar, so their join-link session
 * doesn't carry over. A passkey is OS-level (iCloud Keychain / Google
 * Password Manager), so it works across both — register once, sign back in
 * with Face ID anywhere. Google users may register one too.
 *
 * No CBOR/attestation parsing: registration trusts the browser's
 * AuthenticatorAttestationResponse.getPublicKey() (SPKI DER), which is fine
 * because we never rely on attestation — the credential is trusted exactly
 * as much as the session that registered it. We still verify challenge,
 * origin, rpIdHash and flags on both ceremonies, and login verifies the
 * assertion signature against the stored key.
 */

import { randomToken, sha256Hex, createSession, b64dec } from './auth.js';
import { UserFacingError } from './errors.js';

const CHAL_TTL_MS = 5 * 60 * 1000;
const MAX_PASSKEYS_PER_USER = 10;
const COSE_ES256 = -7;
const COSE_RS256 = -257;

// ---------- byte helpers ----------

const malformed = () => new UserFacingError('That passkey response is malformed.');

/** base64url → bytes; junk or a missing field is the client's fault (400),
 *  never a server error. */
export const b64urlDecode = (s) => {
  if (typeof s !== 'string') throw malformed();
  let b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  try {
    return Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  } catch {
    throw malformed();
  }
};

export const b64urlEncode = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function sha256Bytes(input) {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

/** WebAuthn ES256 signatures are DER SEQUENCE(r, s); WebCrypto wants raw
 *  r||s with each padded to 32 bytes. */
export function derToRaw(der) {
  const fail = () => { throw new UserFacingError('That passkey signature is malformed.'); };
  if (der.length < 8 || der[0] !== 0x30) fail();
  // P-256 signatures fit in one length byte; the declared length must cover
  // the rest of the blob exactly (no trailing bytes)
  if (der[1] & 0x80 || der[1] !== der.length - 2) fail();
  let i = 2;
  const readInt = () => {
    if (der[i++] !== 0x02) fail();
    let len = der[i++];
    let start = i;
    i += len;
    if (i > der.length) fail();
    // strip the sign-padding zero byte; then left-pad to 32
    while (len > 32 && der[start] === 0) { start++; len--; }
    if (len > 32) fail();
    const out = new Uint8Array(32);
    out.set(der.slice(start, start + len), 32 - len);
    return out;
  };
  const r = readInt();
  const s = readInt();
  if (i !== der.length) fail(); // both INTEGERs must consume the SEQUENCE
  const raw = new Uint8Array(64);
  raw.set(r); raw.set(s, 32);
  return raw;
}

// ---------- ceremony verification (pure — unit-tested) ----------

/** Shared checks for both ceremonies: clientDataJSON (type, challenge,
 *  origin) and authenticatorData (rpIdHash, user-present flag). Returns the
 *  raw authenticatorData bytes. NB the challenge check here is against the
 *  caller's `expect` — the anti-replay binding is takeChallenge() consuming
 *  the server-stored single-use challenge; don't remove either. */
async function verifyCeremony({ clientDataJSON, authenticatorData }, expect) {
  const clientBytes = b64urlDecode(clientDataJSON);
  let client;
  try {
    client = JSON.parse(new TextDecoder().decode(clientBytes));
  } catch {
    throw new UserFacingError('That passkey response is malformed.');
  }
  if (client.type !== expect.type) throw new UserFacingError('Wrong passkey ceremony type.');
  if (client.challenge !== expect.challenge) {
    throw new UserFacingError('The passkey challenge did not match — please try again.');
  }
  if (client.origin !== expect.origin) {
    throw new UserFacingError('That passkey response came from a different site.');
  }
  const authData = b64urlDecode(authenticatorData);
  if (authData.length < 37) throw new UserFacingError('That passkey response is malformed.');
  const rpIdHash = await sha256Bytes(expect.rpId);
  if (!rpIdHash.every((b, i) => authData[i] === b)) {
    throw new UserFacingError('That passkey belongs to a different site.');
  }
  if (!(authData[32] & 0x01)) { // UP: user presence
    throw new UserFacingError('The passkey was not confirmed on the device.');
  }
  // UV: user verification (Face ID, fingerprint, device PIN). A passkey is
  // a guest's ONLY sign-in factor, so a bare touch isn't enough.
  if (!(authData[32] & 0x04)) {
    throw new UserFacingError('The passkey needs your face, fingerprint or device PIN — ' +
      'please try again and confirm it.');
  }
  return { authData, clientBytes };
}

/** Verify a registration response; returns the row fields to store. */
export async function verifyRegistration(body, expect) {
  await verifyCeremony(body, { ...expect, type: 'webauthn.create' });
  const alg = Number(body.alg);
  if (alg !== COSE_ES256 && alg !== COSE_RS256) {
    throw new UserFacingError('This device offered an unsupported passkey type.');
  }
  const publicKey = String(body.publicKey || '');
  const credentialId = String(body.id || '');
  if (!credentialId || credentialId.length > 1024 || !publicKey || publicKey.length > 4096) {
    throw new UserFacingError('That passkey response is malformed.');
  }
  // import now to reject junk at registration time, not at first sign-in
  await importKey(publicKey, alg);
  return { credentialId, publicKey, alg };
}

async function importKey(publicKeyB64, alg) {
  try {
    const spki = b64dec(String(publicKeyB64));
    return await (alg === COSE_ES256
      ? crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
      : crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
  } catch {
    // not base64, not SPKI, or a key that doesn't match the claimed alg
    throw new UserFacingError('This device offered a passkey we can’t use.');
  }
}

/** Verify an assertion (login) against a stored credential row. Returns the
 *  authenticator's new signature counter. */
export async function verifyAssertion(body, row, expect) {
  const { authData, clientBytes } = await verifyCeremony(body, { ...expect, type: 'webauthn.get' });
  // resident-key sign-in always carries a userHandle — its absence is a
  // stripped response, not a legacy authenticator
  if (!body.userHandle || body.userHandle !== b64urlEncode(new TextEncoder().encode(row.user_id))) {
    throw new UserFacingError('That passkey belongs to a different account.');
  }
  // signed message = authenticatorData || SHA-256(clientDataJSON)
  const clientHash = await sha256Bytes(clientBytes);
  const signed = new Uint8Array(authData.length + clientHash.length);
  signed.set(authData); signed.set(clientHash, authData.length);
  const sigBytes = b64urlDecode(body.signature);
  const key = await importKey(row.public_key, row.alg);
  const ok = row.alg === COSE_ES256
    ? await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(sigBytes), signed)
    : await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sigBytes, signed);
  if (!ok) throw new UserFacingError('Passkey sign-in failed — please try again.');
  // clone detection: a counter that moved backwards means two authenticators
  // share the key (many platform passkeys always report 0, so only enforce
  // when the authenticator actually counts)
  const counter = new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0);
  if (counter !== 0 && counter <= row.counter) {
    throw new UserFacingError('This passkey could not be verified — register a new one.');
  }
  return counter;
}

// ---------- route handlers ----------

const rpId = (c) => new URL(c.req.url).hostname;
const origin = (c) => new URL(c.req.url).origin;

/** Issue a challenge and remember it SERVER-side (stored hashed, like
 *  sessions). It must live on the server: anything kept only in a cookie is
 *  chosen by the client, so a captured assertion could be replayed forever
 *  by pairing it with a matching hand-made cookie. A registration challenge
 *  is also bound to the user who asked for it. */
async function issueChallenge(c, purpose, userId = null) {
  const challenge = randomToken();
  const now = Date.now();
  await c.env.DB.batch([
    // opportunistic GC, as with sessions and join links
    c.env.DB.prepare('DELETE FROM webauthn_challenges WHERE expires_at < ?').bind(now),
    c.env.DB.prepare(
      `INSERT INTO webauthn_challenges (id, purpose, user_id, expires_at)
       VALUES (?, ?, ?, ?)`)
      .bind(await sha256Hex(challenge), purpose, userId, now + CHAL_TTL_MS),
  ]);
  return b64urlEncode(new TextEncoder().encode(challenge));
}

/** Consume the challenge the client answered: true only if we issued it,
 *  for this purpose (and user), it hasn't expired, and nobody has used it
 *  yet. The DELETE … RETURNING makes single use atomic. */
async function takeChallenge(c, purpose, clientChallenge, userId = null) {
  if (!clientChallenge) return false;
  let echoed;
  try {
    echoed = new TextDecoder().decode(b64urlDecode(clientChallenge));
  } catch {
    return false;
  }
  const row = await c.env.DB.prepare(
    `DELETE FROM webauthn_challenges
     WHERE id = ? AND purpose = ? AND user_id IS ? AND expires_at > ?
     RETURNING id`)
    .bind(await sha256Hex(echoed), purpose, userId, Date.now()).first();
  return Boolean(row);
}

/** POST /api/passkey/options (session required) — registration options. */
export async function registerOptions(c) {
  const user = c.get('user');
  return c.json({
    rp: { id: rpId(c), name: 'tinyloops' },
    user: {
      id: b64urlEncode(new TextEncoder().encode(user.id)),
      name: user.name || user.email || 'caregiver',
      displayName: user.name || user.email || 'caregiver',
    },
    challenge: await issueChallenge(c, 'register', user.id),
    pubKeyCredParams: [
      { type: 'public-key', alg: COSE_ES256 },
      { type: 'public-key', alg: COSE_RS256 },
    ],
    // resident key required: sign-in offers no username field to match on
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    timeout: 60000,
  });
}

/** The challenge string echoed inside a response's clientDataJSON, or null
 *  on junk input (never throws — malformed input is a user-facing 400). */
function echoedChallenge(body) {
  try {
    const client = JSON.parse(new TextDecoder().decode(b64urlDecode(body.clientDataJSON || '')));
    return typeof client.challenge === 'string' ? client.challenge : null;
  } catch {
    return null;
  }
}

/** POST /api/passkey/register (session required) — store the credential. */
export async function register(c) {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const challenge = echoedChallenge(body);
  if (!await takeChallenge(c, 'register', challenge, user.id)) {
    throw new UserFacingError('The passkey request expired — please try again.');
  }
  const { credentialId, publicKey, alg } = await verifyRegistration(body, {
    challenge, origin: origin(c), rpId: rpId(c),
  });
  const count = await c.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').bind(user.id).first();
  if (count.n >= MAX_PASSKEYS_PER_USER) {
    throw new UserFacingError('This account already has the maximum number of passkeys.');
  }
  // Never REPLACE across owners: credential ids arrive in the request body
  // and are not secrets, so an overwrite would let any signed-in user break
  // someone else's passkey. Re-registering your own credential id is fine.
  const existing = await c.env.DB.prepare(
    'SELECT user_id FROM passkeys WHERE credential_id = ?').bind(credentialId).first();
  if (existing && existing.user_id !== user.id) {
    throw new UserFacingError('That passkey is already registered to another account.');
  }
  if (existing) {
    await c.env.DB.prepare(
      'UPDATE passkeys SET public_key = ?, alg = ?, counter = 0, created_at = ? WHERE credential_id = ?')
      .bind(publicKey, alg, Date.now(), credentialId).run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO passkeys (credential_id, user_id, public_key, alg, counter, created_at)
       VALUES (?, ?, ?, ?, 0, ?)`)
      .bind(credentialId, user.id, publicKey, alg, Date.now()).run();
  }
  return c.json({ ok: true });
}

/** POST /auth/passkey/options (no session) — assertion options. */
export async function signInOptions(c) {
  return c.json({
    rpId: rpId(c),
    challenge: await issueChallenge(c, 'signin'),
    userVerification: 'required',
    timeout: 60000,
  });
}

/** POST /auth/passkey (no session) — verify the assertion, mint a session. */
export async function signIn(c) {
  const body = await c.req.json().catch(() => ({}));
  const challenge = echoedChallenge(body);
  if (!await takeChallenge(c, 'signin', challenge)) {
    throw new UserFacingError('The passkey request expired — please try again.');
  }
  // join users so a revoked caregiver's dangling credential can't sign in
  const row = await c.env.DB.prepare(
    `SELECT p.*, u.id AS uid FROM passkeys p JOIN users u ON u.id = p.user_id
     WHERE p.credential_id = ?`).bind(String(body.id || '')).first();
  if (!row) {
    throw new UserFacingError('This passkey is not registered here — ' +
      'sign in another way, or ask for a new invite link.');
  }
  const counter = await verifyAssertion(body, row, {
    challenge, origin: origin(c), rpId: rpId(c),
  });
  // conditional, so two racing sign-ins can't both pass the counter check
  const moved = await c.env.DB.prepare(
    'UPDATE passkeys SET counter = ? WHERE credential_id = ? AND (? = 0 OR counter < ?)')
    .bind(counter, row.credential_id, counter, counter).run();
  if (!moved.meta.changes) {
    throw new UserFacingError('This passkey could not be verified — register a new one.');
  }
  await createSession(c, row.user_id);
  return c.json({ ok: true });
}
