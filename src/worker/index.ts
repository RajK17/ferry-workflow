import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { runWorkerLoop } from "./worker.js";

const workerId = process.env.WORKER_ID ?? randomUUID();
const leaseSeconds = Number(process.env.LEASE_SECONDS);
const running = { current: true };

function stop() {
  running.current = false;
}

process.on("SIGINT", stop);
process.on("SIGTERM", stop);

console.log(`Ferry worker ${workerId} started`);
await runWorkerLoop({
  workerId,
  running,
  leaseSeconds: Number.isFinite(leaseSeconds) && leaseSeconds > 0 ? leaseSeconds : undefined,
});
await pool.end();
