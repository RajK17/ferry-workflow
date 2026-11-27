import { Router } from "express";
import { listDeadTasks, retryDeadTask } from "../../db/queries/tasks.js";

export const deadLetterRouter = Router();

deadLetterRouter.get("/", async (_req, res, next) => {
  try {
    res.json({ tasks: await listDeadTasks() });
  } catch (err) {
    next(err);
  }
});

deadLetterRouter.post("/:id/retry", async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  try {
    const result = await retryDeadTask(id);
    if (result === "not_found") {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (result === "not_failed") {
      res.status(409).json({ error: "not_failed" });
      return;
    }
    if (result === "parent_not_done") {
      res.status(409).json({ error: "parent_not_done" });
      return;
    }
    res.json(result);
  } catch (err) {
    next(err);
  }
});
