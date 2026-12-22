// Builds the extension: the extension host bundle, the `daedalyze` server bundle it
// spawns, and a copy of the UI bundle for the webview.
//
//   node scripts/build.mjs             build everything, the UI bundle included
//   node scripts/build.mjs --skip-ui   reuse packages/ui/dist as it is (it must exist)
//
// `vsce package` runs this script first (`vscode:prepublish`), so a .vsix never
// ships stale or missing bundles.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = join(here, "..", "..");
const uiDist = join(repo, "packages", "ui", "dist");

const nodeBuiltins = [...builtinModules, ...builtinModules.map((name) => `node:${name}`)];

// Extension host: CommonJS, `vscode` comes from the host; vscode-jsonrpc is bundled.
await build({
  entryPoints: [join(here, "src", "extension.ts")],
  outfile: join(here, "dist", "extension.cjs"),
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node20",
  external: ["vscode", ...nodeBuiltins],
  logLevel: "warning",
});

// The server: `daedalyze` with every dependency, run by the user's Node 22.13+.
await build({
  entryPoints: [join(repo, "packages", "cli", "src", "bin.ts")],
  outfile: join(here, "dist", "daedalyze.mjs"),
  // Shipped in the .vsix: small, with names kept for readable stack traces.
  minify: true,
  keepNames: true,
  legalComments: "none",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: nodeBuiltins,
  // ESM builds first: the UMD `main` of jsonc-parser requires its modules dynamically.
  mainFields: ["module", "main"],
  // Bundled CommonJS dependencies call require(), __filename and __dirname.
  // (esbuild keeps the hashbang of bin.ts above the banner.)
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
  logLevel: "warning",
});

// The UI bundle changes with every screen: always rebuild it (it takes seconds),
// unless asked not to.
if (!process.argv.includes("--skip-ui")) {
  execFileSync("pnpm", ["--filter", "@daedalyze/ui", "build"], {
    cwd: repo,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
} else if (!existsSync(join(uiDist, "index.html"))) {
  console.error("--skip-ui: packages/ui/dist/index.html is missing; build the UI first");
  process.exit(1);
}
const media = join(here, "media", "ui");
rmSync(media, { recursive: true, force: true });
cpSync(uiDist, media, { recursive: true });

// vsce wants a LICENSE next to package.json.
cpSync(join(repo, "LICENSE"), join(here, "LICENSE"));

console.log("built dist/extension.cjs, dist/daedalyze.mjs and media/ui");
