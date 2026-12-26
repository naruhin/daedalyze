import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: "./test/own-data.ts",
    // The macOS machines of CI are several times slower than a developer's computer.
    testTimeout: process.env.CI ? 20_000 : 5_000,
    // Many tests start git and write files. On 28 threads the default number of workers made them
    // wait for each other until they timed out; with 10 the whole run is also faster.
    maxWorkers: Math.min(10, Math.max(1, availableParallelism() - 1)),
    include: [
      "packages/*/test/**/*.test.{ts,tsx}",
      "shells/*/test/**/*.test.{ts,tsx}",
      "action/test/**/*.test.ts",
      "test/**/*.test.ts",
    ],
  },
});
