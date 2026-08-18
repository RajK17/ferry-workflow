import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { createApp } from "../../src/api/app.js";
import { pool } from "../../src/db/pool.js";
import { resetDatabase } from "../helpers/db.js";

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL must be set (vitest uses TEST_DATABASE_URL)");
  }
  server = createApp().listen(0);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://localhost:${port}`;
});

afterEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  server.close();
  await pool.end();
});

test("GET /workflows/:id returns workflow and tasks", async () => {
  const post = await fetch(`${baseUrl}/workflows`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "demo",
      tasks: [{ name: "a" }, { name: "b" }],
    }),
  });
  const { id } = (await post.json()) as { id: number };

  const res = await fetch(`${baseUrl}/workflows/${id}`);
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    workflow: { id: number; name: string; status: string };
    tasks: { name: string; status: string }[];
  };

  expect(body.workflow).toMatchObject({ id, name: "demo", status: "pending" });
  expect(body.tasks).toHaveLength(2);
  expect(body.tasks.map((t) => t.name)).toEqual(["a", "b"]);
});

test("GET /workflows/:id returns 404 for unknown id", async () => {
  const res = await fetch(`${baseUrl}/workflows/99999`);
  expect(res.status).toBe(404);
});