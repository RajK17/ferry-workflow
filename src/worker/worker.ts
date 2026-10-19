import { idempotencyKey } from "../db/queries/effects.js";
import { claimTask, completeTask, failTask } from "../db/queries/tasks.js";
import { getHandler } from "./handlers.js";
import { startHeartbeat } from "./heartbeat.js";

const POLL_MS = 500;

export type WorkerLoopOptions = {
  workerId: string;
  sleep?: (ms: number) => Promise<void>;
  running?: { current: boolean };
  exitWhenIdle?: boolean;
  leaseSeconds?: number;
  maxTasks?: number;
};

export async function runWorkerLoop(options: WorkerLoopOptions): Promise<void> {
  const sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const running = options.running ?? { current: true };
  let finished = 0;

  while (running.current) {
    const task = await claimTask(options.workerId, options.leaseSeconds);
    if (!task) {
      if (options.exitWhenIdle) return;
      await sleep(POLL_MS);
      continue;
    }

    const stopHeartbeat = startHeartbeat(task, options.workerId, options.leaseSeconds);
    const controller = new AbortController();
    try {
      await runWithTimeout(task.timeoutMs, controller, () =>
        getHandler(task.name)({
          taskId: task.id,
          workflowId: task.workflowId,
          workerId: options.workerId,
          idempotencyKey: idempotencyKey(task.workflowId, task.key),
          signal: controller.signal,
        }),
      );
      const ok = await completeTask(task.id, options.workerId, task.attempts);
      if (!ok) {
        console.warn(`completeTask did not update task ${task.id} (lost lease?)`);
      }
    } catch (err) {
      console.error(`task ${task.id} failed`, err);
      const message = err instanceof Error ? err.message : String(err);
      await failTask(task.id, options.workerId, task.attempts, message);
    } finally {
      stopHeartbeat();
      finished += 1;
    }

    if (options.maxTasks !== undefined && finished >= options.maxTasks) return;
  }
}

function runWithTimeout(
  timeoutMs: number,
  controller: AbortController,
  run: () => Promise<void>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    run().then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
