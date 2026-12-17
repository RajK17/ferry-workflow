import type { TaskEffect } from "../db/queries/effects.js";

export type TaskContext = {
  taskId: number;
  workflowId: number;
  workerId: string;
  idempotencyKey: string;
  signal: AbortSignal;
};

// A returned effect is written by completeTask, in the completion transaction.
export type TaskHandler = (ctx: TaskContext) => Promise<TaskEffect | void>;

const echo: TaskHandler = async (ctx) => {
  console.log(`[echo] task ${ctx.taskId} workflow ${ctx.workflowId} worker ${ctx.workerId}`);
};

const fail: TaskHandler = async () => {
  throw new Error("fail handler");
};

const SLEEP_MS = 10_000;

const sleep: TaskHandler = async (ctx) => {
  await new Promise<void>((resolve, reject) => {
    if (ctx.signal.aborted) {
      reject(new Error("task timed out"));
      return;
    }
    const timer = setTimeout(resolve, SLEEP_MS);
    ctx.signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("task timed out"));
      },
      { once: true },
    );
  });
};

const sendEmail: TaskHandler = async (ctx) => {
  return { email: { recipient: ctx.idempotencyKey } };
};

const CHAOS_PAUSE_MS = 1000;

const chaosEmail: TaskHandler = async (ctx) => {
  await new Promise<void>((resolve, reject) => {
    if (ctx.signal.aborted) {
      reject(new Error("task timed out"));
      return;
    }
    const timer = setTimeout(resolve, CHAOS_PAUSE_MS);
    ctx.signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("task timed out"));
      },
      { once: true },
    );
  });
  return { email: { recipient: ctx.idempotencyKey } };
};

const handlers: Record<string, TaskHandler> = {
  echo,
  fail,
  sleep,
  "send-email": sendEmail,
  "chaos-email": chaosEmail,
};

export class UnknownHandlerError extends Error {
  constructor(taskName: string) {
    super(`unknown handler: ${taskName}`);
    this.name = "UnknownHandlerError";
  }
}

export function getHandler(taskName: string): TaskHandler {
  const handler = handlers[taskName];
  if (!handler) throw new UnknownHandlerError(taskName);
  return handler;
}
