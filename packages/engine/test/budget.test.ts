import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DaedalyzeConfig, defaultResolveContext } from "@daedalyze/adapter-kit";
import { HarnessIR } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import {
  anthropicCounter,
  budgetConfig,
  CachedCounter,
  computeBudget,
  localCounter,
  nodeText,
  SourceReader,
  type TokenCounter,
  truncateText,
  withTokens,
} from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const basic = { root: join(fixtures, "basic/repo") };
// Golden IR is data: the engine never imports a concrete adapter.
const golden = HarnessIR.parse(
  JSON.parse(readFileSync(join(fixtures, "basic/expected/claude-code.ir.json"), "utf8")),
);

/** One token per whitespace-separated word, and a call log. */
function wordCounter(): TokenCounter & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    method: "local",
    id: "words",
    calls,
    async count(texts) {
      calls.push([...texts]);
      return texts.map((t) => t.split(/\s+/).filter(Boolean).length);
    },
  };
}

describe("localCounter", () => {
  it("counts with o200k_base and gives 0 for empty text", async () => {
    const [hello, empty, long] = await localCounter().count([
      "hello world",
      "",
      "word ".repeat(100),
    ]);
    expect(hello).toBe(2);
    expect(empty).toBe(0);
    expect(long).toBeGreaterThanOrEqual(100);
  });
});

describe("anthropicCounter", () => {
  it("subtracts the message wrapper overhead measured once", async () => {
    const sent: string[] = [];
    const client = {
      messages: {
        countTokens: async (params: { model: string; messages: { content: string }[] }) => {
          const text = params.messages[0]?.content ?? "";
          sent.push(text);
          expect(params.model).toBe("claude-opus-5-5");
          return { input_tokens: 7 + text.split(" ").length };
        },
      },
    } as unknown as NonNullable<Parameters<typeof anthropicCounter>[0]>["client"];
    const counter = anthropicCounter({ client });
    expect(counter).toMatchObject({ method: "api", id: "anthropic:claude-opus-5-5" });
    expect(await counter.count(["a b c", "", "d"])).toEqual([3, 0, 1]);
    expect(await counter.count(["e f"])).toEqual([2]);
    expect(sent.filter((t) => t === ".")).toHaveLength(1);
  });
});

describe("CachedCounter", () => {
  it("asks the inner counter once per distinct text and persists to a file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dz-tokens-"));
    try {
      const file = join(dir, "cache/tokens.json");
      const inner = wordCounter();
      const cached = new CachedCounter(inner, file);
      expect(await cached.count(["a b", "c", "a b"])).toEqual([2, 1, 2]);
      expect(await cached.count(["c", "d e f"])).toEqual([1, 3]);
      expect(inner.calls).toEqual([["a b", "c"], ["d e f"]]);
      await cached.save();

      const again = wordCounter();
      expect(await new CachedCounter(again, file).count(["a b", "d e f"])).toEqual([2, 3]);
      expect(again.calls).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("nodeText", () => {
  const reader = new SourceReader(basic);
  const node = (id: string) => {
    const found = golden.nodes.find((n) => n.id === id);
    if (!found) throw new Error(id);
    return found;
  };

  it("lists skills by name and description, and drops frontmatter from bodies", async () => {
    const skill = node("claude-code:skill:project:security-checklist");
    expect(await nodeText(skill, "metadata", reader)).toMatch(/^security-checklist: /);
    const full = await nodeText(skill, "full", reader);
    expect(full).not.toMatch(/^---/);
    expect(full?.length).toBeGreaterThan(0);
  });

  it("lists a rule by its description, and drops its header from the text", async () => {
    const cursor = new SourceReader({ root: join(fixtures, "cursor/repo") });
    const { nodes } = HarnessIR.parse(
      JSON.parse(readFileSync(join(fixtures, "cursor/expected/cursor.ir.json"), "utf8")),
    );
    const rule = nodes.find((n) => n.kind === "instruction" && n.name.endsWith("migrations.mdc"));
    if (!rule) throw new Error("no rule");
    expect(await nodeText(rule, "metadata", cursor)).toMatch(/: Database migrations: how/);
    expect(await nodeText(rule, "full", cursor)).not.toContain("alwaysApply");
  });

  it("knows nothing about MCP tool schemas or hooks", async () => {
    const server = golden.nodes.find((n) => n.kind === "mcpServer");
    const hook = golden.nodes.find((n) => n.kind === "hook");
    expect(server && (await nodeText(server, "full", reader))).toBeNull();
    expect(hook && (await nodeText(hook, "full", reader))).toBeNull();
  });
});

describe("computeBudget", () => {
  it("counts every item of the session-start context and sums by kind", async () => {
    const report = await computeBudget(
      golden,
      defaultResolveContext,
      { phase: "session-start" },
      {
        repo: basic,
        counter: wordCounter(),
      },
    );
    expect(report.counter).toEqual({ method: "local", id: "words" });
    const instruction = report.lines.find(
      (l) => l.nodeId === "claude-code:instruction:project:CLAUDE.md",
    );
    expect(instruction?.tokens).toBeGreaterThan(20);
    expect(report.unknown).toEqual(
      report.lines.filter((l) => l.kind === "mcpServer").map((l) => l.nodeId),
    );
    expect(report.unknown.length).toBeGreaterThan(0);
    const sum = Object.values(report.byKind).reduce((a, b) => a + (b ?? 0), 0);
    expect(sum).toBe(report.total);
    expect(report.findings).toEqual([]);
  });

  it("gives a share and a place to what has a size", async () => {
    const at = { phase: "session-start" } as const;
    const report = async (sizes: number[]) => {
      const counter = { ...wordCounter(), count: async () => sizes };
      return computeBudget(golden, defaultResolveContext, at, { repo: basic, counter });
    };
    const scale = ({ lines }: Awaited<ReturnType<typeof report>>) =>
      lines.map((l) => [l.tokens, l.share, l.rank]);
    const known = (await report([])).lines.filter((l) => l.tokens !== null).length;
    expect(known).toBe(4);
    const rows = scale(await report([10, 20, 10, 0]));
    // Two of one size have one place, and the next has the fourth.
    expect(rows).toContainEqual([20, 0.5, 1]);
    expect(rows.filter(([tokens]) => tokens === 10)).toEqual([
      [10, 0.25, 2],
      [10, 0.25, 2],
    ]);
    expect(rows).toContainEqual([0, 0, 4]);
    expect(rows).toContainEqual([null, undefined, undefined]);
    // Of nothing there are no shares.
    expect(scale(await report([0, 0, 0, 0])).every(([, share]) => share === undefined)).toBe(true);
  });

  it("reports warn and fail thresholds from the config", async () => {
    const run = (budgets: unknown) =>
      computeBudget(
        golden,
        defaultResolveContext,
        { phase: "session-start" },
        {
          repo: basic,
          counter: wordCounter(),
          budgets: budgetConfig(DaedalyzeConfig.parse({ budgets })),
        },
      );
    const warn = await run({ always_loaded_tokens: { warn: 10, fail: 100000 } });
    expect(warn.findings.map((f) => [f.code, f.level, f.threshold])).toEqual([
      ["budget/always-loaded", "warn", 10],
    ]);
    const fail = await run({ always_loaded_tokens: { warn: 1, fail: 5 } });
    expect(fail.findings.map((f) => f.level)).toEqual(["error"]);
    expect(() =>
      budgetConfig(DaedalyzeConfig.parse({ budgets: { always_loaded_tokens: { wran: 1 } } })),
    ).toThrow(/budgets/);
  });
});

describe("withTokens", () => {
  it("sets tokens on content nodes only", async () => {
    const ir = await withTokens(golden, { repo: basic, counter: wordCounter() });
    const byKind = (kind: string) => ir.nodes.filter((n) => n.kind === kind);
    expect(byKind("instruction").every((n) => (n.tokens?.count ?? 0) > 0)).toBe(true);
    expect(byKind("rule").every((n) => n.tokens?.method === "local")).toBe(true);
    expect(byKind("hook").every((n) => n.tokens === undefined)).toBe(true);
    expect(HarnessIR.safeParse(ir).success).toBe(true);
  });
});

describe("vendor limits in the budget", () => {
  it("truncates by characters and by bytes without splitting a character", () => {
    expect(truncateText("abcdef", { unit: "chars", max: 3 })).toBe("abc");
    expect(truncateText("abc", undefined)).toBe("abc");
    expect(truncateText("aяb", { unit: "bytes", max: 2 })).toBe("a");
    expect(truncateText("aяb", { unit: "bytes", max: 3 })).toBe("aя");
  });

  it("counts truncated text and leaves name-only MCP servers unknown", async () => {
    const counter = wordCounter();
    const resolve = () => [
      {
        nodeId: "claude-code:instruction:project:CLAUDE.md",
        part: "full" as const,
        truncate: { unit: "chars" as const, max: 16 },
        reason: "test",
        origin: "computed" as const,
      },
      {
        nodeId: "claude-code:mcpServer:project:tracker",
        part: "name" as const,
        reason: "test",
        origin: "computed" as const,
      },
    ];
    const report = await computeBudget(
      golden,
      resolve,
      { phase: "session-start" },
      { repo: basic, counter },
    );
    expect(counter.calls).toEqual([["# Billing servic"]]);
    expect(report.unknown).toEqual(["claude-code:mcpServer:project:tracker"]);
  });
});
