import { defineConfig, mergeConfig } from "vite";
import base from "./vite.config.ts";

// Demo build: the app on recorded responses, for screenshots (scripts/shot.ts).
export default mergeConfig(
  base,
  defineConfig({
    // DZ_DEMO_OUT lets parallel screenshot runs build into their own directories.
    build: {
      outDir: process.env.DZ_DEMO_OUT ?? "dist-demo",
      rollupOptions: { input: "demo.html" },
    },
  }),
);
