/* global console */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  makeEnv, addUser, addMember, sessionFor, call, stubGoogle, tokenOf, setCookies,
} from './app-harness.js';
import { makeCredential, makeAssertion, sha256, utf8 } from './webauthn-fixture.js';
import { b64urlEncode } from '../server/passkeys.js';
import { HEADERS } from '../server/sheets.js';

let env;
beforeEach(() => { env = makeEnv(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// a sheet read that succeeds with an empty Log + Settings
const emptySheet = (url) => (url.includes('values:batchGet')
  ? { valueRanges: [{ values: [['id']] }, { values: [] }] }
  : {});
// also answers inspectSheet: a valid tracker (Log + Settings tabs, Log header)
const sheetShape = (url) => (url.includes('values:batchGet')
  ? emptySheet(url)
  : { sheets: [{ properties: { title: 'Log' } }, { properties: { title: 'Settings' } }],
    values: [HEADERS] });

describe('membership dies with the owner leaving the sheet', () => {
  it('a member cannot keep proxying through the owner after the owner disconnects', async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'partner');
    addMember(env, 'owner', 'partner', 'S1');
    const google = stubGoogle(emptySheet);
    const partner = await sessionFor(env, 'partner');

    // before: the partner's reads run on the OWNER's token
    expect((await call(env, 'GET', '/api/home', { session: partner })).status).toBe(200);
    expect(google.at(-1).token).toBe(tokenOf('owner'));

    const owner = await sessionFor(env, 'owner');
    expect((await call(env, 'DELETE', '/api/sheet', { session: owner })).status).toBe(200);

    google.length = 0;
    const r = await call(env, 'GET', '/api/home', { session: partner });
    expect(r.status).toBe(401); // removed members are signed out, like an explicit removal
    expect(google).toHaveLength(0); // and the owner's token was never touched
    expect(env.DB.get('SELECT sheet_id FROM users WHERE id = ?', 'partner').sheet_id).toBeNull();
  });

  it('switching sheets removes guests, pending invites and unused links for the old sheet', async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'guest:1', { kind: 'guest', name: 'Nan' });
    addMember(env, 'owner', 'guest:1', 'S1', { role: 'caregiver' });
    await sessionFor(env, 'guest:1');
    env.DB.run(`INSERT INTO invites (id, inviter_id, email, sheet_id, created_at, role)
                VALUES ('pending', 'owner', 'p@x.test', 'S1', ?, 'partner')`, Date.now());
    env.DB.run(`INSERT INTO join_links (id, owner_id, sheet_id, created_at, expires_at)
                VALUES ('link', 'owner', 'S1', ?, ?)`, Date.now(), Date.now() + 1e8);
    stubGoogle(sheetShape);

    const owner = await sessionFor(env, 'owner');
    const r = await call(env, 'PUT', '/api/sheet', {
      session: owner, body: { spreadsheetId: 'S2-aaaaaaaaaaaaaaaaaaaa' },
    });
    expect(r.status).toBe(200);
    expect(env.DB.get("SELECT COUNT(*) AS n FROM users WHERE id = 'guest:1'").n).toBe(0);
    expect(env.DB.get("SELECT COUNT(*) AS n FROM sessions WHERE user_id = 'guest:1'").n).toBe(0);
    expect(env.DB.get("SELECT COUNT(*) AS n FROM invites WHERE sheet_id = 'S1'").n).toBe(0);
    expect(env.DB.get("SELECT COUNT(*) AS n FROM join_links WHERE sheet_id = 'S1'").n).toBe(0);
  });

  it('requireSheet refuses a stale membership and finishes the cleanup', async () => {
    await addUser(env, 'owner', { sheet: 'S2' }); // owner already moved on
    await addUser(env, 'partner');
    addMember(env, 'owner', 'partner', 'S1');
    const google = stubGoogle(emptySheet);
    const r = await call(env, 'GET', '/api/home', { session: await sessionFor(env, 'partner') });
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe('no_sheet'); // the client goes to /connect
    expect(google).toHaveLength(0);
    expect(env.DB.get("SELECT sheet_id FROM users WHERE id = 'partner'").sheet_id).toBeNull();
    expect(env.DB.get("SELECT COUNT(*) AS n FROM invites WHERE accepted_by = 'partner'").n).toBe(0);
  });

  it('a guest left with no live membership is removed, never treated as an owner', async () => {
    await addUser(env, 'guest:1', { kind: 'guest', name: 'Gran', sheet: 'S1' });
    const r = await call(env, 'GET', '/api/caregivers', { session: await sessionFor(env, 'guest:1') });
    expect(r.status).toBe(401);
    expect(env.DB.get("SELECT COUNT(*) AS n FROM users WHERE id = 'guest:1'").n).toBe(0);
  });

  it('a member who disconnects just leaves; the owner keeps the sheet', async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'partner');
    addMember(env, 'owner', 'partner', 'S1');
    await call(env, 'DELETE', '/api/sheet', { session: await sessionFor(env, 'partner') });
    expect(env.DB.get("SELECT sheet_id FROM users WHERE id = 'owner'").sheet_id).toBe('S1');
    expect(env.DB.get("SELECT COUNT(*) AS n FROM invites WHERE accepted_by = 'partner'").n).toBe(0);
  });
});

describe('access management is owner-only', () => {
  async function family() {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'partner');
    addMember(env, 'owner', 'partner', 'S1', { role: 'partner' });
    await addUser(env, 'nanny'); // a Google account that joined by link
    addMember(env, 'owner', 'nanny', 'S1', { role: 'caregiver' });
    await addUser(env, 'guest:1', { kind: 'guest', name: 'Gran' });
    addMember(env, 'owner', 'guest:1', 'S1', { role: 'caregiver' });
    return {
      owner: await sessionFor(env, 'owner'),
      partner: await sessionFor(env, 'partner'),
      nanny: await sessionFor(env, 'nanny'),
    };
  }

  it('a Google caregiver can do none of it', async () => {
    const s = await family();
    const google = stubGoogle();
    expect((await call(env, 'POST', '/api/share', { session: s.nanny, body: { email: 'x@y.test' } })).status).toBe(403);
    expect((await call(env, 'POST', '/api/caregivers/link', { session: s.nanny, body: {} })).status).toBe(403);
    expect((await call(env, 'GET', '/api/caregivers', { session: s.nanny })).status).toBe(403);
    expect((await call(env, 'DELETE', '/api/caregivers/partner', { session: s.nanny })).status).toBe(403);
    expect(google).toHaveLength(0); // the owner's token was never used to share
    expect(env.DB.get("SELECT sheet_id FROM users WHERE id = 'partner'").sheet_id).toBe('S1');
  });

  it('a partner may invite new caregivers but not share, remove or re-link', async () => {
    const s = await family();
    stubGoogle();
    expect((await call(env, 'POST', '/api/caregivers/link', { session: s.partner, body: {} })).status).toBe(200);
    expect((await call(env, 'POST', '/api/caregivers/link', { session: s.partner, body: { guestId: 'guest:1' } })).status).toBe(403);
    expect((await call(env, 'DELETE', '/api/caregivers/nanny', { session: s.partner })).status).toBe(403);
    expect((await call(env, 'POST', '/api/share', { session: s.partner, body: { email: 'x@y.test' } })).status).toBe(403);
    stubGoogle(emptySheet);
    expect((await (await call(env, 'GET', '/api/home', { session: s.partner })).json()).role).toBe('partner');
  });

  it('the owner can manage everyone', async () => {
    const s = await family();
    stubGoogle(() => ({ permissions: [] }));
    expect((await call(env, 'POST', '/api/caregivers/link', { session: s.owner, body: { guestId: 'guest:1' } })).status).toBe(200);
    expect((await call(env, 'DELETE', '/api/caregivers/nanny', { session: s.owner })).status).toBe(200);
    stubGoogle(emptySheet);
    expect((await (await call(env, 'GET', '/api/home', { session: s.owner })).json()).role).toBe('owner');
  });

  it('joining by link records a caregiver membership', async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    const google = stubGoogle(() => ({}));
    const owner = await sessionFor(env, 'owner');
    const { url } = await (await call(env, 'POST', '/api/caregivers/link', { session: owner, body: {} })).json();
    const code = url.split('/join/')[1];
    await addUser(env, 'newbie');
    const r = await call(env, 'POST', `/api/join/${code}`, { session: await sessionFor(env, 'newbie'), body: {} });
    expect(r.status).toBe(200);
    expect(env.DB.get("SELECT role FROM invites WHERE accepted_by = 'newbie'").role).toBe('caregiver');
    // caregivers get in-app access only — no Drive share of the raw file
    expect(google.filter((g) => g.url.includes('/permissions'))).toHaveLength(0);
  });
});

describe('passkey sign-in cannot be replayed', () => {
  async function guestWithPasskey() {
    await addUser(env, 'guest:1', { kind: 'guest', name: 'Gran' });
    const cred = await makeCredential();
    env.DB.run(`INSERT INTO passkeys (credential_id, user_id, public_key, alg, counter, created_at)
                VALUES ('cred-1', 'guest:1', ?, -7, 0, ?)`, cred.publicKey, Date.now());
    return cred;
  }
  const options = async () => (await (await call(env, 'POST', '/auth/passkey/options', { body: {} })).json()).challenge;

  it('an assertion signs in once; replaying it fails', async () => {
    const cred = await guestWithPasskey();
    const body = await makeAssertion(cred, 'guest:1', { challenge: await options() });
    const first = await call(env, 'POST', '/auth/passkey', { body });
    expect(first.status).toBe(200);
    expect(setCookies(first)['__Host-tl.session']).toBeDefined();
    const replay = await call(env, 'POST', '/auth/passkey', { body });
    expect(replay.status).toBe(400);
    expect(setCookies(replay)['__Host-tl.session']).toBeUndefined();
  });

  it('a self-chosen challenge with a hand-made cookie is refused', async () => {
    const cred = await guestWithPasskey();
    const challengeText = 'attacker-chosen';
    const challenge = b64urlEncode(utf8(challengeText));
    const body = await makeAssertion(cred, 'guest:1', { challenge });
    const hex = [...await sha256(utf8(challengeText))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const r = await call(env, 'POST', '/auth/passkey', { body, cookies: { 'tl.authchal': hex } });
    expect(r.status).toBe(400);
  });

  it('an expired challenge is refused', async () => {
    const cred = await guestWithPasskey();
    const challenge = await options();
    env.DB.run('UPDATE webauthn_challenges SET expires_at = ?', Date.now() - 1);
    const r = await call(env, 'POST', '/auth/passkey', { body: await makeAssertion(cred, 'guest:1', { challenge }) });
    expect(r.status).toBe(400);
  });

  it("a registration challenge can't be spent on sign-in", async () => {
    const cred = await guestWithPasskey();
    const reg = await (await call(env, 'POST', '/api/passkey/options', {
      session: await sessionFor(env, 'guest:1'), body: {},
    })).json();
    const r = await call(env, 'POST', '/auth/passkey', {
      body: await makeAssertion(cred, 'guest:1', { challenge: reg.challenge }),
    });
    expect(r.status).toBe(400);
  });
});

describe('removing someone closes every way back in', () => {
  it("kills the links a removed partner handed out, but not the owner's", async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'partner');
    addMember(env, 'owner', 'partner', 'S1');
    const partner = await sessionFor(env, 'partner');
    const owner = await sessionFor(env, 'owner');
    stubGoogle(() => ({ permissions: [] }));
    const { url: pUrl } = await (await call(env, 'POST', '/api/caregivers/link', { session: partner, body: {} })).json();
    const { url: oUrl } = await (await call(env, 'POST', '/api/caregivers/link', { session: owner, body: {} })).json();
    expect((await call(env, 'DELETE', '/api/caregivers/partner', { session: owner })).status).toBe(200);
    const code = (u) => u.split('/join/')[1];
    expect((await call(env, 'GET', `/api/join/${code(pUrl)}`)).status).toBe(404);
    expect((await call(env, 'GET', `/api/join/${code(oUrl)}`)).status).toBe(200);
  });

  it("revokes the removed Google member's Drive permission with the owner's token", async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'partner', { email: 'Partner@X.test' });
    addMember(env, 'owner', 'partner', 'S1');
    const google = stubGoogle((url, init) => (init.method === 'DELETE'
      ? new Response(null, { status: 204 })
      : { permissions: [
        { id: 'p-owner', emailAddress: 'owner@x.test', role: 'owner' },
        { id: 'p-partner', emailAddress: 'partner@x.test', role: 'writer' },
        { id: 'p-other', emailAddress: 'other@x.test', role: 'writer' },
      ] }));
    const r = await call(env, 'DELETE', '/api/caregivers/partner', { session: await sessionFor(env, 'owner') });
    expect(await r.json()).toEqual({ ok: true, driveRevoked: true });
    const deletes = google.filter((g) => g.method === 'DELETE');
    expect(deletes.map((d) => d.url)).toEqual([expect.stringMatching(/permissions\/p-partner$/)]);
    expect(deletes[0].token).toBe(tokenOf('owner'));
  });

  it('reports when Drive refuses, without undoing the in-app removal', async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'partner');
    addMember(env, 'owner', 'partner', 'S1');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubGoogle(() => new Response('nope', { status: 403 }));
    const r = await call(env, 'DELETE', '/api/caregivers/partner', { session: await sessionFor(env, 'owner') });
    expect(await r.json()).toEqual({ ok: true, driveRevoked: false });
    expect(env.DB.get("SELECT sheet_id FROM users WHERE id = 'partner'").sheet_id).toBeNull();
  });

  it("doesn't sign out someone who has already moved to their own tracker", async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'expartner');
    addMember(env, 'owner', 'expartner', 'S1');
    env.DB.run("UPDATE users SET sheet_id = 'OWN' WHERE id = 'expartner'");
    const theirs = await sessionFor(env, 'expartner');
    const r = await call(env, 'DELETE', '/api/caregivers/expartner', { session: await sessionFor(env, 'owner') });
    expect(r.status).toBe(400);
    expect(env.DB.get('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', 'expartner').n).toBe(1);
    expect(theirs).toBeTruthy();
  });

  it('the owner can cancel all open invitations', async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    const owner = await sessionFor(env, 'owner');
    stubGoogle((url, init) => (init.method === 'DELETE' ? new Response(null, { status: 204 })
      : { permissions: [{ id: 'p1', emailAddress: 'invitee@x.test', role: 'writer' }] }));
    await call(env, 'POST', '/api/share', { session: owner, body: { email: 'invitee@x.test' } });
    const { url } = await (await call(env, 'POST', '/api/caregivers/link', { session: owner, body: {} })).json();
    expect((await (await call(env, 'GET', '/api/caregivers', { session: owner })).json()).openInvites).toBe(2);
    const r = await call(env, 'POST', '/api/caregivers/invites/cancel', { session: owner, body: {} });
    expect(await r.json()).toEqual({ ok: true, driveRevoked: true });
    expect((await call(env, 'GET', `/api/join/${url.split('/join/')[1]}`)).status).toBe(404);
    expect((await (await call(env, 'GET', '/api/caregivers', { session: owner })).json()).openInvites).toBe(0);
  });
});

describe('a misconfigured TOKEN_ENC_KEY', () => {
  for (const [label, key] of [['missing', undefined], ['malformed', 'not base64!'], ['too short', 'AAAA']]) {
    it(`(${label}) fails the request without wiping stored tokens`, async () => {
      await addUser(env, 'owner', { sheet: 'S1' });
      const stored = env.DB.get("SELECT refresh_token_enc, access_token_enc FROM users WHERE id = 'owner'");
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const google = stubGoogle(emptySheet);
      const r = await call({ ...env, TOKEN_ENC_KEY: key }, 'GET', '/api/home',
        { session: await sessionFor(env, 'owner') });
      expect(r.status).toBe(500);
      expect(google).toHaveLength(0);
      // the next good deploy must find every token intact
      expect(env.DB.get("SELECT refresh_token_enc, access_token_enc FROM users WHERE id = 'owner'"))
        .toEqual(stored);
    });
  }
});

describe('Google sign-in callback', () => {
  const idToken = (claims) => `h.${Buffer.from(JSON.stringify({
    aud: 'cid', iss: 'https://accounts.google.com', sub: 'g-1',
    exp: Math.floor(Date.now() / 1000) + 600, email: 'p@x.test', ...claims,
  })).toString('base64url')}.sig`;
  const signInWith = (claims) => {
    stubGoogle(() => ({
      id_token: idToken(claims), access_token: 'at', refresh_token: 'rt', expires_in: 3600,
      scope: 'openid https://www.googleapis.com/auth/drive.file',
    }));
    return call(env, 'GET', '/auth/callback?code=x&state=s', {
      cookies: { 'tl.state': 's', 'tl.pkce': 'v' },
    });
  };

  it('refuses an unverified email (invites are matched by email)', async () => {
    for (const claims of [{ email_verified: false }, {}, { email_verified: 'true' }]) {
      const r = await signInWith(claims);
      expect(r.headers.get('Location')).toBe('/?auth_error=email_unverified');
    }
    expect(env.DB.get('SELECT COUNT(*) AS n FROM users').n).toBe(0);
  });

  it('accepts a verified email', async () => {
    const r = await signInWith({ email_verified: true });
    expect(r.headers.get('Location')).toBe('/');
    expect(env.DB.get("SELECT email FROM users WHERE id = 'g-1'").email).toBe('p@x.test');
  });
});

describe('session cookie lifecycle', () => {
  it('logout deletes the session and clears the __Host- cookie (no 500)', async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    const session = await sessionFor(env, 'owner');
    const r = await call(env, 'POST', '/auth/logout', { session });
    expect(r.status).toBe(200);
    const cleared = setCookies(r)['__Host-tl.session'];
    expect(cleared.value).toBe('');
    expect(cleared.attrs).toEqual(expect.arrayContaining(['secure', 'path=/', 'max-age=0']));
    expect(env.DB.get('SELECT COUNT(*) AS n FROM sessions').n).toBe(0);
  });

  it('rolling the session forward re-sends the cookie with a fresh max-age', async () => {
    await addUser(env, 'owner');
    const session = await sessionFor(env, 'owner');
    const fresh = await call(env, 'GET', '/api/me', { session });
    expect(setCookies(fresh)['__Host-tl.session']).toBeUndefined(); // not on every request
    env.DB.run('UPDATE sessions SET last_seen = ?', Date.now() - 2 * 3_600_000);
    const rolled = setCookies(await call(env, 'GET', '/api/me', { session }))['__Host-tl.session'];
    expect(rolled.value).toBe(session);
    expect(rolled.attrs).toEqual(expect.arrayContaining(
      ['max-age=7776000', 'secure', 'httponly', 'samesite=lax', 'path=/']));
  });
});

describe('stored token binding and rotation', () => {
  it("a refresh token copied into another user's row is useless to them", async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'mallory', { sheet: 'S9' });
    env.DB.run(`UPDATE users SET refresh_token_enc = (SELECT refresh_token_enc FROM users WHERE id = 'owner'),
                access_token_enc = (SELECT access_token_enc FROM users WHERE id = 'owner')
                WHERE id = 'mallory'`);
    const google = stubGoogle(emptySheet);
    const r = await call(env, 'GET', '/api/home', { session: await sessionFor(env, 'mallory') });
    expect(r.status).toBe(401); // unreadable → must sign in again
    expect(google.every((g) => !g.init.body?.toString().includes('refresh-owner'))).toBe(true);
  });

  it('after rotation, a refresh token sealed with the old key is re-sealed on use', async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    env.DB.run("UPDATE users SET access_token_expires = 0 WHERE id = 'owner'"); // force a refresh
    const before = env.DB.get("SELECT refresh_token_enc FROM users WHERE id = 'owner'").refresh_token_enc;
    const newKey = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
    const rotated = { ...env, TOKEN_ENC_KEY: newKey, TOKEN_ENC_KEYS_OLD: env.TOKEN_ENC_KEY };
    const google = stubGoogle((url) => (url.includes('oauth2')
      ? { access_token: 'fresh', expires_in: 3600 } : emptySheet(url)));
    const r = await call(rotated, 'GET', '/api/home', { session: await sessionFor(env, 'owner') });
    expect(r.status).toBe(200);
    expect(google[0].init.body.toString()).toContain('refresh_token=refresh-owner');
    const after = env.DB.get("SELECT refresh_token_enc FROM users WHERE id = 'owner'").refresh_token_enc;
    expect(after).not.toBe(before);
    expect(after.split('.')[1]).not.toBe(before.split('.')[1]); // new key id
  });
});

describe('rate limits', () => {
  it("caps one member's writes per minute, without affecting others", async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'guest:1', { kind: 'guest', name: 'Gran' });
    addMember(env, 'owner', 'guest:1', 'S1', { role: 'caregiver' });
    stubGoogle(emptySheet);
    const guest = await sessionFor(env, 'guest:1');
    const statuses = [];
    for (let i = 0; i < 31; i++) {
      statuses.push((await call(env, 'DELETE', '/api/events/nope', { session: guest })).status);
    }
    expect(statuses.slice(0, 30)).not.toContain(429);
    expect(statuses[30]).toBe(429);
    // reads still work, and the owner isn't throttled by the guest
    expect((await call(env, 'GET', '/api/home', { session: guest })).status).toBe(200);
    const owner = await sessionFor(env, 'owner');
    expect((await call(env, 'DELETE', '/api/events/nope', { session: owner })).status).not.toBe(429);
  });

  it('caps anonymous passkey challenges per IP', async () => {
    const ask = (ip) => call(env, 'POST', '/auth/passkey/options', { body: {}, headers: { 'CF-Connecting-IP': ip } });
    for (let i = 0; i < 20; i++) expect((await ask('1.2.3.4')).status).toBe(200);
    expect((await ask('1.2.3.4')).status).toBe(429);
    expect((await ask('5.6.7.8')).status).toBe(200);
    expect(env.DB.get('SELECT COUNT(*) AS n FROM webauthn_challenges').n).toBe(21);
  });

  it('a new window starts the count again', async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    const owner = await sessionFor(env, 'owner');
    stubGoogle(emptySheet);
    env.DB.run(`INSERT INTO rate_limits (key, window_start, count) VALUES ('w:m:owner', 0, 999)`);
    expect((await call(env, 'DELETE', '/api/events/nope', { session: owner })).status).not.toBe(429);
  });
});

describe('caching', () => {
  it('API and auth responses are never cached; static files are left alone', async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    stubGoogle();
    const picker = await call(env, 'GET', '/api/picker-config', { session: await sessionFor(env, 'owner') });
    expect(picker.status).toBe(200);
    expect(picker.headers.get('Cache-Control')).toBe('no-store');
    expect((await call(env, 'POST', '/auth/logout')).headers.get('Cache-Control')).toBe('no-store');
    expect((await call(env, 'GET', '/icons/favicon-64.png')).headers.get('Cache-Control')).toBeNull();
  });
});

describe('accepting an email invite', () => {
  it('joins the sheet as a partner, once', async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'p', { email: 'p@x.test' });
    env.DB.run(`INSERT INTO invites (id, inviter_id, email, sheet_id, created_at, role)
                VALUES ('inv', 'owner', 'p@x.test', 'S1', ?, 'partner')`, Date.now());
    const s = await sessionFor(env, 'p');
    expect((await call(env, 'POST', '/api/invite/accept', { session: s, body: {} })).status).toBe(200);
    expect(env.DB.get("SELECT sheet_id FROM users WHERE id = 'p'").sheet_id).toBe('S1');
    expect(env.DB.get("SELECT role FROM invites WHERE id = 'inv'").role).toBe('partner');
  });
});

describe('review follow-ups', () => {
  const SHEET = 'S1-aaaaaaaaaaaaaaaaaaaa';

  it("a member can't leave and re-pick the file to become its owner", async () => {
    await addUser(env, 'owner', { sheet: SHEET });
    await addUser(env, 'partner');
    addMember(env, 'owner', 'partner', SHEET);
    await addUser(env, 'guest:1', { kind: 'guest', name: 'Gran' });
    addMember(env, 'owner', 'guest:1', SHEET, { role: 'caregiver' });
    stubGoogle(sheetShape);
    const partner = await sessionFor(env, 'partner');
    await call(env, 'DELETE', '/api/sheet', { session: partner });
    const r = await call(env, 'PUT', '/api/sheet', { session: partner, body: { spreadsheetId: SHEET } });
    expect(r.status).toBe(200);
    expect((await r.json()).home.role).toBe('partner');
    expect((await call(env, 'POST', '/api/caregivers/link', { session: partner, body: { guestId: 'guest:1' } })).status).toBe(403);
    expect((await call(env, 'DELETE', '/api/caregivers/guest:1', { session: partner })).status).toBe(403);
  });

  it('the first to connect a file still owns it', async () => {
    await addUser(env, 'owner');
    stubGoogle(sheetShape);
    const r = await call(env, 'PUT', '/api/sheet', { session: await sessionFor(env, 'owner'), body: { spreadsheetId: SHEET } });
    expect((await r.json()).home.role).toBe('owner');
  });

  it("an owner leaving doesn't touch an ex-member who moved to their own tracker", async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'ex');
    addMember(env, 'owner', 'ex', 'S1');
    env.DB.run("UPDATE users SET sheet_id = 'OWN' WHERE id = 'ex'");
    env.DB.run(`INSERT INTO join_links (id, owner_id, created_by, sheet_id, created_at, expires_at)
                VALUES ('exlink', 'ex', 'ex', 'OWN', ?, ?)`, Date.now(), Date.now() + 1e8);
    await sessionFor(env, 'ex');
    await call(env, 'DELETE', '/api/sheet', { session: await sessionFor(env, 'owner') });
    expect(env.DB.get("SELECT COUNT(*) AS n FROM sessions WHERE user_id = 'ex'").n).toBe(1);
    expect(env.DB.get("SELECT COUNT(*) AS n FROM join_links WHERE id = 'exlink'").n).toBe(1);
  });

  it('a partner who leaves takes their unused invite links with them', async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'partner');
    addMember(env, 'owner', 'partner', 'S1');
    const partner = await sessionFor(env, 'partner');
    stubGoogle();
    const { url } = await (await call(env, 'POST', '/api/caregivers/link', { session: partner, body: {} })).json();
    await call(env, 'DELETE', '/api/sheet', { session: partner });
    expect((await call(env, 'GET', `/api/join/${url.split('/join/')[1]}`)).status).toBe(404);
  });

  it("cancelling invitations never unshares someone who's already a member", async () => {
    await addUser(env, 'owner', { sheet: 'S1' });
    await addUser(env, 'partner', { email: 'partner@x.test' });
    addMember(env, 'owner', 'partner', 'S1');
    env.DB.run(`INSERT INTO invites (id, inviter_id, email, sheet_id, created_at, role)
                VALUES ('dup', 'owner', 'partner@x.test', 'S1', ?, 'partner')`, Date.now());
    const google = stubGoogle(() => ({ permissions: [{ id: 'p1', emailAddress: 'partner@x.test', role: 'writer' }] }));
    const owner = await sessionFor(env, 'owner');
    await call(env, 'POST', '/api/caregivers/invites/cancel', { session: owner, body: {} });
    expect(google.filter((g) => g.method === 'DELETE')).toHaveLength(0);
    // and re-inviting an existing member is refused up front
    const again = await call(env, 'POST', '/api/share', { session: owner, body: { email: 'Partner@x.test' } });
    expect(again.status).toBe(400);
  });
});
