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
    try {
      await getHandler(task.name)({
        taskId: task.id,
        workflowId: task.workflowId,
        workerId: options.workerId,
        key: task.key,
      });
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