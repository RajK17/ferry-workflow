# Ferry: Distributed Workflow Engine

Runs multi-step workflows on Postgres. Workers claim one task at a time with `FOR UPDATE SKIP LOCKED`, hold a lease, and retry failures with backoff.

Delivery is at-least-once. The scheduler will not let two workers complete the same attempt. A worker that has already lost its lease can still be inside the handler. See [docs/REVIEW.md](docs/REVIEW.md) for the limitations and the improvements that would close them.

## Problem

Background jobs often have several steps (for example: extract PDF text → chunk → embed → save → notify). If a worker crashes halfway, another worker has to take the unfinished step. A side effect that is not idempotent can run twice. Ferry's email handlers dedupe on an idempotency key. Other handlers do not.

## Architecture

```text
Client ──▶ API ──▶ PostgreSQL (workflows, task, task_attempts)
                        ▲
                        │  SELECT ... FOR UPDATE SKIP LOCKED
          ┌─────────────┼─────────────┐
       Worker 1      Worker 2      Worker N   (heartbeats)
                        │
                 Reaper: re-queues tasks whose lease has expired
```

The task table is named `task`. Dead letter is `status = 'failed'` on that table, not a separate table.

## Getting started

Requires Node 22+, pnpm and Docker.

```bash
cp .env.example .env
pnpm install
pnpm db:up        # Postgres on localhost:5433 (plus a ferry_test database)
pnpm migrate      # apply migrations/*.sql
pnpm dev:api      # API on http://localhost:3000 (GET /health)
pnpm test
```

The same system can run entirely in Docker. This starts Postgres, applies migrations, then the API, one reaper, and workers:

```bash
docker compose up -d --build --scale worker=4
curl -s http://localhost:3000/health
```

`pnpm db:up` still starts only Postgres, for local `pnpm dev:*` processes.

## Project structure

```text
src/
├── api/            Express app and routes
├── core/           Pure logic: states, schemas, DAG, backoff (easy to unit test)
├── db/             Connection pool and hand-written SQL queries
├── worker/         Worker process: claim loop, handlers, heartbeats
└── reaper/         Re-queues tasks whose lease has expired
migrations/         Numbered .sql files, applied by scripts/migrate.ts
scripts/            migrate, chaos test, benchmark
tests/              api/, unit/, integration/ (run against the ferry_test database)
docs/               Engine review
```

## What holds

- [x] Workflow definitions as a DAG (steps, dependencies, cycle detection)
- [x] Postgres schema: `workflows`, `task`, `task_attempts`, `task_dependencies`
- [x] Workers claim tasks with `FOR UPDATE SKIP LOCKED`
- [x] Leases, heartbeats, and a reaper for expired leases
- [x] Fencing: complete, fail, and lease extension match `locked_by` and `attempts`
- [x] Retries with full-jitter backoff, then `failed` at `max_attempts`
- [x] Task timeouts for handlers that honor `AbortSignal`
- [x] Dead-letter list and manual retry (`GET /dead-letter`, `POST /dead-letter/:id/retry`)
- [x] Idempotency keys for `send-email` and `chaos-email`
- [x] Docker Compose setup (API + workers + Postgres)

## Limitations

- A lost lease stops the heartbeat, not the handler.
- Timeout rejects the worker promise. A handler that ignores the abort signal keeps running.
- Workflow status is updated in a second query, after the task commits.
- `SIGTERM` does not release the current lease.
- Retrying a failed task whose parent is still `failed` leaves it `pending` and unclaimable.
- Unknown task names run as `echo` and succeed.
- Idempotency is opt-in. The email insert is not in the same transaction as completion.

Details and the order to fix them are in [docs/REVIEW.md](docs/REVIEW.md).

## Possible improvements

1. Abort the handler when the lease is lost, and do not complete that attempt.
2. Treat timeout as the handler having stopped.
3. Commit the task update and the workflow status together.
4. Release the current lease on shutdown.
5. Fail unknown handler names.
6. One idempotency path, recorded with completion.

Later, if the crash path is closed:

- [ ] Task priorities
- [ ] Delayed or scheduled tasks
- [ ] OpenTelemetry traces → Jaeger (one trace per workflow run)
- [ ] Prometheus metrics (queue depth, retry rate, task latency) + Grafana dashboard
- [ ] Workers autoscale on queue depth (Kubernetes)
- [ ] Throughput numbers: tasks per second with N workers, workflows finished across injected crashes, duplicate side effects in that run

## Interview questions to be ready for

- A worker finishes a task but crashes before marking it done. What happens?
- Why `SKIP LOCKED`? What would happen without it?
- How do you pick the lease and heartbeat timeouts?
- What does "exactly-once" mean here? Delivery is at-least-once. Idempotent effects are required for the side effect to happen once.
- How would this scale to 100 workers? Where is the bottleneck?
- What happens today if a worker loses its lease while the handler is still running?