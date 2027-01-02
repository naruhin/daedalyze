import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HarnessService } from "@daedalyze/server";
import { afterAll, describe, expect, it } from "vitest";
import { banner } from "../src/banner.ts";
import type { Terminal } from "../src/common.ts";
import { EXIT, run } from "../src/index.ts";
import { painter, plainText, shares, wrap } from "../src/style.ts";
import { printSummary } from "../src/summary.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-summary-"));
const previous = { cache: process.env.XDG_CACHE_HOME, npm: process.env.npm_command };
process.env.XDG_CACHE_HOME = join(tmp, "cache");
delete process.env.npm_command;
afterAll(() => {
  if (previous.cache === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = previous.cache;
  if (previous.npm !== undefined) process.env.npm_command = previous.npm;
  rmSync(tmp, { recursive: true, force: true });
});

const WIDE: Terminal = { columns: 100, color: false };
const ESC = "\u001b";

async function summary(path: string, terminal: Terminal = WIDE, store?: string): Promise<string> {
  let out = "";
  const io = { stdout: (t: string) => (out += t), stderr: () => {} };
  await printSummary(io, terminal, { path, ...(store ? { store } : {}) });
  return out;
}

function repository(name: string, files: Record<string, string>): string {
  const root = join(tmp, name);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  mkdirSync(root, { recursive: true });
  return root;
}

describe("dz without arguments", () => {
  it("shows both vendors, what matters and one command, and creates no store", async () => {
    const out = await summary(join(fixtures, "basic/repo"));
    expect(out).toContain("Harness DevTools");
    expect(out).toMatch(/Claude Code {3}\d+ components · 195 tokens at start/);
    expect(out).toMatch(/Codex {9}\d+ components · 176 tokens at start/);
    expect(out).toMatch(/• info {3}No session is imported yet/);
    expect(out).toMatch(/▲ warn {3}1 component differs between the vendors/);
    expect(out.match(/Next /g)).toHaveLength(1);
    expect(out).toContain("dz trace import");
    expect(out).not.toContain(ESC);
    expect(existsSync(join(tmp, "cache"))).toBe(false);
  });

  it("says when all is well, with sessions in the store", async () => {
    const root = repository("healthy", { "CLAUDE.md": "# Project\n\nRun the tests.\n" });
    const store = join(tmp, "store.sqlite");
    const logs = join(tmp, "home/.claude/projects", root.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(logs, { recursive: true });
    const line = {
      type: "user",
      sessionId: "s1",
      uuid: "u1",
      cwd: root,
      timestamp: "2026-12-01T10:00:00.000Z",
      message: { role: "user", content: "hello" },
    };
    writeFileSync(join(logs, "s1.jsonl"), `${JSON.stringify(line)}\n`);
    const service = new HarnessService({ path: root, store, logsHome: join(tmp, "home") });
    try {
      expect((await service.importTraces()).imported).toBe(1);
    } finally {
      await service.close();
    }
    const out = await summary(root, WIDE, store);
    expect(out).toMatch(/● ok {5}Nothing needs your attention: 1 component and 1 session checked/);
    expect(out).toContain("dz budget");
  });

  it("names --user where the repository has no skills of its own", async () => {
    const bare = await summary(repository("no-skills", { "CLAUDE.md": "# Project\n" }));
    expect(bare).toContain("dz scan --user");
    const skill = "---\nname: a\ndescription: Does a thing. Use when asked.\n---\nDo it.\n";
    const own = repository("own-skill", { ".claude/skills/a/SKILL.md": skill });
    expect(await summary(own)).not.toContain("--user");
  });

  it("says what it looked for when there is no harness", async () => {
    const out = await summary(repository("empty", {}));
    expect(out).toContain("No harness found here.");
    expect(out).toMatch(/CLAUDE\.md, .*AGENTS\.md, /);
    expect(out).toContain("dz init --vendor claude-code");
    expect(out).not.toContain("What matters now");
    expect(out).not.toContain("tokens at start");
  });

  it("names the directories that have a harness when the root has none", async () => {
    const nested = repository("nested", { "pkg/a/AGENTS.md": "# A\n", "pkg/b/CLAUDE.md": "# B\n" });
    const out = await summary(nested);
    expect(out).toContain("No harness found here.");
    expect(out).toContain("But there is one in pkg/a and pkg/b.");
    expect(out).toContain("dz scan --launch pkg/a");
  });

  it("says that the plugins of the repository are not analysed", async () => {
    const plugins = [{ name: "x", source: "./plugins/x" }];
    const out = await summary(
      repository("market", {
        "CLAUDE.md": "# Plugins\n",
        ".claude-plugin/marketplace.json": JSON.stringify({ name: "m", plugins }),
      }),
    );
    expect(out).toContain("1 plugin of this repository");
  });

  it("fits a narrow terminal", async () => {
    for (const columns of [80, 60, 42, 30]) {
      const lines = (await summary(join(fixtures, "basic/repo"), { columns, color: false })).split(
        "\n",
      );
      expect(Math.max(...lines.map((l) => l.length)), `${columns} columns`).toBeLessThan(columns);
    }
  });

  it("adds colours and the bar only where the terminal has them", async () => {
    const out = await summary(join(fixtures, "basic/repo"), { columns: 100, color: true });
    expect(out).toContain(`${ESC}[38;5;160m`);
    expect(out).toContain("█");
    // Every colour is switched off on the same line.
    for (const line of out.split("\n")) {
      const codes = line.split(`${ESC}[`).slice(1);
      expect(codes.length === 0 || codes.at(-1)?.startsWith("0m")).toBe(true);
    }
  });

  it("does not let names of the repository steer the terminal", async () => {
    const root = join(tmp, "hostile");
    cpSync(join(fixtures, "basic/repo"), root, { recursive: true });
    mkdirSync(join(root, ".daedalyze"), { recursive: true });
    writeFileSync(
      join(root, ".claude/agents/evil.md"),
      '---\nname: "e\\u001b]0;owned\\u0007vil"\ndescription: Does things\nskills: ["no\\u001b[2Jpe"]\n---\nText\n',
    );
    expect(await summary(root)).not.toContain(ESC);
  });

  it("keeps the help and its exit code when the output is not a terminal", async () => {
    let out = "";
    let err = "";
    const code = await run([], { stdout: (t) => (out += t), stderr: (t) => (err += t) });
    expect(code).toBe(EXIT.config);
    expect(out).toBe("");
    expect(err).toMatch(/^Usage: daedalyze \[options\] \[command\]/);
  });

  it("prints the summary in a terminal and exits with 0, also with findings", async () => {
    let out = "";
    const io = { stdout: (t: string) => (out += t), stderr: () => {}, terminal: WIDE };
    expect(await run([], io)).toBe(EXIT.ok);
    expect(out).toContain("What matters now");
    out = "";
    expect(await run(["--help"], io)).toBe(EXIT.ok);
    expect(out).toMatch(/^Usage: daedalyze/);
  });
});

describe("terminal helpers", () => {
  it("pick the logo that fits", () => {
    const paint = painter(false);
    expect(banner(100, paint)).toHaveLength(7);
    expect(banner(60, paint)).toHaveLength(3);
    expect(banner(20, paint)).toEqual([]);
  });

  it("wrap words, clean text and share cells", () => {
    expect(wrap("one two three", 7)).toEqual(["one two", "three"]);
    expect(plainText("a\u001b[31mb\nc")).toBe("a [31mb c");
    expect(shares([152, 25, 18, 0], 20)).toEqual([15, 3, 2, 0]);
    expect(shares([1000, 1, 1], 10)).toEqual([8, 1, 1]);
    expect(shares([1, 1, 1], 2)).toEqual([1, 1, 1]);
    expect(shares([0], 5)).toEqual([0]);
  });
});
