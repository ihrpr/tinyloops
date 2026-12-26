# Contributing

Thanks for your interest in Tinyloops! Bug reports, ideas and pull requests
are all welcome.

For bugs and feature ideas, open a
[GitHub issue](https://github.com/ihrpr/tinyloops/issues). For bugs, include
steps to reproduce and, if you can, a screenshot from demo mode.

## Development setup

Requires Node 22.19 or newer (Node 24 LTS recommended).

```sh
npm install
cp .dev.vars.example .dev.vars   # see docs/deployment.md#configuration
npm run db:local                 # create the local D1 tables
```

To run it, choose one of these:

```sh
npm run dev                           # Worker on :8787, rebuilding dist/ on change

# Fast client iteration with HMR (two terminals):
npm run dev:worker                    # API and auth on :8787
npm run dev:web                       # Vite on :5173, proxies /api and /auth to :8787
```

Demo mode works with the placeholder values from `.dev.vars.example`. Real
sign-in needs a configured Google Cloud project — see
[docs/deployment.md](docs/deployment.md#configuration).

Any `wrangler dev` you run by hand needs `--host localhost:<port>`, as the
npm scripts already pass (the reason is in `wrangler.toml`).

## Tests

```sh
npm test            # Vitest unit tests (test/*.test.js)
npm run test:e2e    # Playwright: builds, boots the Worker, checks the demo views render
npm run lint        # ESLint (server, client, tests)
npm run check       # lint + unit tests
```

The sheet-write tests run against an in-memory Sheets fake
(`test/fake-sheets.js`), injected through `c.env.__gapi`. CI
(`.github/workflows/ci.yml`) runs the build, `check` and the e2e suite on
every push and pull request.

## Pull requests

1. Fork the repo and create a branch from `main`.
2. Keep changes focused; add or update tests for behavior changes.
3. Run `npm run check` (and `npm run test:e2e` for UI changes) before pushing.
4. Describe what changed and why in the PR. Include screenshots for UI changes.

Two rules worth knowing before you start (details in
[docs/architecture.md](docs/architecture.md)):

- **The server owns the logic.** API responses are render-ready; the client
  only renders and collects input.
- **The Google Sheet format is a public contract.** Never change the meaning
  or order of existing columns.

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
