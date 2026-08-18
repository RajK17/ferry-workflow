export type TaskNode = {
  key: string;
  dependsOn: string[];
};

export type TaskInput = {
  name: string;
  key?: string;
  dependsOn?: string[];
  timeoutMs?: number;
};

export type NormalizedTask = {
  name: string;
  key: string;
  dependsOn: string[];
  timeoutMs?: number;
};

export class InvalidWorkflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidWorkflowError";
  }
}

export function normalizeTasks(tasks: TaskInput[]): NormalizedTask[] {
  return tasks.map((task) => ({
    name: task.name,
    key: task.key ?? task.name,
    dependsOn: [...new Set(task.dependsOn ?? [])],
    timeoutMs: task.timeoutMs,
  }));
}

// Kahn's algorithm. Returns keys in an order where every dependency comes first.
// Returns null when the graph contains a cycle.
export function topologicalOrder(tasks: TaskNode[]): string[] | null {
  const indegree = new Map<string, number>();
  const children = new Map<string, string[]>();

  for (const task of tasks) {
    indegree.set(task.key, indegree.get(task.key) ?? 0);
    children.set(task.key, children.get(task.key) ?? []);
  }

  for (const task of tasks) {
    for (const parent of task.dependsOn) {
      indegree.set(task.key, (indegree.get(task.key) ?? 0) + 1);
      const list = children.get(parent);
      if (list) list.push(task.key);
    }
  }

  const queue = [...indegree.entries()].filter(([, degree]) => degree === 0).map(([key]) => key);
  const order: string[] = [];

  while (queue.length > 0) {
    const key = queue.shift();
    if (key === undefined) break;
    order.push(key);
    for (const child of children.get(key) ?? []) {
      const next = (indegree.get(child) ?? 1) - 1;
      indegree.set(child, next);
      if (next === 0) queue.push(child);
    }
  }

  return order.length === tasks.length ? order : null;
}

export function validateTasks(tasks: NormalizedTask[]): string | null {
  const keys = new Set<string>();
  for (const task of tasks) {
    if (keys.has(task.key)) return `duplicate task key: ${task.key}`;
    keys.add(task.key);
  }

  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      if (dep === task.key) return `task ${task.key} depends on itself`;
      if (!keys.has(dep)) return `task ${task.key} depends on unknown key ${dep}`;
    }
  }

  if (topologicalOrder(tasks) === null) {
    return "workflow contains a cycle";
  }
  return null;
}
