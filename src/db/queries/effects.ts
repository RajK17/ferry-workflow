import type pg from "pg";

// The key stays the same across retries and re-claims of one task.
export function idempotencyKey(workflowId: number, taskKey: string): string {
  return `${workflowId}:${taskKey}`;
}

// What a handler wants committed with its completion.
export type TaskEffect = {
  email?: { recipient: string };
};

// Both inserts take the completion transaction's client, never the pool.
export async function recordTaskEffect(
  client: pg.PoolClient,
  key: string,
  taskId: number,
  attempt: number,
  handler: string,
): Promise<void> {
  await client.query(
    `INSERT INTO task_effects (idempotency_key, task_id, attempt, handler)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [key, taskId, attempt, handler],
  );
}

export async function recordSentEmail(
  client: pg.PoolClient,
  key: string,
  taskId: number,
  recipient: string,
): Promise<void> {
  await client.query(
    `INSERT INTO sent_emails (idempotency_key, task_id, recipient)
     VALUES ($1, $2, $3)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [key, taskId, recipient],
  );
}
