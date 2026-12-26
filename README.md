# Tinyloops

[![CI](https://github.com/ihrpr/tinyloops/actions/workflows/ci.yml/badge.svg)](https://github.com/ihrpr/tinyloops/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

A privacy-first baby tracker that keeps every entry in a Google Sheet the
family owns. Try it at **[tinyloops.app](https://tinyloops.app)**, or open the
[demo](https://tinyloops.app/?demo) — no sign-in needed.

## Screenshots

<table>
  <tr>
    <td align="center"><img src="web/public/screens/log.png" alt="Log view: activity buttons and a running breastfeed timer" width="200"><br><sub>Log</sub></td>
    <td align="center"><img src="web/public/screens/rhythm.png" alt="Day summary: sleeps and feeds on a 24-hour line" width="200"><br><sub>Day summary</sub></td>
    <td align="center"><img src="web/public/screens/stats.png" alt="Stats: milk and pumping charts" width="200"><br><sub>Stats</sub></td>
    <td align="center"><img src="web/public/screens/settings.png" alt="Settings: choose what to track" width="200"><br><sub>Settings</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="web/public/screens/growth.png" alt="Growth on WHO centile curves" width="200"><br><sub>Growth</sub></td>
    <td align="center"><img src="web/public/screens/milestones.png" alt="Milestones timeline grouped by age" width="200"><br><sub>Milestones</sub></td>
    <td align="center"><img src="web/public/screens/weaning.png" alt="Weaning first-foods chart with allergens" width="200"><br><sub>Weaning</sub></td>
  </tr>
</table>

## Features

**Logging**
- One-tap logging for breastfeeds, bottles, solids, sleep, play and tummy time, pumping, wet and dirty nappies, medicine, mood and milestones.
- Running timers for breastfeeds, sleep and play, with a reminder of which side was used last.
- Bottles record breast milk, formula and how much was left over.
- Backdate any entry, add notes, and edit or delete entries later.
- Choose which activities to track and set your own night-time hours.
- Installable as a home-screen app, with light and dark themes.

**Daily view**
- A day summary with totals and a 24-hour strip of sleeps and feeds, with paging back through earlier days.
- "Up next" suggestions for the next feed and nap.
- An optional target-day plan of nap, feed and solids times.

**Insights**
- **Stats:** milk, pumping and sleep-rhythm charts, a daily intake table, week-over-week trends and a night-stretch explorer, over any date range.
- **Growth:** weight and length plotted on the WHO 0–24 month centile curves.
- **Milestones:** a timeline of firsts, grouped by the baby's age.
- **Weaning:** a first-foods chart of how often and how much each food was eaten, with allergen progress.

**Sharing**
- Invite a partner by email, or send any caregiver a single-use join link.
- Caregivers don't need a Google account and can sign back in with a passkey.

**Data ownership**
- The family's Google Sheet is the only copy of the log, readable and editable by hand.
- The server stores only accounts, sessions and encrypted Google tokens.

## Quick start

Requires Node 22.19+ (Node 24 LTS recommended).

```sh
npm install
cp .dev.vars.example .dev.vars
npm run db:local
npm run dev
```

Open <http://localhost:8787/?demo> to explore with sample data. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the full development setup.

## Documentation

- [Architecture](docs/architecture.md) — request flow, storage, sheet format, API
- [Deployment](docs/deployment.md) — configuration, Cloudflare deploy, operations
- [Contributing](CONTRIBUTING.md) — development setup, tests, pull requests

## License

See [LICENSE](LICENSE).
