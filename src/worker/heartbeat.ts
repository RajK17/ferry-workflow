import { LEASE_SECONDS } from "../core/states.js";
import { extendLease } from "../db/queries/tasks.js";
import type { ClaimedTask } from "../db/queries/tasks.js";

export function startHeartbeat(
  task: ClaimedTask,
  workerId: string,
  leaseSeconds: number = LEASE_SECONDS,
  onLost: () => void = () => {},
): () => void {
  const intervalMs = Math.max(200, Math.floor((leaseSeconds * 1000) / 3));
  let stopped = false;
  const timer = setInterval(() => {
    void extendLease(task.id, workerId, task.attempts, leaseSeconds)
      .then((ok) => {
        if (ok || stopped) return;
        stopped = true;
        clearInterval(timer);
        onLost();
      })
      .catch((err: unknown) => {
        console.error(`extendLease failed for task ${task.id}`, err);
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        onLost();
      });
  }, intervalMs);
  timer.unref(); // let vitest exit when the worker loop stops
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
