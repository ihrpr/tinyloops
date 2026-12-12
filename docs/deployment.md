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

## Operations

- `npm run stats` prints signup and activity counts from production D1
  (add `-- --local` for the dev database). It needs `wrangler login`.
- `scripts/landing-screens.mjs` regenerates the README and sign-in page
  screenshots in `web/public/screens/` from demo mode. Usage is in the script header.
- `wrangler tail` streams production logs. Google API failures are logged
  with status and path.
