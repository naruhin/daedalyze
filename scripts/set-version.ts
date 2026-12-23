/**
 * Sets one version everywhere a release carries it: every package of the
 * workspace, the IDE shells, the action and `VERSION` of the CLI.
 *
 *   pnpm release:version 0.2.0
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const version = process.argv[2];
if (!version || !SEMVER.test(version)) {
  console.error("usage: pnpm release:version <major.minor.patch[-pre]>");
  process.exit(2);
}

const manifests = [
  ...readdirSync(join(root, "packages")).map((name) =>
    join(root, "packages", name, "package.json"),
  ),
  join(root, "shells", "vscode", "package.json"),
  join(root, "action", "package.json"),
];

/** Replaces the first match, so the rest of the file keeps its formatting. */
function replaceOnce(file: string, pattern: RegExp, value: string): void {
  const text = readFileSync(file, "utf8");
  if (!pattern.test(text)) throw new Error(`no version in ${file}`);
  writeFileSync(file, text.replace(pattern, value));
}

for (const file of manifests) {
  replaceOnce(file, /"version": "[^"]*"/, `"version": "${version}"`);
}
replaceOnce(
  join(root, "packages", "cli", "src", "index.ts"),
  /export const VERSION = "[^"]*";/,
  `export const VERSION = "${version}";`,
);
replaceOnce(
  join(root, "shells", "jetbrains", "gradle.properties"),
  /^version = .*$/m,
  `version = ${version}`,
);
console.log(
  `version ${version} in ${manifests.length} manifests, the JetBrains plugin and the CLI`,
);
