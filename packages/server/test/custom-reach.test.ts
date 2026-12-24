import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lint, lintConfig } from "@daedalyze/engine";
import { afterEach, describe, expect, it } from "vitest";
import { driftReport, loadHarness } from "../src/host.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const CONFIG = (root: string) => `sources:
  - adapter: claude-code
  - adapter: custom
    id: team
    root: ${root}
    entities:
      agent: { files: ["agents/*.md"], edges: { canInvoke: skills } }
      skill: { files: ["skills/*/SKILL.md"] }
      instruction: { files: ["policies/*.md"] }
`;
const layout = (root: string) => ({
  ".daedalyze/config.yaml": CONFIG(root),
  [`${root}/agents/rev.md`]:
    "---\nname: rev\ndescription: Reviews a change before a merge.\nskills: [lint, gone]\n---\nReview.\n",
  [`${root}/skills/lint/SKILL.md`]:
    "---\nname: lint\ndescription: Checks the style of changed files.\n---\nx\n",
  [`${root}/policies/style.md`]: "- Always use tabs.\n",
});
const hook = (command: string) => ({
  ".claude/settings.json": JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] },
  }),
});

async function load(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "dz-reach-"));
  temps.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  const harness = await loadHarness({ path: root });
  const findings = lint(harness.ir, lintConfig(harness.config), harness.diagnostics);
  const dead = findings
    .filter((f) => f.code === "dead/unreferenced-instructed")
    .map((f) => `${f.level} ${f.source.file}`);
  return { harness, findings, dead };
}

const AGENT = ".ai/agents/rev.md";
const SKILL = ".ai/skills/lint/SKILL.md";
const STYLE = ".ai/policies/style.md";

describe("what points at a component of a custom source", () => {
  it.each([
    ["nothing", { "CLAUDE.md": "Work well.\n" }, [AGENT, STYLE]],
    ["a path in plain text", { "CLAUDE.md": `Reviews follow ${AGENT}.\n` }, [STYLE]],
    ["a directory", { "CLAUDE.md": "The roles are in .ai/agents/.\n" }, [STYLE]],
    ["the directory of the whole harness", { "CLAUDE.md": "See `.ai/`.\n" }, [AGENT, STYLE]],
    ["a command of the vendor", { ".claude/commands/go.md": `Read ${STYLE} first.\n` }, [AGENT]],
    ["a hook that prints the file", hook(`cat "$CLAUDE_PROJECT_DIR"/${STYLE}`), [AGENT]],
    ["a hook that prints many", hook("cat .ai/policies/*.md .ai/agents/*.md"), []],
  ])("%s", async (_name, files, left) => {
    const { dead } = await load({ ...layout(".ai"), ...files });
    // The skill is in the list of the agent.
    expect(dead).toEqual(left.map((file) => `warn ${file}`));
    expect(dead).not.toContain(`warn ${SKILL}`);
  });

  it("is not known when a hook runs a script", async () => {
    const { dead, findings } = await load({ ...layout(".ai"), ...hook("node ctx.mjs") });
    expect(dead).toEqual([`info ${AGENT}`, `info ${STYLE}`]);
    const [finding] = findings.filter((f) => f.code === "dead/unreferenced-instructed");
    expect(finding?.message).toContain("is not known");
    expect(finding?.recommendation).not.toContain("delete");
  });

  it("is not changed by a hook whose output the model does not get", async () => {
    const files = {
      ".claude/settings.json": JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: "command", command: `cat ${STYLE}` }] }] },
      }),
    };
    expect((await load({ ...layout(".ai"), ...files })).dead).toContain(`warn ${STYLE}`);
  });
});

describe("a custom source over the files of a vendor", () => {
  it("counts each file once and keeps what only the source knows", async () => {
    const { harness, findings } = await load(layout(".claude"));
    const nodes = harness.ir.nodes.filter((n) => n.kind !== "rule").map((n) => n.id);
    expect(nodes).toEqual([
      "claude-code:agent:project:rev",
      "claude-code:skill:project:lint",
      "team:instruction:project:style",
    ]);
    expect(harness.ir.edges).toContainEqual({
      type: "canInvoke",
      from: "claude-code:agent:project:rev",
      to: "claude-code:skill:project:lint",
    });
    expect(findings.filter((f) => f.code === "references/unresolved")).toHaveLength(1);
    expect(findings.filter((f) => f.code === "sources/shared-files")).toMatchObject([
      { level: "info", vendor: "team" },
    ]);
  });

  it("does not call the shared files missing in either", async () => {
    const { harness } = await load(layout(".claude"));
    const { items } = await driftReport(harness);
    expect(items.map(({ status, sides }) => [status, sides[0]?.nodeId])).toEqual([
      ["only", "team:instruction:project:style"],
      ["only", expect.stringMatching(/^team:rule:/)],
    ]);
  });

  it("keeps a file that the vendor only imports", async () => {
    const { harness, findings } = await load({
      ...layout(".ai"),
      "CLAUDE.md": `@${STYLE}\n`,
    });
    expect(harness.ir.nodes.map((n) => n.id)).toContain("team:instruction:project:style");
    expect(findings.some((f) => f.code === "sources/shared-files")).toBe(false);
  });
});
