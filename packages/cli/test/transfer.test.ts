/* biome-ignore-all lint/suspicious/noTemplateCurlyInString: variables in the text of a skill */
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic/repo");
let repo = "";
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "dz-transfer-"));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));
/** Claude Code and Codex. */
const basic = () => cpSync(fixture, repo, { recursive: true });
const put = (file: string, text: string | Buffer) => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
};
const read = (file: string) => readFileSync(join(repo, file), "utf8");

async function dz(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const io = { stdout: (t: string) => (stdout += t), stderr: (t: string) => (stderr += t) };
  const code = await run(argv, io);
  return { code, stdout, stderr };
}
const transfer = (component: string, to: string, ...rest: string[]) =>
  dz("transfer", component, repo, "--to", to, ...rest);

/** Shows the change, writes exactly that, and gives what was shown. */
async function carry(component: string, to: string, ...rest: string[]) {
  const shown = await transfer(component, to, ...rest);
  expect(shown.stderr).toBe("");
  const id = /--confirm ([0-9a-f]{64})/.exec(shown.stdout)?.[1] ?? "";
  expect((await transfer(component, to, ...rest, "--confirm", id)).code).toBe(EXIT.ok);
  return shown.stdout;
}
const statusOf = async (name: string): Promise<string[]> => {
  const { items } = JSON.parse((await dz("drift", repo, "--all", "--format", "json")).stdout);
  return items
    .filter((i: { sides: { name: string }[] }) => i.sides.some((s) => s.name === name))
    .map((i: { status: string }) => i.status);
};

const SKILL =
  "---\nname: deploy\ndescription: Deploys. Use for a release.\n---\n\n# Deploy\n\nRun `scripts/go.sh`.\n";

describe("dz transfer", () => {
  it("a skill with its files, after which drift finds nothing", async () => {
    basic();
    put(".claude/skills/deploy/SKILL.md", SKILL);
    put(".claude/skills/deploy/scripts/go.sh", "#!/bin/sh\necho go\n");
    chmodSync(join(repo, ".claude/skills/deploy/scripts/go.sh"), 0o755);
    expect(await statusOf("deploy")).toEqual(["only"]);
    const shown = await transfer("deploy", "codex");
    expect(shown.stdout).toContain("skill deploy: claude-code -> codex");
    expect(shown.stdout).toContain("with the files next to it: scripts/go.sh");
    expect(shown.stdout).toContain("nothing is lost");
    expect(existsSync(join(repo, ".agents/skills/deploy"))).toBe(false);

    await carry("deploy", "codex");
    expect(read(".agents/skills/deploy/SKILL.md")).toBe(SKILL);
    expect(read(".agents/skills/deploy/scripts/go.sh")).toBe("#!/bin/sh\necho go\n");
    // Windows has no such mark.
    if (process.platform !== "win32")
      expect(statSync(join(repo, ".agents/skills/deploy/scripts/go.sh")).mode & 0o100).toBe(0o100);
    expect(await statusOf("deploy")).toEqual(["same"]);
    const again = await transfer("deploy", "codex");
    expect(again).toMatchObject({
      code: EXIT.config,
      stderr: expect.stringContaining("has the same already"),
    });
  });

  it("names every field, piece of syntax and file that is lost", async () => {
    basic();
    put(
      ".claude/skills/deploy/SKILL.md",
      SKILL.replace("---\n\n", "allowed-tools: Bash(git:*)\ncontext: fork\n---\n\n").replace(
        "Run ",
        "For $ARGUMENTS, state: !`git status`. Run ${CLAUDE_SKILL_DIR}/",
      ),
    );
    put(".claude/skills/deploy/logo.png", Buffer.from([0x89, 0x50, 0, 1, 0xff]));
    const { stdout } = await transfer("deploy", "codex", "--format", "json");
    const { transfer: plan, preview } = JSON.parse(stdout);
    expect(plan.losses.map((l: { what: string }) => l.what).sort()).toEqual(
      [
        "!`git status`",
        "$ARGUMENTS",
        "${CLAUDE_SKILL_DIR}",
        "allowed-tools",
        "context",
        "logo.png",
      ].sort(),
    );
    expect(preview.files.map((f: { file: string }) => f.file)).toEqual([
      ".agents/skills/deploy/SKILL.md",
    ]);
  });

  it("a command becomes a skill where there are no commands", async () => {
    basic();
    const shown = await carry("release-notes", "codex");
    expect(shown).toContain("codex has no commands in a repository, so it becomes a skill");
    expect(shown).toContain("which the model may start by itself");
    expect(shown).toContain("disable-model-invocation:");
    expect(read(".agents/skills/release-notes/SKILL.md")).toContain("name: release-notes\n");
    expect(await statusOf("release-notes")).toEqual(["same"]);
  });

  it("a rule goes into the counterpart of its file", async () => {
    basic();
    const rule = "Keep public API changes backwards compatible.";
    await carry(rule, "codex");
    expect(read("AGENTS.md")).toContain(`- ${rule}\n`);
    expect(await statusOf(rule)).toEqual(["same"]);
  });

  it("an instruction replaces its counterpart only with the diff shown", async () => {
    basic();
    const shown = await carry("CLAUDE.md", "codex");
    expect(shown).toContain("AGENTS.md is there already: its text is replaced");
    expect(shown).toContain("+- Keep public API changes backwards compatible.");
    expect(read("AGENTS.md")).toBe(read("CLAUDE.md"));
    expect(await statusOf("CLAUDE.md")).toEqual(["same"]);
  });

  it("an instruction for paths goes where the vendor has such a place", async () => {
    put("CLAUDE.md", "# Shop\n");
    put(".github/copilot-instructions.md", "# Shop\n");
    put(".claude/rules/tests.md", "---\npaths:\n  - '**/*.test.ts'\n---\n\nUse the fake clock.\n");
    // Copilot CLI reads .claude/rules by itself.
    const reads = await transfer(".claude/rules/tests.md", "copilot-cli");
    expect(reads.stderr).toContain("reads .claude/rules/tests.md itself");
    const refused = await transfer(".claude/rules/tests.md", "codex");
    expect(refused).toMatchObject({
      code: EXIT.config,
      stderr: expect.stringContaining("cannot limit an instruction to the files a pattern matches"),
    });
    put(
      ".github/instructions/api.instructions.md",
      "---\napplyTo: 'src/**/*.ts'\n---\n\nValidate.\n",
    );
    await carry(".github/instructions/api.instructions.md", "claude-code");
    expect(read(".claude/rules/api.md")).toMatch(/^---\npaths:\n {2}- src\/\*\*\/\*\.ts\n---\n/);
  });

  it("makes the first file of a vendor that has none here", async () => {
    put("CLAUDE.md", "# Shop\n\n- Run the tests.\n\nSee @docs/style.md.\n");
    const shown = await carry("CLAUDE.md", "codex");
    expect(shown).toContain("@docs/style.md: claude-code replaces it in the text");
    expect(shown).toContain("with this file codex counts as used here");
    expect(read("AGENTS.md")).toBe(read("CLAUDE.md"));
    put("apps/web/CLAUDE.md", "Web only.\n");
    const nested = await carry("apps/web/CLAUDE.md", "codex");
    expect(nested).toContain("loading: codex does not load it in a session started here");
    expect(read("apps/web/AGENTS.md")).toBe("Web only.\n");
  });

  it("an agent keeps its instructions, and the list of tools it loses is named", async () => {
    basic();
    // The instructions are compared, not the TOML around them.
    expect(await statusOf("code-reviewer")).toEqual(["same"]);
    put(
      ".claude/agents/tester.md",
      '---\nname: tester\ndescription: Tests a change.\ntools: Read, Grep\nmodel: opus\n---\n\nWrite the missing "tests".\n',
    );
    const shown = await carry("tester", "codex");
    expect(shown).toContain(
      "tools: Read, Grep: the names are those of claude-code; without a list",
    );
    expect(shown).toContain("model: opus:");
    expect(read(".codex/agents/tester.toml")).not.toContain("opus");
    expect(await statusOf("tester")).toEqual(["same"]);
  });

  it("says why it cannot be done", async () => {
    basic();
    put(".claude/commands/bare.md", "Do it.\n");
    const cases: [string, string, string][] = [
      ["bare", "codex", "needs a description"],
      ["security-checklist", "codex", "has the same already"],
      ["security-checklist", "copilot-cli", "reads"],
      ["mcpServer:tracker", "codex", "cannot be carried over yet"],
      [".claude/rules/api.md", "cursor", "nothing can be carried over to cursor"],
    ];
    for (const [component, to, why] of cases) {
      const { code, stderr } = await transfer(component, to, "--from", "claude-code");
      expect(stderr, component).toContain(why);
      expect(code).toBe(EXIT.config);
    }
    const given = await transfer("bare", "codex", "-d", "Does it.");
    expect(given.code).toBe(EXIT.ok);
    expect(given.stdout).toContain(".claude/commands/bare.md has no description");
  });
});
