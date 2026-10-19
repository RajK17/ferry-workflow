import { pool } from "../pool.js";

// The key stays the same across retries and re-claims of one task.
export function idempotencyKey(workflowId: number, taskKey: string): string {
  return `${workflowId}:${taskKey}`;
}

export async function recordSentEmail(
  key: string,
  taskId: number,
  recipient: string,
): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO sent_emails (idempotency_key, task_id, recipient)
     VALUES ($1, $2, $3)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [key, taskId, recipient],
  );
  return (result.rowCount ?? 0) > 0;
}
