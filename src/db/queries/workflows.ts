import { InvalidWorkflowError, normalizeTasks, validateTasks } from "../../core/dag.js";
import { DEFAULT_TIMEOUT_MS } from "../../core/states.js";
import type { CreateWorkflowBody } from "../../core/schemas.js";
import { pool } from "../pool.js";

export type WorkflowRow = {
  id: number;
  name: string;
  status: string;
  created_at: Date;
};

export type TaskRow = {
  id: number;
  workflow_id: number;
  key: string;
  name: string;
  status: string;
  attempts: number;
  timeout_ms: number;
  depends_on: string[];
  run_at: Date;
  locked_by: string | null;
  locked_until: Date | null;
  created_at: Date;
};

export async function getWorkflowById(id: string): Promise<WorkflowRow | undefined> {
  const { rows } = await pool.query<{
    id: string;
    name: string;
    status: string;
    created_at: Date;
  }>(`SELECT id, name, status, created_at FROM workflows WHERE id = $1`, [id]);

  const row = rows[0];
  if (!row) return undefined;

  return {
    id: Number(row.id),
    name: row.name,
    status: row.status,
    created_at: row.created_at,
  };
}

export async function getTasksByWorkflowId(id: string): Promise<TaskRow[]> {
  const { rows } = await pool.query<{
    id: string;
    workflow_id: string;
    key: string;
    name: string;
    status: string;
    attempts: number;
    timeout_ms: number;
    depends_on: string[] | null;
    run_at: Date;
    locked_by: string | null;
    locked_until: Date | null;
    created_at: Date;
  }>(
    `SELECT t.id, t.workflow_id, t.key, t.name, t.status, t.attempts, t.timeout_ms, t.run_at,
            t.locked_by, t.locked_until, t.created_at,
            COALESCE(
              array_agg(parent.key ORDER BY parent.key) FILTER (WHERE parent.key IS NOT NULL),
              '{}'
            ) AS depends_on
     FROM task t
     LEFT JOIN task_dependencies d ON d.task_id = t.id
     LEFT JOIN task parent ON parent.id = d.depends_on_id
     WHERE t.workflow_id = $1
     GROUP BY t.id
     ORDER BY t.id`,
    [id],
  );

  return rows.map((row) => ({
    id: Number(row.id),
    workflow_id: Number(row.workflow_id),
    key: row.key,
    name: row.name,
    status: row.status,
    attempts: row.attempts,
    timeout_ms: row.timeout_ms,
    depends_on: row.depends_on ?? [],
    run_at: row.run_at,
    locked_by: row.locked_by,
    locked_until: row.locked_until,
    created_at: row.created_at,
  }));
}

export async function createWorkflow(input: CreateWorkflowBody): Promise<{ id: number }> {
  const tasks = normalizeTasks(input.tasks);
  const problem = validateTasks(tasks);
  if (problem) throw new InvalidWorkflowError(problem);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const result = await client.query<{ id: string }>(
      `INSERT INTO workflows (name) VALUES ($1) RETURNING id`,
      [input.name],
    );
    const workflow = result.rows[0];
    if (!workflow) {
      throw new Error("INSERT INTO workflows returned no row");
    }

    const idByKey = new Map<string, string>();
    for (const task of tasks) {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO task (workflow_id, key, name, timeout_ms) VALUES ($1, $2, $3, $4) RETURNING id`,
        [workflow.id, task.key, task.name, task.timeoutMs ?? DEFAULT_TIMEOUT_MS],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error("INSERT INTO task returned no row");
      idByKey.set(task.key, row.id);
    }

    for (const task of tasks) {
      const taskId = idByKey.get(task.key);
      for (const dep of task.dependsOn) {
        await client.query(
          `INSERT INTO task_dependencies (task_id, depends_on_id) VALUES ($1, $2)`,
          [taskId, idByKey.get(dep)],
        );
      }
    }

    await client.query("COMMIT");
    return { id: Number(workflow.id) };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}