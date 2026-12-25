import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { discoverRoots } from "@daedalyze/adapter-kit";
import { localCounter } from "@daedalyze/engine";
import { afterEach, describe, expect, it } from "vitest";
import { budgetReports, loadHarness } from "../src/index.ts";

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
    expect(ids(harness.apart)).toEqual(["copilot-cli"]);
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
    expect(harness.apart).toEqual([]);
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
