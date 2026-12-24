import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DaedalyzeConfig } from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import { afterAll, describe, expect, it } from "vitest";
import {
  HarnessService,
  hintConfig,
  loadHarness,
  type StructureAgent,
  type StructureItem,
} from "../src/index.ts";
import { DEFAULT_HINTS, type HintLimits, LiveModel } from "../src/live-model.ts";
import { modelStructure } from "../src/session-hints.ts";

const tmp = mkdtempSync(join(tmpdir(), "dz-hints-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const parse = (hints?: unknown) =>
  hintConfig(DaedalyzeConfig.parse(hints === undefined ? {} : { hints }));

describe("hints in the config", () => {
  it("are the defaults without a section, and keep what is left out", () => {
    expect(parse()).toEqual(DEFAULT_HINTS);
    expect(parse(null)).toEqual(DEFAULT_HINTS);
    expect(parse({ reread: 5, heavy: { share: 0.5 }, hook_blocks: { count: 1 } })).toEqual({
      ...DEFAULT_HINTS,
      reread: 5,
      heavy: { tokens: 20_000, share: 0.5 },
      hookBlocks: { count: 1, share: 0.5 },
    });
  });

  it("can be switched off one by one", () => {
    expect(parse({ denied: "off", heavy: false, hook_blocks: "off", refilled: "off" })).toEqual({
      ...DEFAULT_HINTS,
      denied: false,
      heavy: false,
      hookBlocks: false,
      refilled: false,
    });
  });

  it.each([
    [{ heavy: { share: 20 } }, "hints.heavy.share: "],
    [{ heavy: { tokens: "many" } }, "hints.heavy.tokens: "],
    [{ heavy: { size: 1 } }, "hints.heavy: "],
    [{ reread: 1 }, "hints.reread: "],
    [{ stuck: true }, "hints.stuck: "],
    [{ rereed: 4 }, 'hints: Unrecognized key: "rereed"'],
    [{ rereed: "off" }, 'hints: Unrecognized key: "rereed"'],
    ["off", "hints: "],
  ])("names the path of a wrong one: %j", (hints, path) => {
    expect(() => parse(hints)).toThrow(`.daedalyze/config.yaml: ${path}`);
  });
});

describe("hints of a session", () => {
  const at = (n: number) => new Date(Date.parse("2026-12-01T10:00:00Z") + n * 1000).toISOString();
  const events = (): TraceEvent[] => {
    const base = { sessionId: "s1", vendor: "claude-code", agentPath: ["main"], refs: [] };
    const out: unknown[] = [];
    // Three replies, each with the same failing call; the last results fill the context.
    for (let i = 0; i < 3; i++) {
      out.push(
        {
          ...base,
          type: "model.call",
          ts: at(i * 10),
          model: "m",
          inputTokens: 1000,
          outputTokens: 5,
        },
        {
          ...base,
          type: "tool.call",
          ts: at(i * 10 + 1),
          callId: `c${i}`,
          tool: "Bash",
          inputDigest: "d",
        },
        {
          ...base,
          type: "tool.result",
          ts: at(i * 10 + 2),
          callId: `c${i}`,
          status: "error",
          resultBytes: 90,
        },
      );
    }
    out.push(
      { ...base, type: "model.call", ts: at(40), model: "m", inputTokens: 1100, outputTokens: 5 },
      { ...base, type: "tool.call", ts: at(41), callId: "big", tool: "Read", inputDigest: "e" },
      {
        ...base,
        type: "tool.result",
        ts: at(42),
        callId: "big",
        status: "ok",
        resultBytes: 90_000,
      },
      { ...base, type: "model.call", ts: at(43), model: "m", inputTokens: 31_100, outputTokens: 5 },
    );
    return out as TraceEvent[];
  };
  const kinds = (change?: Partial<HintLimits>) => {
    const hints = change ? { hints: { ...DEFAULT_HINTS, ...change } } : {};
    const model = new LiveModel({ agents: [], items: [], links: [], ...hints }, "claude-code");
    model.fold(events().map((event, seq) => ({ seq, event })));
    return model.hints.list.map((h) => h.kind);
  };

  it("follow the thresholds", () => {
    expect(kinds()).toEqual(["same-failure", "stuck", "heavy"]);
    expect(kinds({ sameFailure: 4, heavy: { tokens: 50_000, share: 0.2 } })).toEqual(["stuck"]);
    expect(kinds({ sameFailure: false, stuck: false })).toEqual(["heavy"]);
    expect(kinds({ heavy: false })).toEqual(["same-failure", "stuck"]);
  });

  it("reach the UI with the structure, and a wrong threshold is an error", async () => {
    const root = join(tmp, "repo");
    mkdirSync(join(root, ".daedalyze"), { recursive: true });
    writeFileSync(join(root, "CLAUDE.md"), "# Project\n");
    const structure = async (config?: string) => {
      if (config) writeFileSync(join(root, ".daedalyze/config.yaml"), config);
      const service = new HarnessService({ path: root, store: ":memory:", runStore: ":memory:" });
      try {
        return await service.structure();
      } finally {
        await service.close();
      }
    };
    expect(await structure()).not.toHaveProperty("hints");
    expect((await structure("hints:\n  stuck: 5\n  denied: off\n")).hints).toEqual({
      ...DEFAULT_HINTS,
      stuck: 5,
      denied: false,
    });
    await expect(structure("hints:\n  heavy: { share: 7 }\n")).rejects.toThrow("hints.heavy.share");
  });

  it.each(["basic", "custom-spec", "managed", "workspace"])(
    "are counted on the components the UI has: %s",
    async (name) => {
      const root = join(
        fileURLToPath(new URL("../../../fixtures/", import.meta.url)),
        name,
        "repo",
      );
      const service = new HarnessService({ path: root, store: ":memory:", runStore: ":memory:" });
      try {
        const full = await service.structure();
        const own = modelStructure(await loadHarness({ path: root }));
        const agent = (a: StructureAgent) => `${a.key} ${a.vendor} ${a.agent} ${a.nodeId}`;
        const item = (i: StructureItem) =>
          `${i.nodeId} ${i.kind} ${i.name} ${i.event} ${i.matcher}`;
        expect(own.agents.map(agent).sort()).toEqual(full.agents.map(agent).sort());
        expect(own.items.map(item).sort()).toEqual(full.items.map(item).sort());
      } finally {
        await service.close();
      }
    },
  );
});
