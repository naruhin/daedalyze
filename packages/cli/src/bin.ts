#!/usr/bin/env node
// node:sqlite is stable enough for a local cache but still prints an
// ExperimentalWarning in Node 22; keep every other warning.
process.removeAllListeners("warning");
process.on("warning", (warning) => {
  if (warning.name === "ExperimentalWarning" && /SQLite/.test(warning.message)) return;
  process.stderr.write(`${warning.name}: ${warning.message}\n`);
});

const { run } = await import("./index.ts");
process.exitCode = await run(process.argv.slice(2));

export {};
