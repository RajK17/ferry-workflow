import { pool } from "../../src/db/pool.js";

export async function resetDatabase(): Promise<void> {
  await pool.query("TRUNCATE workflows RESTART IDENTITY CASCADE");
}