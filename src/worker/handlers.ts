import { recordSentEmail } from "../db/queries/effects.js";

export type TaskContext = {
  taskId: number;
  workflowId: number;
  workerId: string;
  idempotencyKey: string;
  signal: AbortSignal;
};

export type TaskHandler = (ctx: TaskContext) => Promise<void>;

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
  await recordSentEmail(ctx.idempotencyKey, ctx.taskId, ctx.idempotencyKey);
};

const handlers: Record<string, TaskHandler> = {
  echo,
  fail,
  sleep,
  "send-email": sendEmail,
};

export function getHandler(taskName: string): TaskHandler {
  return handlers[taskName] ?? echo;
}