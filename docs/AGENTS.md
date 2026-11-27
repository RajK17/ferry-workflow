# Notes for coding agents

Ferry is a Postgres-backed workflow engine. Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing a process boundary, and [REVIEW.md](REVIEW.md) before changing claim, lease, retry, or completion behavior. The limitations in that review are known. Do not "fix" one of them unless the task asks for that specific item.

## Layout

| Path | What belongs there |
| --- | --- |
| `src/core` | Pure logic. No database or HTTP. |
| `src/db/queries` | SQL. Claim, complete, and fail stay fenced with `locked_by` and `attempts`. |
| `src/api` | HTTP only. It calls the queries; it does not contain scheduler rules. |
| `src/worker` | Claim loop, heartbeat, handlers. |
| `src/reaper` | Expired-lease recovery. |
| `migrations` | New numbered SQL files. Never edit a migration that has already been applied. |
| `tests` | Real Postgres. Files run one at a time because they share `ferry_test`. |

## Checks

`pnpm db:up`, then `pnpm migrate:test`, then `pnpm test`, `pnpm typecheck`, and `pnpm lint`.

## Scope

One focused change. Do not add a package split, a new queue, or a new service. Handlers stay in `src/worker` until Ferry is embedded in another program.
