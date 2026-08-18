import { Router } from "express";
import { InvalidWorkflowError } from "../../core/dag.js";
import { createWorkflowBodySchema } from "../../core/schemas.js";
import {
  createWorkflow,
  getTasksByWorkflowId,
  getWorkflowById,
} from "../../db/queries/workflows.js";

export const workflowsRouter = Router();

workflowsRouter.post("/", async (req, res, next) => {
  const parsed = createWorkflowBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      issues: parsed.error.flatten(),
    });
    return;
  }

  try {
    const { id } = await createWorkflow(parsed.data);
    res.status(201).json({ id });
  } catch (err) {
    if (err instanceof InvalidWorkflowError) {
      res.status(400).json({ error: "invalid_workflow", message: err.message });
      return;
    }
    next(err);
  }
});

// GET /workflows/:id — owner implements (return workflow + task rows; 404 if missing).
workflowsRouter.get("/:id", async(req,res,next )=>{
  try{
  const workflow =await getWorkflowById(req.params.id);
  if(!workflow){
    res.status(404).json({
      error:"not_found"});
      return;
    }
    const tasks = await getTasksByWorkflowId(req.params.id);
    res.json({
      workflow,
      tasks,
    });
  } catch (err) {
    next(err);
  }
});