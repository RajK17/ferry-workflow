import { idempotencyKey } from "../db/queries/effects.js";
import { claimTask, completeTask, failTask, releaseLease } from "../db/queries/tasks.js";
import { getHandler } from "./handlers.js";
import type { TaskHandler } from "./handlers.js";
import { startHeartbeat } from "./heartbeat.js";

const POLL_MS = 500;

type StopReason = "timeout" | "lost_lease" | "shutdown";

export type WorkerLoopOptions = {
  workerId: string;
  sleep?: (ms: number) => Promise<void>;
  running?: { current: boolean };
  exitWhenIdle?: boolean;
  leaseSeconds?: number;
  maxTasks?: number;
  signal?: AbortSignal;
};

export async function runWorkerLoop(options: WorkerLoopOptions): Promise<void> {
  const signal = options.signal;
  const sleep =
    options.sleep ??
    ((ms) =>
      new Promise<void>((resolve) => {
        if (signal?.aborted) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      }));
  const running = options.running ?? { current: true };
  let finished = 0;

  while (running.current && !signal?.aborted) {
    const task = await claimTask(options.workerId, options.leaseSeconds);
    if (!task) {
      if (options.exitWhenIdle) return;
      await sleep(POLL_MS);
      continue;
    }

    const controller = new AbortController();
    let stopReason: StopReason | null = null;
    const mark = (reason: StopReason) => {
      if (stopReason !== null) return;
      stopReason = reason;
      controller.abort();
    };

    const stopHeartbeat = startHeartbeat(task, options.workerId, options.leaseSeconds, () =>
      mark("lost_lease"),
    );
    const onShutdown = () => mark("shutdown");
    signal?.addEventListener("abort", onShutdown, { once: true });

    try {
      const effect = await runUntilSettled(task.timeoutMs, () => mark("timeout"), () =>
        getHandler(task.name)({
          taskId: task.id,
          workflowId: task.workflowId,
          workerId: options.workerId,
          idempotencyKey: idempotencyKey(task.workflowId, task.key),
          signal: controller.signal,
        }),
      );

      if (stopReason === "lost_lease") {
        // The lease belongs to someone else. Do not write the row.
      } else if (stopReason === "timeout") {
        await failTask(
          task.id,
          options.workerId,
          task.attempts,
          `timed out after ${task.timeoutMs}ms`,
        );
      } else {
        const ok = await completeTask(
          task.id,
          options.workerId,
          task.attempts,
          effect || undefined,
        );
        if (!ok) {
          console.warn(`completeTask did not update task ${task.id} (lost lease?)`);
        }
      }
    } catch (err) {
      if (stopReason === "lost_lease") {
        // The handler stopped after the lease moved on. Leave the row alone.
      } else if (stopReason === "shutdown") {
        await releaseLease(task.id, options.workerId, task.attempts);
      } else {
        console.error(`task ${task.id} failed`, err);
        const message = err instanceof Error ? err.message : String(err);
        await failTask(task.id, options.workerId, task.attempts, message);
      }
    } finally {
      signal?.removeEventListener("abort", onShutdown);
      stopHeartbeat();
      finished += 1;
    }

    if (signal?.aborted || !running.current) return;
    if (options.maxTasks !== undefined && finished >= options.maxTasks) return;
  }
}

type TaskRun = () => ReturnType<TaskHandler>;

function runUntilSettled(
  timeoutMs: number,
  markTimeout: () => void,
  run: TaskRun,
): ReturnType<TaskRun> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      markTimeout();
    }, timeoutMs);

    let pending: ReturnType<TaskRun>;
    try {
      pending = run();
    } catch (err) {
      clearTimeout(timer);
      reject(err);
      return;
    }

    pending.then(
      (effect) => {
        clearTimeout(timer);
        resolve(effect);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
