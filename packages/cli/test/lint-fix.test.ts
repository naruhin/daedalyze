import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

let repo = "";
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "dz-lint-fix-"));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const put = (file: string, text: string) => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
};
const read = (file: string) => readFileSync(join(repo, file), "utf8");
async function lint(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const io = { stdout: (t: string) => (stdout += t), stderr: (t: string) => (stderr += t) };
  const code = await run(["lint", repo, ...argv], io);
  return { code, stdout, stderr };
}
const RULE = "- Never edit generated files.\n";

describe("daedalyze lint --fix", () => {
  it("shows all mechanical fixes as one change and writes it only with its id", async () => {
    put("CLAUDE.md", `# Rules\n\n${RULE}`);
    put("api/CLAUDE.md", `# API\n\n${RULE}- Always validate the input.\n`);
    put("web/CLAUDE.md", `# Web\n\n- Always escape the output.\n${RULE}`);
    put(".claude/skills/bare/SKILL.md", "---\nname: bare\n---\nDo.\n");
    const shown = await lint("--fix");
    expect(shown.code).toBe(EXIT.ok);
    expect(shown.stdout).toContain("api/CLAUDE.md");
    expect(shown.stdout).toContain("web/CLAUDE.md");
    expect(shown.stdout).toContain("nothing was written");
    expect(shown.stderr).toBe(
      "1 more finding has a fix that needs your decision: see Fix in dz ui\n",
    );
    expect(read("api/CLAUDE.md")).toContain(RULE);

    const id = /--confirm ([0-9a-f]{64})/.exec(shown.stdout)?.[1] ?? "";
    expect((await lint("--fix", "--confirm", "0".repeat(64))).code).toBe(EXIT.config);
    expect(read("api/CLAUDE.md")).toContain(RULE);

    const written = await lint("--fix", "--confirm", id);
    expect(written).toMatchObject({ code: EXIT.ok });
    expect(written.stdout).toMatch(/^written: /);
    expect(read("CLAUDE.md")).toBe(`# Rules\n\n${RULE}`);
    expect(read("api/CLAUDE.md")).toBe("# API\n\n- Always validate the input.\n");
    expect(read("web/CLAUDE.md")).toBe("# Web\n\n- Always escape the output.\n");
    expect((await lint()).stdout).not.toContain("duplicate-rule");
    expect((await lint("--fix")).stdout).toBe("nothing to change\n");
  }, 20_000);

  it("leaves what needs a decision alone, and prints json without notes", async () => {
    put("CLAUDE.md", RULE);
    put(".claude/rules/files.md", RULE);
    const { stdout, stderr, code } = await lint("--fix", "--format", "json");
    expect(code).toBe(EXIT.ok);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout).preview.files).toEqual([]);
  });

  it("rejects options that do not go together", async () => {
    put("CLAUDE.md", RULE);
    expect((await lint("--confirm", "a")).stderr).toContain("--confirm goes with --fix");
    expect((await lint("--fix", "--format", "sarif")).stderr).toContain("not sarif");
  });
});
