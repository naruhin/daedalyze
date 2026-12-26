import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as copilot from "@daedalyze/adapter-copilot-cli";
import { discoverRoots } from "@daedalyze/adapter-kit";
import { localCounter } from "@daedalyze/engine";
import type { TraceEvent } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import { bindSession, budgetReports, coverageReport, loadHarness } from "../src/index.ts";

const bases: string[] = [];
afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

function repoOf(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-copilot-host-"));
  bases.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
const ids = (parts: readonly { adapter: { id: string } }[]) => parts.map((p) => p.adapter.id);

describe("Copilot CLI next to other tools", () => {
  const shared = { "CLAUDE.md": "- Never x\n@gone.md\n" };

  it("stands apart when it only reads their files, and has a budget on request", async () => {
    const harness = await loadHarness({ path: repoOf(shared) });
    expect(ids(harness.parts)).toEqual(["claude-code"]);
    expect(ids(harness.apart)).toEqual(["copilot-cli", "cursor"]);
    expect(harness.ir.vendors).toEqual(["claude-code"]);
    expect(harness.diagnostics.map((d) => d.vendor)).toEqual(["claude-code"]);

    const counter = localCounter();
    const all = await budgetReports(harness, {}, counter);
    expect(all.map((r) => r.vendor)).toEqual(["claude-code"]);
    const [asked] = await budgetReports(harness, { vendor: "copilot-cli" }, counter);
    expect(asked?.report.lines.map((l) => l.file)).toEqual(["CLAUDE.md"]);
  });

  it("belongs to the harness once a file is written for it", async () => {
    const files = { ...shared, ".github/copilot-instructions.md": "- Never y\n" };
    const harness = await loadHarness({ path: repoOf(files) });
    expect(ids(harness.parts)).toEqual(["claude-code", "copilot-cli"]);
    expect(ids(harness.apart)).toEqual(["cursor"]);
  });

  it("belongs to the harness when the config names it", async () => {
    const config =
      "sources:\n  - adapter: custom\n    id: mine\n    root: ai\n    usedBy: [copilot-cli]\n    entities:\n      agent:\n        files: ['*.md']\n";
    const files = { ...shared, "ai/a.md": "x\n", ".daedalyze/config.yaml": config };
    const harness = await loadHarness({ path: repoOf(files) });
    expect(ids(harness.parts)).toContain("copilot-cli");
    expect(harness.diagnostics.filter((d) => d.message.includes("usedBy"))).toEqual([]);
  });
});

it("finds roots by what is in .github, not by the directory itself", async () => {
  const root = repoOf({
    ".github/workflows/ci.yml": "x",
    "packages/web/.github/copilot-instructions.md": "x",
    "packages/api/.github/workflows/ci.yml": "x",
  });
  expect(await discoverRoots({ root })).toEqual(["packages/web"]);
});

describe("sessions of Copilot CLI", () => {
  const recorded = join(
    fileURLToPath(new URL(".", import.meta.url)),
    "../../../fixtures/traces/copilot-cli/project/11111111-1111-4111-8111-111111111111/events.jsonl",
  );
  /** The recorded session, as if it had run in the repository. */
  async function sessionIn(root: string): Promise<TraceEvent[]> {
    const [source] = await copilot.traceSources({ root: "/" }, { from: recorded });
    if (!source) throw new Error("no session");
    const here = root.replace(/\\/g, "/");
    const events: TraceEvent[] = [];
    for await (const event of copilot.importTrace(source))
      events.push(JSON.parse(JSON.stringify(event).replaceAll("/work/shop", here)));
    return events;
  }
  const skill = "---\nname: release\ndescription: d\n---\nx\n";
  const own = {
    ".github/skills/release/SKILL.md": skill,
    ".claude/commands/ship.md": "---\ndescription: d\n---\nx\n",
    ".github/agents/team/reviewer.agent.md": "---\nname: Team Reviewer\ndescription: d\n---\nx\n",
    ".github/instructions/api.instructions.md": '---\napplyTo: "src/api/**"\n---\n- x\n',
    "src/web/AGENTS.md": "- y\n",
    ".mcp.json": '{"mcpServers":{"tracker":{"command":"node"}}}',
    ".github/hooks/a.json": JSON.stringify({
      version: 1,
      hooks: {
        sessionStart: [{ bash: "start" }],
        preToolUse: [
          { matcher: "bash", bash: "pre-bash" },
          { matcher: "ba", bash: "pre-part" },
        ],
        SubagentStart: [{ matcher: "explore", command: "sub-explore" }],
      },
    }),
    ".github/hooks/off.json": JSON.stringify({
      version: 1,
      disableAllHooks: true,
      hooks: { preToolUse: [{ matcher: "bash", bash: "pre-off" }] },
    }),
    ".claude/settings.json": JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "pre-edit" }] }],
        PostToolUse: [
          { matcher: "Edit", hooks: [{ type: "command", command: "post-edit" }] },
          { matcher: "**", hooks: [{ type: "command", command: "post-any" }] },
        ],
        Stop: [{ hooks: [{ type: "command", command: "stop" }] }],
        UserPromptSubmit: [{ hooks: [{ type: "command", command: "prompt" }] }],
      },
    }),
  };

  it("finds the components by name, and hooks by event and matcher", async () => {
    const root = repoOf(own);
    const harness = await loadHarness({ path: root });
    const events = await sessionIn(root);
    const report = coverageReport(harness, [{ vendor: "copilot-cli", sessionId: "1", events }]);
    const rows = report.rows.filter((r) => r.vendor === "copilot-cli" && r.kind !== "instruction");
    const commands = new Map(
      harness.ir.nodes.flatMap((n) =>
        n.kind === "hook" && n.handler.type === "command" ? [[n.id, n.handler.command]] : [],
      ),
    );
    const uses = Object.fromEntries(rows.map((r) => [commands.get(r.nodeId) ?? r.name, r.uses]));
    expect(uses).toEqual({
      release: 1,
      ship: 1,
      "Team Reviewer": 2,
      tracker: 3,
      start: 2,
      prompt: 5,
      stop: 5,
      "sub-explore": 1,
      "pre-bash": 5,
      "pre-part": 0,
      "pre-off": 0,
      // Two calls made at once: `edit` and `create` are Edit and Write there.
      "pre-edit": 2,
      // After a tool Copilot does not know the names of Claude Code.
      "post-edit": 0,
      "post-any": expect.any(Number),
    });
    // An event that fits no matcher is no missing hook; one without any hook is.
    expect(report.unbound.map((u) => [u.kind, u.name])).toEqual([["hook", "sessionEnd"]]);
  });

  it("does not call the files of other tools missing when Copilot stands apart", async () => {
    const root = repoOf({ "CLAUDE.md": "x\n", ".claude/skills/release/SKILL.md": skill });
    const harness = await loadHarness({ path: root });
    expect(ids(harness.apart)).toEqual(["copilot-cli", "cursor"]);
    const events = await sessionIn(root);
    const report = coverageReport(harness, [{ vendor: "copilot-cli", sessionId: "1", events }]);
    expect(report.unbound.map((u) => u.name)).not.toContain("release");
    expect(report.unbound.map((u) => u.name)).toContain("ship");
    expect(report.rows.filter((r) => r.vendor === "copilot-cli")).toEqual([]);
    expect(report.vendorsWithoutComponents).toEqual(["copilot-cli"]);
    const known = new Set(harness.ir.nodes.map((n) => n.id));
    const bound = bindSession(harness, events);
    expect(bound.unbound.map((u) => u.name)).not.toContain("release");
    expect(bound.events.flatMap((e) => e.refs).filter((id) => !known.has(id))).toEqual([]);
  });
});
