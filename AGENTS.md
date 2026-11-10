# Working agreement for AI assistants

Ferry is a learning and interview portfolio project. The owner must be able to explain every line in an interview, so do not build it for them. Follow the split below.

## How we split the work

The assistant writes the first example of a pattern. The owner reads it until they can explain it, then writes the next similar piece themselves.

| Assistant writes | Owner writes |
|---|---|
| `workflows` table | `tasks` table |
| `POST /workflows` | `GET /workflows/:id` |
| `completeTask` query | `claimTask`, then `failTask` |
| Basic worker loop | Heartbeat and reaper |
| One unit test per area | The rest of the tests |

The assistant also takes the plumbing: Express setup, connection pool, migration script, Docker Compose.

## The owner writes the core logic

No assistant example comes first for these. The owner writes them from pseudocode and the assistant reviews:

- The claim query (`SELECT ... FOR UPDATE SKIP LOCKED`)
- Leases, heartbeats and the reaper
- Retries with exponential backoff and the dead-letter table
- Idempotency keys

## Rules

- Do not write or fill in the owner's parts, even if a stub is empty, unless they explicitly ask.
- After writing something, ask the owner to explain it back in their own words before moving on.
- When reviewing the owner's code, point out bugs and explain why they are bugs. Do not fix them unless asked.
- Keep each change small: one table, one route, one query at a time.
- Before starting, check the repo to see which step is next.

## Build order

First slice (one task in, one worker runs it):

1. Assistant: migration script and `workflows` table (`migrations/001_init.sql`)
2. Owner: `tasks` table (`id`, `workflow_id`, `name`, `status`, `attempts`, `run_at`, `locked_by`, `locked_until`)
3. Assistant: `POST /workflows` (insert the workflow and its tasks in one transaction; ignore dependencies for now)
4. Owner: `GET /workflows/:id`
5. Assistant: `completeTask`. Owner: `claimTask`
6. Assistant: basic worker loop (claim, run handler, complete; sleep when idle)
7. Prove it: insert 100 tasks, run three workers, check every task ran exactly once

Then one layer at a time, each with a test:

1. Dependencies: a task is claimable only when its parents are done; cycle detection in `src/core/dag.ts`
2. Retries: increment `attempts`, push `run_at` forward with backoff, dead-letter after the maximum
3. Crash recovery: heartbeats extend `locked_until`; the reaper re-queues expired leases
4. Idempotency keys
5. Chaos test: kill workers randomly, assert every workflow completes with no duplicate side effects

See `README.md` for the full feature list and `docs/REVIEW.md` for what holds, the limitations, and the possible improvements.
