import { LEASE_SECONDS } from "../core/states.js";
import { extendLease } from "../db/queries/tasks.js";
import type { ClaimedTask } from "../db/queries/tasks.js";

export function startHeartbeat(
  task: ClaimedTask,
  workerId: string,
  leaseSeconds: number = LEASE_SECONDS,
): () => void {
  const intervalMs = Math.max(200, Math.floor((leaseSeconds * 1000) / 3));
  const timer = setInterval(() => {
    void extendLease(task.id, workerId, task.attempts, leaseSeconds).then((ok) => {
      if (!ok) clearInterval(timer);
    });
  }, intervalMs);
  timer.unref(); // let vitest exit when the worker loop stops
  return () => clearInterval(timer);
}