import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { idempotencyKey } from "../../src/db/queries/effects.js";
import { createWorkflow } from "../../src/db/queries/workflows.js";
import { claimTask, completeTask, failTask, requeueExpired } from "../../src/db/queries/tasks.js";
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
    tasks: [
      { key: "a", name: "echo" },
      { key: "b", name: "echo" },
    ],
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

test("a failing task is retried then marked failed", async () => {
  const { id } = await createWorkflow({
    name: "flaky",
    tasks: [{ name: "fail" }],
  });

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const task = await claimTask("worker-1", 30);
    expect(task?.attempts).toBe(attempt);
    await failTask(task!.id, "worker-1", task!.attempts);
    await pool.query(`UPDATE task SET run_at = now() WHERE workflow_id = $1`, [id]);
  }

  const task = await pool.query<{ status: string; attempts: number }>(
    `SELECT status, attempts FROM task WHERE workflow_id = $1`,
    [id],
  );
  expect(task.rows[0]).toMatchObject({ status: "failed", attempts: 3 });

  const workflow = await pool.query<{ status: string }>(
    `SELECT status FROM workflows WHERE id = $1`,
    [id],
  );
  expect(workflow.rows[0]?.status).toBe("failed");
});

test("the reaper returns an expired lease to the queue", async () => {
  await createWorkflow({
    name: "crash",
    tasks: [{ name: "echo" }],
  });

  const task = await claimTask("worker-dead", 30);
  expect(task).not.toBeNull();

  await pool.query(`UPDATE task SET locked_until = now() - interval '1 second' WHERE id = $1`, [
    task!.id,
  ]);
  expect(await requeueExpired()).toBe(1);

  const again = await claimTask("worker-live", 30);
  expect(again?.id).toBe(task!.id);
  expect(again?.attempts).toBe(2);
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

test("a failed task fails the tasks that depend on it", async () => {
  const { id } = await createWorkflow({
    name: "blocked",
    tasks: [
      { key: "A", name: "fail" },
      { key: "B", name: "echo", dependsOn: ["A"] },
    ],
  });

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const task = await claimTask("worker-1", 30);
    expect(task?.key).toBe("A");
    await failTask(task!.id, "worker-1", task!.attempts);
    await pool.query(`UPDATE task SET run_at = now() WHERE workflow_id = $1 AND key = 'A'`, [id]);
  }

  const rows = await pool.query<{ key: string; status: string }>(
    `SELECT key, status FROM task WHERE workflow_id = $1 ORDER BY key`,
    [id],
  );
  expect(rows.rows).toEqual([
    { key: "A", status: "failed" },
    { key: "B", status: "failed" },
  ]);
});

test("a task that exceeds its timeout is scheduled for retry", async () => {
  const { id } = await createWorkflow({
    name: "slow",
    tasks: [{ name: "sleep", timeoutMs: 50 }],
  });

  await runWorkerLoop({
    workerId: "worker-1",
    exitWhenIdle: true,
    maxTasks: 1,
    leaseSeconds: 30,
  });

  const row = await pool.query<{ status: string; attempts: number }>(
    `SELECT status, attempts FROM task WHERE workflow_id = $1`,
    [id],
  );
  expect(row.rows[0]).toMatchObject({ status: "pending", attempts: 1 });
});

test("each claim records an attempt and the outcome", async () => {
  const { id } = await createWorkflow({
    name: "history",
    tasks: [{ name: "echo" }, { name: "fail" }],
  });

  const echo = await claimTask("worker-1", 30);
  expect(echo?.name).toBe("echo");
  await completeTask(echo!.id, "worker-1", echo!.attempts);

  const failed = await claimTask("worker-1", 30);
  expect(failed?.name).toBe("fail");
  await failTask(failed!.id, "worker-1", failed!.attempts, "fail handler");

  const attempts = await pool.query<{ attempt: number; outcome: string; error: string | null }>(
    `SELECT attempt, outcome, error
     FROM task_attempts
     WHERE task_id IN (SELECT id FROM task WHERE workflow_id = $1)
     ORDER BY task_id, attempt`,
    [id],
  );
  expect(attempts.rows).toEqual([
    { attempt: 1, outcome: "succeeded", error: null },
    { attempt: 1, outcome: "failed", error: "fail handler" },
  ]);
});

test("sending the same email twice stores one row", async () => {
  const created = await createWorkflow({
    name: "mail",
    tasks: [{ key: "welcome", name: "send-email" }],
  });

  const first = await claimTask("worker-a", 30);
  expect(first).not.toBeNull();
  const key = idempotencyKey(created.id, first!.key);
  const send = getHandler("send-email");
  const firstEffect = await send({
    taskId: first!.id,
    workflowId: first!.workflowId,
    workerId: "worker-a",
    idempotencyKey: key,
    signal: AbortSignal.timeout(1000),
  });

  await pool.query(`UPDATE task SET locked_until = now() - interval '1 second' WHERE id = $1`, [
    first!.id,
  ]);
  expect(await requeueExpired()).toBe(1);

  const second = await claimTask("worker-b", 30);
  expect(second?.id).toBe(first!.id);
  const secondEffect = await send({
    taskId: second!.id,
    workflowId: second!.workflowId,
    workerId: "worker-b",
    idempotencyKey: idempotencyKey(second!.workflowId, second!.key),
    signal: AbortSignal.timeout(1000),
  });
  // Neither handler run has written anything: the first worker "crashed" here.
  expect(firstEffect).toEqual(secondEffect);
  expect(await countRows("sent_emails", key)).toBe(0);
  expect(await countRows("task_effects", key)).toBe(0);

  await completeTask(second!.id, "worker-b", second!.attempts, secondEffect || undefined);

  const emails = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM sent_emails WHERE idempotency_key = $1`,
    [key],
  );
  expect(emails.rows[0]?.count).toBe("1");
  expect(await countRows("task_effects", key)).toBe(1);
});

async function countRows(table: "task_effects" | "sent_emails", key?: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM ${table}
     WHERE $1::text IS NULL OR idempotency_key = $1`,
    [key ?? null],
  );
  return Number(rows[0]?.count);
}

async function taskStatus(taskId: number): Promise<string | undefined> {
  const { rows } = await pool.query<{ status: string }>(`SELECT status FROM task WHERE id = $1`, [
    taskId,
  ]);
  return rows[0]?.status;
}

test("the worker runs each handler and commits its effects", { timeout: 30_000 }, async () => {
  const names = ["echo", "sleep", "send-email", "chaos-email"];
  const { id } = await createWorkflow({
    name: "effects",
    tasks: names.map((name) => ({ key: name, name })),
  });

  await runWorkerLoop({ workerId: "worker-1", exitWhenIdle: true, leaseSeconds: 30 });

  const effects = await pool.query<{ idempotency_key: string; handler: string; attempt: number }>(
    `SELECT idempotency_key, handler, attempt FROM task_effects ORDER BY task_id`,
  );
  expect(effects.rows).toEqual(
    names.map((name) => ({ idempotency_key: `${id}:${name}`, handler: name, attempt: 1 })),
  );

  const emails = await pool.query<{ idempotency_key: string }>(
    `SELECT idempotency_key FROM sent_emails ORDER BY task_id`,
  );
  expect(emails.rows.map((row) => row.idempotency_key)).toEqual([
    `${id}:send-email`,
    `${id}:chaos-email`,
  ]);
});

test("a conflicting effect row rolls back the completion", async () => {
  const { id } = await createWorkflow({
    name: "again",
    tasks: [{ key: "welcome", name: "send-email" }],
  });
  const first = await claimTask("worker-a", 30);
  await completeTask(first!.id, "worker-a", first!.attempts, { email: { recipient: "first" } });

  // Put the finished task back in the queue so it completes a second time.
  await pool.query(`UPDATE task SET status = 'pending' WHERE id = $1`, [first!.id]);
  const second = await claimTask("worker-b", 30);

  await expect(
    completeTask(second!.id, "worker-b", second!.attempts, { email: { recipient: "second" } }),
  ).rejects.toThrow(`task_effects already has a row for ${id}:welcome`);

  expect(await taskStatus(second!.id)).toBe("running");
  const effects = await pool.query(`SELECT attempt FROM task_effects`);
  expect(effects.rows).toEqual([{ attempt: 1 }]);
  const emails = await pool.query(`SELECT recipient FROM sent_emails`);
  expect(emails.rows).toEqual([{ recipient: "first" }]);
});

test("a conflicting email row fails the attempt and leaves no effect row", async () => {
  const { id } = await createWorkflow({
    name: "stale-mail",
    tasks: [{ key: "welcome", name: "send-email" }],
  });
  await pool.query(
    `INSERT INTO sent_emails (idempotency_key, task_id, recipient)
     SELECT $1, id, 'old' FROM task WHERE workflow_id = $2`,
    [`${id}:welcome`, id],
  );

  await runWorkerLoop({ workerId: "worker-1", exitWhenIdle: true, maxTasks: 1, leaseSeconds: 30 });

  expect(await countRows("task_effects")).toBe(0);
  const emails = await pool.query(`SELECT recipient FROM sent_emails`);
  expect(emails.rows).toEqual([{ recipient: "old" }]);
  const attempts = await pool.query(`SELECT outcome, error FROM task_attempts`);
  expect(attempts.rows).toEqual([
    { outcome: "failed", error: `sent_emails already has a row for ${id}:welcome` },
  ]);
  const task = await pool.query(`SELECT status FROM task WHERE workflow_id = $1`, [id]);
  expect(task.rows).toEqual([{ status: "pending" }]);
});

test("a rejected completion leaves no effect rows", async () => {
  await createWorkflow({ name: "fenced", tasks: [{ name: "send-email" }] });
  const task = await claimTask("worker-a", 30);
  const effect = { email: { recipient: "someone" } };

  expect(await completeTask(task!.id, "worker-b", task!.attempts, effect)).toBe(false);
  expect(await completeTask(task!.id, "worker-a", task!.attempts + 1, effect)).toBe(false);

  expect(await countRows("task_effects")).toBe(0);
  expect(await countRows("sent_emails")).toBe(0);
});

test("a rolled back completion leaves no effect row and the task running", async () => {
  await createWorkflow({ name: "rollback", tasks: [{ name: "send-email" }] });
  const task = await claimTask("worker-a", 30);
  // Postgres rejects NUL in text, so the email insert fails after the effect insert.
  const effect = { email: { recipient: "\u0000" } };

  await expect(completeTask(task!.id, "worker-a", task!.attempts, effect)).rejects.toThrow();

  expect(await countRows("task_effects")).toBe(0);
  expect(await countRows("sent_emails")).toBe(0);
  expect(await taskStatus(task!.id)).toBe("running");
  const attempt = await pool.query<{ outcome: string | null }>(
    `SELECT outcome FROM task_attempts WHERE task_id = $1`,
    [task!.id],
  );
  expect(attempt.rows).toEqual([{ outcome: null }]);
});

test("two attempts of one echo task leave one effect row", async () => {
  await createWorkflow({ name: "replay", tasks: [{ name: "echo" }] });
  const first = await claimTask("worker-a", 30);
  await failTask(first!.id, "worker-a", first!.attempts, "boom");
  expect(await countRows("task_effects")).toBe(0);

  await pool.query(`UPDATE task SET run_at = now() WHERE id = $1`, [first!.id]);
  const second = await claimTask("worker-b", 30);
  expect(await completeTask(second!.id, "worker-b", second!.attempts)).toBe(true);
  expect(await completeTask(first!.id, "worker-a", first!.attempts)).toBe(false);
  expect(await countRows("task_effects")).toBe(1);
});

async function waitFor(check: () => Promise<boolean>): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 5_000) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("timed out waiting for condition");
}

test("an unknown handler fails the attempt", async () => {
  const { id } = await createWorkflow({
    name: "typo",
    tasks: [{ name: "not-a-handler" }],
  });

  await runWorkerLoop({
    workerId: "worker-1",
    exitWhenIdle: true,
    maxTasks: 1,
    leaseSeconds: 30,
  });

  const row = await pool.query<{ status: string; attempts: number }>(
    `SELECT status, attempts FROM task WHERE workflow_id = $1`,
    [id],
  );
  expect(row.rows[0]).toMatchObject({ status: "pending", attempts: 1 });

  const attempt = await pool.query<{ error: string }>(
    `SELECT error FROM task_attempts WHERE task_id = (SELECT id FROM task WHERE workflow_id = $1)`,
    [id],
  );
  expect(attempt.rows[0]?.error).toBe("unknown handler: not-a-handler");
});

test("a lost lease aborts the handler and does not complete the task", async () => {
  const { id } = await createWorkflow({
    name: "lease",
    tasks: [{ name: "sleep", timeoutMs: 30_000 }],
  });

  const loop = runWorkerLoop({
    workerId: "worker-1",
    maxTasks: 1,
    leaseSeconds: 1,
  });

  await waitFor(async () => {
    const row = await pool.query<{ status: string }>(
      `SELECT status FROM task WHERE workflow_id = $1`,
      [id],
    );
    return row.rows[0]?.status === "running";
  });

  await pool.query(`UPDATE task SET locked_by = 'other' WHERE workflow_id = $1`, [id]);
  await loop;

  const row = await pool.query<{ status: string; locked_by: string }>(
    `SELECT status, locked_by FROM task WHERE workflow_id = $1`,
    [id],
  );
  expect(row.rows[0]).toMatchObject({ status: "running", locked_by: "other" });
});

test("shutdown releases the current lease", async () => {
  const { id } = await createWorkflow({
    name: "stop",
    tasks: [{ name: "sleep", timeoutMs: 30_000 }],
  });
  const shutdown = new AbortController();

  const loop = runWorkerLoop({
    workerId: "worker-1",
    signal: shutdown.signal,
    leaseSeconds: 30,
  });

  await waitFor(async () => {
    const row = await pool.query<{ status: string }>(
      `SELECT status FROM task WHERE workflow_id = $1`,
      [id],
    );
    return row.rows[0]?.status === "running";
  });

  shutdown.abort();
  await loop;

  const row = await pool.query<{ status: string; locked_by: string | null }>(
    `SELECT status, locked_by FROM task WHERE workflow_id = $1`,
    [id],
  );
  expect(row.rows[0]).toMatchObject({ status: "pending", locked_by: null });

  const attempt = await pool.query<{ outcome: string }>(
    `SELECT outcome FROM task_attempts WHERE task_id = (SELECT id FROM task WHERE workflow_id = $1)`,
    [id],
  );
  expect(attempt.rows[0]?.outcome).toBe("released");
});
