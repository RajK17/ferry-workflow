# Contributing

Thanks for your interest in Ferry. This project is early-stage; issues and small, well-tested PRs are welcome.

## Before you open a PR

1. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DECISIONS.md](docs/DECISIONS.md), and [docs/REVIEW.md](docs/REVIEW.md) so changes fit the design and known limits.
2. Run the full check locally (see below).
3. One focused change per PR (one feature, one fix, or one doc topic).

## Development setup

```bash
cp .env.example .env
pnpm install
pnpm db:up
pnpm migrate
pnpm migrate:test
```

## Commands

```bash
pnpm test          # integration + API tests (needs Postgres on :5433)
pnpm typecheck
pnpm lint
```

Tests use the `ferry_test` database (`TEST_DATABASE_URL` in `.env`). Vitest runs files serially because suites truncate shared tables.

## SQL and migrations

- Add numbered files under `migrations/` only. Do not edit applied migrations in place.
- Keep claim/complete/fail paths transactional and fenced with `locked_by` + `attempts`.
- New behavior should have a test in `tests/` that uses real Postgres.

## Commit messages

Use short, imperative subjects (`add lease release on SIGTERM`). Optional one-line body for non-obvious context.

## Code of conduct

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).