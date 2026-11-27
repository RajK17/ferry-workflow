import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { runWorkerLoop } from "./worker.js";

const workerId = process.env.WORKER_ID ?? randomUUID();
const leaseSeconds = Number(process.env.LEASE_SECONDS);
const running = { current: true };
const shutdown = new AbortController();

function stop() {
  running.current = false;
  shutdown.abort();
}

process.on("SIGINT", stop);
process.on("SIGTERM", stop);

console.log(`Ferry worker ${workerId} started`);
await runWorkerLoop({
  workerId,
  running,
  signal: shutdown.signal,
  leaseSeconds: Number.isFinite(leaseSeconds) && leaseSeconds > 0 ? leaseSeconds : undefined,
});
await pool.end();
