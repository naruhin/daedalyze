import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { OptimizePlan } from "@daedalyze/server";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import type { Terminal } from "../src/common.ts";
import { EXIT, run } from "../src/index.ts";

/** A copy of `fixtures/dead-weight` before each test, with 20 imported sessions. */
const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/dead-weight");
export const tmp = mkdtempSync(join(tmpdir(), "dz-optimize-cli-"));
export const repo = join(tmp, "shop");
export const store = join(tmp, "store.sqlite");
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

export async function dz(argv: string[], terminal?: Terminal) {
  let stdout = "";
  let stderr = "";
  const io = { stdout: (t: string) => (stdout += t), stderr: (t: string) => (stderr += t) };
  const code = await run(argv, terminal ? { ...io, terminal } : io);
  return { code, stdout, stderr };
}
export const optimize = (...argv: string[]) => dz(["optimize", repo, "--store", store, ...argv]);
export const plan = async (...argv: string[]): Promise<OptimizePlan> =>
  JSON.parse((await optimize("--format", "json", ...argv)).stdout);
export const mainTotal = async (): Promise<number> =>
  JSON.parse((await dz(["budget", repo, "--format", "json"])).stdout).reports[0].report.total;

beforeAll(async () => {
  const logs = join(tmp, "home/.claude/projects", repo.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(logs, { recursive: true });
  mkdirSync(repo);
  const log = readFileSync(join(fixture, "session.jsonl"), "utf8").replaceAll(
    "/w/shop",
    repo.replace(/\\/g, "/"),
  );
  for (let i = 0; i < 20; i++)
    writeFileSync(join(logs, `T${i}.jsonl`), log.replaceAll('"S1"', `"T${i}"`));
  const args = ["trace", "import", repo, "--home", join(tmp, "home"), "--store", store];
  expect((await dz(args)).code).toBe(EXIT.ok);
}, 20_000);
beforeEach(() => {
  rmSync(repo, { recursive: true, force: true });
  cpSync(join(fixture, "repo"), repo, { recursive: true });
});
