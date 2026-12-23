/**
 * Installs the packed npm packages into an empty project and runs them there.
 *
 *   pnpm smoke:packages      (after `pnpm release:publish --dry-run`, which packs them)
 *
 * The tests of the repository run the TypeScript sources. Users get `dist/`
 * through `publishConfig`, with only the declared dependencies: a wrong export,
 * a file left out of the package or a missing dependency shows up only here.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED } from "./published.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const release = join(root, ".release");
const { version } = JSON.parse(
  readFileSync(join(root, "packages", "cli", "package.json"), "utf8"),
) as { version: string };

const names = PUBLISHED.map((dir) => `@daedalyze/${dir}`);
const packed = readdirSync(release);
const dependencies = Object.fromEntries(
  PUBLISHED.map((dir) => {
    const file = `daedalyze-${dir}-${version}.tgz`;
    if (!packed.includes(file)) {
      throw new Error(`no .release/${file}: run \`pnpm release:publish --dry-run\``);
    }
    return [`@daedalyze/${dir}`, `file:${join(release, file).replaceAll("\\", "/")}`];
  }),
);

// Outside the repository, so that nothing resolves to its node_modules.
const project = mkdtempSync(join(tmpdir(), "daedalyze-smoke-"));
try {
  writeFileSync(
    join(project, "package.json"),
    JSON.stringify({ name: "smoke", private: true, type: "module", dependencies }),
  );
  execFileSync("npm", ["install", "--no-audit", "--no-fund"], {
    cwd: project,
    shell: process.platform === "win32", // npm is a .cmd file there
    stdio: "inherit",
  });

  // A package taken from the registry instead of the tarball would hide the change under test.
  const lock = JSON.parse(readFileSync(join(project, "package-lock.json"), "utf8")) as {
    packages: Record<string, { resolved?: string }>;
  };
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path.includes("node_modules/@daedalyze/") && !entry.resolved?.startsWith("file:")) {
      throw new Error(`${path} was installed from ${entry.resolved}, not from .release`);
    }
  }

  const node = (...argv: string[]): string =>
    execFileSync(process.execPath, argv, { cwd: project, encoding: "utf8" });

  for (const name of names) {
    node("--input-type=module", "--eval", `await import(${JSON.stringify(name)})`);
  }

  const cli = join(project, "node_modules", "@daedalyze", "cli");
  const { bin } = JSON.parse(readFileSync(join(cli, "package.json"), "utf8")) as {
    bin: Record<string, string>;
  };
  for (const command of ["daedalyze", "dz"]) {
    const file = bin[command];
    if (!file) throw new Error(`the package has no command ${command}`);
    const printed = node(join(cli, file), "--version").trim();
    if (printed !== version) throw new Error(`${command} --version printed ${printed}`);
  }
  // `report` reads a harness with every adapter and lints it.
  const fixture = join(root, "fixtures", "basic", "repo");
  const report = node(join(cli, bin.daedalyze as string), "report", fixture, "--fail-on", "never");
  if (!report.includes("### Daedalyze")) throw new Error(`unexpected report:\n${report}`);

  console.log(`${names.length} packages ${version} install and run`);
} finally {
  rmSync(project, { recursive: true, force: true });
}
