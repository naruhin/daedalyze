/**
 * The page of the project (`site/`) with the demo of the web UI under `demo/`. Vercel builds and
 * serves it (`vercel.json`); GitHub Pages did before, at https://naruhin.github.io/daedalyze/.
 *   pnpm site                builds into .build/site
 *   pnpm site --serve        and serves it on http://localhost:4720
 *   pnpm site --moved <url>  builds only pages that send every old address on to this one
 *
 * Fonts, icons and pictures are copied from where they are kept, so there is one of
 * each. Fails when the page names a file of its own that is not there.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const ui = join(root, "packages/ui");
const out = join(root, ".build/site");
const vite = join(ui, "node_modules/vite/bin/vite.js");

/** The address `site/index.html` is written with: where the site was first. */
const FIRST_URL = "https://naruhin.github.io/daedalyze/";

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const movedAt = process.argv.indexOf("--moved");
if (movedAt >= 0) {
  const url = new URL(process.argv[movedAt + 1] ?? "").href;
  if (!url.endsWith("/")) throw new Error(`the new address has to end with a slash: ${url}`);
  const page = readFileSync(join(root, "site/moved.html"), "utf8").replaceAll("%SITE_URL%", url);
  mkdirSync(join(out, "demo"));
  // 404.html answers for every other address of GitHub Pages.
  for (const file of ["index.html", "404.html", "demo/index.html"]) {
    writeFileSync(join(out, file), page);
  }
  console.log(`built ${out}: sends on to ${url}`);
  process.exit(0);
}

cpSync(join(root, "site"), out, { recursive: true });
rmSync(join(out, "moved.html"));
// Vercel names the address of the project; search engines and link previews need it in full.
const domain = process.env.VERCEL_PROJECT_PRODUCTION_URL;
if (domain) {
  const index = join(out, "index.html");
  writeFileSync(index, readFileSync(index, "utf8").replaceAll(FIRST_URL, `https://${domain}/`));
}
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
