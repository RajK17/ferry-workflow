// Creates workflows with a side effect, runs workers and a reaper, and kills
// workers at random. The seed is printed so a failing run can be repeated.
import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { pool } from "../src/db/pool.js";
import { createWorkflow } from "../src/db/queries/workflows.js";

const root = path.join(import.meta.dirname, "..");
const tsxDir = path.join(
  root,
  "node_modules/.pnpm",
  readdirSync(path.join(root, "node_modules/.pnpm")).find((name) => name.startsWith("tsx@")) ?? "",
  "node_modules/tsx",
);
const tsxLoader = path.join(tsxDir, "dist/loader.mjs");

const seed = Number(process.env.CHAOS_SEED ?? Math.floor(Math.random() * 1_000_000_000));
const workflowCount = positive("CHAOS_WORKFLOWS", 30);
const workerCount = positive("CHAOS_WORKERS", 4);
const timeoutMs = positive("CHAOS_TIMEOUT_MS", 90_000);
const killMinMs = positive("CHAOS_KILL_MIN_MS", 200);
const killMaxMs = Math.max(killMinMs, positive("CHAOS_KILL_MAX_MS", 800));
const random = mulberry32(seed);

type Slot = { proc: ChildProcess; startedAt: number };
const slots: Array<Slot | undefined> = [];
let shuttingDown = false;
let kills = 0;

function positive(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number`);
  }
  return value;
}

function mulberry32(start: number): () => number {
  let state = start >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const children = new Set<ChildProcess>();

function startProcess(script: string, env: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(process.execPath, ["--import", tsxLoader, path.join(root, script)], {
    cwd: root,
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  children.add(child);
  child.stderr?.on("data", (chunk: Buffer) => {
    const line = chunk.toString().trim();
    if (line) console.error(line);
  });
  child.on("exit", () => {
    children.delete(child);
  });
  child.on("error", (err) => {
    console.error(`failed to start ${script}`, err);
  });
  return child;
}

function stopChildren(): void {
  shuttingDown = true;
  for (const child of children) child.kill("SIGKILL");
}

function startWorker(index: number): void {
  const proc = startProcess("src/worker/index.ts", {
    ...process.env,
    WORKER_ID: `chaos-${seed}-${index}-${Math.floor(random() * 1_000_000)}`,
    LEASE_SECONDS: process.env.CHAOS_LEASE_SECONDS ?? "2",
  });
  slots[index] = { proc, startedAt: Date.now() };
  proc.on("exit", () => {
    if (!shuttingDown) startWorker(index);
  });
}

function killRandomWorker(): void {
  const mature = slots.filter(
    (slot): slot is Slot => slot !== undefined && Date.now() - slot.startedAt > 400,
  );
  if (mature.length === 0) return;
  const slot = mature[Math.floor(random() * mature.length)];
  if (!slot?.proc.pid) return;
  kills += 1;
  slot.proc.kill("SIGKILL");
}

async function remaining(ids: number[]): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM workflows
     WHERE id = ANY($1::bigint[]) AND status <> 'done'`,
    [ids],
  );
  return Number(rows[0]?.count ?? 0);
}

async function report(ids: number[], keys: string[]): Promise<boolean> {
  const workflows = await pool.query<{ status: string; count: string }>(
    `SELECT status, count(*)::text AS count
     FROM workflows
     WHERE id = ANY($1::bigint[])
     GROUP BY status
     ORDER BY status`,
    [ids],
  );
  const running = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM task
     WHERE workflow_id = ANY($1::bigint[]) AND status = 'running'`,
    [ids],
  );
  const overMax = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM task
     WHERE workflow_id = ANY($1::bigint[]) AND attempts > max_attempts`,
    [ids],
  );
  const emails = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM sent_emails
     WHERE idempotency_key = ANY($1::text[])`,
    [keys],
  );

  const done = Number(workflows.rows.find((row) => row.status === "done")?.count ?? 0);
  const emailCount = Number(emails.rows[0]?.count ?? 0);
  const stuck = Number(running.rows[0]?.count ?? 0);
  const tooManyAttempts = Number(overMax.rows[0]?.count ?? 0);
  const duplicates = Math.max(0, emailCount - keys.length);
  const missing = Math.max(0, keys.length - emailCount);

  console.log(`seed ${seed}`);
  console.log(`kills ${kills}`);
  console.log(`workflows done ${done}/${ids.length}`);
  for (const row of workflows.rows) {
    if (row.status !== "done") console.log(`workflows ${row.status} ${row.count}`);
  }
  console.log(`side effects ${emailCount} (missing ${missing}, duplicate ${duplicates})`);
  console.log(`stuck running ${stuck}`);
  console.log(`attempts over max ${tooManyAttempts}`);

  const ok = done === ids.length && missing === 0 && duplicates === 0 && stuck === 0 && tooManyAttempts === 0;
  console.log(ok ? "PASS" : "FAIL");
  return ok;
}

async function main(): Promise<void> {
  console.log(`chaos seed ${seed}`);
  const ids: number[] = [];
  const keys: string[] = [];

  for (let i = 0; i < workflowCount; i += 1) {
    const created = await createWorkflow({
      name: `chaos-${seed}-${i}`,
      tasks: [{ key: "mail", name: "chaos-email" }],
    });
    ids.push(created.id);
    keys.push(`${created.id}:mail`);
  }

  await pool.query(
    `UPDATE task SET max_attempts = 30 WHERE workflow_id = ANY($1::bigint[])`,
    [ids],
  );

  startProcess("src/reaper/index.ts", {
    ...process.env,
    REAPER_POLL_MS: process.env.CHAOS_REAPER_POLL_MS ?? "200",
  });

  for (let i = 0; i < workerCount; i += 1) startWorker(i);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await remaining(ids)) === 0) break;
    const wait = killMinMs + Math.floor(random() * (killMaxMs - killMinMs + 1));
    await sleep(wait);
    killRandomWorker();
  }

  const graceMs = positive("CHAOS_GRACE_MS", 10_000);
  const graceDeadline = Date.now() + graceMs;
  while (Date.now() < graceDeadline) {
    if ((await remaining(ids)) === 0) break;
    await sleep(200);
  }

  stopChildren();
  await sleep(300);

  const ok = await report(ids, keys);
  await pool.end();
  process.exit(ok ? 0 : 1);
}

main().catch(async (err) => {
  stopChildren();
  console.error(err);
  await pool.end().catch(() => undefined);
  process.exit(1);
});
