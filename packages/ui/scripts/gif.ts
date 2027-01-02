/**
 * Makes the moving picture of the Live screen for the README from the demo:
 *   pnpm --filter @daedalyze/ui gif [--frames 38] [--every 400] [--look blocks] [--out <file>]
 * It takes the pictures with `shot.ts` and writes docs/assets/screens/live.gif. The demo
 * session begins at the load, so two runs show the same steps.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gifOf, readPng } from "./gif-file.ts";

const here = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const args = process.argv.slice(2);
const option = (name: string, fallback: string): string => {
  const at = args.indexOf(`--${name}`);
  return (at >= 0 ? args[at + 1] : undefined) ?? fallback;
};
const count = Number(option("frames", "38"));
const every = Number(option("every", "400"));
const out = resolve(option("out", join(here, "../../docs/assets/screens/live.gif")));
/** The first picture, once the map stands still. */
const START_MS = 2000;

const times = Array.from({ length: count }, (_, i) => START_MS + i * every);
const printed = execFileSync(
  process.execPath,
  [
    ...process.execArgv,
    join(here, "scripts/shot.ts"),
    "live",
    ...["--query", "vendor=claude-code", "--query", "session=demo"],
    ...["--query", `look=${option("look", "blocks")}`],
    ...["--size", "1250,800", "--scale", "0.8", "--port", "4720"],
    ...["--dark", "--motion", "--after", times.join(",")],
  ],
  { cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
);
const files = printed.split(/\r?\n/).filter((line) => line.endsWith("ms.png"));
if (files.length !== count) throw new Error(`${files.length} pictures instead of ${count}`);
const pictures = files.map(readPng);
const bytes = gifOf(pictures.map((picture) => ({ picture, delay: every })));
writeFileSync(out, bytes);
console.log(`${out}: ${count} pictures, ${(bytes.length / 1e6).toFixed(1)} MB`);
