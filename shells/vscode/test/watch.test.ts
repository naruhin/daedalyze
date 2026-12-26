import { afterEach, describe, expect, it, vi } from "vitest";
import { debounce, HARNESS_GLOB, isHarnessFile } from "../src/watch.ts";

describe("isHarnessFile", () => {
  it("accepts instruction files at any depth and the harness directories", () => {
    for (const file of [
      "CLAUDE.md",
      "src/api/CLAUDE.md",
      "CLAUDE.local.md",
      "AGENTS.md",
      "src\\api\\AGENTS.md",
      "AGENTS.override.md",
      ".mcp.json",
      ".claude/settings.json",
      ".claude/skills/x/SKILL.md",
      ".codex/config.toml",
      ".agents/skills/x/SKILL.md",
      ".daedalyze/config.yaml",
      "src/api/.claude/skills/x/SKILL.md",
      ".cursorrules",
      ".cursor/rules/deep/a.mdc",
      "src\\api\\.cursor\\mcp.json",
      ".github/copilot-instructions.md",
      ".github/skills/x/SKILL.md",
      // A deleted or renamed directory arrives as one event for the directory.
      ".claude",
      ".codex",
      ".agents",
      "sub/.claude",
      "src\\api\\.codex",
      ".daedalyze",
    ]) {
      expect(isHarnessFile(file), file).toBe(true);
    }
  });

  it("ignores other files, dependencies and our own cache", () => {
    for (const file of [
      "README.md",
      "src/index.ts",
      "docs/CLAUDE.md.bak",
      "node_modules/pkg/CLAUDE.md",
      ".git/CLAUDE.md",
      ".daedalyze/cache/traces.sqlite",
      ".daedalyze/cache",
      ".claudex/x",
      ".cursor/environment.json",
      ".github/workflows/ci.yml",
      ".github/skills.md",
      "my.claude",
      "src/.daedalyze/config.yaml",
      "src/.mcp.json",
      "../CLAUDE.md",
      "",
    ]) {
      expect(isHarnessFile(file), file).toBe(false);
    }
  });
});

describe("HARNESS_GLOB", () => {
  it("watches the harness directories themselves, not only their contents", () => {
    const patterns = HARNESS_GLOB.slice(1, -1).split(",");
    for (const pattern of ["**/.claude", "**/.codex", "**/.agents", ".daedalyze"]) {
      expect(patterns).toContain(pattern);
    }
  });
});

describe("debounce", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("calls once after a burst", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const call = debounce(fn, 500);
    call();
    vi.advanceTimersByTime(300);
    call();
    call();
    vi.advanceTimersByTime(499);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("can be cancelled", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const call = debounce(fn, 100);
    call();
    call.cancel();
    vi.advanceTimersByTime(200);
    expect(fn).not.toHaveBeenCalled();
  });
});
