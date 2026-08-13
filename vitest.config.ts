import { defineConfig } from "vitest/config";

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on real environment variables (e.g. in CI).
}

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // One file at a time: every suite shares ferry_test and truncates it.
    fileParallelism: false,
    env: { DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" },
  },
});
