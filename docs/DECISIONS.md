# Design decisions

Short record of choices already in the code. Known gaps are in [REVIEW.md](REVIEW.md), not here.

### 001: Postgres is the queue

- **Decision:** Workers claim with one `UPDATE ... WHERE id = (SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1)`. There is no Redis, SQS, or in-process queue.
- **Alternatives:** A broker, or `SELECT` then `UPDATE` in two statements.
- **Why:** The row lock is the claim. A second statement would let two workers take the same task. The partial index `task_pending_run_at_idx` keeps that select on pending rows.

### 002: `bigserial` ids, text statuses

- **Decision:** Primary keys are `bigserial`. Status columns are `text` with a `CHECK`. The driver returns bigints as strings; query code turns them into numbers.
- **Alternatives:** UUIDs. A Postgres enum for status.
- **Why:** Serial keys are enough for one database and stay ordered for the claim index. A `CHECK` constraint can grow in a later migration without an enum rewrite.

### 003: Dependencies are an edge table

- **Decision:** A task has a client `key`, unique per workflow. Edges live in `task_dependencies`. A task can be claimed only when every parent is `done`.
- **Alternatives:** A `depends_on text[]` column. Claiming any child whose parent is merely not `failed`.
- **Why:** Edges can be indexed from both sides. "Parent is done" is the rule that makes a DAG a workflow instead of a bag of jobs.

### 004: Fencing is `locked_by` plus `attempts`

- **Decision:** `completeTask`, `failTask`, and `extendLease` update a row only when it is `running`, `locked_by` is this worker, and `attempts` is the attempt that worker claimed. The lease duration defaults to 30 seconds. The heartbeat runs at about one third of that. A failed heartbeat aborts the handler, and that worker does not complete or fail the row. `SIGINT` / `SIGTERM` abort the current handler and, if this worker still owns the attempt, set the task back to `pending` with outcome `released`. Task completion, attempt outcome, descendant failure, and workflow status commit in one transaction.
- **Alternatives:** A lease timestamp alone. A generation token in a separate column.
- **Why:** `attempts` already increments on claim, so it is a fence. A worker whose lease expired cannot complete a task that someone else has reclaimed.

### 005: Time comes from the database

- **Decision:** `run_at`, `locked_until`, and attempt timestamps use `now()` in SQL.
- **Alternatives:** The worker's clock.
- **Why:** Workers can disagree about the time. Eligibility and expiry have to use one clock.

### 006: Retries use full jitter, then dead-letter as a status

- **Decision:** Backoff is uniform between 0 and `min(60s, 500ms * 2^(attempt-1))`. When `attempts` reaches `max_attempts` (default 3), the task becomes `failed`. There is no dead-letter table. `GET /dead-letter` lists `failed` tasks. A manual retry sets `max_attempts = attempts + 3` and does not reset `attempts`.
- **Alternatives:** Equal jitter or decorrelated jitter. A separate dead-letter table. Resetting `attempts` to 0 on retry.
- **Why:** Full jitter spreads retries after a shared outage. `task_attempts` is unique on `(task_id, attempt)`, so the attempt counter cannot go backwards.

### 007: Delivery is at-least-once, completion is recorded once

- **Decision:** A crash before `completeTask` commits runs the handler again. `completeTask` inserts one `task_effects` row, unique on `workflowId:taskKey`, in the same transaction as `status = 'done'`, behind the same fence as decision 004. A handler does not write its own effect row: it returns the effect, and `completeTask` writes it (`sent_emails` for the email demo). Failure and lease release write neither, so the task can run again. If either insert finds an existing row, the completion rolls back and the attempt fails, so a task is never `done` with its effect discarded.
- **Alternatives:** Exactly-once execution. Handlers inserting their own row before completion. Passing the transaction to the handler and holding it open while the handler runs.
- **Why:** The scheduler can guarantee a single owner of a row, not a single execution of user code. Writes that commit with the completion happen once. Calls to other systems are not covered and need the idempotency key on their side.

### 008: One database, three processes

- **Decision:** API, worker, and reaper are separate processes and share `src/db/queries`. Compose can run many workers. One reaper is enough.
- **Alternatives:** Claim logic inside the API process. A leader election for the reaper.
- **Why:** Workers scale by adding processes. The API does not need to be up for tasks to finish. Requeue of an expired lease is safe to repeat.
