#!/usr/bin/env node
import { NODE_ADVICE, NODE_NEEDED, nodeIsOld } from "./node-version.ts";

// node:sqlite is stable enough for a local cache but still prints an
// ExperimentalWarning in Node 22; keep every other warning.
process.removeAllListeners("warning");
process.on("warning", (warning) => {
  if (warning.name === "ExperimentalWarning" && /SQLite/.test(warning.message)) return;
  process.stderr.write(`${warning.name}: ${warning.message}\n`);
});

if (nodeIsOld(process.versions.node)) {
  process.stderr.write(
    `daedalyze: Node.js ${process.versions.node} is too old, ${NODE_NEEDED} or later is needed. ${NODE_ADVICE}\n`,
  );
  process.exitCode = 3;
} else {
  const { run } = await import("./index.ts");
  process.exitCode = await run(process.argv.slice(2));
}
