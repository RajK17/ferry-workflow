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
- `send-email` and `chaos-email` write `sent_emails` with `ON CONFLICT DO NOTHING` on `workflowId:taskKey`, so a retry of those two handlers does not insert a second row.
- Claim, completion, failure, and expiry record `task_attempts` in the same statement as the task update.

## Limitations

### A handler that ignores abort can still overlap a reclaim

The worker waits for the handler promise and will not complete a row it no longer owns. The reaper does not. After `locked_until`, another worker can claim the task while the first handler is still inside its side effect. `sleep` listens. `send-email` does not: it writes `sent_emails` with no look at the signal. `chaos-email` writes the row before its wait. The unique key stops a second email row. It does not stop the first write.

### Idempotency is opt-in and not tied to completion

The key is computed for every task. Only the two email handlers write it. The insert and `completeTask` are different transactions, so a crash after the insert and before completion is safe for email, and a crash before the insert sends again on the next attempt. Every other handler can repeat its side effect.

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

1. Record idempotency in the same transaction as completion, for every handler. The email table can stay the demo effect.
2. Make `send-email` observe the abort signal before it writes. Treat a handler that ignores the signal as unable to run, not as a successful race.
3. Put authentication in front of the API before it is reachable off localhost. Cap tasks per workflow and paginate the dead-letter list.
4. Keep the worker and reaper alive across a failed query, and wake the reaper sleep on `SIGTERM`.
5. Let the application register handlers, and accept a start time on create.

After that, the stretch list is still open: task priorities, OpenTelemetry, Prometheus metrics, and autoscaling workers on queue depth. None of those fix the limitations above.
