import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { IRPatchOp } from "@daedalyze/adapter-kit";
import { unifiedDiff } from "@daedalyze/runner";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  dispatch,
  type EditPreview,
  type EditResult,
  ErrorCodes,
  HarnessService,
} from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic/repo");
let repo = "";
let service: HarnessService;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "dz-edit-"));
  cpSync(fixture, repo, { recursive: true });
  service = new HarnessService({ path: repo, store: ":memory:", runStore: ":memory:" });
});
afterEach(async () => {
  await service.close();
  rmSync(repo, { recursive: true, force: true });
});

const context = { signal: new AbortController().signal, notify: () => {} };
const call = (method: string, params: unknown) => dispatch(service, method, params, context);
const preview = async (...ops: IRPatchOp[]): Promise<EditPreview> => {
  const result = (await call("edit/preview", { ops })) as EditResult;
  if ("refused" in result) throw new Error(JSON.stringify(result.refused));
  return result.preview;
};
const agent = "claude-code:agent:project:code-reviewer";
const FILE = ".claude/agents/code-reviewer.md";
const read = (file: string) => readFileSync(join(repo, file), "utf8");
const setModel = (value: string): IRPatchOp => ({
  op: "setField",
  id: agent,
  field: "model",
  value,
});

describe("create/plan", () => {
  it("gives a patch for the vendors of the repository, which the preview takes", async () => {
    expect((await service.initialize()).creates).toEqual([
      { vendor: "claude-code", here: true },
      { vendor: "codex", here: true },
      { vendor: "copilot-cli", here: false },
    ]);
    const fields = { description: "Deploys the service. Use when asked to release it." };
    const plan = await call("create/plan", { kind: "skill", name: "deploy", fields });
    expect(plan).toMatchObject({ vendors: ["claude-code", "codex"], notes: [], starter: true });
    const { patch } = plan as { patch: { ops: IRPatchOp[] } };
    const p = await preview(...patch.ops);
    expect(p.components.added.map((c) => c.id)).toEqual([
      "claude-code:skill:project:deploy",
      "codex:skill:project:deploy",
    ]);
  });

  it("refuses what cannot be created", async () => {
    await expect(call("create/plan", { kind: "hook", name: "x" })).rejects.toThrow();
    expect(await call("create/plan", { kind: "skill", name: "x" })).toMatchObject({
      refused: [{ vendor: "claude-code" }, { vendor: "codex" }],
      accepted: [],
    });
  });
});

describe("init/plan", () => {
  const init = { blueprint: "chain", vendors: ["claude-code", "codex"] };

  it("says what a workflow is, and writes it with its scenarios by the id of the preview", async () => {
    expect((await service.initialize()).blueprints).toMatchObject([
      {
        name: "chain",
        order: "chain",
        skill: "feature-chain",
        agents: [{ readOnly: true }, {}, {}],
      },
      { name: "evaluator", order: "loop", skill: "refine-loop" },
    ]);
    const plan = await call("init/plan", init);
    expect(plan).toMatchObject({ vendors: init.vendors, start: "feature-chain", dataset: "chain" });
    expect(plan).not.toHaveProperty("change");
    const { losses, asked, held } = plan as { losses: object[]; asked: string[]; held: string[] };
    expect(losses).toMatchObject([{ vendor: "codex" }, { vendor: "codex" }]);
    expect(held[0]).toContain("claude-code: no tool to change files");
    expect(asked.length).toBeGreaterThan(0);

    const { preview: shown } = (await call("edit/preview", { init })) as { preview: EditPreview };
    const files = shown.files.map((f) => f.file);
    expect(files).toContain(".claude/agents/chain-planner.md");
    expect(files).toContain(".daedalyze/scenarios/chain/leaves-a-question-alone.yaml");
    await expect(call("edit/apply", { init, id: "0".repeat(64) })).rejects.toMatchObject({
      code: ErrorCodes.Stale,
    });
    const written = (await call("edit/apply", { init, id: shown.id })) as { files: string[] };
    expect(written.files.sort()).toEqual(files.sort());
    // Done already: the same question changes nothing.
    expect(await call("edit/preview", { init })).toMatchObject({ preview: { files: [] } });
  });

  it("takes no contents from the client, and says why something cannot be made", async () => {
    const scenarios = [{ file: ".daedalyze/scenarios/x.yaml", text: "prompt: x" }];
    await expect(call("edit/preview", { init, scenarios })).rejects.toThrow();
    await expect(call("edit/preview", { init, ops: [] })).rejects.toThrow();
    await expect(call("init/plan", { blueprint: "constructor" })).rejects.toThrow();
    const refused = [{ reason: expect.stringContaining("no harness for grok") }];
    const other = { blueprint: "chain", vendors: ["grok"] };
    expect(await call("init/plan", other)).toEqual({ refused });
    expect(await call("edit/preview", { init: other })).toMatchObject({ refused });
  });
});

describe("edit/preview", () => {
  it("foresees findings, tokens and components, which come true", async () => {
    const op: IRPatchOp = { op: "setField", id: agent, field: "description", value: "Reviews" };
    const before = await service.findings();
    const contexts = (await service.contextList()).contexts;
    const p = await preview(op);
    // Its counterpart in Codex keeps the old description.
    expect(p.findings.added.map((f) => f.code).sort()).toEqual([
      "drift/diverged",
      "triggers/short-description",
    ]);
    expect(p.budget.contexts).toMatchObject([{ vendor: "claude-code", agent: null }]);
    expect(p.budget.contexts[0]?.delta).toBeLessThan(0);
    expect(await service.findings()).toEqual(before);

    const seen: string[] = [];
    service.onChanged(({ reason }) => seen.push(reason));
    expect(await call("edit/apply", { ops: [op], id: p.id })).toEqual({ files: [FILE] });
    expect(seen).toEqual(["reload"]);
    const codes = (await service.findings()).findings.map((f) => f.code);
    expect(codes).toContain("triggers/short-description");
    const now = (await service.contextList()).contexts;
    expect((now[0]?.total ?? 0) - (contexts[0]?.total ?? 0)).toBe(p.budget.contexts[0]?.delta);
  });

  it("edits files of two vendors at once, but not one file for both", async () => {
    const codex = "codex:agent:project:reviewer";
    const p = await preview(setModel("opus"), {
      op: "setField",
      id: codex,
      field: "model",
      value: "x",
    });
    expect(p.files.map((f) => f.file).sort()).toEqual([FILE, ".codex/agents/reviewer.toml"]);

    rmSync(join(repo, "CLAUDE.md"));
    const { nodes } = await new HarnessService({ path: repo, store: ":memory:" }).ir({
      rules: true,
    });
    const ids = nodes
      .filter((n) => n.kind === "rule" && n.id.includes(":AGENTS.md#"))
      .map((n) => n.id);
    expect(new Set(ids.map((id) => id.split(":")[0]))).toEqual(new Set(["claude-code", "codex"]));
    const ops = ids.map((id): IRPatchOp => ({ op: "remove", id }));
    expect(await call("edit/preview", { ops })).toMatchObject({
      refused: expect.arrayContaining([
        { op: expect.any(Number), reason: expect.stringContaining("in the same patch") },
      ]),
    });
  });

  it("names every operation that is refused by its place in the patch", async () => {
    const ops = [
      setModel("opus"),
      { op: "remove", id: "nobody" },
      { op: "setField", id: "codex:agent:project:reviewer", field: "tools", value: ["x"] },
    ];
    const result = (await call("edit/preview", { ops })) as { refused: { op: number }[] };
    expect(result.refused.map((r) => r.op)).toEqual([1, 2]);
  });
});

describe("edit/apply", () => {
  it("writes nothing for another id, another patch or changed files", async () => {
    const p = await preview(setModel("opus"));
    const before = read(FILE);
    const stale = { code: ErrorCodes.Stale };
    const apply = (op: IRPatchOp, id: string) => call("edit/apply", { ops: [op], id });
    await expect(apply(setModel("opus"), "0".repeat(64))).rejects.toMatchObject(stale);
    await expect(apply(setModel("haiku"), p.id)).rejects.toMatchObject(stale);
    writeFileSync(join(repo, FILE), `${before}More.\n`);
    await expect(apply(setModel("opus"), p.id)).rejects.toMatchObject(stale);
    expect(read(FILE)).toBe(`${before}More.\n`);
    writeFileSync(join(repo, FILE), before);

    // Of two calls at once one writes; for the other the files are not the same any more.
    const both = await Promise.allSettled([1, 2].map(() => apply(setModel("opus"), p.id)));
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(read(FILE)).toBe(before.replace("model: sonnet", "model: opus"));
  });

  it("refuses malformed patches", async () => {
    const invalid = { code: ErrorCodes.InvalidParams };
    const id = "0".repeat(64);
    for (const ops of [
      [],
      [{ op: "zap" }],
      [{ op: "remove", id: agent, more: 1 }],
      [{ op: "setField", id: agent, field: "color", value: "x" }],
      [{ op: "create", vendor: "codex", kind: "hook", layer: "project", name: "x", text: "x" }],
      [{ op: "create", vendor: "codex", kind: "skill", layer: "user", name: "x", text: "x" }],
    ])
      await expect(call("edit/apply", { ops, id }), JSON.stringify(ops)).rejects.toMatchObject(
        invalid,
      );
    await expect(call("edit/apply", { ops: [setModel("x")], id: "x" })).rejects.toMatchObject(
      invalid,
    );
    await expect(call("edit/apply", { ops: [setModel("x")] })).rejects.toMatchObject(invalid);
  });
});

describe("unified diff", () => {
  const n = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => `${from + i}\n`).join("");

  it("shows hunks with three lines around, as git does", () => {
    const before = n(1, 30);
    const after = before.replace("5\n", "five\nand\n").replace("\n25\n", "\n");
    expect(unifiedDiff("f", before, after)).toBe(
      [
        "--- a/f",
        "+++ b/f",
        "@@ -2,7 +2,8 @@",
        " 2\n 3\n 4\n-5\n+five\n+and\n 6\n 7\n 8",
        "@@ -22,7 +23,6 @@",
        " 22\n 23\n 24\n-25\n 26\n 27\n 28\n",
      ].join("\n"),
    );
  });

  it("shows new and deleted files, and a missing last newline", () => {
    expect(unifiedDiff("f", null, "a\n")).toBe("--- /dev/null\n+++ b/f\n@@ -0,0 +1,1 @@\n+a\n");
    expect(unifiedDiff("f", "a\n", null)).toBe("--- a/f\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-a\n");
    expect(unifiedDiff("f", "a", "a\n")).toBe(
      "--- a/f\n+++ b/f\n@@ -1,1 +1,1 @@\n-a\n\\ No newline at end of file\n+a\n",
    );
  });
});
