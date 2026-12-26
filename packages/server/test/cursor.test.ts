import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lint, lintConfig, localCounter } from "@daedalyze/engine";
import { afterEach, describe, expect, it } from "vitest";
import { budgetReports, HarnessService, loadHarness } from "../src/index.ts";

const bases: string[] = [];
afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

function repoOf(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-cursor-host-"));
  bases.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
const rule = (text: string) => `---\nalwaysApply: true\n---\n${text}\n`;

describe("Cursor", () => {
  it("tells what is in no file", async () => {
    const root = repoOf({ ".cursor/rules/a.mdc": rule("x"), "CLAUDE.md": "x\n" });
    const service = new HarnessService({ path: root, store: join(root, "dz.db") });
    try {
      const { vendors } = await service.initialize();
      expect(vendors.map((v) => [v.adapter, v.traces, v.notInFiles !== undefined])).toEqual([
        ["claude-code", true, false],
        ["cursor", false, true],
      ]);
    } finally {
      await service.close();
    }
  });

  it("works next to a harness of its own", async () => {
    const config =
      "sources:\n  - adapter: custom\n    id: team\n    root: .ai\n    usedBy: [cursor]\n    entities:\n      instruction:\n        files: ['*.md']\n";
    const root = repoOf({
      ".daedalyze/config.yaml": config,
      ".ai/style.md": "- Always use named exports.\n",
      ".cursor/rules/a.mdc": rule("Follow `.ai/style.md`."),
    });
    const harness = await loadHarness({ path: root });
    expect(harness.ir.vendors).toEqual(["cursor", "team"]);
    const [main] = await budgetReports(harness, { vendor: "cursor" }, localCounter());
    expect(main?.report.linked?.map((l) => `${l.name}: ${l.reason}`)).toEqual([
      "style: linked from .cursor/rules/a.mdc",
    ]);
  });

  it("counts its files once when a source describes them too", async () => {
    // How docs/custom-harness-examples.md told to do it before there was an adapter.
    const config =
      "sources:\n  - adapter: custom\n    id: cursor-files\n    root: .cursor\n    usedBy: [cursor]\n    entities:\n      instruction:\n        files: ['rules/**/*.mdc']\n";
    const root = repoOf({ ".daedalyze/config.yaml": config, ".cursor/rules/a.mdc": rule("x") });
    const { ir, config: read, diagnostics } = await loadHarness({ path: root });
    expect(ir.nodes.map((n) => n.id)).toEqual(["cursor:instruction:project:.cursor/rules/a.mdc"]);
    const found = lint(ir, lintConfig(read), diagnostics).map((f) => f.code);
    expect(found).toEqual(["sources/shared-files"]);
  });
});
