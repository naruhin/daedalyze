import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadHarness } from "@daedalyze/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic/repo");
let repo = "";
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "dz-new-"));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));
/** Claude Code and Codex. */
const basic = () => cpSync(fixture, repo, { recursive: true });

async function dz(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const io = { stdout: (t: string) => (stdout += t), stderr: (t: string) => (stderr += t) };
  const code = await run(argv, io);
  return { code, stdout, stderr };
}
const create = (kind: string, name: string, ...rest: string[]) =>
  dz("new", kind, name, repo, ...rest);
const read = (file: string) => readFileSync(join(repo, file), "utf8");
const WHEN = ["-d", "Deploys the service to staging. Use when asked to release it."];

describe("daedalyze new", () => {
  it("makes a skill for every vendor here, and writes it only with its id", async () => {
    basic();
    const files = [".claude/skills/deploy/SKILL.md", ".agents/skills/deploy/SKILL.md"];
    const shown = await create("skill", "deploy", ...WHEN);
    expect(shown.code).toBe(EXIT.ok);
    expect(shown.stdout).toContain("new skill deploy for claude-code, codex\n");
    expect(shown.stdout).toContain("fill in its TODO lines");
    for (const file of files) expect(existsSync(join(repo, file)), file).toBe(false);

    const id = /--confirm ([0-9a-f]{64})/.exec(shown.stdout)?.[1] ?? "";
    expect((await create("skill", "deploy", ...WHEN, "--confirm", id)).code).toBe(EXIT.ok);
    const [first = "", second = ""] = files.map(read);
    expect(first).toMatch(/^---\nname: deploy\ndescription: Deploys .*\n---\n\n# Deploy\n/);
    expect(second).toBe(first);

    const { items } = JSON.parse((await dz("drift", repo, "--all", "--format", "json")).stdout);
    const item = items.find((r: object) => JSON.stringify(r).includes(":skill:project:deploy"));
    expect(item).toMatchObject({ status: "same" });
    // It is there now, and nothing is replaced.
    const again = await create("skill", "deploy", ...WHEN);
    expect(again).toMatchObject({ code: EXIT.config, stderr: expect.stringMatching(/already/) });
  });

  it("makes no copy for a vendor that reads the file of another one", async () => {
    basic();
    mkdirSync(join(repo, ".github"));
    writeFileSync(join(repo, ".github/copilot-instructions.md"), "- Never push to main\n");
    const args = ["skill", "deploy", ...WHEN] as const;
    const { create: made, preview } = JSON.parse(
      (await create(...args, "--format", "json")).stdout,
    );
    expect(made).toMatchObject({
      vendors: ["claude-code", "codex"],
      notes: [{ vendor: "copilot-cli", text: expect.stringMatching(/reads .*SKILL\.md too/) }],
      starter: true,
    });
    await create(...args, "--confirm", preview.id);
    expect(existsSync(join(repo, ".github/skills"))).toBe(false);
    const { ir } = await loadHarness({ path: repo });
    const found = ir.nodes.filter((n) => n.kind === "skill" && n.name === "deploy");
    expect(new Set(found.map((n) => n.vendor))).toEqual(
      new Set(["claude-code", "codex", "copilot-cli"]),
    );
  });

  it("leaves out a vendor without the kind, but loses no field on the way", async () => {
    basic();
    const command = await create("command", "ship", "-d", "Ships the current branch");
    expect(command.stdout).toContain("new command ship for claude-code\n");
    expect(command.stdout).toContain("codex has no commands in a repository");

    const tools = ["agent", "migrator", "-d", "Reviews database migrations", "--set", "tools=Read"];
    const refused = await dz("new", ...tools.slice(0, 2), repo, ...tools.slice(2));
    expect(refused.code).toBe(EXIT.config);
    expect(refused.stderr).toMatch(/Codex has no tools[\s\S]*--vendor claude-code/);
    const one = await dz(
      "new",
      ...tools.slice(0, 2),
      repo,
      ...tools.slice(2),
      "--vendor",
      "claude-code",
    );
    expect(one.stdout).toMatch(/\+tools: Read/);

    const model = await create("agent", "migrator", "-d", "Reviews", "--set", "model=opus");
    expect(model.stderr).toMatch(/a model belongs to one vendor/);
  });

  it("takes the text of the user", async () => {
    basic();
    const file = join(repo, "text.txt");
    writeFileSync(file, "Run `make deploy`.\n");
    const { stdout } = await create("skill", "deploy", ...WHEN, "--text", file);
    expect(stdout).toContain("+Run `make deploy`.");
    expect(stdout).not.toContain("TODO");
  });

  it("starts a harness where there is none", async () => {
    for (const [name, vendor] of [
      ["CLAUDE.md", "claude-code"],
      ["AGENTS.md", "codex"],
      [".github/copilot-instructions.md", "copilot-cli"],
    ] as const)
      expect((await create("instruction", name)).stdout).toContain(`${name} for ${vendor}\n`);
    expect((await create("skill", "deploy", ...WHEN)).stderr).toMatch(/name a vendor: claude-code/);
    const skill = await create("skill", "deploy", ...WHEN, "--vendor", "codex");
    expect(skill.stdout).toContain("+++ b/.agents/skills/deploy/SKILL.md");
    const local = await create("instruction", "CLAUDE.local.md", "--local");
    expect(local.stdout).toContain("+++ b/CLAUDE.local.md");
    expect(readdirSync(repo)).toEqual([]);
  });

  it("explains what it cannot do", async () => {
    basic();
    const error = async (...argv: [string, string, ...string[]]) => {
      const { code, stderr } = await create(...argv);
      expect(code, argv.join(" ")).toBe(EXIT.config);
      return stderr;
    };
    expect(await error("hook", "x")).toMatch(/skill, agent, command, instruction/);
    expect(await error("skill", "deploy")).toMatch(/needs a description/);
    expect(await error("skill", "../x", ...WHEN)).toMatch(/must be a word/);
    expect(await error("skill", "x", ...WHEN, "--vendor", "cursor")).toMatch(/vendors are claude/);
    expect(await error("skill", "x", ...WHEN, "--set", "description=y")).toMatch(/given twice/);
    expect(await error("instruction", "CLAUDE.md")).toMatch(/there already/);
    expect(await error("instruction", "NOTES.md")).toMatch(/AGENTS\.md/);
    const refused = await create("skill", "deploy", "--format", "json");
    expect(refused.code).toBe(EXIT.config);
    expect(JSON.parse(refused.stdout).refused).toMatchObject([
      { vendor: "claude-code" },
      { vendor: "codex" },
    ]);
  });
});
