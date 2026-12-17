# Ferry

[![CI](https://github.com/thisis-manan/ferry-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/thisis-manan/ferry-workflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Postgres-backed workflow engine: DAG definitions, `FOR UPDATE SKIP LOCKED` claiming, leases, retries, and dead-letter admin.

Delivery is **at-least-once**. The scheduler fences completions with `locked_by` and `attempts`. See [docs/REVIEW.md](docs/REVIEW.md) for known limitations and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for scaling and layout.

> **Note:** Implements the common Postgres job-queue pattern (similar in spirit to pg-boss and SKIP LOCKED writeups). Not affiliated with other open-source projects named “Ferry” on GitHub.

## Quick start

Requires Node 22+, pnpm, and Docker.

```bash
cp .env.example .env
pnpm install
pnpm db:up        # Postgres on localhost:5433 (+ ferry_test)
pnpm migrate
pnpm migrate:test
pnpm dev:api      # http://localhost:3000 — GET /health
pnpm test
```

Full stack in Docker:

```bash
docker compose up -d --build --scale worker=4
curl -s http://localhost:3000/health
```

## Documentation

| Doc | Contents |
| ----- | ---------- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, scaling, repo layout |
| [docs/REVIEW.md](docs/REVIEW.md) | What holds, gaps, roadmap |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Choices already in the code |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Dev setup and PR expectations |

## Features

- Workflow DAG (create via API, cycle detection)
- Task claim with `SKIP LOCKED`, leases, heartbeats, reaper
- Retries with jittered backoff; dead-letter list and manual retry
- Task attempt history; per-task timeouts
- One effect row per completed task; demo email effect committed with completion
- Docker Compose (API, workers, reaper, Postgres)

## Repository layout

```text
.github/           CI, issue and PR templates
src/
  api/             HTTP API
  core/            DAG, backoff, validation (no I/O)
  db/              Pool and SQL
  worker/          Claim loop and handlers
  reaper/          Expired lease recovery
migrations/        Numbered SQL migrations
tests/             API, unit, integration (real Postgres)
docs/              Architecture, review, decisions
scripts/           migrate, chaos, bench
```

## License

MIT — see [LICENSE](LICENSE).