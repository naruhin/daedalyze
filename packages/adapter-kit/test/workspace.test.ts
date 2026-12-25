import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  discoverRoots,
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
