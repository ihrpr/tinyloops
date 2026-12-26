# Deployment

Tinyloops runs as a single Cloudflare Worker with a D1 database.

## Configuration

Secrets are set with `wrangler secret put <NAME>` in production, and in
`.dev.vars` locally:

| Name                   | Value                                                          |
| ---------------------- | -------------------------------------------------------------- |
| `GOOGLE_CLIENT_ID`     | OAuth 2.0 web client ID                                        |
| `GOOGLE_CLIENT_SECRET` | Its client secret (the code exchange runs on the server)       |
| `GOOGLE_API_KEY`       | Browser API key, used only by the Google Picker                |
| `GOOGLE_APP_ID`        | Google Cloud project number (used by the Picker and `drive.file` grants) |
| `TOKEN_ENC_KEY`        | 32 random bytes, base64 (`openssl rand -base64 32`)            |
| `TOKEN_ENC_KEYS_OLD`   | Optional. Retired `TOKEN_ENC_KEY` values, comma-separated, still accepted for decryption during a rotation |

Google Cloud project setup:

1. Enable the **Google Sheets API**, **Google Drive API** and **Google
   Picker API**.
2. On the OAuth consent screen, request the scopes `openid`,
   `userinfo.email` and `drive.file`. Link the privacy and terms pages at
   `/privacy` and `/terms`.
3. Create an OAuth web client. Add `https://<host>/auth/callback` as a
   redirect URI and `https://<host>` as a JavaScript origin. For local dev,
   also add `http://localhost:8787/auth/callback` and
   `http://localhost:8787`.
4. Create a browser API key restricted to the Picker API and your origins.

## Deploy

```sh
npx wrangler d1 create tinyloops   # once; put the ID in wrangler.toml
npm run db:remote                  # once, on a new database: apply schema.sql
npm run deploy                     # vite build + wrangler deploy
```

`schema.sql` is the full current schema and is used for new databases. To
upgrade an existing database, apply each file in `migrations/` once, in
filename order:

```sh
npx wrangler d1 execute tinyloops --remote --file migrations/<file>.sql
```

Any schema change goes into both `schema.sql` and a new migration file.
Apply a migration **before** deploying the code that needs it.

## Rotating `TOKEN_ENC_KEY`

Stored Google tokens record which key sealed them, so the key can be
rotated without signing anyone out:

1. Generate a new key: `openssl rand -base64 32`.
2. `wrangler secret put TOKEN_ENC_KEYS_OLD` with the current key (append it
   to any value already there), then `wrangler secret put TOKEN_ENC_KEY`
   with the new one.
3. Each user's tokens are re-encrypted with the new key the next time they
   are used. After a few weeks, sign out anyone who hasn't been back, then
   delete `TOKEN_ENC_KEYS_OLD`. Do it in that order: a token sealed with a
   key that is no longer configured fails every request with a 500 (it is
   never silently wiped, see below).

   ```sh
   # the new key's id: first 8 hex chars of SHA-256 of the key bytes
   KID=$(printf %s "$NEW_KEY" | base64 -d | shasum -a 256 | cut -c1-8)
   npx wrangler d1 execute tinyloops --remote --command \
     "UPDATE users SET refresh_token_enc = NULL, access_token_enc = NULL
      WHERE refresh_token_enc IS NOT NULL AND refresh_token_enc NOT LIKE 'v2.$KID.%'"
   npx wrangler secret delete TOKEN_ENC_KEYS_OLD
   ```

   Those users are asked to sign in again. Members of their trackers see
   "ask the owner to sign in again" until they do.

A missing or malformed key, or a token sealed with a key that is not
configured, fails requests with a 500 and leaves stored tokens untouched.
Fix the configuration and redeploy. If a key was compromised and you
want to force everyone to sign in again, clear the tokens instead of
leaving the old key out:

```sh
npx wrangler d1 execute tinyloops --remote \
  --command "UPDATE users SET refresh_token_enc = NULL, access_token_enc = NULL"
```

## Operations

- `npm run stats` prints signup and activity counts from production D1
  (add `-- --local` for the dev database). It needs `wrangler login`.
- `scripts/landing-screens.mjs` regenerates the README and sign-in page
  screenshots in `web/public/screens/` from demo mode. Usage is in the script header.
- `wrangler tail` streams production logs. Google API failures are logged
  with status and path.
