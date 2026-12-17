# Architecture and scaling

Ferry is a **Postgres-backed workflow scheduler**. The database is the source of truth for what is runnable; worker processes are stateless apart from the lease they hold.

## Components

| Process | Role |
| -------- | ----- |
| **API** | Create workflows, read status, dead-letter admin |
| **Worker** | Claim one task, run handler, complete or fail |
| **Reaper** | Re-queue tasks whose `locked_until` expired |
| **Postgres** | Queues rows, stores DAG edges, attempt history |

```text
Clients ──▶ API ──▶ PostgreSQL
                    ▲
     Worker 1..N ───┤  FOR UPDATE SKIP LOCKED
                    │
              Reaper├── extends heartbeats / expires leases
```

## Claim path (why it scales read/write)

Workers do not poll with blind `SELECT`. They run a single `UPDATE ... WHERE id = (SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1)` so:

- Many workers can claim in parallel without blocking each other on unrelated rows.
- A task is claimed only when `pending`, `run_at <= now()`, and every parent is `done`.

Partial index `task_pending_run_at_idx` on `(run_at, id) WHERE status = 'pending'` keeps the inner select cheap as the table grows.

## Horizontal scaling

| Knob | Guidance |
|------|----------|
| **Workers** | Add processes or Compose replicas (`--scale worker=N`). No shared in-memory queue. |
| **API** | Stateless; scale behind a load balancer when reads/writes warrant it. |
| **Postgres** | Primary bottleneck at high worker counts: connection count, row lock churn on hot queues, disk I/O on `task` and `task_attempts`. |
| **Reaper** | One per database is enough; multiple reapers are safe (idempotent requeue) but redundant. |

Rough expectation: tens of workers on a single small Postgres instance is fine for portfolio loads; hundreds needs connection pooling (PgBouncer), tuning `max_connections`, and measuring claim latency.

## Delivery semantics

- **At-least-once** task delivery: a crash after side effects but before `completeTask` can rerun the handler.
- **Fencing** on `locked_by` + `attempts` prevents a stale worker from committing completion.
- Database effects returned by a handler commit with the completion (see `send-email`), so they happen once. Effects outside the database need idempotency at the receiver.

A handler that ignores `AbortSignal` can still overlap the worker that reclaims the row. That limit, and the limit on outside effects, are in [REVIEW.md](REVIEW.md).

## Configuration

| Env | Default | Purpose |
| ----- | -------- | ------- |
| `DATABASE_URL` | required | Postgres connection |
| `LEASE_SECONDS` | `30` | Worker lease duration |
| `REAPER_POLL_MS` | `1000` | Reaper loop interval |
| `WORKER_ID` | random UUID | Fencing identity |

## Layout (repository)

```text
src/
  api/       HTTP routes and app wiring
  core/      Pure logic (DAG, backoff, validation) — no I/O
  db/        Pool and SQL queries
  worker/    Claim loop, handlers, heartbeats
  reaper/    Expired lease recovery
migrations/  Schema, applied in order
tests/       Real-Postgres integration and API tests
```

This split keeps orchestration SQL in `db/queries` and business rules in `core/` so workers and API share one implementation.

## Related patterns (not forks)

Ferry implements the same **Postgres queue** ideas used in pg-boss, Graphile Worker, and many “SKIP LOCKED job queue” articles. It is not affiliated with other GitHub projects also named “Ferry”.