import express from "express";
import { pool } from "../db/pool.js";
import { deadLetterRouter } from "./routes/deadLetter.js";
import { workflowsRouter } from "./routes/workflows.js";

export function createApp() {
  const app = express();
  app.use(express.json());

  app.get("/health", async (_req, res) => {
    await pool.query("SELECT 1");
    res.json({ status: "ok" });
  });

  app.use("/workflows", workflowsRouter);
  app.use("/dead-letter", deadLetterRouter);

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error(err);
      res.status(500).json({ error: "internal_error" });
    },
  );

  return app;
}