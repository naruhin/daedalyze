/**
 * Records the hash a real Codex gives each hook of
 * `packages/adapter-codex/test/reality/hooks.ts`, which it keeps once the user has
 * reviewed the hook. As `codex-context.ts` it calls no model, needs no login,
 * and is run in a container:
 *
 *   docker run --rm --network none -v "$PWD:/src" -v "<dir>:/cx:ro" -w /src node:22 \\
 *     node scripts/codex-hook-hashes.ts /cx/node_modules/@openai/codex/bin/codex.js
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { HOOKS } from "../packages/adapter-codex/test/reality/hooks.ts";

const RECORD = fileURLToPath(
  new URL("../packages/adapter-codex/test/reality/hook-hashes.json", import.meta.url),
);
const [codex] = process.argv.slice(2);
if (!codex) throw new Error("usage: node scripts/codex-hook-hashes.ts <path to codex.js>");

interface Listed {
  key: string;
  currentHash: string;
  trustStatus: string;
}

async function list(home: string): Promise<Listed[]> {
  const { OPENAI_API_KEY: _, CODEX_API_KEY: __, ...env } = process.env;
  const server = spawn(process.execPath, [codex as string, "app-server"], {
    cwd: home,
    env: { ...env, HOME: home, CODEX_HOME: join(home, ".codex") },
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 60_000,
  });
  const send = (message: object) => server.stdin.write(`${JSON.stringify(message)}\n`);
  send({
    id: 0,
    method: "initialize",
    params: { clientInfo: { name: "daedalyze", version: "0" } },
  });
  let hooks: Listed[] | undefined;
  for await (const line of createInterface({ input: server.stdout })) {
    const { id, result, error } = JSON.parse(line);
    if (error) throw new Error(`codex app-server: ${error.message}`);
    if (id === 0) {
      send({ method: "initialized" });
      send({ id: 1, method: "hooks/list", params: { cwds: [home] } });
    }
    if (id !== 1) continue;
    hooks = result.data[0].hooks;
    for (const message of [...result.data[0].warnings, ...result.data[0].errors])
      console.log(typeof message === "string" ? message : JSON.stringify(message));
    break;
  }
  const closed = new Promise((done) => server.on("close", done));
  server.stdin.end();
  server.stdout.resume();
  await closed;
  if (!hooks) throw new Error("codex app-server listed no hooks");
  return hooks;
}

const home = mkdtempSync(join(tmpdir(), "dz-codex-hooks-"));
try {
  mkdirSync(join(home, ".codex"));
  writeFileSync(join(home, ".codex/hooks.json"), JSON.stringify({ hooks: HOOKS }));
  const found = await list(home);
  // Codex itself has to take the hash for a review, and another one for a change.
  const [first, second] = found;
  if (!first || !second) throw new Error("codex app-server listed no hooks");
  writeFileSync(
    join(home, ".codex/config.toml"),
    `[hooks.state.${JSON.stringify(first.key)}]\ntrusted_hash = "${first.currentHash}"\n` +
      `[hooks.state.${JSON.stringify(second.key)}]\ntrusted_hash = "${first.currentHash}"\n`,
  );
  const reviewed = (await list(home)).slice(0, 3).map((h) => h.trustStatus);
  if (reviewed.join() !== "trusted,modified,untrusted") throw new Error(reviewed.join());

  const version = execFileSync(process.execPath, [codex, "--version"]).toString().trim();
  const all = JSON.parse(readFileSync(RECORD, "utf8")) as Record<string, unknown>;
  all[version.split(" ").at(-1) ?? version] = Object.fromEntries(
    found.map(({ key, currentHash }) => [key.split(":").slice(-3).join(":"), currentHash]),
  );
  writeFileSync(RECORD, `${JSON.stringify(all, null, 2)}\n`);
  console.log(`${version}: ${found.length} hooks recorded in ${RECORD}`);
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
