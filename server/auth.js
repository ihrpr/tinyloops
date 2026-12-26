/**
 * Google sign-in (authorization-code flow) and cookie sessions.
 *
 * The server keeps each user's refresh token, AES-GCM-encrypted with
 * TOKEN_ENC_KEY, and silently mints short-lived access tokens from it. The
 * browser never receives the refresh token; the only Google token it ever
 * sees is a short-lived, drive.file-scoped access token handed to the Google
 * Picker for one picking session (via /api/picker-config). The session
 * cookie is httpOnly with a rolling ~90-day expiry, so signing in is a
 * once-per-device event.
 */

import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { MS_PER_DAY, MS_PER_HOUR } from './time.js';
import { UserFacingError } from './errors.js';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/drive.file',
].join(' ');

const STATE_COOKIE = 'tl.state';
const PKCE_COOKIE = 'tl.pkce';
const NEXT_COOKIE = 'tl.next';
// The only place sign-in may land besides '/': a caregiver join page. Never
// an open redirect — the path is validated on write AND read.
const NEXT_RE = /^\/join\/[a-f0-9]{64}$/;
const SESSION_DAYS = 90;
const SESSION_ROLL_INTERVAL_MS = MS_PER_HOUR; // don't roll the expiry more than hourly
const STATE_MAX_AGE_S = 600;                  // OAuth state cookie lifetime
const TOKEN_EXPIRY_SKEW_S = 60;               // treat tokens as expiring this early (clock skew)

// ---------- small crypto helpers (WebCrypto, no dependencies) ----------

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
export const b64dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

export function randomToken() {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

/** Decode a JWT's payload (no signature check — see callback). Returns the
 *  claims object, or null if the token is malformed. */
function decodeJwtPayload(jwt) {
  try {
    let b64u = String(jwt).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64u.length % 4) b64u += '='; // restore stripped base64 padding
    return JSON.parse(new TextDecoder().decode(b64dec(b64u)));
  } catch {
    return null;
  }
}

export async function sha256Hex(s) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return hex(digest);
}

/** base64url(SHA-256(s)) — the S256 PKCE code challenge. */
async function sha256B64Url(s) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return b64(digest).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ---------- token encryption ----------
//
// Stored Google tokens are AES-256-GCM encrypted. Format (v2):
//   v2.<kid>.<base64(iv ‖ ciphertext ‖ tag)>
// - kid: first 8 hex chars of SHA-256(key), naming the key that sealed it,
//   so TOKEN_ENC_KEY can be rotated: the new key encrypts, and keys listed
//   in TOKEN_ENC_KEYS_OLD (comma-separated) still decrypt. Anything read
//   with an old key (or in the legacy format) is re-sealed with the current
//   key on use; once that has happened for everyone, drop the old key.
// - AAD binds each blob to its user and kind ('refresh' | 'access'), so a
//   ciphertext copied into another user's row or column won't decrypt.
// Legacy blobs (plain base64, no AAD) from before v2 are still read.

const keyCache = new Map(); // base64 key → Promise<{ kid, key }>

function importTokenKey(b64key) {
  let entry = keyCache.get(b64key);
  if (!entry) {
    entry = (async () => {
      if (!b64key) throw new Error('TOKEN_ENC_KEY is not set');
      const raw = b64dec(b64key);
      if (raw.length !== 32) {
        // Fail loudly on a misconfigured key rather than silently running
        // AES-128 (importKey also accepts 16/24 bytes).
        throw new Error('TOKEN_ENC_KEY must be 32 bytes (base64 of `openssl rand -base64 32`)');
      }
      const kid = hex((await crypto.subtle.digest('SHA-256', raw)).slice(0, 4));
      const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
      return { kid, key };
    })();
    keyCache.set(b64key, entry);
    entry.catch(() => keyCache.delete(b64key));
  }
  return entry;
}

/** The current key plus any retired ones; throws on any malformed key. */
async function tokenKeys(env) {
  const current = await importTokenKey(env.TOKEN_ENC_KEY);
  const old = await Promise.all(String(env.TOKEN_ENC_KEYS_OLD || '')
    .split(',').map((k) => k.trim()).filter(Boolean).map(importTokenKey));
  return { current, all: [current, ...old] };
}

function tokenAad(binding) {
  if (!binding?.userId || !['refresh', 'access'].includes(binding.kind)) {
    throw new Error('encrypted tokens must be bound to { userId, kind }');
  }
  return new TextEncoder().encode(`tinyloops:${binding.kind}:${binding.userId}`);
}

async function openBlob(key, packed, aad) {
  const buf = b64dec(packed);
  const params = { name: 'AES-GCM', iv: buf.slice(0, 12) };
  if (aad) params.additionalData = aad;
  return new TextDecoder().decode(await crypto.subtle.decrypt(params, key, buf.slice(12)));
}

/** Encrypt a token for one user's row. binding = { userId, kind }. */
export async function encrypt(env, plaintext, binding) {
  const aad = tokenAad(binding);
  const { current } = await tokenKeys(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad }, current.key, new TextEncoder().encode(plaintext));
  const out = new Uint8Array(iv.length + ct.byteLength);
  out.set(iv); out.set(new Uint8Array(ct), iv.length);
  return `v2.${current.kid}.${b64(out)}`;
}

/** Decrypt a stored token. `stale` means it wasn't sealed in the current
 *  format with the current key, and should be re-encrypted. Throws if the
 *  blob is unreadable (corrupt, foreign, or its key is gone). */
export async function decryptToken(env, packed, binding) {
  const aad = tokenAad(binding);
  const { current, all } = await tokenKeys(env);
  const text = String(packed || '');
  if (text.startsWith('v2.')) {
    const [, kid, body] = text.split('.');
    const k = all.find((x) => x.kid === kid);
    // a key id we don't hold is a deploy mistake (rotated without listing
    // the old key in TOKEN_ENC_KEYS_OLD), not a corrupt token
    if (!k) throw Object.assign(new Error(`token sealed with unknown key ${kid}`), { unknownKey: true });
    return { plaintext: await openBlob(k.key, body, aad), stale: k !== current };
  }
  for (const k of all) {
    try {
      return { plaintext: await openBlob(k.key, text, null), stale: true };
    } catch { /* try the next key */ }
  }
  // A legacy blob carries no key id, so "no configured key opens it" most
  // likely means the key it was sealed with was rotated out without being
  // listed in TOKEN_ENC_KEYS_OLD — a config error, not corruption: fail
  // loudly instead of wiping (that would sign every family out at once).
  throw Object.assign(new Error('legacy token unreadable with any configured key'),
    { unknownKey: true });
}

export async function decrypt(env, packed, binding) {
  return (await decryptToken(env, packed, binding)).plaintext;
}

/** Drop stored Google tokens for a user (forces interactive sign-in). */
function clearTokens(env, userId) {
  return env.DB.prepare(
    'UPDATE users SET refresh_token_enc = NULL, access_token_enc = NULL WHERE id = ?')
    .bind(userId).run();
}

/** Cookies must be Secure everywhere except local dev over http://localhost;
 *  don't gate on the request protocol alone, which would ship a non-Secure
 *  cookie if TLS were ever terminated upstream and forwarded as http. */
function cookieSecure(c) {
  const url = new URL(c.req.url);
  return !(url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}

/** Shared cookie options so the security flags can't drift between cookies. */
export const cookieOpts = (c, extra) => ({
  httpOnly: true, sameSite: 'Lax', secure: cookieSecure(c), ...extra,
});

/** The __Host- prefix makes the browser itself enforce Secure + Path=/ +
 *  no Domain on the session cookie. The prefix is invalid without Secure,
 *  so plain-http localhost falls back to the bare name. */
const sessionCookieName = (c) => (cookieSecure(c) ? '__Host-tl.session' : 'tl.session');

// ---------- OAuth flow ----------

/** Always https except on localhost: a first visit over plain http (before
 *  any edge redirect kicks in) must not build an http:// redirect URI, which
 *  Google would reject as unregistered. */
const redirectUri = (c) => {
  const url = new URL(c.req.url);
  if (cookieSecure(c)) url.protocol = 'https:';
  return url.origin + '/auth/callback';
};

/** GET /auth/login[?consent=1][&next=/join/…] — send the user to Google. */
export async function login(c) {
  const state = randomToken();
  setCookie(c, STATE_COOKIE, state, cookieOpts(c, { path: '/auth', maxAge: STATE_MAX_AGE_S }));
  // where to land after the callback (only a join page qualifies)
  const next = c.req.query('next');
  if (next && NEXT_RE.test(next)) {
    setCookie(c, NEXT_COOKIE, next, cookieOpts(c, { path: '/auth', maxAge: STATE_MAX_AGE_S }));
  }
  // PKCE (S256): binds the callback's code to this browser, on top of the
  // client secret and the state cookie (OAuth 2.1 recommends it even for
  // confidential clients).
  const verifier = randomToken();
  setCookie(c, PKCE_COOKIE, verifier, cookieOpts(c, { path: '/auth', maxAge: STATE_MAX_AGE_S }));
  const q = new URLSearchParams({
    client_id: c.env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(c),
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    include_granted_scopes: 'true',
    state,
    code_challenge: await sha256B64Url(verifier),
    code_challenge_method: 'S256',
  });
  // Google only reissues a refresh token when consent is shown — ask for it
  // explicitly when the callback found none stored for this user.
  if (c.req.query('consent')) q.set('prompt', 'consent');
  return c.redirect(`${AUTH_URL}?${q}`);
}

/** GET /auth/callback — exchange the code, upsert the user, set the session. */
export async function callback(c) {
  const err = c.req.query('error');
  if (err) return c.redirect(`/?auth_error=${encodeURIComponent(err)}`);

  const state = c.req.query('state');
  const cookieState = getCookie(c, STATE_COOKIE);
  const verifier = getCookie(c, PKCE_COOKIE);
  const nextRaw = getCookie(c, NEXT_COOKIE);
  deleteCookie(c, STATE_COOKIE, cookieOpts(c, { path: '/auth' }));
  deleteCookie(c, PKCE_COOKIE, cookieOpts(c, { path: '/auth' }));
  deleteCookie(c, NEXT_COOKIE, cookieOpts(c, { path: '/auth' }));
  const next = nextRaw && NEXT_RE.test(nextRaw) ? nextRaw : '/';
  if (!state || state !== cookieState || !verifier) {
    return c.redirect('/?auth_error=state_mismatch');
  }

  const resp = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: c.req.query('code') || '',
      client_id: c.env.GOOGLE_CLIENT_ID,
      client_secret: c.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri(c),
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }),
  });
  if (!resp.ok) return c.redirect('/?auth_error=token_exchange');
  const tok = await resp.json();

  // The id_token arrived directly from Google over TLS in the code flow, so
  // decoding the payload without an RS256 signature check is standard here.
  // We still validate the security-relevant claims (aud/iss/exp) before
  // trusting `sub`, so a token minted for another client can't be replayed.
  const claims = decodeJwtPayload(tok.id_token);
  const now = Date.now();
  const validIss = ['https://accounts.google.com', 'accounts.google.com'];
  if (!claims ||
      claims.aud !== c.env.GOOGLE_CLIENT_ID ||
      !validIss.includes(claims.iss) ||
      !claims.sub ||
      typeof claims.exp !== 'number' || claims.exp * 1000 < now) {
    return c.redirect('/?auth_error=token_invalid');
  }
  // Granular consent lets users untick the Drive checkbox and still complete
  // sign-in; without drive.file every Sheets call would 403 with a confusing
  // "no access" error later. Catch it here, before storing anything.
  if (!String(tok.scope || '').includes('https://www.googleapis.com/auth/drive.file')) {
    return c.redirect('/?auth_error=drive_declined');
  }

  // Invitations are matched by email and grant access to a family's sheet
  // through the inviter's credentials, so an email Google hasn't verified
  // must never be trusted as an identity.
  if (claims.email_verified !== true || !claims.email) {
    return c.redirect('/?auth_error=email_unverified');
  }

  const userId = claims.sub;
  const email = claims.email;

  const existing = await c.env.DB
    .prepare('SELECT refresh_token_enc FROM users WHERE id = ?').bind(userId).first();

  if (!tok.refresh_token && !existing?.refresh_token_enc) {
    // Signed in before but we lost/never had the refresh token — one more
    // round trip with the consent screen forced.
    return c.redirect('/auth/login?consent=1' +
      (next !== '/' ? `&next=${encodeURIComponent(next)}` : ''));
  }

  const accessEnc = await encrypt(c.env, tok.access_token, { userId, kind: 'access' });
  const accessExp = now + (Number(tok.expires_in) - TOKEN_EXPIRY_SKEW_S) * 1000;
  if (existing) {
    const refreshEnc = tok.refresh_token
      ? await encrypt(c.env, tok.refresh_token, { userId, kind: 'refresh' })
      : existing.refresh_token_enc;
    await c.env.DB.prepare(
      `UPDATE users SET email = ?, refresh_token_enc = ?, access_token_enc = ?,
       access_token_expires = ? WHERE id = ?`)
      .bind(email, refreshEnc, accessEnc, accessExp, userId).run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO users (id, email, refresh_token_enc, access_token_enc,
       access_token_expires, sheet_id, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)`)
      .bind(userId, email, await encrypt(c.env, tok.refresh_token, { userId, kind: 'refresh' }),
        accessEnc, accessExp, now)
      .run();
  }

  await createSession(c, userId);
  return c.redirect(next);
}

/** Mint a session row for userId and set the cookie on this response.
 *  Shared by the OAuth callback and the caregiver join flow. */
export async function createSession(c, userId) {
  const session = randomToken();
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO sessions (id, user_id, created_at, last_seen, expires_at)
     VALUES (?, ?, ?, ?, ?)`)
    .bind(await sha256Hex(session), userId, now, now, now + SESSION_DAYS * MS_PER_DAY).run();
  setCookie(c, sessionCookieName(c), session, cookieOpts(c, { path: '/', maxAge: SESSION_DAYS * 86400 }));
}

/** POST /auth/logout — drop this device's session. */
export async function logout(c) {
  const cookie = getCookie(c, sessionCookieName(c));
  if (cookie) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?')
      .bind(await sha256Hex(cookie)).run();
  }
  // same attributes as when it was set: a __Host- cookie can't even be
  // cleared without Secure (Hono throws, and the old cookie would linger)
  deleteCookie(c, sessionCookieName(c), cookieOpts(c, { path: '/' }));
  return c.json({ ok: true });
}

/** The signed-in user row for this request, or null. Rolls the session
 *  expiry forward at most once an hour. */
export async function sessionUser(c) {
  const cookie = getCookie(c, sessionCookieName(c));
  if (!cookie) return null;
  const id = await sha256Hex(cookie);
  const now = Date.now();
  const row = await c.env.DB.prepare(
    `SELECT s.id AS session_id, s.last_seen, u.* FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > ?`).bind(id, now).first();
  if (!row) return null;
  if (now - row.last_seen > SESSION_ROLL_INTERVAL_MS) {
    await c.env.DB.prepare(
      'UPDATE sessions SET last_seen = ?, expires_at = ? WHERE id = ?')
      .bind(now, now + SESSION_DAYS * MS_PER_DAY, id).run();
    // roll the browser's copy too, or the cookie still dies 90 days after
    // sign-in however active the user is
    setCookie(c, sessionCookieName(c), cookie,
      cookieOpts(c, { path: '/', maxAge: SESSION_DAYS * 86400 }));
    // opportunistic GC of expired sessions — cheap because this branch runs
    // at most once an hour per session (no cron in a Worker)
    await c.env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run();
  }
  return row;
}

/**
 * Session middleware for /api/*: loads the user row into c.var.user or
 * responds 401.
 */
export async function requireSession(c, next) {
  const row = await sessionUser(c);
  if (!row) return c.json({ error: 'Sign-in required' }, 401);
  c.set('user', row);
  await next();
}

/** Thrown by the Google layer when the refresh token is dead. */
export class NeedsSignIn extends Error {
  constructor() { super('Sign-in required'); this.name = 'NeedsSignIn'; }
}

/**
 * A live access token — cached in the users row, silently re-minted from the
 * refresh token when stale.
 *
 * Normally this is the session user's token. When a partner joined through
 * an invite, requireSheet sets `tokenUser` to the inviter's row and the
 * sheet is accessed with the inviter's credentials instead (drive.file
 * grants are per Google account, so the partner's own token can't see the
 * sheet). In that proxied case a dead refresh token is the INVITER's problem
 * — throwing NeedsSignIn would bounce the partner into a re-login that fixes
 * nothing, so it surfaces as a plain message instead.
 */
export async function accessToken(c, { force = false } = {}) {
  const user = c.get('tokenUser') || c.get('user');
  const proxied = user !== c.get('user');
  const deadToken = () => proxied
    ? new UserFacingError("The sheet owner's Google connection has expired — " +
      'ask them to open tinyloops and sign in again.')
    : new NeedsSignIn();
  const now = Date.now();
  // Import the key FIRST, outside the decrypt try/catch blocks below: a
  // missing or malformed TOKEN_ENC_KEY is a deploy mistake, not an
  // unreadable token, and must fail loudly (500) without wiping anyone's
  // stored tokens — otherwise one bad deploy logs every family out.
  await tokenKeys(c.env);
  if (!force && user.access_token_enc && user.access_token_expires > now) {
    try {
      return await decrypt(c.env, user.access_token_enc, { userId: user.id, kind: 'access' });
    } catch (err) {
      if (err.unknownKey) throw err;
      // unreadable cached token — fall through and mint a fresh one
    }
  }
  if (!user.refresh_token_enc) throw deadToken();
  let refreshToken;
  let refreshStale;
  try {
    ({ plaintext: refreshToken, stale: refreshStale } = await decryptToken(
      c.env, user.refresh_token_enc, { userId: user.id, kind: 'refresh' }));
  } catch (err) {
    if (err.unknownKey) throw err; // fail loudly; never wipe on a config error
    // ciphertext unreadable (corrupt, bound to another user, or a legacy
    // blob whose key is gone) — the
    // stored token is unusable, so require a fresh interactive sign-in
    // rather than surfacing an opaque 500 forever.
    await clearTokens(c.env, user.id);
    throw deadToken();
  }
  const resp = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: c.env.GOOGLE_CLIENT_ID,
      client_secret: c.env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!resp.ok) {
    // Only a hard invalid_grant means the refresh token is actually dead.
    // Transient failures (429 rate limit, 500, network) must NOT wipe it —
    // Google won't reissue a refresh token without forcing consent again,
    // so destroying it on a blip would log the user out for no reason.
    // invalid_client is a server misconfig (wrong CLIENT_SECRET), not a dead
    // user token — don't wipe on it, or a bad deploy logs everyone out.
    const body = await resp.json().catch(() => ({}));
    if (body.error === 'invalid_grant') {
      await clearTokens(c.env, user.id);
      throw deadToken();
    }
    throw new Error(`Google token refresh failed (${resp.status})`);
  }
  const tok = await resp.json();
  const expires = now + (Number(tok.expires_in) - TOKEN_EXPIRY_SKEW_S) * 1000;
  const enc = await encrypt(c.env, tok.access_token, { userId: user.id, kind: 'access' });
  // read with a retired key or the legacy unbound format: re-seal it so
  // the old key can eventually be dropped
  const sealed = refreshStale
    ? await encrypt(c.env, refreshToken, { userId: user.id, kind: 'refresh' }) : null;
  await c.env.DB.prepare(
    `UPDATE users SET access_token_enc = ?, access_token_expires = ?,
     refresh_token_enc = COALESCE(?, refresh_token_enc) WHERE id = ?`)
    .bind(enc, expires, sealed, user.id).run();
  if (sealed) user.refresh_token_enc = sealed;
  user.access_token_enc = enc;
  user.access_token_expires = expires;
  return tok.access_token;
}
