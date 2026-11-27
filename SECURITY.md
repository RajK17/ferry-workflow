# Security

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.0.x   | Best effort (pre-1.0) |

## Reporting a vulnerability

Do **not** open a public GitHub issue for security problems.

Email or DM the repository owner with:

- Description and impact
- Steps to reproduce
- Suggested fix (if any)

We aim to acknowledge within a few days. Ferry is a portfolio / research codebase, not a production SaaS; fixes land as maintained time allows.

## Scope notes

- No authentication on the HTTP API today; do not expose Ferry to the public internet without a reverse proxy and auth in front.
- `DATABASE_URL` and `.env` must never be committed.