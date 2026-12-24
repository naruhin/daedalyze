/**
 * Records what a real Codex puts into the prompt, and which hooks and MCP
 * servers it has in force, for the example repositories of `packages/adapter-codex/test/reality/cases.ts`:
 *
 *   pnpm tsx scripts/codex-context.ts <path to @openai/codex/bin/codex.js>
 *
 * It uses `codex debug prompt-input` and `codex app-server`, which call no model
 * and need no login.
 * Codex starts MCP servers and hooks of the repository it runs in, so this is
 * for our own examples only. It runs with a home directory of its own. Codex on
 * Windows takes `~/.agents/skills` from the real one all the same, so record in
 * a container (`<dir>` holds an npm install of the version for Linux):
 *
 *   docker run --rm -v "$PWD:/src" -v "<dir>:/cx:ro" -w /src node:22 \\
 *     node scripts/codex-context.ts /cx/node_modules/@openai/codex/bin/codex.js
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  CASES,
  type Case,
  filesOf,
  instructionMarks,
} from "../packages/adapter-codex/test/reality/cases.ts";

const RECORD = fileURLToPath(
  new URL("../packages/adapter-codex/test/reality/recorded.json", import.meta.url),
);

const [bin] = process.argv.slice(2);
if (!bin) throw new Error("usage: tsx scripts/codex-context.ts <path to codex.js>");
const codex = resolve(bin);
const base = mkdtempSync(join(tmpdir(), "dz-codex-context-"));

function put(root: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
}

async function record(example: Case, index: number): Promise<string[]> {
  const root = join(base, `${index}`, "repo");
  const home = join(base, `${index}`, "home");
  mkdirSync(join(root, example.launch ?? ""), { recursive: true });
  const files = filesOf(example, { root, home });
  put(root, files.repo);
  put(home, files.home);
  if (existsSync("/.dockerenv")) {
    rmSync("/etc/codex", { recursive: true, force: true });
    put("/etc/codex", files.etc);
  } else if (example.etc) throw new Error("examples with /etc/codex need a container");
  execFileSync("git", ["init", "-q", root]);
  const { OPENAI_API_KEY: _, CODEX_API_KEY: __, ...env } = process.env;
  const place = {
    cwd: join(root, example.launch ?? ""),
    env: { ...env, CODEX_HOME: join(home, ".codex"), HOME: home, USERPROFILE: home },
  };
  return [...marksOf(await prompt(place, example.name)), ...(await inForce(place))].sort();
}

interface Place {
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/** Hooks and MCP servers, as the app server lists them. */
async function inForce({ cwd, env }: Place): Promise<string[]> {
  const server = spawn(process.execPath, [codex, "app-server"], {
    cwd,
    env,
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 60_000,
  });
  const send = (message: object) => server.stdin.write(`${JSON.stringify(message)}\n`);
  const answers = new Map<number, unknown>();
  send({
    id: 0,
    method: "initialize",
    params: { clientInfo: { name: "daedalyze", version: "0" } },
  });
  for await (const line of createInterface({ input: server.stdout })) {
    const { id, result, error } = JSON.parse(line);
    if (error) throw new Error(`codex app-server: ${error.message}`);
    if (id === undefined) continue;
    answers.set(id, result);
    if (id === 0) {
      send({ method: "initialized" });
      send({ id: 1, method: "hooks/list", params: { cwds: [cwd] } });
    }
    if (answers.size === 2) break;
  }
  // It ends with its input; killing the launcher would leave the real process behind.
  const closed = new Promise((done) => server.on("close", done));
  server.stdin.end();
  server.stdout.resume();
  await closed;
  const hooks = answers.get(1) as { data: { hooks: { command?: string; enabled: boolean }[] }[] };
  const servers = JSON.parse(
    execFileSync(process.execPath, [codex, "mcp", "list", "--json"], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "ignore"],
    }).toString(),
  ) as { name: string; enabled: boolean; transport: { command?: string; args?: string[] } }[];
  return [
    ...hooks.data.flatMap((d) => d.hooks.filter((h) => h.enabled).map((h) => `hook ${h.command}`)),
    ...servers
      .filter((s) => s.enabled)
      .map(({ name, transport: t }) => ["server", name, t.command, ...(t.args ?? [])].join(" ")),
  ];
}

async function prompt(place: Place, name: string): Promise<string> {
  const child = spawn(process.execPath, [codex, "debug", "prompt-input", "x"], {
    ...place,
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 60_000,
  });
  const chunks: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  const code = await new Promise((done) => child.on("close", done));
  if (code !== 0) throw new Error(`codex ended with ${code} for "${name}"`);
  return strings(JSON.parse(Buffer.concat(chunks).toString())).join("\n");
}

function marksOf(text: string): string[] {
  const skills = [...text.matchAll(/^- (s-[\w-]+): (.*)\(file: /gm)].map(
    (m) => `skill ${m[1]}${m[2]?.trim() ? " with description" : ""}`,
  );
  const agents = [...text.matchAll(/^About a-[\w-]+$/gm)].map((m) => `agent: ${m[0]}`);
  return [...instructionMarks(text), ...skills, ...agents];
}

try {
  const version = execFileSync(process.execPath, [codex, "--version"]).toString().trim();
  const found: Record<string, string[]> = {};
  const queue = [...CASES.entries()];
  await Promise.all(
    // One at a time: the system directory is the same for all.
    Array.from({ length: 1 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift())
        found[next[1].name] = await record(next[1], next[0]);
    }),
  );
  const all = JSON.parse(readFileSync(RECORD, "utf8")) as Record<string, unknown>;
  all[version.split(" ").at(-1) ?? version] = Object.fromEntries(
    CASES.map(({ name }) => [name, found[name]]),
  );
  const sorted = Object.keys(all).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  writeFileSync(
    RECORD,
    `${JSON.stringify(Object.fromEntries(sorted.map((v) => [v, all[v]])), null, 2)}\n`,
  );
  console.log(`${version}: ${CASES.length} cases recorded in ${RECORD}`);
} finally {
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
