import { backoffMs } from "../../core/backoff.js";
import { LEASE_SECONDS, MAX_ATTEMPTS } from "../../core/states.js";
import { pool } from "../pool.js";

export type ClaimedTask = {
  id: number;
  workflowId: number;
  key: string;
  name: string;
  attempts: number;
};

type ClaimRow = {
  id: string;
  workflow_id: string;
  key: string;
  name: string;
  attempts: number;
};

function asTask(row: ClaimRow): ClaimedTask {
  return {
    id: Number(row.id),
    workflowId: Number(row.workflow_id),
    key: row.key,
    name: row.name,
    attempts: row.attempts,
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
       RETURNING id, workflow_id, key, name, attempts`,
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
): Promise<boolean> {
  const { rows } = await pool.query<{ workflow_id: string }>(
    `UPDATE task
     SET status = 'done',
         locked_by = NULL,
         locked_until = NULL
     WHERE id = $1
       AND status = 'running'
       AND locked_by = $2
       AND attempts = $3
     RETURNING workflow_id`,
    [taskId, workerId, attempts],
  );
  const row = rows[0];
  if (!row) return false;
  await refreshWorkflowStatus(Number(row.workflow_id));
  return true;
}

export async function failTask(
  taskId: number,
  workerId: string,
  attempts: number,
  error?: string,
): Promise<boolean> {
  const delayMs = backoffMs(attempts);
  const { rows } = await pool.query<{ workflow_id: string }>(
    `UPDATE task
     SET status = CASE WHEN attempts >= $4 THEN 'failed' ELSE 'pending' END,
         run_at = CASE
           WHEN attempts >= $4 THEN run_at
           ELSE now() + ($5 || ' milliseconds')::interval
         END,
         locked_by = NULL,
         locked_until = NULL
     WHERE id = $1
       AND status = 'running'
       AND locked_by = $2
       AND attempts = $3
     RETURNING workflow_id`,
    [taskId, workerId, attempts, MAX_ATTEMPTS, String(delayMs)],
  );
  const row = rows[0];
  if (!row) return false;
  await refreshWorkflowStatus(Number(row.workflow_id));
  return true;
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
  const { rows } = await pool.query<{ workflow_id: string }>(
    `UPDATE task
     SET status = CASE WHEN attempts >= $1 THEN 'failed' ELSE 'pending' END,
         locked_by = NULL,
         locked_until = NULL,
         run_at = now()
     WHERE status = 'running'
       AND locked_until < now()
     RETURNING workflow_id`,
    [MAX_ATTEMPTS],
  );

  const workflowIds = [...new Set(rows.map((row) => Number(row.workflow_id)))];
  for (const workflowId of workflowIds) {
    await refreshWorkflowStatus(workflowId);
  }
  return rows.length;
}

async function refreshWorkflowStatus(workflowId: number): Promise<void> {
  await pool.query(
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

  await pool.query(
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