import { expect, test } from "vitest";
import { backoffMs } from "../../src/core/backoff.js";

test("backoff grows with the attempt and stays under the cap", () => {
  const full = () => 0.999;
  expect(backoffMs(1, full)).toBe(499);
  expect(backoffMs(2, full)).toBe(999);
  expect(backoffMs(3, full)).toBe(1998);
  expect(backoffMs(20, full)).toBe(59_940);
});

test("full jitter can be zero", () => {
  expect(backoffMs(4, () => 0)).toBe(0);
});
