import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { lint, lintConfig, localCounter } from "@daedalyze/engine";
import { describe, expect, it } from "vitest";
import { budgetReports, driftReport, loadHarness } from "../src/host.ts";

const top = fileURLToPath(new URL("../../..", import.meta.url));
const examples = join(top, "fixtures", "custom-examples");
const names = readdirSync(examples);

const load = (name: string) => {
  const home = join(examples, name, "home");
  // Without files of its own the home directory is one that is not there.
  return loadHarness({ path: join(examples, name, "repo"), home, user: existsSync(home) });
};

/** Components each example describes. */
const FOUND: Record<string, string[]> = {
  "generated-copies": ["agent:project:reviewer", "skill:project:release-notes"],
  "home-directory": ["agent:user:reviewer", "instruction:user:style"],
  monorepo: [
    "agent:project:apps/api/.ai/agents/reviewer",
    "agent:project:apps/web/.ai/agents/reviewer",
    "instruction:project:style",
  ],
  "neutral-directory": [
    "agent:project:reviewer",
    "instruction:project:style",
    "skill:project:release-notes",
  ],
  "one-file": [
    "agent:project:reviewer",
    "hook:project:preToolUse:Bash:0",
    "mcpServer:project:tickets",
    "skill:project:release-notes",
  ],
  "printed-by-a-hook": ["instruction:project:style"],
  "prompts-with-an-index": ["command:project:explain", "document:project:words-of-the-domain"],
  "tool-without-an-adapter": ["instruction:project:style"],
};

describe("examples of docs/custom-harness-examples.md", () => {
  it("are the ones of the fixtures, with the same configs", () => {
    const text = readFileSync(join(top, "docs", "custom-harness-examples.md"), "utf8");
    const written = Object.fromEntries(
      [...text.matchAll(/```yaml\n# (\S+)\n([\s\S]*?)```/g)].map((m) => [m[1], m[2]]),
    );
    const files = names.map((name) => [
      name,
      readFileSync(join(examples, name, "repo", ".daedalyze", "config.yaml"), "utf8"),
    ]);
    expect(written).toEqual(Object.fromEntries(files));
  });

  it.each(names)("%s finds its components, and lint has nothing to correct", async (name) => {
    const { ir, config, diagnostics } = await load(name);
    const known = ["claude-code", "codex"];
    const found = ir.nodes
      .filter((n) => !known.includes(n.vendor) && n.kind !== "rule")
      .map((n) => n.id.slice(n.vendor.length + 1));
    expect(found.sort()).toEqual(FOUND[name]);
    const findings = lint(ir, lintConfig(config), diagnostics).map((f) => `${f.level} ${f.code}`);
    // That nothing is counted for a tool without an adapter is said, not corrected.
    expect(findings).toEqual(
      name === "tool-without-an-adapter" ? ["info sources/nothing-matched"] : [],
    );
  });

  it("generated-copies are the same as their source", async () => {
    const { items } = await driftReport(await load("generated-copies"));
    const same = items.filter((item) => item.sides.length === 2);
    expect(same.map((item) => item.status)).toEqual(["same", "same"]);
  });

  it("printed-by-a-hook is in the context at start", async () => {
    const harness = await load("printed-by-a-hook");
    const [main] = await budgetReports(harness, { vendor: "claude-code" }, localCounter());
    expect(main?.report.lines.map((line) => line.nodeId)).toContain(
      "team:instruction:project:style",
    );
  });
});
