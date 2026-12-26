import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  discoverRoots,
  homeDiskPath,
  homePathOf,
  isClosedHomePath,
  isSensitiveHomePath,
  launchDirOf,
  placeOf,
  readHomeText,
  underDir,
  walkHome,
} from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const workspace = {
  root: join(fixtures, "workspace/repo"),
  homeDir: join(fixtures, "workspace/home"),
};

describe("discoverRoots", () => {
  it("finds the root and nested projects with harness files", async () => {
    expect(await discoverRoots(workspace)).toEqual([".", "shop-api", "shop-web"]);
    expect(await discoverRoots({ root: join(fixtures, "basic/repo") })).toEqual([".", "src/api"]);
    expect(await discoverRoots({ root: join(fixtures, "cursor/repo") })).toEqual([".", "apps/web"]);
  });

  it("takes directories shared with other tools only for files of a harness", async () => {
    const root = mkdtempSync(join(tmpdir(), "dz-roots-"));
    try {
      for (const file of [
        "a/.cursor/environment.json",
        "b/.github/workflows/ci.yml",
        "c/.cursor/mcp.json",
        "d/.cursor/rules/x.mdc",
        "e/.cursorrules",
        "f/.github/copilot-instructions.md",
      ]) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), "x");
      }
      expect(await discoverRoots({ root })).toEqual(["c", "d", "e", "f"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("a vendor directory elsewhere than in the home", () => {
  const home = resolve("/home/me");
  const claude = (path: string) => ({
    root: resolve("/repo"),
    homeDir: home,
    movedHome: {
      ".claude": { path },
      ".claude.json": { path: join(path, ".claude.json"), file: true as const },
    },
  });

  it("is found by its usual path, and its files have that path", () => {
    for (const path of [
      resolve("/data/claude"),
      join(home, ".claude-work"),
      join(home, ".claude"),
    ]) {
      const repo = claude(path);
      expect(homeDiskPath(repo, ".claude/skills/a")).toBe(join(path, "skills/a"));
      expect(homeDiskPath(repo, ".claude")).toBe(path);
      expect(homeDiskPath(repo, ".claude.json")).toBe(join(path, ".claude.json"));
      expect(homeDiskPath(repo, ".codex/a")).toBe(join(home, ".codex/a"));
      expect(homePathOf(repo, join(path, "skills/a"))).toBe(".claude/skills/a");
      expect(homePathOf(repo, join(path, ".claude.json"))).toBe(".claude.json");
      expect(homePathOf(repo, join(home, ".codex/a"))).toBe(".codex/a");
    }
    // The name stands for the other directory, so the one in the usual place has none.
    expect(homePathOf(claude(resolve("/data")), join(home, ".claude/a"))).toBeNull();
    expect(homePathOf(claude(resolve("/data")), resolve("/other"))).toBeNull();
  });

  it("keeps its private files closed under either path", () => {
    const repo = claude(join(home, "work"));
    for (const rel of ["work/.credentials.json", "work/.claude.json", ".claude/projects/x"])
      expect(isClosedHomePath(repo, rel), rel).toBe(true);
    expect(isClosedHomePath(repo, "work/CLAUDE.md")).toBe(false);
    expect(isClosedHomePath({ root: repo.root, homeDir: home }, "work/.claude.json")).toBe(false);
  });
});

describe("launch directory helpers", () => {
  it("normalises the launch directory and rejects one outside the repo", () => {
    expect(launchDirOf({ root: "/r" })).toBe("");
    expect(launchDirOf({ root: "/r", launchDir: "./a/b/" })).toBe("a/b");
    expect(() => launchDirOf({ root: "/r", launchDir: "../x" })).toThrow();
  });

  it("places directories on the launch path, below it or aside", () => {
    expect(placeOf("", "a/b")).toBe("on-path");
    expect(placeOf("a", "a/b")).toBe("on-path");
    expect(placeOf("a/b", "a/b")).toBe("on-path");
    expect(placeOf("a/b/c", "a/b")).toBe("below");
    expect(placeOf("a/bc", "a/b")).toBe("aside");
    expect(placeOf("x", "")).toBe("below");
  });

  it("prefixes globs with their directory", () => {
    expect(underDir("", ["src/**"])).toEqual(["src/**"]);
    expect(underDir("app", ["src/**", "./x.ts"])).toEqual(["app/src/**", "app/x.ts"]);
  });
});

describe("home directory guard", () => {
  it.each([
    ".claude/.credentials.json",
    ".claude/history.jsonl",
    ".claude/projects/-repo/memory/MEMORY.md",
    ".claude/sessions/x.json",
    ".claude/todos/a.json",
    ".claude/plugins/data/x/state.json",
    ".claude.json",
    ".codex/auth.json",
    ".codex/sessions/2026/x.jsonl",
    ".codex/plugins/data/x/state.json",
    ".cursor/cli-config.json",
    ".cursor/projects/p/agent-transcripts/x/x.jsonl",
    ".cursor/plugins/cache/x/plugin.json",
    ".cursor/skills-cursor/x/SKILL.md",
    ".ssh/config",
    ".config/gh/hosts.yml",
    ".npmrc",
    "../etc/passwd",
  ])("refuses %s", async (rel) => {
    expect(isSensitiveHomePath(rel)).toBe(true);
    await expect(readHomeText(workspace, rel)).rejects.toThrow(/refusing/);
  });

  it("allows configuration files", () => {
    for (const rel of [
      ".claude/CLAUDE.md",
      ".claude/settings.json",
      ".claude/plugins/installed_plugins.json",
      ".cursor/mcp.json",
      ".cursor/skills/x/SKILL.md",
      ".cursor/plugins/local/x/plugin.json",
    ]) {
      expect(isSensitiveHomePath(rel), rel).toBe(false);
    }
  });

  it("never walks into sensitive directories", async () => {
    const files = await walkHome(workspace, ".claude", () => true);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((f) => /credentials|history|projects|sessions/.test(f))).toEqual([]);
  });
});
