// Compiles `tokens.blood` to WebAssembly in Docker and writes it into `src/tokens-blood-wasm.ts`.
// The result is committed, so nobody else needs the compiler. A test fails when the sources here
// have changed since: run `pnpm --filter @daedalyze/engine build:blood` then.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const tag = "daedalyze-blood-build";
execFileSync("docker", ["build", "--platform", "linux/amd64", "-t", tag, here], {
  stdio: "inherit",
});
const wasm = execFileSync(
  "docker",
  ["run", "--rm", "--network", "none", "--platform", "linux/amd64", tag],
  { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
).trim();

const imports = WebAssembly.Module.imports(new WebAssembly.Module(Buffer.from(wasm, "base64")));
if (imports.length > 0) throw new Error(`the module has imports: ${JSON.stringify(imports)}`);

const hash = createHash("sha256");
for (const name of ["Dockerfile", "package.blood", "tokens.blood"]) {
  hash.update(readFileSync(join(here, name)));
}
writeFileSync(
  join(here, "..", "src", "tokens-blood-wasm.ts"),
  `// Written by blood/build.mjs from blood/tokens.blood. Do not edit.

/** SHA-256 of the sources the module was compiled from. */
export const SOURCES = "${hash.digest("hex")}";

/** The module, in base64: that way every bundle carries it. */
export const WASM =
  "${wasm}";
`,
);
