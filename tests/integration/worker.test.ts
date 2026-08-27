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
test("a diamond runs the join only after both branches", async () => {
  await createWorkflow({
    name: "diamond",
    tasks: [
      { key: "A", name: "echo" },
      { key: "B", name: "echo", dependsOn: ["A"] },
      { key: "C", name: "echo", dependsOn: ["A"] },
      { key: "D", name: "echo", dependsOn: ["B", "C"] },
    ],
  });

  const first = await claimTask("worker", 30);
  expect(first?.key).toBe("A");
  await completeTask(first!.id, "worker", first!.attempts);

  const branch = [];
  for (const workerId of ["worker-b", "worker-c"]) {
    const task = await claimTask(workerId, 30);
    expect(task).not.toBeNull();
    branch.push({ workerId, task: task! });
  }
  expect(new Set(branch.map((item) => item.task.key))).toEqual(new Set(["B", "C"]));
  for (const item of branch) {
    await completeTask(item.task.id, item.workerId, item.task.attempts);
  }

  const join = await claimTask("worker", 30);
  expect(join?.key).toBe("D");
});
