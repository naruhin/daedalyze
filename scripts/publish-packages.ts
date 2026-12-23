/**
 * Publishes the npm packages built by `pnpm build:packages`.
 *
 *   pnpm release:publish --dry-run       pack everything, publish nothing
 *   pnpm release:publish                 publish (npm asks for the 2FA code)
 *   pnpm release:publish --packed        publish the tarballs already in .release/
 *   pnpm release:publish --otp=123456    any other flag goes to `npm publish`
 *
 * `pnpm pack` makes each tarball: it swaps `workspace:*` for the version and
 * applies `publishConfig`. `npm publish` then uploads the tarball, so trusted
 * publishing and provenance from GitHub Actions work as npm documents them.
 * A version already in the registry is skipped, so a failed release can be
 * run again. A dry run packs it all the same: between releases every version is
 * in the registry, and there would be nothing left to check.
 *
 * The release workflow packs in a job without rights and publishes with
 * `node scripts/publish-packages.ts --packed` in a job that installs nothing:
 * this file and what it imports must run on Node.js alone.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED } from "./published.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, ".release");
const packed = process.argv.includes("--packed");
const args = process.argv.slice(2).filter((arg) => arg !== "--packed");
const dryRun = args.includes("--dry-run");
const shell = process.platform === "win32"; // npm and pnpm are .cmd files there

function sh(cmd: string, argv: string[], cwd: string, quiet = false): string {
  return execFileSync(cmd, argv, {
    cwd,
    shell,
    encoding: "utf8",
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
  });
}

function isPublished(name: string, version: string): boolean {
  try {
    return sh("npm", ["view", `${name}@${version}`, "version"], root, true).trim() === version;
  } catch {
    return false; // E404: the package or the version is not there yet
  }
}

const packages = PUBLISHED.map((dir) => {
  const path = join(root, "packages", dir);
  const manifest = JSON.parse(readFileSync(join(path, "package.json"), "utf8")) as {
    name: string;
    version: string;
  };
  for (const needed of packed
    ? []
    : ["dist", "LICENSE", "README.md", ...(dir === "cli" ? ["ui"] : [])]) {
    if (!existsSync(join(path, needed))) {
      throw new Error(
        `${manifest.name} has no ${needed}: run \`pnpm build && pnpm build:packages\``,
      );
    }
  }
  return { dir, path, ...manifest };
});

const versions = new Set(packages.map((p) => p.version));
const [version] = versions;
if (versions.size !== 1 || !version) {
  throw new Error(`packages differ in version (${[...versions].join(", ")}): pnpm release:version`);
}
if (version === "0.0.0") throw new Error("version is 0.0.0: run `pnpm release:version <version>`");

const tag = version.includes("-") ? ["--tag", "next"] : [];
const provenance = process.env.GITHUB_ACTIONS ? ["--provenance"] : [];

const tarballOf = (name: string): string =>
  `.release/${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;

if (packed) {
  // Before the first upload: a missing one would leave half of a release in the registry.
  const missing = packages.map((p) => tarballOf(p.name)).filter((t) => !existsSync(join(root, t)));
  if (missing.length) throw new Error(`not packed: ${missing.join(", ")}`);
} else {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
}
for (const p of packages) {
  const published = isPublished(p.name, version);
  if (published && !dryRun) {
    console.log(`${p.name}@${version} is already published, skipped`);
    continue;
  }
  if (!packed) sh("pnpm", ["pack", "--pack-destination", "../../.release"], p.path, true);
  const tarball = tarballOf(p.name);
  if (!existsSync(join(root, tarball))) throw new Error(`pnpm pack made no ${tarball}`);
  if (published) {
    // npm may refuse even a dry run of a version it already has.
    console.log(`packed ${p.name}@${version}, already published`);
    continue;
  }
  console.log(`${dryRun ? "would publish" : "publishing"} ${p.name}@${version}`);
  sh("npm", ["publish", tarball, "--access", "public", ...tag, ...provenance, ...args], root);
}
