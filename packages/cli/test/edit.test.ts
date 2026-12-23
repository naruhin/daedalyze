import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic/repo");
let repo = "";
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "dz-edit-"));
  cpSync(fixture, repo, { recursive: true });
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

async function edit(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const io = { stdout: (t: string) => (stdout += t), stderr: (t: string) => (stderr += t) };
  const code = await run(["edit", ...argv], io);
  return { code, stdout, stderr };
}
const read = (file: string) => readFileSync(join(repo, file), "utf8");
const AGENT = ".claude/agents/code-reviewer.md";

describe("daedalyze edit", () => {
  it("shows the change, and writes it only with its id", async () => {
    const args = ["code-reviewer", repo, "--set", "model=opus", "--unset", "tools"];
    const before = read(AGENT);
    const shown = await edit(...args);
    expect(shown.code).toBe(EXIT.ok);
    expect(shown.stdout).toContain("-model: sonnet\n+model: opus\n");
    expect(shown.stdout).toContain("-tools: Read, Grep, Glob\n");
    expect(shown.stdout).toContain("nothing was written");
    expect(shown.stdout).toMatch(/there is no git commit/);
    expect(read(AGENT)).toBe(before);

    const id = /--confirm ([0-9a-f]{64})/.exec(shown.stdout)?.[1] ?? "";
    const wrong = await edit(...args, "--confirm", id.replace(/./g, "0"));
    expect(wrong).toMatchObject({ code: EXIT.config, stderr: expect.stringContaining(id) });
    expect(read(AGENT)).toBe(before);

    const written = await edit(...args, "--confirm", id);
    expect(written).toMatchObject({ code: EXIT.ok, stdout: `written: ${AGENT}\n` });
    expect(read(AGENT)).toBe(
      before.replace("model: sonnet", "model: opus").replace("tools: Read, Grep, Glob\n", ""),
    );
    // Written once: the same command changes nothing more, and the old id is of no use.
    expect((await edit(...args)).stdout).toBe("nothing to change\n");
  });

  it("refuses an id after a file changed, and shows the change anew", async () => {
    const args = ["code-reviewer", repo, "--set", "model=opus", "--format", "json"];
    const { preview } = JSON.parse((await edit(...args)).stdout);
    writeFileSync(join(repo, AGENT), read(AGENT).replace("Do not modify", "Never modify"));
    const now = read(AGENT);
    const again = await edit(...args, "--confirm", preview.id);
    expect(again.code).toBe(EXIT.config);
    expect(again.stderr).toMatch(/Nothing was written/);
    expect(JSON.parse(again.stdout).preview.id).not.toBe(preview.id);
    expect(read(AGENT)).toBe(now);
  });

  it("takes a patch from a file and creates components", async () => {
    const file = join(repo, "patch.json");
    const op = {
      op: "create",
      vendor: "claude-code",
      layer: "project",
      kind: "skill",
      name: "deploy",
      fields: { description: "Deploys the service to staging" },
      text: "Run it. \u001b[2K\u202e",
    };
    writeFileSync(file, JSON.stringify({ ops: [op] }));
    const shown = await edit(repo, "--patch", file, "--format", "json");
    const { preview } = JSON.parse(shown.stdout);
    expect(preview.files).toMatchObject([
      { change: "created", file: ".claude/skills/deploy/SKILL.md" },
    ]);
    expect(preview.components.added).toMatchObject([{ kind: "skill", name: "deploy" }]);
    // A terminal must show what is written, not obey it.
    const text = (await edit(repo, "--patch", file)).stdout;
    expect(text).toContain("Run it. \\u001b[2K\\u202e");
    const written = await edit(repo, "--patch", file, "--confirm", preview.id, "--format", "json");
    expect(JSON.parse(written.stdout).written).toEqual([".claude/skills/deploy/SKILL.md"]);
    expect(existsSync(join(repo, ".claude/skills/deploy/SKILL.md"))).toBe(true);

    writeFileSync(file, JSON.stringify({ ops: [{ op: "remove" }] }));
    expect(await edit(repo, "--patch", file)).toMatchObject({
      code: EXIT.config,
      stderr: expect.stringMatching(/not a patch[\s\S]*ops\[0\]\.id/),
    });
  });

  it("says when git could not undo the edit", async () => {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: repo,
        stdio: "ignore",
      });
    git("init", "-q");
    git("add", "-A");
    git("reset", "-q", "--", "AGENTS.md");
    git("commit", "-q", "-m", "x");
    const args = ["code-reviewer", repo, "--set", "model=opus"];
    expect((await edit(...args)).stdout).not.toContain("warning");
    writeFileSync(join(repo, AGENT), `${read(AGENT)}More.\n`);
    expect((await edit(...args)).stdout).toMatch(/warning: .*code-reviewer.md has uncommitted/);
    const rule = await edit("never access the database", repo, "--remove", "--vendor", "codex");
    expect(rule.stdout).toMatch(/warning: AGENTS.md is not committed/);
  });

  it("explains what it needs", async () => {
    const error = async (...argv: string[]) => {
      const { code, stderr } = await edit(...argv);
      expect(code, argv.join(" ")).toBe(EXIT.config);
      return stderr;
    };
    expect(await error("code-reviewer", repo)).toMatch(/say what to do/);
    expect(await error("nobody", repo, "--remove")).toMatch(/no component "nobody"/);
    expect(await error("security-checklist", repo, "--remove")).toMatch(/give --vendor/);
    expect(await error("reviewer", repo, "--set", "tools=x")).toMatch(/Codex has no tools/);
    expect(await error("reviewer", repo, "--set", "color=red")).toMatch(/no field "color"/);
    expect(await error("reviewer", repo, "--set", "model")).toMatch(/field=value/);
    expect(await error("reviewer", repo, "--remove", "--set", "model=x")).toMatch(/combined/);
    expect(await error("reviewer", repo, "--text", join(repo, "none"))).toMatch(/cannot read/);
  });
});
