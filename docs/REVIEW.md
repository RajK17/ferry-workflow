# Ferry: Engine review

What the engine does today, where it is wrong, and what would make it stronger. This replaces the build syllabus.

Delivery is at-least-once. The database can hand a task to a new worker after a crash. The process that was already running that task is not always stopped.

## What holds

The scheduler is the solid part.

- `claimTask` is one `UPDATE`. The row it locks is chosen with `FOR UPDATE OF t SKIP LOCKED`, so two workers do not take the same task. A task is eligible only when it is `pending`, `run_at` has passed, and every parent is `done`.
- `completeTask`, `failTask`, and `extendLease` all require `status = 'running'`, the same `locked_by`, and the same `attempts`. A worker that lost the lease cannot mark the task done.
- A failure either sets `run_at` forward with full-jitter backoff or sets the task to `failed` when `attempts` reaches `max_attempts`.
- The reaper sets an expired lease back to `pending`, or to `failed` when the attempts are used up, and records the attempt as `expired`.
- Creating a workflow rejects duplicate keys, self-loops, unknown dependencies, and cycles. A failed parent fails its pending descendants inside `refreshWorkflowStatus`.
- `send-email` and `chaos-email` write `sent_emails` with `ON CONFLICT DO NOTHING` on `workflowId:taskKey`, so a retry of those two handlers does not insert a second row.
- Claim, completion, and failure record `task_attempts` in the same statement as the task update.

## Limitations

### A lost lease does not stop the handler

`startHeartbeat` clears its interval when `extendLease` updates zero rows. The handler in `runWorkerLoop` keeps running. The reaper can set the task back to `pending`, another worker can claim it, and both handlers can still be inside the side effect. `completeTask` then refuses the late write, which is correct, and too late for a handler that already did the work.

### A timeout does not stop a handler that ignores the signal

`runWithTimeout` aborts the `AbortSignal` and rejects the worker's promise. The handler promise is still running. `sleep` and `chaos-email` listen for the abort. Any handler that does not will keep going after `failTask` has already requeued the task.

### Workflow status is a second commit

`completeTask` and `failTask` commit the task, then call `refreshWorkflowStatus`. A crash between the two leaves every task `done` and the workflow `running`. The same split exists after the reaper updates expired leases. Nothing later repairs a workflow stuck in `running`.

### Shutdown does not release the lease

`SIGINT` and `SIGTERM` set `running` to false. The current task stays `running` with `locked_by` set until `locked_until`. A deploy waits out the lease (30 seconds unless `LEASE_SECONDS` is set) before another worker can claim it.

### Retrying a dead child can stick the workflow

`POST /dead-letter/:id/retry` sets that failed task, and failed descendants, back to `pending`, and sets the workflow to `pending`. It does not require the parent to be `done`. The claim query still refuses the child while the parent is `failed`, and `refreshWorkflowStatus` is not run on this path, so nothing fails the child again. The workflow stays `pending` with a task that cannot be claimed.

Dead letter is `task.status = 'failed'` plus `GET /dead-letter` and `POST /dead-letter/:id/retry`. There is no separate dead-letter table. A manual retry does not reset `attempts`. It sets `max_attempts = attempts + 3` so `UNIQUE (task_id, attempt)` still holds.

### Idempotency is opt-in and not tied to completion

The key is computed for every task. Only `send-email` and `chaos-email` write it. The insert and `completeTask` are different transactions, so a crash after the insert and before the completion is safe for email, and a crash before the insert is a second send on the next attempt. Every other handler can repeat its side effect.

### Unknown task names succeed

`getHandler` falls through to `echo`. A typo in the task name is marked `done`.

### The chaos script does not exercise dead letter

`scripts/chaos.ts` raises `max_attempts` on the tasks it creates, so a killed worker is unlikely to exhaust retries. The script is left as it is for now. It has shown retries after real kills. It has not shown the dead-letter path under kills.

## Possible improvements

In this order. The first four are what make the crash story match the scheduler.

1. When `extendLease` fails, abort the handler and do not call `completeTask`. The next claim has to wait until that handler has stopped, or the handler has to be unable to perform the side effect after the abort.
2. Make timeout mean the handler has stopped. Fail the attempt only after the handler settles, and treat a handler that ignores the signal as a bug in the handler, not as a successful race.
3. Update the task and the workflow in one transaction. Include the descendant-failure update that `refreshWorkflowStatus` does today. Do the same for the reaper.
4. On `SIGTERM`, finish or release the current lease before `pool.end()`, and stop taking new claims immediately. Releasing means a fenced update that clears `locked_by` only if this worker still owns that attempt.
5. Reject a dead-letter retry whose parent is not `done`, or run the same descendant-failure rule after the retry so a blocked child becomes `failed` again instead of sitting `pending`.
6. Fail unknown handler names. Do not run them as `echo`.
7. One idempotency path for every handler, recorded in the same transaction as completion. The email table can stay the demo effect. The rule should not depend on the handler remembering to call it.

After that, the stretch list is still open: task priorities, delayed tasks, OpenTelemetry, Prometheus metrics, and autoscaling workers on queue depth. None of those fix the limitations above.

Throughput is not measured. Useful numbers, once the crash path is closed: tasks per second with N workers, workflows finished out of workflows started across injected crashes, and duplicate side effects in that run.
