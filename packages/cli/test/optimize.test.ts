import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { OptimizePlan } from "@daedalyze/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Terminal } from "../src/common.ts";
import { EXIT, run } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/dead-weight");
const tmp = mkdtempSync(join(tmpdir(), "dz-optimize-cli-"));
const repo = join(tmp, "shop");
const store = join(tmp, "store.sqlite");
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

async function dz(argv: string[], terminal?: Terminal) {
  let stdout = "";
  let stderr = "";
  const io = { stdout: (t: string) => (stdout += t), stderr: (t: string) => (stderr += t) };
  const code = await run(argv, terminal ? { ...io, terminal } : io);
  return { code, stdout, stderr };
}
const optimize = (...argv: string[]) => dz(["optimize", repo, "--store", store, ...argv]);
const plan = async (...argv: string[]): Promise<OptimizePlan> =>
  JSON.parse((await optimize("--format", "json", ...argv)).stdout);
const mainTotal = async (): Promise<number> =>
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

describe("daedalyze optimize", () => {
  it("prints the plan as text and JSON, and writes nothing", async () => {
    const json = await plan();
    expect(json).toMatchObject({ formatVersion: 1, sessions: { "claude-code": 20 } });
    expect(json.proposals).toHaveLength(5);
    const { code, stdout } = await optimize();
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain(
      `5 proposals: ${json.total.tokens} tokens less at session start, and 1 component of unknown size\n`,
    );
    expect(stdout).toContain("? tokens  mcpServer wiki");
    expect(stdout).toContain("not used in any of 20 sessions  [observed]");
    expect(stdout).toContain("keep it in CLAUDE.md  [computed]");
    expect(stdout).toContain("skill api-style: never used, but another component refers to it");
    expect(stdout).toContain("PreToolUse Bash → guard.sh");
    expect(existsSync(join(repo, ".claude/skills/old-changelog/SKILL.md"))).toBe(true);
  }, 20_000);

  it("--apply writes only the change with the confirmed id, and dz budget agrees", async () => {
    const { total } = await plan();
    const before = await mainTotal();
    const shown = await optimize("--apply");
    expect(shown.stdout).toContain("nothing was written");
    const id = /--confirm ([0-9a-f]{64})/.exec(shown.stdout)?.[1] ?? "";
    expect((await optimize("--apply", "--confirm", "0".repeat(64))).code).toBe(EXIT.config);
    expect(await mainTotal()).toBe(before);
    // Another choice is another change.
    expect((await optimize("--apply", "--skip", "wiki", "--confirm", id)).code).toBe(EXIT.config);
    expect((await optimize("--apply", "--confirm", id)).stdout).toMatch(/^written: /);
    expect(before - (await mainTotal())).toBe(total.tokens);
    expect((await optimize()).stdout).toMatch(/^nothing to propose\n/);
    expect((await optimize("--apply")).stdout).toBe("nothing to change\n");
  }, 30_000);

  it("--only and --skip pick by number, name and kind:name, and the total follows", async () => {
    const all = await plan();
    const [first] = all.proposals;
    const one = await plan("--only", "1");
    expect(one.proposals.map((p) => p.id)).toEqual([first?.id]);
    expect(one.total.tokens).toBe(first?.saving.tokens);
    const two = await plan("--only", "old-changelog", "--only", "mcpServer:wiki");
    expect(two.proposals.map((p) => p.component.name)).toEqual(["old-changelog", "wiki"]);
    const rest = await plan("--skip", "wiki");
    expect(rest.proposals).toHaveLength(4);
    expect(rest.total).toMatchObject({ tokens: all.total.tokens, uncounted: [] });
    for (const wrong of ["6", "0", "release-checklist"]) {
      const { code, stderr } = await optimize("--only", wrong);
      expect(code).toBe(EXIT.config);
      expect(stderr).toContain(`--only ${wrong}: no such proposal`);
    }
    expect((await optimize("--confirm", "x")).code).toBe(EXIT.config);
  }, 30_000);

  it("offers rewrites apart, applies them only by choice, and takes a description", async () => {
    const steps = Array.from(
      { length: 12 },
      (_, i) => `${i + 1}. Step ${i + 1} of the release, with all it takes.`,
    );
    const file = join(repo, "CLAUDE.md");
    const text = readFileSync(file, "utf8");
    writeFileSync(
      file,
      `${text}\n## Layout\n\nSmall.\n\n## Release steps\n\n${steps.join("\n")}\n`,
    );
    const { proposals, total } = await plan();
    expect(proposals.map((p) => p.optional ?? false)).toEqual([...Array(5).fill(false), true]);
    const text6 = (await optimize()).stdout;
    expect(text6).toContain(`5 proposals: ${total.tokens} tokens less`);
    expect(text6).toContain("only with --only:\n6. -");
    expect((await optimize("--apply")).stdout).not.toContain("release-steps");

    const describe = ["--describe", "Release steps=How to publish the shop = the API"];
    expect((await optimize("--apply", ...describe)).code).toBe(EXIT.config);
    expect((await optimize("--describe", "1=x")).stderr).toContain("creates no skill");
    const args = ["--only", "6", ...describe, "--apply"];
    const shown = (await optimize(...args)).stdout;
    expect(shown).toContain("+description: How to publish the shop = the API");
    const id = /--confirm ([0-9a-f]{64})/.exec(shown)?.[1] ?? "";
    const before = await mainTotal();
    const chosen = await plan(...args.slice(0, -1));
    expect((await optimize(...args, "--confirm", id)).code).toBe(EXIT.ok);
    expect(before - (await mainTotal())).toBe(chosen.total.tokens);

    for (const columns of [120, 50]) {
      writeFileSync(
        file,
        `${text}\n## Layout\n\nSmall.\n\n## Release steps\n\n${steps.join("\n")}\n`,
      );
      const { stdout } = await dz(["optimize", repo, "--store", store], { columns, color: false });
      expect(stdout).toContain("Only if you choose it");
      expect(Math.max(...stdout.split("\n").map((l) => l.length))).toBeLessThanOrEqual(columns);
    }
  }, 40_000);

  it("is laid out in a terminal, within its width", async () => {
    for (const columns of [120, 80, 50]) {
      const { stdout } = await dz(["optimize", repo, "--store", store], { columns, color: false });
      expect(stdout).toMatch(/Optimize shop · 20 sessions ─/);
      expect(stdout).toContain("Not proposed");
      expect(Math.max(...stdout.split("\n").map((l) => l.length))).toBeLessThanOrEqual(columns);
    }
    const empty = join(tmp, "empty.sqlite");
    const { stdout } = await dz(["optimize", repo, "--store", empty], {
      columns: 120,
      color: false,
    });
    expect(stdout).toContain("No session is imported");
  }, 30_000);
});
