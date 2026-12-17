import pg from "pg";
import { backoffMs } from "../../core/backoff.js";
import { LEASE_SECONDS, MAX_ATTEMPTS } from "../../core/states.js";
import { pool } from "../pool.js";
import { idempotencyKey, recordSentEmail, recordTaskEffect } from "./effects.js";
import type { TaskEffect } from "./effects.js";

type DbClient = pg.Pool | pg.PoolClient;

export type ClaimedTask = {
  id: number;
  workflowId: number;
  key: string;
  name: string;
  attempts: number;
  timeoutMs: number;
};

type ClaimRow = {
  id: string;
  workflow_id: string;
  key: string;
  name: string;
  attempts: number;
  timeout_ms: number;
};

function asTask(row: ClaimRow): ClaimedTask {
  return {
    id: Number(row.id),
    workflowId: Number(row.workflow_id),
    key: row.key,
    name: row.name,
    attempts: row.attempts,
    timeoutMs: row.timeout_ms,
  };
}

export async function claimTask(
  workerId: string,
  leaseSeconds: number = LEASE_SECONDS,
): Promise<ClaimedTask | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<ClaimRow>(
      `UPDATE task
       SET status = 'running',
           locked_by = $1,
           locked_until = now() + ($2 || ' seconds')::interval,
           attempts = attempts + 1
       WHERE id = (
         SELECT t.id
         FROM task t
         WHERE t.status = 'pending'
           AND t.run_at <= now()
           AND NOT EXISTS (
             SELECT 1
             FROM task_dependencies d
             JOIN task parent ON parent.id = d.depends_on_id
             WHERE d.task_id = t.id
               AND parent.status <> 'done'
           )
         ORDER BY t.run_at, t.id
         FOR UPDATE OF t SKIP LOCKED
         LIMIT 1
       )
       RETURNING id, workflow_id, key, name, attempts, timeout_ms`,
      [workerId, String(leaseSeconds)],
    );
    const task = rows[0];
    if (!task) {
      await client.query("COMMIT");
      return null;
    }

    await client.query(
      `UPDATE workflows
       SET status = 'running'
       WHERE id = $1 AND status = 'pending'`,
      [task.workflow_id],
    );
    await client.query(
      `INSERT INTO task_attempts (task_id, attempt, worker_id)
       VALUES ($1, $2, $3)`,
      [task.id, task.attempts, workerId],
    );
    await client.query("COMMIT");
    return asTask(task);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function completeTask(
  taskId: number,
  workerId: string,
  attempts: number,
  effect: TaskEffect = {},
): Promise<boolean> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<{ workflow_id: string; key: string; name: string }>(
      `WITH finished AS (
         UPDATE task
         SET status = 'done',
             locked_by = NULL,
             locked_until = NULL
         WHERE id = $1
           AND status = 'running'
           AND locked_by = $2
           AND attempts = $3
         RETURNING id, workflow_id, key, name, attempts
       ),
       recorded AS (
         UPDATE task_attempts
         SET finished_at = now(),
             outcome = 'succeeded'
         FROM finished
         WHERE task_attempts.task_id = finished.id
           AND task_attempts.attempt = finished.attempts
           AND task_attempts.finished_at IS NULL
       )
       SELECT workflow_id, key, name FROM finished`,
      [taskId, workerId, attempts],
    );
    const row = rows[0];
    if (!row) return false;
    const key = idempotencyKey(Number(row.workflow_id), row.key);
    await recordTaskEffect(client, key, taskId, attempts, row.name);
    if (effect.email) {
      await recordSentEmail(client, key, taskId, effect.email.recipient);
    }
    await refreshWorkflowStatus(client, Number(row.workflow_id));
    return true;
  });
}

export async function failTask(
  taskId: number,
  workerId: string,
  attempts: number,
  error?: string,
): Promise<boolean> {
  const delayMs = backoffMs(attempts);
  return withTransaction(async (client) => {
    const { rows } = await client.query<{ workflow_id: string }>(
      `WITH finished AS (
         UPDATE task
         SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
             run_at = CASE
               WHEN attempts >= max_attempts THEN run_at
               ELSE now() + ($4 || ' milliseconds')::interval
             END,
             locked_by = NULL,
             locked_until = NULL
         WHERE id = $1
           AND status = 'running'
           AND locked_by = $2
           AND attempts = $3
         RETURNING id, workflow_id, attempts
       ),
       recorded AS (
         UPDATE task_attempts
         SET finished_at = now(),
             outcome = 'failed',
             error = $5
         FROM finished
         WHERE task_attempts.task_id = finished.id
           AND task_attempts.attempt = finished.attempts
           AND task_attempts.finished_at IS NULL
       )
       SELECT workflow_id FROM finished`,
      [taskId, workerId, attempts, String(delayMs), error ?? null],
    );
    const row = rows[0];
    if (!row) return false;
    await refreshWorkflowStatus(client, Number(row.workflow_id));
    return true;
  });
}

export async function releaseLease(
  taskId: number,
  workerId: string,
  attempts: number,
): Promise<boolean> {
  const result = await pool.query(
    `WITH released AS (
       UPDATE task
       SET status = 'pending',
           run_at = now(),
           locked_by = NULL,
           locked_until = NULL
       WHERE id = $1
         AND status = 'running'
         AND locked_by = $2
         AND attempts = $3
       RETURNING id, attempts
     )
     UPDATE task_attempts
     SET finished_at = now(),
         outcome = 'released',
         error = 'shutdown'
     FROM released
     WHERE task_attempts.task_id = released.id
       AND task_attempts.attempt = released.attempts
       AND task_attempts.finished_at IS NULL`,
    [taskId, workerId, attempts],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function extendLease(
  taskId: number,
  workerId: string,
  attempts: number,
  leaseSeconds: number = LEASE_SECONDS,
): Promise<boolean> {
  const result = await pool.query(
    `UPDATE task
     SET locked_until = now() + ($4 || ' seconds')::interval
     WHERE id = $1
       AND status = 'running'
       AND locked_by = $2
       AND attempts = $3`,
    [taskId, workerId, attempts, String(leaseSeconds)],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function requeueExpired(): Promise<number> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<{ workflow_id: string }>(
      `WITH expired AS (
         UPDATE task
         SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
             locked_by = NULL,
             locked_until = NULL,
             run_at = now()
         WHERE status = 'running'
           AND locked_until < now()
         RETURNING id, workflow_id, attempts
       ),
       recorded AS (
         UPDATE task_attempts
         SET finished_at = now(),
             outcome = 'expired',
             error = 'lease expired'
         FROM expired
         WHERE task_attempts.task_id = expired.id
           AND task_attempts.attempt = expired.attempts
           AND task_attempts.finished_at IS NULL
       )
       SELECT workflow_id FROM expired`,
    );

    const workflowIds = [...new Set(rows.map((row) => Number(row.workflow_id)))];
    for (const workflowId of workflowIds) {
      await refreshWorkflowStatus(client, workflowId);
    }
    return rows.length;
  });
}

export type DeadTask = {
  id: number;
  workflowId: number;
  workflowName: string;
  key: string;
  name: string;
  attempts: number;
  lastError: string | null;
};

export async function listDeadTasks(): Promise<DeadTask[]> {
  const { rows } = await pool.query<{
    id: string;
    workflow_id: string;
    workflow_name: string;
    key: string;
    name: string;
    attempts: number;
    last_error: string | null;
  }>(
    `SELECT t.id, t.workflow_id, w.name AS workflow_name, t.key, t.name, t.attempts,
            (
              SELECT error
              FROM task_attempts
              WHERE task_id = t.id
              ORDER BY attempt DESC
              LIMIT 1
            ) AS last_error
     FROM task t
     JOIN workflows w ON w.id = t.workflow_id
     WHERE t.status = 'failed'
     ORDER BY t.id`,
  );

  return rows.map((row) => ({
    id: Number(row.id),
    workflowId: Number(row.workflow_id),
    workflowName: row.workflow_name,
    key: row.key,
    name: row.name,
    attempts: row.attempts,
    lastError: row.last_error,
  }));
}

export async function retryDeadTask(
  taskId: number,
): Promise<{ id: number; retried: number[] } | "not_found" | "not_failed" | "parent_not_done"> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query<{ status: string }>(
      `SELECT status FROM task WHERE id = $1 FOR UPDATE`,
      [taskId],
    );
    const task = existing.rows[0];
    if (!task) {
      await client.query("ROLLBACK");
      return "not_found";
    }
    if (task.status !== "failed") {
      await client.query("ROLLBACK");
      return "not_failed";
    }

    const blocked = await client.query(
      `WITH RECURSIVE downstream AS (
         SELECT id
         FROM task
         WHERE id = $1 AND status = 'failed'
         UNION
         SELECT child.id
         FROM task child
         JOIN task_dependencies d ON d.task_id = child.id
         JOIN downstream ON downstream.id = d.depends_on_id
         WHERE child.status = 'failed'
       )
       SELECT 1
       FROM task_dependencies d
       JOIN downstream ON downstream.id = d.task_id
       JOIN task parent ON parent.id = d.depends_on_id
       WHERE parent.status <> 'done'
         AND NOT EXISTS (SELECT 1 FROM downstream ds WHERE ds.id = parent.id)
       LIMIT 1`,
      [taskId],
    );
    if ((blocked.rowCount ?? 0) > 0) {
      await client.query("ROLLBACK");
      return "parent_not_done";
    }

    const { rows } = await client.query<{ id: string }>(
      `WITH RECURSIVE downstream AS (
         SELECT id, workflow_id
         FROM task
         WHERE id = $1 AND status = 'failed'
         UNION
         SELECT child.id, child.workflow_id
         FROM task child
         JOIN task_dependencies d ON d.task_id = child.id
         JOIN downstream ON downstream.id = d.depends_on_id
         WHERE child.status = 'failed'
       ),
       retried AS (
         UPDATE task
         SET status = 'pending',
             run_at = now(),
             locked_by = NULL,
             locked_until = NULL,
             max_attempts = attempts + $2
         WHERE id IN (SELECT id FROM downstream)
         RETURNING id, workflow_id
       ),
       reopened AS (
         UPDATE workflows
         SET status = 'pending'
         WHERE id IN (SELECT workflow_id FROM retried)
           AND status = 'failed'
       )
       SELECT id FROM retried ORDER BY id`,
      [taskId, MAX_ATTEMPTS],
    );

    await client.query("COMMIT");
    return { id: taskId, retried: rows.map((row) => Number(row.id)) };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function refreshWorkflowStatus(client: DbClient, workflowId: number): Promise<void> {
  await client.query(
    `WITH RECURSIVE blocked AS (
       SELECT child.id
       FROM task child
       JOIN task_dependencies d ON d.task_id = child.id
       JOIN task parent ON parent.id = d.depends_on_id
       WHERE child.workflow_id = $1
         AND child.status = 'pending'
         AND parent.status = 'failed'
       UNION
       SELECT child.id
       FROM task child
       JOIN task_dependencies d ON d.task_id = child.id
       JOIN blocked ON blocked.id = d.depends_on_id
       WHERE child.workflow_id = $1
         AND child.status = 'pending'
     )
     UPDATE task
     SET status = 'failed',
         locked_by = NULL,
         locked_until = NULL
     WHERE id IN (SELECT id FROM blocked)`,
    [workflowId],
  );

  await client.query(
    `UPDATE workflows
     SET status = CASE
       WHEN NOT EXISTS (
         SELECT 1 FROM task WHERE workflow_id = $1 AND status <> 'done'
       ) THEN 'done'
       WHEN NOT EXISTS (
         SELECT 1 FROM task WHERE workflow_id = $1 AND status IN ('pending', 'running')
       ) THEN 'failed'
       ELSE status
     END
     WHERE id = $1`,
    [workflowId],
  );
}
