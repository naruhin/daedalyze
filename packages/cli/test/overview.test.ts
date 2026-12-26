import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";
import type { Overview, OverviewRepository } from "../src/overview.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/overview");
const [shop, billing, docs] = ["shop", "billing", "docs"].map((name) => join(fixtures, name)) as [
  string,
  string,
  string,
];
const tmp = mkdtempSync(join(tmpdir(), "dz-overview-cli-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

async function dz(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(["overview", ...argv], {
    stdout: (t) => {
      stdout += t;
    },
    stderr: (t) => {
      stderr += t;
    },
  });
  return { code, stdout, stderr };
}
async function overview(...argv: string[]): Promise<Overview & { code: number }> {
  const { code, stdout } = await dz(...argv, "--format", "json");
  return { code, ...JSON.parse(stdout) };
}

describe("dz overview", () => {
  it("shows a line for each repository and names the skill whose copies differ", async () => {
    const { code, stdout } = await dz(shop, billing, docs);
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("3 repositories");
    expect(stdout).toMatch(/shop +Claude Code +\d+ +0 +0 +0/);
    expect(stdout).toMatch(/docs +Codex +\d+/);
    expect(stdout).toContain("skill deploy: text");
    expect(stdout).toMatch(/A +shop +\(\.claude\/skills\/deploy\/SKILL\.md\)/);
    expect(stdout).toMatch(/A +docs +\(\.agents\/skills\/deploy\/SKILL\.md\)/);
    expect(stdout).toMatch(/B +billing/);
    expect(stdout).not.toContain("skill review");
    expect(stdout).toContain("2 components with the same name in several repositories, 1 of them");
    expect(stdout).not.toMatch(/outdated|stale|newer/i);
  });

  it("judges each repository by its own config", async () => {
    const { repositories } = await overview(shop, billing);
    const [one, two] = repositories as [OverviewRepository, OverviewRepository];
    expect(one.budgets).toEqual([]);
    expect(two.budgets).toMatchObject([{ vendor: "claude-code", level: "error", threshold: 30 }]);
    expect((await dz(shop, billing)).stdout).toMatch(/× error +billing, Claude Code: \d+ tokens/);
  });

  it("goes on after a repository it cannot read", async () => {
    const broken = join(tmp, "broken");
    mkdirSync(join(broken, ".daedalyze"), { recursive: true });
    writeFileSync(join(broken, ".daedalyze/config.yaml"), "budgets: [");
    const { code, repositories, components } = await overview(
      broken,
      join(tmp, "missing"),
      shop,
      billing,
    );
    expect(code).toBe(EXIT.partial);
    expect(repositories.map((r) => [r.name, "error" in r])).toEqual([
      ["broken", true],
      ["missing", true],
      ["shop", false],
      ["billing", false],
    ]);
    expect(components.different[0]?.variants.flatMap((v) => v.places[0]?.repository)).toEqual([
      2, 3,
    ]);
  });

  it("takes a directory once, tells equal names apart and says where there is no harness", async () => {
    for (const dir of ["a/web", "b/web"]) mkdirSync(join(tmp, dir), { recursive: true });
    const paths = [join(tmp, "a/web"), join(tmp, "b/web"), join(tmp, "b/../a/web")];
    expect((await overview(...paths)).repositories.map((r) => r.name)).toEqual(["a/web", "b/web"]);
    const { stdout, code } = await dz(...paths);
    expect(code).toBe(EXIT.ok);
    expect(stdout).toMatch(/a\/web +no harness/);
    expect(stdout).toContain("No component is in several");
  });

  it("takes the directories of a pattern that the shell left as it is", async () => {
    const work = join(tmp, "work");
    for (const dir of ["one", "two", ".hidden"]) mkdirSync(join(work, dir), { recursive: true });
    writeFileSync(join(work, "notes.txt"), "");
    for (const end of ["*", "*/"]) {
      const { repositories } = await overview(`${work}/${end}`);
      expect(repositories.map((r) => r.name)).toEqual(["one", "two"]);
    }
    const none = await dz(join(work, "one", "*"));
    expect(none.code).toBe(EXIT.config);
    expect(none.stderr).toContain("no directories in");
  });
});
