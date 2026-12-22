/**
 * Builds the npm packages: JavaScript and declarations of every published
 * package into its `dist/`, and the web UI into `packages/cli/ui/` for
 * `daedalyze ui`.
 *
 *   pnpm build:packages      (after `pnpm build`, which builds the UI)
 *
 * It also copies the root LICENSE into every published package: npm takes
 * LICENSE only from the package directory.
 *
 * In the repository the packages export their TypeScript sources; on publish,
 * `publishConfig` of each package.json points the exports at `dist/`.
 * One compilation of all packages keeps the cross-package types consistent.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED } from "./published.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const staging = join(root, ".build");

rmSync(staging, { recursive: true, force: true });
execFileSync(
  process.execPath,
  [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", join(root, "tsconfig.build.json")],
  { stdio: "inherit" },
);

for (const name of PUBLISHED) {
  const from = join(staging, "packages", name, "src");
  const to = join(root, "packages", name, "dist");
  if (!existsSync(from)) throw new Error(`nothing was emitted for ${name}`);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  copyFileSync(join(root, "LICENSE"), join(root, "packages", name, "LICENSE"));
}

const ui = join(root, "packages", "ui", "dist");
if (!existsSync(join(ui, "index.html"))) {
  throw new Error("the web UI is not built: run `pnpm build` first");
}
const cliUi = join(root, "packages", "cli", "ui");
rmSync(cliUi, { recursive: true, force: true });
cpSync(ui, cliUi, { recursive: true });

rmSync(staging, { recursive: true, force: true });
const bin = readFileSync(join(root, "packages", "cli", "dist", "bin.js"), "utf8");
if (!bin.startsWith("#!/usr/bin/env node")) throw new Error("dist/bin.js lost its hashbang");
console.log(
  `built ${PUBLISHED.length} packages into packages/*/dist and the UI into packages/cli/ui`,
);
