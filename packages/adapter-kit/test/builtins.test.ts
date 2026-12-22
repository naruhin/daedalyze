import { describe, expect, it } from "vitest";
import { compareVersions, hookLogGap, isBuiltin, type TraceGaps } from "../src/index.ts";

describe("built-in names", () => {
  it("compares dotted versions numerically", () => {
    expect(compareVersions("2.1.10", "2.1.9")).toBeGreaterThan(0);
    expect(compareVersions("2.1.0", "2.1")).toBe(0);
    expect(compareVersions("1.0.128", "2.0.0")).toBeLessThan(0);
    expect(compareVersions("2.0.0-beta.1", "2.0.0")).toBe(0);
  });

  it("matches names, prefixes and version ranges", () => {
    const list = [
      "init",
      "claude_ai_*",
      { name: "dataviz", since: "2.1.100" },
      { name: "pr-comments", until: "2.1.0" },
    ];
    expect(isBuiltin("init", list, "1.0.0")).toBe(true);
    expect(isBuiltin("claude_ai_Gmail", list)).toBe(true);
    expect(isBuiltin("dataviz", list, "2.1.99")).toBe(false);
    expect(isBuiltin("dataviz", list, "2.1.100")).toBe(true);
    expect(isBuiltin("pr-comments", list, "2.0.77")).toBe(true);
    expect(isBuiltin("pr-comments", list, "2.1.0")).toBe(false);
    // A session without a version accepts every entry.
    expect(isBuiltin("dataviz", list)).toBe(true);
    expect(isBuiltin("unknown", list, "2.1.0")).toBe(false);
  });
});

describe("hook log gaps", () => {
  const gaps: TraceGaps = {
    hooks: [
      { events: ["SessionEnd"], missing: "all" },
      { since: "2.1.85", until: "2.1.97", except: ["Stop"], missing: "all" },
      { since: "2.1.97", except: ["Stop"], missing: "silent" },
    ],
  };

  it("picks the gap of the event and the session version", () => {
    expect(hookLogGap(gaps, "SessionEnd", "2.1.50")).toBe("all");
    expect(hookLogGap(gaps, "SessionEnd", undefined)).toBe("all");
    expect(hookLogGap(gaps, "PostToolUse", "2.1.84")).toBeUndefined();
    expect(hookLogGap(gaps, "PostToolUse", "2.1.90")).toBe("all");
    expect(hookLogGap(gaps, "PostToolUse", "2.1.97")).toBe("silent");
    expect(hookLogGap(gaps, "Stop", "2.1.200")).toBeUndefined();
    // A session without a version is only hit by gaps of every version.
    expect(hookLogGap(gaps, "PostToolUse", undefined)).toBeUndefined();
    expect(hookLogGap(undefined, "PostToolUse", "2.1.97")).toBeUndefined();
  });
});
