import { InvalidWorkflowError, normalizeTasks, validateTasks } from "../../core/dag.js";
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
  name: string;
  status: string;
  attempts: number;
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
    name: string;
    status: string;
    attempts: number;
    run_at: Date;
    locked_by: string | null;
    locked_until: Date | null;
    created_at: Date;
  }>(
    `SELECT id, workflow_id, name, status, attempts, run_at, locked_by, locked_until, created_at
     FROM task
     WHERE workflow_id = $1
     ORDER BY id`,
    [id],
  );

  return rows.map((row) => ({
    id: Number(row.id),
    workflow_id: Number(row.workflow_id),
    name: row.name,
    status: row.status,
    attempts: row.attempts,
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

    for (const task of tasks) {
      await client.query(`INSERT INTO task (workflow_id, name) VALUES ($1, $2)`, [
        workflow.id,
        task.name,
      ]);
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