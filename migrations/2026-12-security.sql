-- Security hardening (December 2026). Apply once to a database created from
-- an earlier schema.sql; new databases get all of this from schema.sql.
--
--   npx wrangler d1 execute tinyloops --remote --file migrations/2026-12-security.sql
--   (use --local instead of --remote for the local dev database)

-- Membership roles (the default is the least privileged). Rows written by
-- the join-link flow were created and accepted in the same request
-- (created_at = accepted_at); email invites — pending, or accepted in a
-- later request — are partners.
ALTER TABLE invites ADD COLUMN role TEXT NOT NULL DEFAULT 'caregiver';
UPDATE invites SET role = 'partner' WHERE accepted_at IS NULL OR accepted_at != created_at;

-- Lookups by sheet (owner lookup, member checks, cancelling invitations).
CREATE INDEX IF NOT EXISTS idx_users_sheet ON users(sheet_id);
CREATE INDEX IF NOT EXISTS idx_invites_sheet ON invites(sheet_id, accepted_by);
CREATE INDEX IF NOT EXISTS idx_join_links_sheet ON join_links(sheet_id);

-- Outstanding WebAuthn challenges, single-use and short-lived. Kept here,
-- not in a cookie, so the server alone decides which challenges are valid.
CREATE TABLE IF NOT EXISTS webauthn_challenges (
  id         TEXT PRIMARY KEY,             -- sha256 of the challenge
  purpose    TEXT NOT NULL,                -- 'register' | 'signin'
  user_id    TEXT,                         -- registering user; NULL for sign-in
  expires_at INTEGER NOT NULL              -- unix ms
);

CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_expires ON webauthn_challenges(expires_at);

-- Who minted each join link, so removing a partner also kills the links
-- they handed out. Older links are attributed to the owner.
ALTER TABLE join_links ADD COLUMN created_by TEXT REFERENCES users(id);
UPDATE join_links SET created_by = owner_id WHERE created_by IS NULL;

-- Fixed-window rate-limit counters (see withinLimits in server/index.js).
CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,           -- e.g. 'w:m:<user id>', 'ip:<address>'
  window_start INTEGER NOT NULL,           -- unix ms
  count        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(window_start);
