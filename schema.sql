-- Tinyloops D1 schema: the full current schema, used for new databases.
-- Existing databases are upgraded with the files in migrations/.
--
-- Baby data lives in each family's own Google Sheet, never here. D1 holds
-- accounts, sessions, encrypted Google tokens, which spreadsheet each user
-- uses, and who has access to it. Shared preferences live in the sheet's
-- Settings tab so everyone on the sheet sees the same values.

CREATE TABLE IF NOT EXISTS users (
  id                   TEXT PRIMARY KEY,   -- Google "sub", or "guest:<uuid>"
  email                TEXT NOT NULL,      -- '' for guests
  name                 TEXT,               -- guest display name ("added by" column)
  kind                 TEXT NOT NULL DEFAULT 'google', -- 'google' | 'guest'
  refresh_token_enc    TEXT,               -- AES-GCM, key = TOKEN_ENC_KEY
  access_token_enc     TEXT,               -- short-lived, cached between requests
  access_token_expires INTEGER,            -- unix ms
  sheet_id             TEXT,
  created_at           INTEGER NOT NULL    -- unix ms
);

-- who is on a sheet (owner lookup, member checks)
CREATE INDEX IF NOT EXISTS idx_users_sheet ON users(sheet_id);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,             -- sha256 of the cookie value
  user_id    TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,             -- unix ms
  last_seen  INTEGER NOT NULL,
  expires_at INTEGER NOT NULL              -- rolling ~90 days
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
-- for the opportunistic expired-session sweep in requireSession
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- Partner invites. An accepted invite is also the standing record that the
-- invitee reads/writes the sheet through the INVITER's Google credentials
-- (drive.file grants are per Google account, so the invitee's own token
-- can't touch the sheet without a Picker round; see requireSheet in
-- server/index.js).
CREATE TABLE IF NOT EXISTS invites (
  id          TEXT PRIMARY KEY,           -- random uuid
  inviter_id  TEXT NOT NULL REFERENCES users(id),
  email       TEXT NOT NULL,              -- invited address, lowercased
  sheet_id    TEXT NOT NULL,              -- inviter's sheet at invite time
  created_at  INTEGER NOT NULL,           -- unix ms
  accepted_by TEXT REFERENCES users(id),  -- NULL until accepted
  accepted_at INTEGER,                    -- unix ms
  -- what the member may do: 'partner' (email invite: log, see who has
  -- access, invite caregivers) or 'caregiver' (join link: log only).
  -- Managing access is reserved for the sheet owner (no invite row).
  -- Every INSERT names the role; the default is the least privileged.
  role        TEXT NOT NULL DEFAULT 'caregiver'
);

CREATE INDEX IF NOT EXISTS idx_invites_email ON invites(email);
CREATE INDEX IF NOT EXISTS idx_invites_accepted ON invites(accepted_by, sheet_id);
CREATE INDEX IF NOT EXISTS idx_invites_inviter ON invites(inviter_id);
CREATE INDEX IF NOT EXISTS idx_invites_sheet ON invites(sheet_id, accepted_by);

-- Single-use caregiver join links. Opening /join/<code> lets anyone join the
-- owner's tracker: with a Google session it attaches that account (same as
-- an accepted invite), without one it creates a 'guest' user who needs no
-- Google account at all. owner_id is always the CREDENTIAL HOLDER whose
-- token the joiner will proxy through (see requireSheet). guest_id marks a
-- re-link: the link signs an existing guest back in instead of creating one.
CREATE TABLE IF NOT EXISTS join_links (
  id         TEXT PRIMARY KEY,             -- sha256 of the link code
  owner_id   TEXT NOT NULL REFERENCES users(id),
  created_by TEXT REFERENCES users(id),    -- who minted it (owner or a partner)
  sheet_id   TEXT NOT NULL,
  guest_id   TEXT REFERENCES users(id),    -- NULL unless re-linking a guest
  created_at INTEGER NOT NULL,             -- unix ms
  expires_at INTEGER NOT NULL,
  used_at    INTEGER                       -- single-use: set when consumed
);

CREATE INDEX IF NOT EXISTS idx_join_links_owner ON join_links(owner_id);
CREATE INDEX IF NOT EXISTS idx_join_links_sheet ON join_links(sheet_id);

-- Passkeys (WebAuthn credentials). The way a caregiver without a Google
-- account signs back in by themselves — a home-screen web app has its own
-- cookie jar, so the join-link session doesn't carry over, but passkeys are
-- OS-level. Google users may register them too.
CREATE TABLE IF NOT EXISTS passkeys (
  credential_id TEXT PRIMARY KEY,          -- base64url, as the browser reports it
  user_id       TEXT NOT NULL REFERENCES users(id),
  public_key    TEXT NOT NULL,             -- SPKI DER, base64
  alg           INTEGER NOT NULL,          -- COSE: -7 ES256 | -257 RS256
  counter       INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL           -- unix ms
);

CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkeys(user_id);

-- Outstanding WebAuthn challenges, single-use and short-lived. Kept here,
-- not in a cookie, so the server alone decides which challenges are valid.
CREATE TABLE IF NOT EXISTS webauthn_challenges (
  id         TEXT PRIMARY KEY,             -- sha256 of the challenge
  purpose    TEXT NOT NULL,                -- 'register' | 'signin'
  user_id    TEXT,                         -- registering user; NULL for sign-in
  expires_at INTEGER NOT NULL              -- unix ms
);

CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_expires ON webauthn_challenges(expires_at);

-- Fixed-window rate-limit counters (see withinLimits in server/index.js).
CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,           -- e.g. 'w:m:<user id>', 'ip:<address>'
  window_start INTEGER NOT NULL,           -- unix ms
  count        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(window_start);
