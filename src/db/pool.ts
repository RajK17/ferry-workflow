import pg from "pg";
import { config } from "../config.js";

// One shared pool per process. Always release clients you check out with pool.connect().
export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
});
