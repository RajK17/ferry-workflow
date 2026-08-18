export const TASK_STATUSES = ["pending", "running", "done", "failed"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const WORKFLOW_STATUSES = ["pending", "running", "done", "failed"] as const;
export type WorkflowStatus = (typeof WORKFLOW_STATUSES)[number];

export const MAX_ATTEMPTS = 3;
export const LEASE_SECONDS = 30;
export const DEFAULT_TIMEOUT_MS = 30_000;
