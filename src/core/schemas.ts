import { z } from "zod";

const taskDefinitionSchema = z.object({
  name: z.string().min(1),
  key: z.string().min(1).optional(),
  dependsOn: z.array(z.string().min(1)).optional(),
  timeoutMs: z.number().int().positive().max(86_400_000).optional(),
});

export const createWorkflowBodySchema = z.object({
  name: z.string().min(1),
  tasks: z.array(taskDefinitionSchema).min(1),
});

export type CreateWorkflowBody = z.infer<typeof createWorkflowBodySchema>;