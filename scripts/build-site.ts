/**
 * The page of the project (`site/`) with the demo of the web UI under `demo/`, as GitHub Pages
 * serves it at https://naruhin.github.io/daedalyze/:
 *   pnpm site             builds into .build/site
 *   pnpm site --serve     and serves it on http://localhost:4720
 *
 * Fonts, icons and pictures are copied from where they are kept, so there is one of
 * each. Fails when the page names a file of its own that is not there.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const ui = join(root, "packages/ui");
const out = join(root, ".build/site");
const vite = join(ui, "node_modules/vite/bin/vite.js");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, "site"), out, { recursive: true });
cpSync(join(ui, "src/fonts"), join(out, "fonts"), { recursive: true });
for (const icon of ["favicon.ico", "favicon.svg"]) {
  cpSync(join(ui, "public", icon), join(out, icon));
}
cpSync(join(root, "docs/assets/social-preview.png"), join(out, "social-preview.png"));
for (const command of ["budget", "optimize", "lint", "drift"]) {
  const picture = `cli-${command}.svg`;
  cpSync(join(root, "docs/assets/screens", picture), join(out, "cli", picture));
}

execFileSync(process.execPath, [vite, "build", "--config", "vite.demo.config.ts"], {
  cwd: ui,
  stdio: "inherit",
  env: { ...process.env, DZ_DEMO_OUT: join(out, "demo") },
});
renameSync(join(out, "demo/demo.html"), join(out, "demo/index.html"));

/** Files of the site named by a page or a stylesheet: no other hosts, no places within the page. */
function namedIn(file: string): string[] {
  const text = readFileSync(join(out, file), "utf8");
  const names = [...text.matchAll(/\b(?:href|src)="([^"]+)"|url\("([^"]+)"\)/g)]
    .map((m) => m[1] ?? m[2] ?? "")
    .filter((name) => !/^(?:[a-z]+:|#)/.test(name))
    .map((name) => name.replace(/[?#].*$/, ""));
  return names.map((name) => (name.endsWith("/") ? `${name}index.html` : name));
}
const missing = [...namedIn("index.html"), ...namedIn("style.css")].filter(
  (name) => !existsSync(join(out, name)),
);
if (missing.length > 0) throw new Error(`the page names missing files: ${missing.join(", ")}`);
console.log(`built ${out}`);

if (process.argv.includes("--serve")) {
  execFileSync(
    process.execPath,
    [vite, "preview", "--outDir", out, "--port", "4720", "--strictPort", "--bypass-lock"],
    { cwd: ui, stdio: "inherit" },
  );
}
