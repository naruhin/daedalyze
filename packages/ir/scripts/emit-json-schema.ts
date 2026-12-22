import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { HarnessIR, TraceEvent } from "../src/index.ts";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "schema");
mkdirSync(outDir, { recursive: true });

const targets = [
  ["harness-ir.schema.json", HarnessIR],
  ["trace-event.schema.json", TraceEvent],
] as const;

for (const [file, schema] of targets) {
  const json = z.toJSONSchema(schema);
  writeFileSync(join(outDir, file), `${JSON.stringify(json, null, 2)}\n`);
  console.log(`wrote schema/${file}`);
}
