/**
 * Tinyloops Worker: serves the static PWA (via the assets binding, see
 * wrangler.toml) and implements /auth/* + /api/*.
 *
 * Design rule: the server owns ALL logic. Every GET endpoint returns
 * render-ready JSON for one view; every write re-reads the sheet and
 * returns a fresh home payload so the UI updates in a single round trip.
 * The client sends its wall-clock "now" with each request — the phone's
 * clock, not the server's, defines "today" (see time.js).
 */

import { Hono } from 'hono';
import {
  login, callback, logout, requireSession, sessionUser, createSession,
  accessToken, NeedsSignIn, randomToken, sha256Hex,
} from './auth.js';
import * as sheets from './sheets.js';
import * as passkeys from './passkeys.js';
import { buildHome, buildStats, buildDay, buildRhythm, buildExplore, TYPES, MAX_STATS_DAYS } from './views.js';
import { buildGrowth } from './growth.js';
import { buildMilestones } from './milestones.js';
import { buildWeaning } from './weaning.js';
import { isoToWallMs, dayStart, MS_PER_DAY } from './time.js';
import { eventParams, shareEmail, caregiverName, growthParams, profileParams,
  targetSchedule, buildTargetPlan } from './validate.js';
import { UserFacingError } from './errors.js';
import { demoEvents, demoGrowth, DEMO_SETTINGS } from './demo.js';

const app = new Hono();

// ---------- security headers on every response ----------

// Strict CSP: only same-origin scripts plus the Google Picker loader; no
// inline scripts (the app is all ES modules), no framing, connections only
// to our own origin. Blocks injected <script src>, and the exfiltration
// channels an inline handler would use, as defense-in-depth behind escaping.
// Google Picker origins are enumerated explicitly rather than wildcarded:
// it loads its bundle from apis.google.com only, lists files via XHR to
// the googleapis hosts, renders in a docs.google.com iframe, and pulls
// thumbnails from googleusercontent/gstatic. script-src deliberately omits
// accounts.google.com and www.gstatic.com: both host script gadgets (JSONP
// endpoints, old AngularJS) that would turn any HTML injection into script
// execution, and the Picker doesn't need either (checked by loading it in
// Chromium under this policy). style-src keeps 'unsafe-inline' only because
// the Picker injects a <style> element into our page. Any change here must
// be checked against the "connect an existing sheet" flow.
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://apis.google.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://*.googleusercontent.com https://ssl.gstatic.com https://www.gstatic.com",
  "connect-src 'self' https://www.googleapis.com https://content.googleapis.com https://docs.google.com",
  "frame-src https://docs.google.com https://accounts.google.com https://content.googleapis.com",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
].join('; ');

app.use('*', async (c, next) => {
  await next();
  c.header('Content-Security-Policy', CSP);
  c.header('X-Content-Type-Options', 'nosniff');
  // strict-origin-when-cross-origin (not same-origin): the Google Picker
  // validates its referrer-restricted API key via the Referer header, so
  // cross-origin requests must carry at least the origin. No paths leak.
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('X-Frame-Options', 'DENY');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  // API and auth responses are per-user and some carry live credentials
  // (the Picker's access token): never store them in any cache
  const { pathname, hostname } = new URL(c.req.url);
  if (pathname.startsWith('/api/') || pathname.startsWith('/auth/')) {
    c.header('Cache-Control', 'no-store');
  }
  // HSTS only where TLS exists (never on http://localhost — a cached HSTS
  // entry there would break local dev in that browser for months)
  if (hostname !== 'localhost' && hostname !== '127.0.0.1') {
    c.header('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
});

// CSRF defense-in-depth: reject any state-changing request whose Origin
// header isn't our own. SameSite=Lax already blocks cross-site credentialed
// fetches, but this also covers form-POST vectors like /auth/logout and is
// robust if any endpoint ever accepts a simple content-type. GET/HEAD are
// safe (no state change) and the OAuth callback lands via a GET redirect.
app.use('*', async (c, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next();
  const origin = c.req.header('Origin');
  if (origin && origin !== new URL(c.req.url).origin) {
    return c.json({ error: 'Cross-origin request rejected.' }, 403);
  }
  return next();
});

// ---------- helpers ----------

/** The client's wall-clock now. For reads a missing/invalid value falls
 *  back to server UTC (harmless — only affects "ago" text). Writes must use
 *  requireNow() instead, so a bad clock can't be stamped into the sheet. */
const nowWall = (c) => isoToWallMs(c.req.query('now')) ?? Date.now();

/** Like nowWall but rejects a missing/invalid `now`; use on write paths so
 *  server UTC is never written as the user's wall-clock time. */
function requireNow(c) {
  const now = isoToWallMs(c.req.query('now'));
  if (now == null) throw new UserFacingError('Missing or invalid time from your device.');
  return now;
}

const isDemo = (c) => c.req.query('demo') != null;

function statsRange(c, now) {
  const today = dayStart(now);
  let to = isoToWallMs(c.req.query('to')) ?? today;
  let from = isoToWallMs(c.req.query('from')) ?? to - 13 * MS_PER_DAY;
  from = dayStart(from); to = dayStart(to);
  if (from > to) return null;
  if ((to - from) / MS_PER_DAY + 1 > MAX_STATS_DAYS) return null;
  return { from, to };
}

// Callers are all behind requireSheet, so user.sheet_id is guaranteed set.
async function loadState(c) {
  return sheets.fetchState(c, c.get('user').sheet_id);
}

async function freshHome(c) {
  const state = await loadState(c);
  const home = buildHome(state.events, state.settings, nowWall(c));
  const user = c.get('user');
  home.email = user.email;
  home.guest = user.kind === 'guest';
  home.role = c.get('role');
  // guests have no Google account that could open the raw sheet
  home.sheetUrl = home.guest ? null : sheets.sheetUrl(user.sheet_id);
  return home;
}

const noSheet = (c) => c.json({ error: 'No tracker sheet connected yet.', code: 'no_sheet' }, 409);

// ---------- rate limits ----------

// Fixed-window counters in D1. Generous for a family's normal use, but they
// stop one member (or a stolen session) from flooding the owner's sheet and
// burning the owner's Google quota, and cap anonymous endpoints per IP.
const LIMITS = {
  writeMinute: { limit: 30, windowMs: 60_000 },
  writeDay: { limit: 600, windowMs: MS_PER_DAY },
  anonMinute: { limit: 20, windowMs: 60_000 },
};

/** Count one hit against each [key, limit] pair, in a single round trip;
 *  true while every counter is within its limit. */
async function withinLimits(c, checks) {
  const db = c.env.DB;
  const now = Date.now();
  const results = await db.batch(checks.map(([key, { windowMs }]) => db.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
       window_start = excluded.window_start
     RETURNING count`)
    .bind(key, now - (now % windowMs))));
  const counts = results.map((r) => r.results[0].count);
  // Opportunistically sweep counters idle for 2+ days — rarely, not on
  // every fresh minute window (which for a family is nearly every write).
  if (counts.includes(1) && Math.random() < 0.05) {
    await db.prepare('DELETE FROM rate_limits WHERE window_start < ?')
      .bind(now - 2 * MS_PER_DAY).run();
  }
  return counts.every((n, i) => n <= checks[i][1].limit);
}

const tooMany = (c) => c.json(
  { error: 'Too many requests in a short time — please wait a moment and try again.' }, 429);

/** Per-IP limit for endpoints that work without a session. */
const anonLimit = async (c, next) => {
  const ip = c.req.header('CF-Connecting-IP') || 'unknown';
  if (!await withinLimits(c, [[`ip:${ip}`, LIMITS.anonMinute]])) return tooMany(c);
  return next();
};

// ---------- auth ----------

app.use('/auth/*', anonLimit);
app.get('/auth/login', login);
app.get('/auth/callback', callback);
app.post('/auth/logout', logout);

// Passkey sign-in (no session — it CREATES the session). Registration lives
// under /api/* so the session middleware guards it.
app.post('/auth/passkey/options', passkeys.signInOptions);
app.post('/auth/passkey', passkeys.signIn);

// ---------- caregiver join ----------

// Registered BEFORE the session middleware: a brand-new caregiver arrives
// with no session — and needs no Google account at all. A signed-in Google
// user hitting the same link attaches their existing account instead (the
// session is looked up optionally). Sheet access works either way because
// the accepted-invite row written here makes requireSheet proxy the
// caregiver's sheet I/O through the link owner's Google credentials.

const JOIN_TTL_MS = 2 * MS_PER_DAY;
const JOIN_CODE_RE = /^[a-f0-9]{64}$/;

/** The live (unused, unexpired) join link for the :code param, or null. */
async function liveJoinLink(c) {
  const code = c.req.param('code');
  if (!JOIN_CODE_RE.test(code)) return null;
  return c.env.DB.prepare(
    `SELECT l.*, u.email AS owner_email FROM join_links l
     JOIN users u ON u.id = l.owner_id
     WHERE l.id = ? AND l.used_at IS NULL AND l.expires_at > ?`)
    .bind(await sha256Hex(code), Date.now()).first();
}

app.on('POST', '/api/join/*', anonLimit);

const deadLink = (c) => c.json(
  { error: 'This invitation link is no longer valid — ask for a fresh one.' }, 404);

app.get('/api/join/:code', async (c) => {
  const link = await liveJoinLink(c);
  if (!link) return deadLink(c);
  const user = await sessionUser(c);
  return c.json({
    from: link.owner_email,
    relink: Boolean(link.guest_id),
    signedIn: user ? {
      email: user.email, name: user.name,
      hasSheet: Boolean(user.sheet_id), guest: user.kind === 'guest',
    } : null,
  });
});

app.post('/api/join/:code', async (c) => {
  const link = await liveJoinLink(c);
  if (!link) return deadLink(c);
  const user = await sessionUser(c);

  // Reject wrong-state visitors BEFORE burning the single-use link, so the
  // intended caregiver can still join with it afterwards.
  if (link.guest_id && user) {
    throw new UserFacingError('This link signs an existing caregiver back in — ' +
      'open it on their device instead.');
  }
  if (user) {
    if (user.kind === 'guest') {
      throw new UserFacingError('This device is already connected as a caregiver — ' +
        'sign out first to join as someone else.');
    }
    if (user.sheet_id === link.sheet_id) {
      throw new UserFacingError('You already have access to this tracker.');
    }
    if (user.sheet_id) {
      throw new UserFacingError('This account is already connected to a tracker sheet — ' +
        'disconnect it first (Switch sheet) to join a shared one.');
    }
  }
  const name = !user && !link.guest_id
    ? caregiverName((await c.req.json().catch(() => ({}))).name) : null;

  // Single-use: claim atomically so a re-posted code can't join twice.
  const now = Date.now();
  const claimed = await c.env.DB.prepare(
    'UPDATE join_links SET used_at = ? WHERE id = ? AND used_at IS NULL')
    .bind(now, link.id).run();
  if (!claimed.meta.changes) return deadLink(c);

  if (link.guest_id) {
    // sign the existing guest caregiver back in on this device
    await createSession(c, link.guest_id);
    return c.json({ ok: true });
  }

  // One batch, all-or-nothing: a user row with sheet_id but no accepted
  // invite would be a member requireSheet can't proxy and the owner can't
  // even see to revoke.
  const userId = user ? user.id : 'guest:' + crypto.randomUUID();
  await c.env.DB.batch([
    user
      ? c.env.DB.prepare('UPDATE users SET sheet_id = ? WHERE id = ?')
        .bind(link.sheet_id, userId)
      : c.env.DB.prepare(
        `INSERT INTO users (id, email, name, kind, sheet_id, created_at)
         VALUES (?, '', ?, 'guest', ?, ?)`)
        .bind(userId, name, link.sheet_id, now),
    // the standing membership record requireSheet resolves to the owner's token
    membershipStmt(c.env.DB, {
      inviterId: link.owner_id, email: user ? user.email : '', sheetId: link.sheet_id,
      memberId: userId, role: 'caregiver', now,
    }),
  ]);

  // A Google account joining by link is a caregiver: in-app access only.
  // The raw file is deliberately NOT shared with it (unlike a partner's
  // email invite): Drive access would let it pick the file itself and
  // connect it with its own token, outside the caregiver role.
  if (!user) await createSession(c, userId);
  return c.json({ ok: true });
});

// ---------- demo (read-only, no session) ----------

app.use('/api/*', async (c, next) => {
  if (!isDemo(c)) return requireSession(c, next);
  if (c.req.method !== 'GET') {
    return c.json({ error: 'Demo mode is read-only.' }, 403);
  }
  const now = nowWall(c);
  const path = new URL(c.req.url).pathname;
  if (path === '/api/me') {
    return c.json({ email: 'demo@example.com', hasSheet: true, demo: true });
  }
  // pure computation (no demo data behind it) — works in the demo settings
  // form too, so the builder can be tried before signing up
  if (path === '/api/target-plan') return c.json(buildTargetPlan(c.req.query()));
  // after /api/me: demoEvents caches per day anchored to the FIRST caller's
  // `now`, so a session check without a now param must not warm that cache
  const events = demoEvents(now);
  if (path === '/api/home') {
    const home = buildHome(events, DEMO_SETTINGS, now);
    home.email = 'demo@example.com';
    home.sheetUrl = null;
    return c.json(home);
  }
  if (path === '/api/stats') {
    const r = statsRange(c, now);
    if (!r) return c.json({ error: 'Invalid date range.' }, 400);
    const stats = buildStats(events, DEMO_SETTINGS, r.from, r.to);
    stats.rhythm = buildRhythm(events, DEMO_SETTINGS, now, r.from, r.to);
    stats.explore = buildExplore(events, DEMO_SETTINGS, now, r.from, r.to);
    return c.json(stats);
  }
  if (path.startsWith('/api/days/')) {
    const date = isoToWallMs(path.slice('/api/days/'.length));
    if (date == null) return c.json({ error: 'Invalid date.' }, 400);
    return c.json(buildDay(events, date, now, DEMO_SETTINGS));
  }
  if (path === '/api/growth') {
    const g = demoGrowth(now);
    return c.json(buildGrowth(g.measurements, { ...DEMO_SETTINGS, ...g.settings }, now));
  }
  if (path === '/api/milestones') {
    // the demo baby's birth date lives with the demo growth data
    return c.json(buildMilestones(events,
      { ...DEMO_SETTINGS, ...demoGrowth(now).settings }, now));
  }
  if (path === '/api/weaning') return c.json(buildWeaning(events, DEMO_SETTINGS, now));
  return c.json({ error: 'Not available in demo mode.' }, 404);
});

// Per-user write limits (after the session middleware, so c.var.user is set).
app.use('/api/*', async (c, next) => {
  const user = c.get('user');
  if (!user || ['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next();
  const ok = await withinLimits(c, [
    [`w:m:${user.id}`, LIMITS.writeMinute],
    [`w:d:${user.id}`, LIMITS.writeDay],
  ]);
  return ok ? next() : tooMany(c);
});

// Guard the sheet-backed routes so each handler can assume user.sheet_id.
// Registered after the session middleware (so c.var.user is set) and NOT on
// /api/me or /api/sheet* (they set/clear the sheet) or /api/picker-config.
// In demo mode the middleware above returns before reaching here.
//
// If this user joined their current sheet by accepting an invite, sheet I/O
// must run with the INVITER's Google credentials (drive.file grants are per
// account — being shared the file doesn't let the invitee's own token open
// it). Scoped to the invited sheet only: if the user later switches to a
// different sheet, the lookup misses and their own token is used again.
const requireSheet = async (c, next) => {
  const user = c.get('user');
  if (!user.sheet_id) return noSheet(c);
  const inviter = await c.env.DB.prepare(
    `SELECT u.*, i.role AS member_role FROM invites i JOIN users u ON u.id = i.inviter_id
     WHERE i.accepted_by = ? AND i.sheet_id = ?
     ORDER BY i.accepted_at DESC LIMIT 1`)
    .bind(user.id, user.sheet_id).first();
  // The sheet owner is whoever reaches it with their own token (no
  // membership row). Members get the role their invitation granted.
  const via = inviter && inviter.id !== user.id ? inviter : null;
  c.set('role', 'owner');
  if (user.kind === 'guest' && !via) {
    // a guest has no Google token of its own: without a live membership
    // there's no tracker it can reach — never treat it as an owner
    await removeMember(c, user, user.sheet_id);
    return c.json({ error: 'This caregiver access has ended.' }, 401);
  }
  if (via) {
    // A membership is only as live as the inviter's own connection: once
    // they disconnect or switch away from this sheet, nobody may keep
    // proxying through their Google token. (leaveStmts() removes such
    // members; this is the backstop for any row it missed.)
    if (via.sheet_id !== user.sheet_id) {
      // finish the removal (so nobody is left stuck on a dead sheet) and
      // send them to the connect screen
      await removeMember(c, user, user.sheet_id);
      return c.json({
        error: "This tracker's owner has disconnected it — ask them for a new invite.",
        code: 'no_sheet',
      }, 409);
    }
    c.set('tokenUser', via);
    c.set('role', via.member_role);
  }
  await next();
};
app.use('/api/home', requireSheet);
app.use('/api/stats', requireSheet);
app.use('/api/days/*', requireSheet);
app.use('/api/events', requireSheet);
app.use('/api/events/*', requireSheet);
app.use('/api/settings', requireSheet);
app.use('/api/share', requireSheet);
app.use('/api/growth', requireSheet);
app.use('/api/growth/*', requireSheet);
app.use('/api/milestones', requireSheet);
app.use('/api/weaning', requireSheet);
app.use('/api/caregivers', requireSheet);
app.use('/api/caregivers/*', requireSheet);

// Guests (link-joined caregivers with no Google account) can log and edit,
// but never manage sheet connections, credentials or who has access.
const notGuest = async (c, next) => {
  if (c.get('user').kind === 'guest') {
    return c.json({ error: 'Only the account that owns the tracker can do this.' }, 403);
  }
  return next();
};
app.use('/api/share', notGuest);
app.use('/api/sheet', notGuest);
app.use('/api/picker-config', notGuest);
app.use('/api/caregivers', notGuest);
app.use('/api/caregivers/*', notGuest);

// Access management by role (set by requireSheet). Sharing the raw file and
// removing or re-linking people is the owner's alone; a partner may also
// invite new caregivers and see who has access; a caregiver who joined by
// link — with or without a Google account — only logs.
const OWNER_ONLY = 'Only the tracker’s owner can do this.';
const allowRoles = (...roles) => async (c, next) => (roles.includes(c.get('role'))
  ? next()
  : c.json({ error: roles.includes('partner') ? 'Caregivers can’t manage access.' : OWNER_ONLY }, 403));
app.use('/api/share', allowRoles('owner'));
app.use('/api/caregivers', allowRoles('owner', 'partner'));
app.use('/api/caregivers/*', allowRoles('owner', 'partner'));

// ---------- passkey registration (any signed-in user, guests included) ----------

app.post('/api/passkey/options', passkeys.registerOptions);
app.post('/api/passkey/register', passkeys.register);

// ---------- session info ----------

const INVITE_TTL_MS = 30 * MS_PER_DAY;

/** Newest live (unaccepted, unexpired) invite addressed to this email. */
function pendingInvite(c, email) {
  if (!email) return null; // guests have no email to be invited by
  return c.env.DB.prepare(
    `SELECT i.*, u.email AS inviter_email FROM invites i
     JOIN users u ON u.id = i.inviter_id
     WHERE i.email = ? AND i.accepted_by IS NULL AND i.created_at > ?
     ORDER BY i.created_at DESC LIMIT 1`)
    .bind(email.toLowerCase(), Date.now() - INVITE_TTL_MS).first();
}

app.get('/api/me', async (c) => {
  const user = c.get('user');
  // surface a waiting invite only while there's no sheet yet — that's the
  // moment the Connect screen can offer one-tap accept
  const invite = user.sheet_id ? null : await pendingInvite(c, user.email);
  const guest = user.kind === 'guest';
  return c.json({
    email: user.email,
    name: user.name || null,
    guest,
    hasSheet: Boolean(user.sheet_id),
    // guests have no Google account that could open the raw sheet
    sheetUrl: user.sheet_id && !guest ? sheets.sheetUrl(user.sheet_id) : null,
    invite: invite ? { from: invite.inviter_email } : null,
  });
});

// ---------- views ----------

app.get('/api/home', async (c) => {
  return c.json(await freshHome(c));
});

app.get('/api/stats', async (c) => {
  const r = statsRange(c, nowWall(c));
  if (!r) return c.json({ error: 'Invalid date range.' }, 400);
  const state = await loadState(c);
  const stats = buildStats(state.events, state.settings, r.from, r.to);
  // rhythm rides along on /api/stats: it needs no extra sheet read, and a
  // separate endpoint would double the Google quota cost of the Stats page
  stats.rhythm = buildRhythm(state.events, state.settings, nowWall(c), r.from, r.to);
  stats.explore = buildExplore(state.events, state.settings, nowWall(c), r.from, r.to);
  return c.json(stats);
});

app.get('/api/days/:date', async (c) => {
  const date = isoToWallMs(c.req.param('date'));
  if (date == null) return c.json({ error: 'Invalid date.' }, 400);
  const state = await loadState(c);
  return c.json(buildDay(state.events, date, nowWall(c), state.settings));
});

// ---------- milestones (ordinary Log rows, shown as a timeline by age) ----------

app.get('/api/milestones', async (c) => {
  const state = await loadState(c);
  return c.json(buildMilestones(state.events, state.settings, nowWall(c)));
});

// ---------- weaning (a first-foods chart built from the Solids rows) ----------

app.get('/api/weaning', async (c) => {
  const state = await loadState(c);
  return c.json(buildWeaning(state.events, state.settings, nowWall(c)));
});

// ---------- growth (measurements + WHO centile charts) ----------

async function freshGrowth(c) {
  const state = await sheets.fetchGrowthState(c, c.get('user').sheet_id);
  const growth = buildGrowth(state.measurements, state.settings, nowWall(c));
  // a hand-made 'Growth' tab we refuse to touch — the UI explains why
  // adding measurements won't work until it's renamed or cleared
  if (state.foreignGrowth) growth.foreignTab = true;
  return growth;
}

app.get('/api/growth', async (c) => c.json(await freshGrowth(c)));

app.post('/api/growth', async (c) => {
  const user = c.get('user');
  const p = growthParams(await c.req.json(), requireNow(c));
  const id = await sheets.addMeasurement(c, user.sheet_id, p, user.name || user.email);
  return c.json({ id, growth: await freshGrowth(c) });
});

app.delete('/api/growth/:id', async (c) => {
  await sheets.deleteMeasurement(c, c.get('user').sheet_id, c.req.param('id'));
  return c.json({ growth: await freshGrowth(c) });
});

// the profile (birth date + sex) lives in the sheet's Settings tab, so both
// partners share it — it's what places measurements on the WHO age axis
app.put('/api/growth/profile', async (c) => {
  const p = profileParams(await c.req.json(), requireNow(c));
  await sheets.setSettings(c, c.get('user').sheet_id, [
    ['baby_birth_date', p.birthDate],
    ['baby_sex', p.sex],
  ]);
  return c.json({ growth: await freshGrowth(c) });
});

// ---------- writes (each returns a fresh home payload) ----------

app.post('/api/events', async (c) => {
  const user = c.get('user');
  const p = eventParams(await c.req.json());
  const id = await sheets.addEvent(c, user.sheet_id, p, user.name || user.email);
  return c.json({ id, home: await freshHome(c) });
});

app.post('/api/events/:id/stop', async (c) => {
  await sheets.stopEvent(c, c.get('user').sheet_id, c.req.param('id'), requireNow(c));
  return c.json({ home: await freshHome(c) });
});

app.patch('/api/events/:id', async (c) => {
  const p = eventParams(await c.req.json());
  p.id = c.req.param('id');
  await sheets.updateEvent(c, c.get('user').sheet_id, p);
  return c.json({ home: await freshHome(c) });
});

app.delete('/api/events/:id', async (c) => {
  await sheets.deleteEvent(c, c.get('user').sheet_id, c.req.param('id'));
  return c.json({ home: await freshHome(c) });
});

// ---------- settings (stored in the sheet's Settings tab, shared) ----------

app.put('/api/settings', async (c) => {
  const user = c.get('user');
  const body = await c.req.json();
  const ml = Number(body.breastfeedMl);
  if (!(ml > 0) || ml > 1000) throw new UserFacingError('Please enter a nursing amount between 1 and 1000 ml.');
  const list = (Array.isArray(body.enabledTypes) ? body.enabledTypes : [])
    .filter((k) => TYPES[k]);
  if (!list.length) throw new UserFacingError('Keep at least one activity visible.');
  // night window: HH:MM strings straight into the sheet (readable contract)
  const hm = /^([01]?\d|2[0-3]):[0-5]\d$/;
  const nightStart = String(body.nightStart || '');
  const nightEnd = String(body.nightEnd || '');
  if (!hm.test(nightStart) || !hm.test(nightEnd)) {
    throw new UserFacingError('Please set the night start and end times.');
  }
  const target = targetSchedule(body); // canonical plan strings ('' = no plan)
  await sheets.setSettings(c, user.sheet_id, [
    ['breastfeed_ml', Math.round(ml)],
    ['enabled_types', Object.keys(TYPES).filter((k) => list.includes(k)).join(',')],
    ['night_start', nightStart],
    ['night_end', nightEnd],
    ['target_naps', target.targetNaps],
    ['target_feeds', target.targetFeeds],
    // a tab still running an older build doesn't send solids: leave them be
    ...(body.targetSolids === undefined ? [] : [['target_solids', target.targetSolids]]),
  ]);
  return c.json({ home: await freshHome(c) });
});

// The target-day builder: counts in, evenly-spaced canonical plan strings
// out, for the client to drop into the plan fields (tweak, then save as
// usual). Pure computation — the night window rides in from the form, so
// there's no sheet round-trip and no requireSheet.
app.get('/api/target-plan', (c) => c.json(buildTargetPlan(c.req.query())));

// ---------- partner sharing ----------

app.post('/api/share', async (c) => {
  const user = c.get('user');
  const email = shareEmail((await c.req.json()).email);
  if (email.toLowerCase() === user.email.toLowerCase()) {
    throw new UserFacingError("That's your own account — enter your partner's email.");
  }
  const [member, pending] = (await c.env.DB.batch([
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE sheet_id = ? AND lower(email) = ?')
      .bind(user.sheet_id, email.toLowerCase()),
    c.env.DB.prepare(
      'SELECT COUNT(*) AS n FROM invites WHERE inviter_id = ? AND accepted_by IS NULL')
      .bind(user.id),
  ])).map((r) => r.results[0]);
  if (member.n) throw new UserFacingError('That account already has access to this tracker.');
  if (pending.n >= 10) {
    throw new UserFacingError('Too many open invitations — ask your partner to accept one first.');
  }

  // Best-effort Drive share so the partner's own Google account can open the
  // raw sheet too. A 400 is a bad address and fails the invite; anything
  // else (e.g. Drive API unavailable) must not block the in-app invite,
  // which works through the token proxy regardless.
  let driveShared = true;
  try {
    await sheets.shareSheet(c, user.sheet_id, email);
  } catch (err) {
    if (err.status === 400) throw err;
    driveShared = false;
  }

  // One live invite per (inviter, email): re-inviting replaces the old one.
  const now = Date.now();
  await c.env.DB.prepare(
    'DELETE FROM invites WHERE inviter_id = ? AND email = ? AND accepted_by IS NULL')
    .bind(user.id, email.toLowerCase()).run();
  await c.env.DB.prepare(
    `INSERT INTO invites (id, inviter_id, email, sheet_id, created_at, role)
     VALUES (?, ?, ?, ?, ?, 'partner')`)
    .bind(crypto.randomUUID(), user.id, email.toLowerCase(), user.sheet_id, now).run();
  return c.json({ ok: true, driveShared });
});

// ---------- caregiver management (behind requireSheet + notGuest) ----------

const JOIN_LINK_CAP = 10;

app.post('/api/caregivers/link', async (c) => {
  // The link binds the joiner to the CREDENTIAL HOLDER — the sheet owner
  // even when an invited partner minted it — so the caregiver's sheet I/O
  // always proxies through a Google token that can open the sheet.
  const owner = c.get('tokenUser') || c.get('user');
  const sheetId = c.get('user').sheet_id;
  const now = Date.now();
  // opportunistic GC of dead links, mirroring the sessions sweep
  await c.env.DB.prepare('DELETE FROM join_links WHERE expires_at < ?').bind(now).run();
  const open = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM join_links
     WHERE owner_id = ? AND used_at IS NULL AND expires_at > ?`)
    .bind(owner.id, now).first();
  if (open.n >= JOIN_LINK_CAP) {
    throw new UserFacingError('Too many unused invite links — wait for one to be used or expire.');
  }
  const body = await c.req.json().catch(() => ({}));
  let guestId = null;
  if (body.guestId != null) {
    // a sign-back-in link IS that guest's account — owner only
    if (c.get('role') !== 'owner') return c.json({ error: OWNER_ONLY }, 403);
    // re-link: this link signs an existing guest caregiver back in (new
    // phone, lost session) instead of creating another account
    const guest = await c.env.DB.prepare(
      `SELECT u.id FROM invites i JOIN users u ON u.id = i.accepted_by
       WHERE i.sheet_id = ? AND i.accepted_by = ? AND u.kind = 'guest' LIMIT 1`)
      .bind(sheetId, String(body.guestId)).first();
    if (!guest) throw new UserFacingError('That caregiver is not connected to this tracker.');
    guestId = guest.id;
  }
  const code = randomToken();
  // created_by: who minted it, so removing that person kills their links too
  await c.env.DB.prepare(
    `INSERT INTO join_links (id, owner_id, created_by, sheet_id, guest_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(await sha256Hex(code), owner.id, c.get('user').id, sheetId, guestId, now,
      now + JOIN_TTL_MS).run();
  return c.json({ url: `${new URL(c.req.url).origin}/join/${code}` });
});

app.get('/api/caregivers', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const now = Date.now();
  const [{ results: rows }, { results: [open] }] = await db.batch([
    db.prepare(
      `SELECT u.id, u.kind, u.name, u.email, MAX(i.accepted_at) AS accepted_at,
              (SELECT MAX(s.last_seen) FROM sessions s WHERE s.user_id = u.id) AS last_seen
       FROM invites i JOIN users u ON u.id = i.accepted_by AND u.sheet_id = i.sheet_id
       WHERE i.sheet_id = ?
       GROUP BY u.id ORDER BY accepted_at`)
      .bind(user.sheet_id),
    db.prepare(
      `SELECT (SELECT COUNT(*) FROM join_links
               WHERE sheet_id = ? AND used_at IS NULL AND expires_at > ?) +
              (SELECT COUNT(*) FROM invites
               WHERE sheet_id = ? AND accepted_by IS NULL AND created_at > ?) AS n`)
      .bind(user.sheet_id, now, user.sheet_id, now - INVITE_TTL_MS),
  ]);
  const seen = (ms) => {
    if (ms == null) return 'never signed in';
    const d = Math.floor((now - ms) / MS_PER_DAY);
    return d === 0 ? 'active today' : d === 1 ? 'active yesterday' : `active ${d} days ago`;
  };
  // the sheet owner has no invite row — list them first so "Who has access"
  // is complete for an invited partner looking at it
  const owner = c.get('tokenUser') || user;
  return c.json({
    openInvites: open.n,
    caregivers: [{
      id: owner.id,
      label: owner.name || owner.email,
      sub: 'sheet owner',
      guest: false,
      owner: true,
      self: owner.id === user.id,
    }, ...rows.map((r) => ({
      id: r.id,
      label: r.name || r.email,
      sub: (r.kind === 'guest' ? 'no Google account · ' : '') + seen(r.last_seen),
      guest: r.kind === 'guest',
      self: r.id === user.id,
    }))],
  });
});

/** An accepted membership: `memberId` reaches `sheetId` through
 *  `inviterId`'s Google token, with `role`. */
const membershipStmt = (db, { inviterId, email, sheetId, memberId, role, now }) => db.prepare(
  `INSERT INTO invites (id, inviter_id, email, sheet_id, created_at, accepted_by, accepted_at, role)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  .bind(crypto.randomUUID(), inviterId, email.toLowerCase(), sheetId, now, memberId, now, role);

/** Statements revoking one member's access to sheetId: their membership
 *  record and unused links they handed out, their sessions (unless
 *  signOut is false), and for a guest (who exists only as a member of this
 *  sheet) the account and every way back in. */
function removalStmts(db, member, sheetId, { signOut = true } = {}) {
  const stmts = [
    ...(signOut ? [db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(member.id)] : []),
    db.prepare('DELETE FROM invites WHERE sheet_id = ? AND accepted_by = ?')
      .bind(sheetId, member.id),
    // invite links they handed out but nobody has used yet
    db.prepare('DELETE FROM join_links WHERE created_by = ? AND sheet_id = ? AND used_at IS NULL')
      .bind(member.id, sheetId),
  ];
  if (member.kind === 'guest') {
    stmts.push(
      db.prepare('DELETE FROM join_links WHERE guest_id = ?').bind(member.id),
      db.prepare('DELETE FROM passkeys WHERE user_id = ?').bind(member.id),
      db.prepare('DELETE FROM users WHERE id = ?').bind(member.id));
  } else {
    stmts.push(db.prepare('UPDATE users SET sheet_id = NULL WHERE id = ? AND sheet_id = ?')
      .bind(member.id, sheetId));
  }
  return stmts;
}

const removeMember = (c, member, sheetId) =>
  c.env.DB.batch(removalStmts(c.env.DB, member, sheetId));

/** Statements for the user leaving their current sheet (disconnect, or
 *  moving to `nextSheetId`). Everyone whose access runs through THIS
 *  user's Google token loses it, and any open invitation or join link for
 *  the sheet dies with it — otherwise they'd keep proxying through a token
 *  whose owner can no longer even see them to revoke them. If the user was
 *  themselves a member of someone else's sheet, they simply leave it.
 *  Callers run these in one batch, with their own writes. */
async function leaveStmts(c, user, nextSheetId = null) {
  const db = c.env.DB;
  const sheetId = user.sheet_id;
  const moveTo = db.prepare('UPDATE users SET sheet_id = ? WHERE id = ?')
    .bind(nextSheetId, user.id);
  if (!sheetId) return [moveTo];
  // (u.sheet_id = i.sheet_id: people who already moved on to their own
  // tracker aren't members any more, and must not be signed out)
  const members = (await db.prepare(
    `SELECT DISTINCT u.* FROM invites i JOIN users u ON u.id = i.accepted_by
     WHERE i.inviter_id = ? AND i.sheet_id = ? AND u.id != ? AND u.sheet_id = i.sheet_id`)
    .bind(user.id, sheetId, user.id).all()).results;
  return [
    ...members.flatMap((m) => removalStmts(db, m, sheetId)),
    // pending invites, plus stale rows of people who already moved on
    db.prepare('DELETE FROM invites WHERE inviter_id = ? AND sheet_id = ?')
      .bind(user.id, sheetId),
    // unused links through this user's token
    db.prepare('DELETE FROM join_links WHERE sheet_id = ? AND used_at IS NULL AND owner_id = ?')
      .bind(sheetId, user.id),
    ...removalStmts(db, user, sheetId, { signOut: false }),
    moveTo,
  ];
}

/** Best-effort: take back each email's Drive share of the sheet (with the
 *  owner's own token). False if Google refused any of them. */
async function revokeDrive(c, sheetId, emails) {
  if (!emails.length) return true;
  try {
    await sheets.unshareSheet(c, sheetId, emails);
    return true;
  } catch (err) {
    console.error('unshare failed', err.status);
    return false;
  }
}

app.delete('/api/caregivers/:id', allowRoles('owner'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  if (id === user.id) throw new UserFacingError("You can't remove yourself.");
  // u.sheet_id = i.sheet_id: someone who has since moved to their own
  // tracker is no longer a member, and must not be signed out by us
  const member = await c.env.DB.prepare(
    `SELECT u.* FROM invites i JOIN users u ON u.id = i.accepted_by AND u.sheet_id = i.sheet_id
     WHERE i.sheet_id = ? AND i.accepted_by = ? LIMIT 1`)
    .bind(user.sheet_id, id).first();
  if (!member) throw new UserFacingError('That person is not connected to this tracker.');
  await removeMember(c, member, user.sheet_id);
  // Joining shared the raw file with their Google account too; take that
  // back, or they could keep editing it in Google Sheets (and even connect
  // it again with their own token).
  const emails = member.kind !== 'guest' && member.email ? [member.email] : [];
  return c.json({ ok: true, driveRevoked: await revokeDrive(c, user.sheet_id, emails) });
});

// Cancel every open invitation to this sheet: unused join links and
// pending email invites (whose Drive share is taken back too).
app.post('/api/caregivers/invites/cancel', allowRoles('owner'), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  // skip emails of people already on the sheet: their Drive access is
  // part of their membership, not of the leftover invitation
  const [{ results: pending }] = await db.batch([
    db.prepare(
      `SELECT DISTINCT i.email FROM invites i
       WHERE i.sheet_id = ? AND i.accepted_by IS NULL AND NOT EXISTS
         (SELECT 1 FROM users u WHERE u.sheet_id = i.sheet_id AND lower(u.email) = i.email)`)
      .bind(user.sheet_id),
    db.prepare('DELETE FROM join_links WHERE sheet_id = ? AND used_at IS NULL')
      .bind(user.sheet_id),
    db.prepare('DELETE FROM invites WHERE sheet_id = ? AND accepted_by IS NULL')
      .bind(user.sheet_id),
  ]);
  const driveRevoked = await revokeDrive(c, user.sheet_id, pending.map((p) => p.email));
  return c.json({ ok: true, driveRevoked });
});

app.post('/api/invite/accept', async (c) => {
  const user = c.get('user');
  if (user.sheet_id) {
    throw new UserFacingError('This account is already connected to a tracker sheet.');
  }
  const invite = await pendingInvite(c, user.email);
  if (!invite) {
    throw new UserFacingError('No open invitation for this account — ask your partner to invite ' +
      user.email + ', or pick the shared sheet below.');
  }
  const now = Date.now();
  // One batch, and the sheet is only set if THIS request claimed the
  // invite: otherwise a replaced or already-accepted invite would leave the
  // user on the sheet with no membership record behind it.
  const [claimed] = await c.env.DB.batch([
    c.env.DB.prepare(
      'UPDATE invites SET accepted_by = ?, accepted_at = ? WHERE id = ? AND accepted_by IS NULL')
      .bind(user.id, now, invite.id),
    c.env.DB.prepare(
      `UPDATE users SET sheet_id = ? WHERE id = ? AND EXISTS
       (SELECT 1 FROM invites WHERE id = ? AND accepted_by = ? AND accepted_at = ?)`)
      .bind(invite.sheet_id, user.id, invite.id, user.id, now),
  ]);
  if (!claimed.meta.changes) {
    throw new UserFacingError('That invitation is no longer open — ask for a new one.');
  }
  return c.json({ ok: true });
});

// ---------- sheet connect / create / switch ----------

app.post('/api/sheet', async (c) => {
  const user = c.get('user');
  const id = await sheets.createTrackerSheet(c);
  await c.env.DB.batch(await leaveStmts(c, user, id));
  user.sheet_id = id;
  c.set('role', 'owner'); // a sheet this user just created
  return c.json({ home: await freshHome(c) });
});

app.put('/api/sheet', async (c) => {
  const user = c.get('user');
  const { spreadsheetId } = await c.req.json();
  if (!/^[\w-]{20,60}$/.test(String(spreadsheetId || ''))) {
    return c.json({ error: 'Invalid spreadsheet.' }, 400);
  }
  const shape = await sheets.inspectSheet(c, spreadsheetId);
  if (shape !== 'ok') {
    return c.json({
      shape,
      error: "That spreadsheet doesn't look like a tracker sheet. " +
        'Pick the one shared with you, or create a new one instead.',
    }, 422);
  }
  // reconnecting the very same sheet changes nothing — keep its members
  if (user.sheet_id === spreadsheetId) return c.json({ home: await freshHome(c) });
  // Ownership is first come: if someone already owns this file in
  // tinyloops (reaches it with their own token), picking it — possible
  // because they shared it on Drive — joins it as their partner. Never as a
  // second owner: a member could otherwise leave, re-pick the file and come
  // back with the power to manage everyone else's access.
  const owner = await c.env.DB.prepare(
    `SELECT u.* FROM users u
     WHERE u.sheet_id = ? AND u.id != ? AND u.kind = 'google'
       AND NOT EXISTS (SELECT 1 FROM invites i WHERE i.accepted_by = u.id AND i.sheet_id = u.sheet_id)
     ORDER BY u.created_at LIMIT 1`)
    .bind(spreadsheetId, user.id).first();
  await c.env.DB.batch([
    ...await leaveStmts(c, user, spreadsheetId),
    ...(owner ? [membershipStmt(c.env.DB, {
      inviterId: owner.id, email: user.email, sheetId: spreadsheetId,
      memberId: user.id, role: 'partner', now: Date.now(),
    })] : []),
  ]);
  user.sheet_id = spreadsheetId;
  if (owner) c.set('tokenUser', owner);
  c.set('role', owner ? 'partner' : 'owner');
  return c.json({ home: await freshHome(c) });
});

app.delete('/api/sheet', async (c) => {
  await c.env.DB.batch(await leaveStmts(c, c.get('user')));
  return c.json({ ok: true });
});

// ---------- the Google Picker's short-lived credentials ----------

app.get('/api/picker-config', async (c) => {
  return c.json({
    accessToken: await accessToken(c),
    apiKey: c.env.GOOGLE_API_KEY,
    appId: c.env.GOOGLE_APP_ID,
  });
});

// ---------- static assets ----------

// Everything not matched above is a static file (HTML/JS/CSS/icons). Forward
// to the assets binding so the security-headers middleware still runs on it.
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

// ---------- errors ----------

app.onError((err, c) => {
  if (err instanceof NeedsSignIn) {
    return c.json({ error: 'Sign-in required' }, 401);
  }
  if (err instanceof UserFacingError) {
    return c.json({ error: err.message }, 400);
  }
  console.error(err);
  return c.json({ error: 'Something went wrong on the server.' }, 500);
});

export default app;
