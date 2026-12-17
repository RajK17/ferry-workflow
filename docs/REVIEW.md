# Ferry: Engine review

What the engine does today, where it is wrong, and what would make it stronger. This replaces the build syllabus.

Delivery is at-least-once. The database can hand a task to a new worker after a crash. The process that was already running that task is not always stopped.

## What holds

The scheduler is the solid part.

- `claimTask` is one `UPDATE`. The row it locks is chosen with `FOR UPDATE OF t SKIP LOCKED`, so two workers do not take the same task. A task is eligible only when it is `pending`, `run_at` has passed, and every parent is `done`.
- `completeTask`, `failTask`, and `extendLease` all require `status = 'running'`, the same `locked_by`, and the same `attempts`. A worker that lost the lease cannot mark the task done.
- A failure either sets `run_at` forward with full-jitter backoff or sets the task to `failed` when `attempts` reaches `max_attempts`.
- The reaper sets an expired lease back to `pending`, or to `failed` when the attempts are used up, and records the attempt as `expired`.
- Creating a workflow rejects duplicate keys, self-loops, unknown dependencies, and cycles. A failed parent fails its pending descendants inside `refreshWorkflowStatus`, in the same transaction as the task write that caused it.
- A lost lease aborts the handler. That worker does not call `completeTask` or `failTask`, and it does not claim another task until the handler settles. A heartbeat query that throws is the same path.
- A timeout aborts the handler and fails the attempt only after the handler settles. If the handler returns after the deadline, the attempt is still failed.
- `SIGINT` and `SIGTERM` stop new claims, abort the current handler, and release the lease when this worker still owns the attempt (`outcome = 'released'`).
- An unknown handler name fails the attempt. It does not run as `echo`.
- `POST /dead-letter/:id/retry` rejects with `parent_not_done` when a parent is not `done` and is not part of the same retry.
- `completeTask` writes one `task_effects` row, keyed by `workflowId:taskKey`, in the same transaction as `status = 'done'`. A rejected or rolled back completion writes none. If the effect row or the email row already exists, the completion rolls back and the attempt fails. The `sent_emails` row of `send-email` and `chaos-email` commits in that transaction too, so it exists only for a completed task.
- Claim, completion, failure, and expiry record `task_attempts` in the same statement as the task update.

## Limitations

### A handler that ignores abort can still overlap a reclaim

The worker waits for the handler promise and will not complete a row it no longer owns. The reaper does not. After `locked_until`, another worker can claim the task while the first handler is still inside its side effect. `sleep` and `chaos-email` listen while they wait. `send-email` does not look at the signal. The completion fence stops a stale worker from writing `task_effects` or `sent_emails`. It does not stop a handler's side effect outside the database.

### Effects outside the database can still repeat

The effect row records that a task completed. It cannot undo or prevent a call to another system. A crash after such a call and before `completeTask` runs the handler again. A real sender has to pass `ctx.idempotencyKey` to a provider that deduplicates on it. Tasks completed before migration 010 have no effect row. A worker still running the old code writes none, and writes `sent_emails` before completion. An email task that has such a row but is not `done` cannot complete: each attempt fails on the conflict until the task is dead-lettered, and a retry fails the same way until the row is removed.

### The API is an open admin port

There is no authentication. Anyone who can reach it can create workflows, read task state, list failures, and retry them. The handler map is fixed in the worker, and it includes `fail`, `sleep`, and `chaos-email`. There is no cap on how many tasks one workflow may contain. `GET /dead-letter` returns every failed task.

### A database error exits the process

`claimTask` and `requeueExpired` are not caught. A failed query rejects the worker or reaper loop, and `pool.end()` does not run. The reaper's sleep also ignores `SIGTERM`, so shutdown waits out `REAPER_POLL_MS`.

### The product surface is smaller than the schema

`run_at` exists, and callers cannot set it. There is no cancel, pause, or priority. Handlers are not registered by the application. They are a map in `src/worker/handlers.ts`. Primary keys are `bigserial`, and the API turns them into JavaScript numbers, which stop being exact past 2^53.

### Nothing has measured throughput

`scripts/bench.ts` is a stub. There are no numbers for tasks per second, finished workflows under crashes, or duplicate side effects. `scripts/chaos.ts` raises `max_attempts`, so a killed worker is unlikely to exhaust retries. It has shown retries after real kills. It has not shown the dead-letter path under kills.

Dead letter is `task.status = 'failed'` plus the two routes. There is no separate table. A manual retry does not reset `attempts`. It sets `max_attempts = attempts + 3` so `UNIQUE (task_id, attempt)` still holds.

## Possible improvements

1. Make `send-email` observe the abort signal before it acts. Treat a handler that ignores the signal as unable to run, not as a successful race.
2. Put authentication in front of the API before it is reachable off localhost. Cap tasks per workflow and paginate the dead-letter list.
3. Keep the worker and reaper alive across a failed query, and wake the reaper sleep on `SIGTERM`.
4. Let the application register handlers, and accept a start time on create.

After that, the stretch list is still open: task priorities, OpenTelemetry, Prometheus metrics, and autoscaling workers on queue depth. None of those fix the limitations above.
