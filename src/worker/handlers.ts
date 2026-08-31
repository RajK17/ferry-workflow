export type TaskContext = {
  taskId: number;
  workflowId: number;
  workerId: string;
  key: string;
};

export type TaskHandler = (ctx: TaskContext) => Promise<void>;

const echo: TaskHandler = async (ctx) => {
  console.log(`[echo] task ${ctx.taskId} workflow ${ctx.workflowId} worker ${ctx.workerId}`);
};

const fail: TaskHandler = async () => {
  throw new Error("fail handler");
};

const handlers: Record<string, TaskHandler> = {
  echo,
  fail,
};

export function getHandler(taskName: string): TaskHandler {
  return handlers[taskName] ?? echo;
}