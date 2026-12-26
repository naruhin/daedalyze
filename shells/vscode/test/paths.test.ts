import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  movedUserLayer,
  resolveInside,
  resolveInsideReal,
  resolveSource,
  resolveSourceReal,
  safeLine,
} from "../src/paths.ts";

describe("resolveInside (POSIX)", () => {
  const root = "/work/repo";
  const resolve = (file: string) => resolveInside(root, file, path.posix);

  it("resolves repo-relative files", () => {
    expect(resolve("CLAUDE.md")).toBe("/work/repo/CLAUDE.md");
    expect(resolve(".claude/agents/code-reviewer.md")).toBe(
      "/work/repo/.claude/agents/code-reviewer.md",
    );
    expect(resolve("./src/../AGENTS.md")).toBe("/work/repo/AGENTS.md");
    expect(resolve("..foo/x.md")).toBe("/work/repo/..foo/x.md");
  });

  it("refuses paths that leave the folder", () => {
    for (const file of [
      "../secret",
      "../../etc/passwd",
      "src/../../repo2/x",
      "..",
      "/etc/passwd",
      "~/.claude/settings.json",
      "managed:claude-code/CLAUDE.md",
      "~",
      "",
      ".",
      "a\0b",
      "C:/Windows/win.ini",
    ]) {
      expect(resolve(file), file).toBeUndefined();
    }
  });

  it("refuses a sibling folder with the same prefix", () => {
    expect(resolve("../repo-other/x")).toBeUndefined();
  });
});

describe("resolveInside (Windows)", () => {
  const root = "C:\\work\\repo";
  const resolve = (file: string) => resolveInside(root, file, path.win32);

  it("resolves with either separator", () => {
    expect(resolve("src/api/AGENTS.md")).toBe("C:\\work\\repo\\src\\api\\AGENTS.md");
    expect(resolve("src\\api\\AGENTS.md")).toBe("C:\\work\\repo\\src\\api\\AGENTS.md");
  });

  it("refuses drives, UNC paths and backslash traversal", () => {
    for (const file of [
      "..\\secret",
      "src\\..\\..\\x",
      "D:\\x",
      "C:x",
      "c:/work/repo/CLAUDE.md",
      "\\\\server\\share\\x",
      "\\x",
      "~\\.claude\\x",
    ]) {
      expect(resolve(file), file).toBeUndefined();
    }
  });
});

describe("resolveInsideReal", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "dz-vscode-paths-"));
  const root = path.join(tmp, "repo");
  const outside = path.join(tmp, "outside");
  mkdirSync(path.join(root, ".claude"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(root, "CLAUDE.md"), "# x\n");
  writeFileSync(path.join(outside, "secret.md"), "secret\n");
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it("resolves an existing file", async () => {
    expect(await resolveInsideReal(root, "CLAUDE.md")).toBe(path.join(root, "CLAUDE.md"));
  });

  it("returns undefined for a missing file", async () => {
    expect(await resolveInsideReal(root, "missing.md")).toBeUndefined();
  });

  it("refuses a link that points outside", async () => {
    try {
      symlinkSync(outside, path.join(root, "link"), "junction");
    } catch {
      return; // No permission to create links here.
    }
    expect(await resolveInsideReal(root, "link/secret.md")).toBeUndefined();
  });
});

describe("resolveSource (POSIX)", () => {
  const roots = { workspace: "/work/repo", home: "/home/me" };
  const resolve = (file: string, home = true) =>
    resolveSource(home ? roots : { workspace: roots.workspace }, file, path.posix);

  it("resolves repo files as resolveInside does", () => {
    expect(resolve("CLAUDE.md")).toBe("/work/repo/CLAUDE.md");
    expect(resolve("../x")).toBeUndefined();
  });

  it("opens the user layer only when it is enabled", () => {
    expect(resolve("~/.claude/CLAUDE.md")).toBe("/home/me/.claude/CLAUDE.md");
    expect(resolve("~/.codex/AGENTS.md")).toBe("/home/me/.codex/AGENTS.md");
    expect(resolve("~/.agents/skills/x/SKILL.md")).toBe("/home/me/.agents/skills/x/SKILL.md");
    expect(resolve("~/.cursor/mcp.json")).toBe("/home/me/.cursor/mcp.json");
    expect(resolve("~/.copilot/agents/a.md")).toBe("/home/me/.copilot/agents/a.md");
    expect(resolve("~/.claude/CLAUDE.md", false)).toBeUndefined();
  });

  it("refuses home paths outside the user-layer directories, and credentials", () => {
    for (const file of [
      "~/.ssh/id_rsa",
      "~/../x",
      "~/../../etc/passwd",
      "~/.claude/../.ssh/id_rsa",
      "~/.claude",
      "~/.claude.json",
      "~/",
      "~",
      "~/.claude/.credentials.json",
      "~/.claude/./.CREDENTIALS.json",
      "~/.codex/auth.json",
      "~/.copilot/config.json",
      "~/.copilot/agents/../config.json",
      "~/.cursor/cli-config.json",
      "~/.cursor/projects/x/agent-transcripts/a/a.jsonl",
      "~//etc/passwd",
    ]) {
      expect(resolve(file), file).toBeUndefined();
    }
  });
});

describe("a user layer that variables move", () => {
  it("opens the files where they are, and refuses the same ones", () => {
    const moved = movedUserLayer({ CODEX_HOME: "/data/codex", COPILOT_HOME: "" }, "/work/repo");
    expect(Object.keys(moved)).toEqual([".codex"]);
    const roots = {
      workspace: "/work/repo",
      home: "/home/me",
      moved: { ".codex": "/data/codex" },
    };
    const resolve = (file: string) => resolveSource(roots, file, path.posix);
    expect(resolve("~/.codex/AGENTS.md")).toBe("/data/codex/AGENTS.md");
    expect(resolve("~/.claude/CLAUDE.md")).toBe("/home/me/.claude/CLAUDE.md");
    for (const file of ["~/.codex/auth.json", "~/.codex/../x", "~/.codex", "~/.ssh/id_rsa"])
      expect(resolve(file), file).toBeUndefined();
    expect(
      resolveSource({ workspace: "/work/repo", moved: roots.moved }, "~/.codex/x.md", path.posix),
    ).toBeUndefined();
  });
});

describe("resolveSource (Windows)", () => {
  const roots = { workspace: "C:\\work\\repo", home: "C:\\Users\\me" };
  const resolve = (file: string) => resolveSource(roots, file, path.win32);

  it("resolves user-layer files with either separator and refuses escapes", () => {
    expect(resolve("~/.claude/CLAUDE.md")).toBe("C:\\Users\\me\\.claude\\CLAUDE.md");
    expect(resolve("~\\.codex\\AGENTS.md")).toBe("C:\\Users\\me\\.codex\\AGENTS.md");
    for (const file of [
      "~\\..\\x",
      "~/.claude\\..\\.ssh\\id_rsa",
      "~/D:\\x",
      "~/.codex/AUTH.json",
    ]) {
      expect(resolve(file), file).toBeUndefined();
    }
  });
});

describe("resolveSourceReal", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "dz-vscode-home-"));
  const home = path.join(tmp, "home");
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(home, ".claude"), { recursive: true });
  mkdirSync(path.join(home, ".ssh"), { recursive: true });
  mkdirSync(repo);
  writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "# user\n");
  writeFileSync(path.join(home, ".claude", ".credentials.json"), "{}\n");
  writeFileSync(path.join(home, ".ssh", "id_rsa"), "secret\n");
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const roots = { workspace: repo, home };

  it("resolves an existing user-layer file when enabled", async () => {
    expect(await resolveSourceReal(roots, "~/.claude/CLAUDE.md")).toBe(
      path.join(home, ".claude", "CLAUDE.md"),
    );
    expect(await resolveSourceReal({ workspace: repo }, "~/.claude/CLAUDE.md")).toBeUndefined();
  });

  it("refuses other home files and missing ones", async () => {
    expect(await resolveSourceReal(roots, "~/.ssh/id_rsa")).toBeUndefined();
    expect(await resolveSourceReal(roots, "~/../x")).toBeUndefined();
    expect(await resolveSourceReal(roots, "~/.claude/.credentials.json")).toBeUndefined();
    expect(await resolveSourceReal(roots, "~/.claude/missing.md")).toBeUndefined();
  });

  it("refuses a link out of the user-layer directory", async () => {
    try {
      symlinkSync(path.join(home, ".ssh"), path.join(home, ".claude", "keys"), "junction");
    } catch {
      return; // No permission to create links here.
    }
    expect(await resolveSourceReal(roots, "~/.claude/keys/id_rsa")).toBeUndefined();
  });
});

describe("safeLine", () => {
  it("keeps positive integers only", () => {
    expect(safeLine(12)).toBe(12);
    expect(safeLine(0)).toBe(1);
    expect(safeLine(-3)).toBe(1);
    expect(safeLine(1.5)).toBe(1);
    expect(safeLine("4")).toBe(1);
    expect(safeLine(undefined)).toBe(1);
  });
});
