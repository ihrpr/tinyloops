# Architecture

One Cloudflare Worker serves both the React SPA and the JSON API.

```
web/      React SPA (Vite → dist/), served as static assets
server/   Worker: Hono router, Google OAuth, Sheets I/O, view builders
schema.sql, migrations/   D1 schema
test/     Vitest unit tests and Playwright smoke tests
scripts/  Operational scripts (usage stats, landing screenshots)
```

## Request flow

- **`/auth/*`**: Google sign-in (authorization-code flow with PKCE) and
  passkey sign-in. Sessions are httpOnly cookies with a rolling 90-day
  expiry.
- **`/api/*`**: the server owns all application logic. Each GET returns
  render-ready JSON for one view, and the client only renders it and
  collects input. Every write returns a fresh view payload, so the UI
  updates in one round trip.
- **Everything else**: static files from `dist/`. The Worker runs first on
  every request (`run_worker_first`) so security headers (CSP, HSTS,
  frame-ancestors) also apply to static responses.

## Time

The phone's clock defines "now". The client sends its local wall-clock time
as a naive ISO string (`?now=2026-08-29T14:02`) with every request. The
server works in "wall ms": milliseconds since the epoch, treating the
wall-clock digits as if they were UTC. Sheet cells hold native spreadsheet
date serials, never date strings. `server/time.js` is the only module that
converts between these forms.

## Storage

**D1** (`schema.sql`) has seven tables:

| Table        | Purpose                                                        |
| ------------ | -------------------------------------------------------------- |
| `users`      | Google accounts and guest caregivers, encrypted tokens, sheet  |
| `sessions`   | Session rows, keyed by SHA-256 of the cookie value             |
| `invites`    | Email invites, plus the membership record for anyone who joined someone else's sheet |
| `join_links` | Single-use caregiver join links (hashed), 48-hour expiry       |
| `passkeys`   | WebAuthn credentials (SPKI public keys)                        |
| `webauthn_challenges` | Outstanding passkey challenges: single-use, 5-minute expiry |
| `rate_limits` | Fixed-window request counters (per user for writes, per IP for sign-in and join) |

Refresh and access tokens are AES-256-GCM encrypted with `TOKEN_ENC_KEY`.
Each blob records the key that sealed it (so the key can be rotated; see
docs/deployment.md) and is bound by AAD to its user and token kind, so a
blob copied into another row doesn't decrypt.

**The Google Sheet** is a public contract. People may read or edit it by
hand, and other tools may use it too. Its columns never change meaning or
order. The code's copy is `HEADERS` and `GROWTH_HEADERS` in `server/sheets.js`.

| Tab        | Columns                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------ |
| `Log`      | `id, type, start_time, end_time, duration_min, side, amount_ml, notes, logged_by, formula_ml, leftover_ml` |
| `Settings` | key/value rows, shared by everyone on the sheet                                                  |
| `Growth`   | `id, date, weight_kg, height_cm, notes, logged_by`                                               |

- `type` is one of `feed, bottle, solid, sleep, play, pump, wet, dirty,
  med, mood, milestone` (`TYPES` in `server/views.js` is the source).
- `side` holds a different value set for each type: `L`/`R`/`both` for
  feeds, `taste`/`some`/`lots` for solids, `night` (or blank for a nap) for
  sleeps, and `good`/`mixed`/`bad` for mood.
- Settings keys: `breastfeed_ml`, `enabled_types`, `night_start`,
  `night_end`, `target_naps`, `target_feeds`, `target_solids`,
  `baby_birth_date`, `baby_sex`.
- Some sheets have no `leftover_ml` column or no `Growth` tab. Reads treat
  these as absent. The first write that needs one adds it, and refuses if
  the cell or tab already holds the family's own content (see
  `ensureLeftoverColumn` and `ensureGrowthTab` in `server/sheets.js`).

## Sharing and access

The app uses the `drive.file` scope, so each Google account can open only the
sheets it created or picked through the Google Picker. Sharing works through
a token proxy. When someone joins another person's sheet, the server records
an accepted row in `invites`. From then on it does that member's sheet I/O
with the **owner's** Google token (`requireSheet` in `server/index.js`).

- **Partner invite** (`POST /api/share`): the invited Google account accepts
  in-app. The server also shares the file through the Drive API, so the
  partner can open the raw sheet.
- **Join link** (`POST /api/caregivers/link`): a single-use URL. A visitor
  without a session becomes a `guest` user with only a display name. A
  visitor signed in with Google attaches that account. A link can also sign
  an existing guest back in on a new device.
- **Guests** can log and edit entries, but can't manage sharing or sheet
  connections. They can register a passkey to sign back in on their own.
  Passkeys require user verification (biometric or device PIN).

Each membership has a role (`invites.role`). Whoever first connects the
sheet with their own token is its **owner**. Someone who later picks the
same file (because it was shared with them on Drive) joins as the owner's
partner, never as a second owner. A Google account that joins by link is a
caregiver and does not get the raw file shared with it, so it can't pick
the file and step outside that role.

| Action                                                 | Owner | Partner (email invite) | Caregiver (join link) |
| ------------------------------------------------------ | ----- | ---------------------- | --------------------- |
| Log and edit entries                                   | yes   | yes                    | yes                   |
| See who has access, create invite links                | yes   | yes                    | no                    |
| Share the raw sheet, remove people, re-link guests, cancel invitations | yes | no             | no                    |

Access never outlives the owner's connection. When the owner disconnects or
switches sheets, everyone proxying through their token is removed, along
with open invites and links. `requireSheet` also refuses any membership
whose inviter is no longer on that sheet. Removing a member deletes their
sessions and the unused links they created, and revokes the Drive
permission that joining granted.

## API

The route definitions in `server/index.js` are the authoritative list;
Google sign-in itself is `/auth/login`, `/auth/callback` and `/auth/logout`.

| Method & path                      | Purpose                                     |
| ---------------------------------- | ------------------------------------------- |
| `GET /api/me`                      | Session info, pending invite                |
| `GET /api/home`                    | Log view: quick-log metadata, timers, recent days |
| `GET /api/days/:date`              | One older day for the day pager             |
| `GET /api/stats?from&to`           | Charts, rhythm bands, night explorer (≤ 92 days) |
| `GET /api/growth`                  | WHO charts and measurements                 |
| `GET /api/milestones`              | Milestone timeline                          |
| `GET /api/weaning`                 | First-foods chart                           |
| `GET /api/target-plan`             | Builds an evenly spaced day plan from counts |
| `POST /api/events`                 | Add an entry                                |
| `PATCH`/`DELETE /api/events/:id`   | Edit or delete an entry                     |
| `POST /api/events/:id/stop`        | Stop a running timer                        |
| `PUT /api/settings`                | Shared settings                             |
| `POST /api/growth`, `DELETE /api/growth/:id`, `PUT /api/growth/profile` | Growth writes |
| `POST`/`PUT`/`DELETE /api/sheet`   | Create, connect or disconnect a sheet       |
| `GET /api/picker-config`           | Short-lived token for the Google Picker     |
| `POST /api/share`, `POST /api/invite/accept` | Partner email invites             |
| `GET /api/caregivers`, `POST /api/caregivers/link`, `DELETE /api/caregivers/:id` | Manage access |
| `GET`/`POST /api/join/:code`       | Caregiver join page                         |
| `POST /api/passkey/options`, `POST /api/passkey/register` | Passkey registration   |
| `POST /auth/passkey/options`, `POST /auth/passkey` | Passkey sign-in               |

The client adds `now` to every request. Reads fall back to server time if
it is missing. Writes reject the request instead, so the server's UTC clock
is never written to the sheet as the family's local time.

## Known limits

- **API payloads are display-shaped.** They contain English labels and
  composed strings, made for this single web client. A second locale or a
  native client should get its own semantic endpoints rather than reshaped
  versions of these.
- **Each request reads the whole `Log` tab.** Latency grows with history
  (about 11k rows a year at newborn logging rates). When that becomes a
  problem, `/api/home` should read only a recent window of rows (see
  `fetchState` in `server/sheets.js`).
