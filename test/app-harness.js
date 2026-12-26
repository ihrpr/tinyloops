/**
 * Drives the real Worker app (server/index.js) in-process: a FakeD1 with
 * the real schema, real sessions and real AES-GCM token storage. Google is
 * the only thing stubbed — `google` records every outbound fetch (with the
 * Bearer token used, so tests can assert WHOSE credentials did the I/O)
 * and answers via a per-test handler.
 */
import { vi } from 'vitest';
import app from '../server/index.js';
import { encrypt, sha256Hex, randomToken } from '../server/auth.js';
import { FakeD1 } from './fake-d1.js';
import { ORIGIN } from './webauthn-fixture.js';
const SESSION_COOKIE = '__Host-tl.session';

export function makeEnv() {
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
  return {
    DB: new FakeD1(),
    TOKEN_ENC_KEY: key,
    GOOGLE_CLIENT_ID: 'cid',
    GOOGLE_CLIENT_SECRET: 'secret',
    GOOGLE_API_KEY: 'apikey',
    GOOGLE_APP_ID: '123',
    ASSETS: { fetch: async () => new Response('static asset') },
  };
}

/** The access token stored for a Google user, as seen by the stub. */
export const tokenOf = (id) => `tok-${id}`;

export async function addUser(env, id, { email = `${id}@x.test`, kind = 'google', sheet = null, name = null } = {}) {
  const google = kind === 'google';
  env.DB.run(
    `INSERT INTO users (id, email, name, kind, refresh_token_enc, access_token_enc,
     access_token_expires, sheet_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, google ? email : '', name, kind,
    google ? await encrypt(env, `refresh-${id}`, { userId: id, kind: 'refresh' }) : null,
    google ? await encrypt(env, tokenOf(id), { userId: id, kind: 'access' }) : null,
    google ? Date.now() + 3_600_000 : null,
    sheet, Date.now());
  return id;
}

/** Record that `member` joined `inviter`'s sheet (accepted membership). */
export function addMember(env, inviter, member, sheet, { role = 'partner', email = '' } = {}) {
  const now = Date.now();
  env.DB.run(
    `INSERT INTO invites (id, inviter_id, email, sheet_id, created_at, accepted_by, accepted_at, role)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    crypto.randomUUID(), inviter, email, sheet, now - 1000, member, now, role);
  env.DB.run('UPDATE users SET sheet_id = ? WHERE id = ?', sheet, member);
}

/** Mint a real session for a user; returns the cookie value. */
export async function sessionFor(env, userId) {
  const cookie = randomToken();
  const now = Date.now();
  env.DB.run(
    'INSERT INTO sessions (id, user_id, created_at, last_seen, expires_at) VALUES (?, ?, ?, ?, ?)',
    await sha256Hex(cookie), userId, now, now, now + 90 * 86_400_000);
  return cookie;
}

/** Call the app like a browser would. */
export function call(env, method, path, { session, body, cookies = {}, headers = {} } = {}) {
  const jar = { ...cookies };
  if (session) jar[SESSION_COOKIE] = session;
  const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const sep = path.includes('?') ? '&' : '?';
  return app.request(`${ORIGIN}${path}${sep}now=2026-12-01T10:00`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }, env);
}

/** Stub global fetch (Google APIs). handler(url, init) → Response | object. */
export function stubGoogle(handler = () => ({})) {
  const calls = [];
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const auth = init.headers?.Authorization || '';
    calls.push({ url: String(url), method: init.method || 'GET', token: auth.replace(/^Bearer /, ''), init });
    const out = await handler(String(url), init);
    return out instanceof Response ? out : Response.json(out);
  });
  return calls;
}

/** Parse Set-Cookie headers into { name: { value, attrs } }. */
export function setCookies(resp) {
  const out = {};
  for (const line of resp.headers.getSetCookie()) {
    const [pair, ...attrs] = line.split(/;\s*/);
    const i = pair.indexOf('=');
    out[pair.slice(0, i)] = { value: pair.slice(i + 1), attrs: attrs.map((a) => a.toLowerCase()) };
  }
  return out;
}
