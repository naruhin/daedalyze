import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The macOS machines of CI are several times slower than a developer's computer.
    testTimeout: process.env.CI ? 20_000 : 5_000,
    include: [
      "packages/*/test/**/*.test.{ts,tsx}",
      "shells/*/test/**/*.test.{ts,tsx}",
      "action/test/**/*.test.ts",
      "test/**/*.test.ts",
    ],
  },
});
