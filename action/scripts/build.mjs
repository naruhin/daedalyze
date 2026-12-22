// Bundles the action: `dist/daedalyze.mjs` (the CLI with every dependency) and
// `dist/comment.mjs`. A GitHub Action runs from the repository as it is, so a
// release commits `action/dist/`.
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(here, "..");
const nodeBuiltins = [...builtinModules, ...builtinModules.map((name) => `node:${name}`)];
const common = {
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

await build({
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

await build({
  ...common,
  entryPoints: [join(here, "src", "comment.ts")],
  outfile: join(here, "dist", "comment.mjs"),
});

console.log("built action/dist/daedalyze.mjs and action/dist/comment.mjs");
