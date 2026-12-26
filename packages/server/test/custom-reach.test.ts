import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lint, lintConfig, localCounter, type TraceSession } from "@daedalyze/engine";
import type { TraceEvent } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import {
  budgetReports,
  coverageReport,
  driftReport,
  loadHarness,
  noBudgetReason,
} from "../src/host.ts";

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

/** The layout with `usedBy`, and an AGENTS.md so that Codex is there too. */
const used = (by: string) => ({
  ...layout(".ai"),
  ".daedalyze/config.yaml": `${CONFIG(".ai")}    usedBy: ${by}\n`,
  "AGENTS.md": "Work well.\n",
});

describe("the budget of a custom source", () => {
  const main = async (files: Record<string, string>, vendor = "claude-code") => {
    const { harness } = await load(files);
    const [first] = await budgetReports(harness, { vendor }, localCounter());
    if (!first) throw new Error("no report");
    return first.report;
  };
  const shown = (lines: { name: string; reason: string }[] = []) =>
    lines.map((line) => `${line.name}: ${line.reason}`);

  it("shows what is read by a link, step by step, outside the total", async () => {
    const plain = await main({ ...layout(".ai"), "CLAUDE.md": "Reviews follow the file there.\n" });
    expect(plain.linked).toBeUndefined();
    const report = await main({ ...layout(".ai"), "CLAUDE.md": `Reviews follow ${AGENT}.\n` });
    expect(shown(report.linked)).toEqual(["rev: linked from CLAUDE.md", "lint: linked from rev"]);
    expect(report.linked?.every((line) => (line.tokens ?? 0) > 0)).toBe(true);
    expect(report.lines.map((line) => line.name)).toEqual(["CLAUDE.md"]);
  });

  it("counts at start what a hook prints then", async () => {
    const report = await main({ ...layout(".ai"), ...hook(`cat ${STYLE}`) });
    expect(shown(report.lines)).toEqual([expect.stringMatching(/^style: printed by hook /)]);
    expect(report.total).toBe(report.lines[0]?.tokens);
    const part = await main({ ...layout(".ai"), ...hook(`head -1 ${STYLE}`) });
    expect(part.total).toBe(0);
    expect(shown(part.linked)).toEqual([expect.stringMatching(/^style: .*, in part$/)]);
  });

  it("does not list a file that is in the context by an import", async () => {
    const report = await main({ ...layout(".ai"), "CLAUDE.md": `@${STYLE}\n` });
    expect(report.linked).toBeUndefined();
  });

  it("is for the tools that use the source only", async () => {
    const files = { "CLAUDE.md": `See ${STYLE}.\n`, "AGENTS.md": `See ${STYLE}.\n` };
    const codex = { ...used("[codex]"), ...files };
    expect((await main(codex)).linked).toBeUndefined();
    expect(shown((await main(codex, "codex")).linked)).toEqual(["style: linked from AGENTS.md"]);
  });

  it("says why there is none", async () => {
    const { harness } = await load(layout(".ai"));
    expect(await budgetReports(harness, {}, localCounter())).toEqual([]);
    expect(noBudgetReason(harness)).toContain("team");
    await expect(budgetReports(harness, { vendor: "team" }, localCounter())).rejects.toThrow(
      "custom source",
    );
  });

  it("tells of a name under usedBy that is not here", async () => {
    const { "AGENTS.md": _, ...files } = used("[codex, windsurf]");
    const { findings } = await load(files);
    const found = findings.filter((f) => f.code === "sources/nothing-matched");
    expect(found.map((f) => [f.level, f.source.range[0], f.message])).toEqual([
      ["info", 10, expect.stringContaining("codex, which has no files here")],
      ["info", 10, expect.stringContaining("windsurf, which is not one of")],
    ]);
  });
});

describe("the use of a custom source", () => {
  const sessions = (vendor: string, count: number, read?: string): TraceSession[] =>
    Array.from({ length: count }, (_, i) => {
      const base = {
        ts: "2026-12-01T10:00:00Z",
        sessionId: `${vendor}${i}`,
        agentPath: ["main"],
        vendor,
        origin: "observed" as const,
        refs: [],
      };
      return {
        vendor,
        sessionId: base.sessionId,
        events: [
          { ...base, type: "session.start" },
          ...(read
            ? [{ ...base, type: "tool.call", callId: "c", tool: "Read", paths: [read] }]
            : []),
        ] as TraceEvent[],
      };
    });
  const rows = (report: ReturnType<typeof coverageReport>) =>
    report.rows.filter((r) => r.vendor === "team").map((r) => [r.name, r.uses, r.observable]);
  const unused = (report: ReturnType<typeof coverageReport>) =>
    report.findings.filter((f) => f.code === "trace/never-used").map((f) => f.nodeId);

  it("lists components that no session opened", async () => {
    const { harness } = await load(layout(".ai"));
    const report = coverageReport(harness, sessions("claude-code", 5, AGENT));
    expect(rows(report)).toEqual([
      ["rev", 5, true],
      ["style", 0, true],
      ["lint", 0, true],
    ]);
    expect(unused(report)).toEqual(["team:instruction:project:style", "team:skill:project:lint"]);
    expect(report.vendorsWithoutSessions).toEqual([]);
  });

  it("looks only into the sessions of the tools that use it", async () => {
    const { harness } = await load(used("[codex]"));
    const other = coverageReport(harness, sessions("claude-code", 9));
    expect([rows(other), other.vendorsWithoutSessions]).toEqual([[], ["codex", "team"]]);
    const few = [...sessions("claude-code", 9), ...sessions("codex", 2)];
    expect(rows(coverageReport(harness, few))).toHaveLength(3);
    expect(unused(coverageReport(harness, few))).toEqual([]);
  });

  it("does not call unused what a hook prints or a vendor has a copy of", async () => {
    const { harness } = await load({
      ...layout(".ai"),
      ...hook(`cat ${STYLE}`),
      ".claude/skills/lint/SKILL.md": "---\nname: lint\ndescription: Checks.\n---\nx\n",
    });
    const report = coverageReport(harness, sessions("claude-code", 5));
    expect(rows(report)).toEqual([
      ["rev", 0, true],
      ["style", 0, false],
    ]);
    expect(unused(report)).not.toContain("team:instruction:project:style");
  });
});
