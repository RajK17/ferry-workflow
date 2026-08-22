import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { createWorkflow } from "../../src/db/queries/workflows.js";
import { claimTask, completeTask } from "../../src/db/queries/tasks.js";
import { pool } from "../../src/db/pool.js";
import { getHandler } from "../../src/worker/handlers.js";
import { runWorkerLoop } from "../../src/worker/worker.js";
import { resetDatabase } from "../helpers/db.js";

beforeAll(() => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL must be set (vitest uses TEST_DATABASE_URL)");
  }
});

afterEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await pool.end();
});

test("two workers claim different tasks", async () => {
  await createWorkflow({
    name: "batch",
    tasks: Array.from({ length: 8 }, (_, i) => ({ name: `t${i}` })),
  });

  const claimed = await Promise.all([
    claimTask("worker-a", 30),
    claimTask("worker-b", 30),
    claimTask("worker-c", 30),
    claimTask("worker-d", 30),
  ]);

  const ids = claimed.map((task) => task?.id);
  expect(ids.every((id) => id !== undefined)).toBe(true);
  expect(new Set(ids).size).toBe(4);
});

test("a worker runs every task once", async () => {
  const { id } = await createWorkflow({
    name: "demo",
    tasks: [{ name: "echo" }, { name: "other" }],
  });

  await runWorkerLoop({ workerId: "worker-1", exitWhenIdle: true, leaseSeconds: 30 });

  const tasks = await pool.query<{ status: string }>(
    `SELECT status FROM task WHERE workflow_id = $1`,
    [id],
  );
  expect(tasks.rows.every((row) => row.status === "done")).toBe(true);

  const workflow = await pool.query<{ status: string }>(
    `SELECT status FROM workflows WHERE id = $1`,
    [id],
  );
  expect(workflow.rows[0]?.status).toBe("done");
});
