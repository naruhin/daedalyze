/**
 * Records what a real Codex puts into the prompt for the example repositories
 * of `packages/adapter-codex/test/reality/cases.ts`:
 *
 *   pnpm tsx scripts/codex-context.ts <path to @openai/codex/bin/codex.js>
 *
 * It uses `codex debug prompt-input`, which calls no model and needs no login.
 * Codex starts MCP servers and hooks of the repository it runs in, so this is
 * for our own examples only. It runs with a home directory of its own; on
 * Windows it still lists the skills of `~/.agents/skills`, which are left out.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CASES,
  type Case,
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

async function prompt(example: Case, index: number): Promise<string> {
  const root = join(base, `${index}`, "repo");
  const home = join(base, `${index}`, "home");
  mkdirSync(join(root, example.launch ?? ""), { recursive: true });
  put(root, example.files);
  put(home, { "config.toml": `[projects.'${root}']\ntrust_level = "trusted"\n` });
  execFileSync("git", ["init", "-q", root]);
  const { OPENAI_API_KEY: _, CODEX_API_KEY: __, ...env } = process.env;
  const child = spawn(process.execPath, [codex, "debug", "prompt-input", "x"], {
    cwd: join(root, example.launch ?? ""),
    env: { ...env, CODEX_HOME: home, HOME: home, USERPROFILE: home },
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 60_000,
  });
  const chunks: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  const code = await new Promise((done) => child.on("close", done));
  if (code !== 0) throw new Error(`codex ended with ${code} for "${example.name}"`);
  return strings(JSON.parse(Buffer.concat(chunks).toString())).join("\n");
}

function marksOf(text: string): string[] {
  const skills = [...text.matchAll(/^- (s-[\w-]+): (.*)\(file: /gm)].map(
    (m) => `skill ${m[1]}${m[2]?.trim() ? " with description" : ""}`,
  );
  const agents = [...text.matchAll(/^About a-[\w-]+$/gm)].map((m) => `agent: ${m[0]}`);
  return [...instructionMarks(text), ...skills, ...agents].sort();
}

try {
  const version = execFileSync(process.execPath, [codex, "--version"]).toString().trim();
  const found: Record<string, string[]> = {};
  const queue = [...CASES.entries()];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift())
        found[next[1].name] = marksOf(await prompt(next[1], next[0]));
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
