// Bundles the action: `dist/daedalyze.mjs` (the CLI with every dependency),
// `dist/comment.mjs` and `dist/result.mjs`. A GitHub Action runs from the repository as it is, so a
// release commits `action/dist/`.
//
// `--check` writes nothing and fails when the committed files are out of date.
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(here, "..");
const nodeBuiltins = [...builtinModules, ...builtinModules.map((name) => `node:${name}`)];
const check = process.argv.includes("--check");
const common = {
  write: !check,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: nodeBuiltins,
  logLevel: "warning",
  // Committed with every release: keep it small, but keep names for stack traces.
  minify: true,
  keepNames: true,
  legalComments: "linked",
};

const cli = await build({
  ...common,
  entryPoints: [join(repo, "packages", "cli", "src", "bin.ts")],
  outfile: join(here, "dist", "daedalyze.mjs"),
  // ESM builds first: the UMD `main` of jsonc-parser requires its modules dynamically.
  mainFields: ["module", "main"],
  // Bundled CommonJS dependencies call require(), __filename and __dirname.
  banner: {
    js: [
      'import { createRequire as __dzCreateRequire } from "node:module";',
      'import { fileURLToPath as __dzFileURLToPath } from "node:url";',
      'import { dirname as __dzDirname } from "node:path";',
      "const require = __dzCreateRequire(import.meta.url);",
      "const __filename = __dzFileURLToPath(import.meta.url);",
      "const __dirname = __dzDirname(__filename);",
    ].join("\n"),
  },
});

const comment = await build({
  ...common,
  entryPoints: [join(here, "src", "comment.ts")],
  outfile: join(here, "dist", "comment.mjs"),
});

const result = await build({
  ...common,
  entryPoints: [join(here, "src", "result.ts")],
  outfile: join(here, "dist", "result.mjs"),
});

if (check) {
  // A checkout on Windows may have other line ends.
  const plain = (text) => text.replaceAll("\r\n", "\n");
  const current = (file) => {
    try {
      return plain(readFileSync(file.path, "utf8")) === plain(file.text);
    } catch {
      return false;
    }
  };
  const stale = [...cli.outputFiles, ...comment.outputFiles, ...result.outputFiles].filter(
    (file) => !current(file),
  );
  if (stale.length > 0) {
    console.error(
      "action/dist is stale: run `pnpm --filter @daedalyze/action build` and commit it",
    );
    process.exit(1);
  }
  console.log("action/dist matches the sources");
} else console.log("built daedalyze.mjs, comment.mjs and result.mjs in action/dist");
