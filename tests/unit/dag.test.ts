import { expect, test } from "vitest";
import { normalizeTasks, topologicalOrder, validateTasks } from "../../src/core/dag.js";

test("topological order puts dependencies first", () => {
  const order = topologicalOrder([
    { key: "D", dependsOn: ["B", "C"] },
    { key: "B", dependsOn: ["A"] },
    { key: "C", dependsOn: ["A"] },
    { key: "A", dependsOn: [] },
  ]);

  expect(order).not.toBeNull();
  expect(order?.[0]).toBe("A");
  expect(order?.at(-1)).toBe("D");
  expect(order!.indexOf("B")).toBeLessThan(order!.indexOf("D"));
  expect(order!.indexOf("C")).toBeLessThan(order!.indexOf("D"));
});

test("a cycle has no topological order", () => {
  expect(
    topologicalOrder([
      { key: "A", dependsOn: ["B"] },
      { key: "B", dependsOn: ["A"] },
    ]),
  ).toBeNull();
  expect(validateTasks(normalizeTasks([
    { name: "echo", key: "A", dependsOn: ["B"] },
    { name: "echo", key: "B", dependsOn: ["A"] },
  ]))).toBe("workflow contains a cycle");
});

test("validateTasks rejects a self-loop, a duplicate key, and an unknown dependency", () => {
  expect(validateTasks(normalizeTasks([{ name: "echo", key: "A", dependsOn: ["A"] }]))).toMatch(/itself/);
  expect(validateTasks(normalizeTasks([
    { name: "echo", key: "A" },
    { name: "echo", key: "A" },
  ]))).toMatch(/duplicate/);
  expect(validateTasks(normalizeTasks([
    { name: "echo", key: "A", dependsOn: ["missing"] },
  ]))).toMatch(/unknown/);
});
