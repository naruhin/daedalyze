import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/*/test/**/*.test.{ts,tsx}",
      "shells/*/test/**/*.test.{ts,tsx}",
      "action/test/**/*.test.ts",
      "test/**/*.test.ts",
    ],
  },
});
