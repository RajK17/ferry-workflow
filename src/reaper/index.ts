import { pool } from "../db/pool.js";
import { requeueExpired } from "../db/queries/tasks.js";

const POLL_MS = Number(process.env.REAPER_POLL_MS ?? 1000);
const running = { current: true };

function stop() {
  running.current = false;
}

process.on("SIGINT", stop);
process.on("SIGTERM", stop);

console.log("Ferry reaper started");
while (running.current) {
  const count = await requeueExpired();
  if (count > 0) console.log(`requeued ${count} expired task(s)`);
  await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}
await pool.end();
