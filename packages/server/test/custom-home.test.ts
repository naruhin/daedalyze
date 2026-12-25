import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ConfigError, ReadLog } from "@daedalyze/adapter-kit";
import { lint, lintConfig, localCounter, type TraceSession } from "@daedalyze/engine";
import type { TraceEvent } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import {
  budgetReports,
  changedFiles,
  coverageReport,
  driftReport,
  loadHarness,
  readHarness,
} from "../src/host.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const CONFIG = (root = "~/.ai", more = "") => `sources:
  - adapter: claude-code
  - adapter: custom
    id: mine
    root: ${root}
${more}    entities:
      agent: { files: ["agents/*.md"], edges: { canInvoke: skills } }
      skill: { files: ["skills/*/SKILL.md"] }
      instruction: { files: ["policies/*.md"] }
`;
const AGENT = "~/.ai/agents/rev.md";
const STYLE = "~/.ai/policies/style.md";
const SKILL = "~/.ai/skills/lint/SKILL.md";
const HOME = {
  ".ai/agents/rev.md":
    "---\nname: rev\ndescription: Reviews a change before a merge.\nskills: [lint, gone]\n---\nReview.\n",
  ".ai/skills/lint/SKILL.md":
    "---\nname: lint\ndescription: Checks the style of changed files.\n---\nx\n",
  ".ai/policies/style.md": "- Always use tabs.\n",
};
type Files = Record<string, string>;

function put(files: Files): string {
  const root = mkdtempSync(join(tmpdir(), "dz-home-"));
  temps.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

async function load(repo: Files, home: string | Files = HOME, user = true) {
  const path = put({ ".daedalyze/config.yaml": CONFIG(), ...repo });
  const homeDir = typeof home === "string" ? home : put(home);
  const harness = await loadHarness({ path, home: homeDir, user });
  const findings = lint(harness.ir, lintConfig(harness.config), harness.diagnostics);
  const files = harness.ir.nodes
    .filter((n) => n.vendor === "mine" && n.kind !== "rule")
    .map((n) => n.source.file);
  const dead = findings
    .filter((f) => f.code === "dead/unreferenced-instructed")
    .map((f) => `${f.level} ${f.source.file}`);
  return { harness, findings, files, dead, homeDir };
}

describe("a custom source in the home directory", () => {
  it("is not read without the user layer, and lint says so", async () => {
    const { harness, files, findings } = await load(
      { "CLAUDE.md": `Read ${STYLE}.\n` },
      HOME,
      false,
    );
    expect(files).toEqual([]);
    expect(harness.ir.vendors).toEqual(["claude-code"]);
    expect(findings.filter((f) => f.code.startsWith("sources/"))).toMatchObject([
      {
        code: "sources/home-not-read",
        level: "info",
        source: { file: ".daedalyze/config.yaml", range: [5, 5] },
        recommendation: expect.stringContaining("--user"),
      },
    ]);
  });

  it("belongs to the user layer when it is read", async () => {
    const { harness, files, findings } = await load({ "CLAUDE.md": "Work well.\n" });
    expect(files.sort()).toEqual([AGENT, STYLE, SKILL].sort());
    const ids = harness.ir.nodes.map((n) => n.id);
    expect(ids).toContain("mine:agent:user:rev");
    expect(
      harness.ir.nodes.filter((n) => n.vendor === "mine").every((n) => n.layer === "user"),
    ).toBe(true);
    expect(harness.ir.edges).toContainEqual({
      type: "canInvoke",
      from: "mine:agent:user:rev",
      to: "mine:skill:user:lint",
    });
    expect(findings.map((f) => f.code)).not.toContain("sources/home-not-read");
  });

  it("is found without any other harness", async () => {
    const { harness } = await load({});
    expect(harness.ir.vendors).toEqual(["mine"]);
  });

  it("is never read because it is there", async () => {
    const { files, harness } = await load({
      ".daedalyze/config.yaml": CONFIG(".ai"),
      ".ai/policies/own.md": "- Use tabs.\n",
    });
    expect(files).toEqual([".ai/policies/own.md"]);
    expect(JSON.stringify(harness)).not.toContain("~/.ai");
  });

  it("does not have to be on every machine", async () => {
    const { findings } = await load({ "CLAUDE.md": "x\n" }, {});
    expect(findings.filter((f) => f.code === "sources/nothing-matched")).toMatchObject([
      { level: "info", message: expect.stringContaining("on this machine") },
    ]);
  });

  it("reads the index manifest of the home directory", async () => {
    const { harness } = await load(
      {
        ".daedalyze/config.yaml": CONFIG(
          "~/.ai",
          "    index: { file: index.yaml, entries: all }\n",
        ),
      },
      {
        ...HOME,
        ".ai/index.yaml": "all:\n  gone: skills/lint/SKILL.md\n",
      },
    );
    const rev = harness.ir.nodes.find((n) => n.id === "mine:agent:user:rev");
    expect(rev?.ext?.unresolved).toBeUndefined();
  });

  it("is counted once when it is the directory of a vendor", async () => {
    const { harness } = await load(
      { ".daedalyze/config.yaml": CONFIG("~/.claude"), "CLAUDE.md": "x\n" },
      { ".claude/skills/lint/SKILL.md": HOME[".ai/skills/lint/SKILL.md"] },
    );
    const skills = harness.ir.nodes.filter((n) => n.kind === "skill");
    expect(skills.map((n) => n.vendor)).toEqual(["claude-code"]);
  });
});

describe("what a config may name in the home directory", () => {
  it.each([
    ['"~"', "whole home directory"],
    ["~/", "whole home directory"],
    ["~/x/..", "whole home directory"],
    ["~/../other", "outside the home directory"],
    ["~/.ssh", "never read"],
    ["~/.SSH", "never read"],
    ["~/.codex/sessions", "never read"],
    ["~/.config/gh", "never read"],
  ])("refuses %s", async (root, reason) => {
    const load1 = load({ ".daedalyze/config.yaml": CONFIG(root) });
    await expect(load1).rejects.toThrow(ConfigError);
    await expect(load1).rejects.toThrow(reason);
  });

  it.each(["../../x.yaml", "../.ssh/config"])("refuses the index %s", async (file) => {
    const index = `    index: { file: ${file}, entries: all }\n`;
    await expect(load({ ".daedalyze/config.yaml": CONFIG("~/.ai", index) })).rejects.toThrow(
      ConfigError,
    );
  });

  it("does not follow links to private files or out of the home directory", async () => {
    const other = put({ "far.md": "- Never.\n" });
    const home = put({
      "dotfiles/policies/tabs.md": "- Always use tabs.\n",
      ".ssh/key.md": "secret\n",
    });
    mkdirSync(join(home, ".ai"));
    const link = (from: string, to: string) => symlinkSync(to, join(home, ".ai", from), "junction");
    link("policies", join(home, "dotfiles/policies"));
    link("keys", join(home, ".ssh"));
    link("far", other);
    const { files, findings, harness } = await load(
      {
        ".daedalyze/config.yaml": CONFIG().replace("policies/*.md", "*/*.md"),
      },
      home,
    );
    expect(files).toEqual(["~/.ai/policies/tabs.md"]);
    expect(JSON.stringify(harness.ir)).not.toContain("key.md");
    expect(findings.filter((f) => f.code === "sources/unread-link")).toMatchObject([
      { message: "link ~/.ai/far leads outside the home directory and is not read" },
    ]);
  });

  it("tells when the directory itself is a link out of the home directory", async () => {
    const home = put({});
    symlinkSync(put({ "policies/a.md": "x\n" }), join(home, ".ai"), "junction");
    const { files, findings } = await load({}, home);
    expect(files).toEqual([]);
    expect(findings.map((f) => f.code)).toContain("sources/unread-link");
  });
});

describe("what points at a component of the home directory", () => {
  const settings = (command: string) =>
    JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] } });
  it.each<[string, Files, Files, string[]]>([
    ["nothing", { "CLAUDE.md": "Work well.\n" }, {}, [AGENT, STYLE]],
    ["a file of the repository", { "CLAUDE.md": `Reviews follow ${AGENT}.\n` }, {}, [STYLE]],
    ["a link in backticks", { "CLAUDE.md": `See \`${STYLE}\`.\n` }, {}, [AGENT]],
    ["a directory by $HOME", { "CLAUDE.md": "Roles: $HOME/.ai/agents/.\n" }, {}, [STYLE]],
    ["the whole harness", { "CLAUDE.md": "See ~/.ai/.\n" }, {}, [AGENT, STYLE]],
    ["the user's own file", {}, { ".claude/CLAUDE.md": `Follow ${STYLE}.\n` }, [AGENT]],
    ["a relative path in it", {}, { ".claude/CLAUDE.md": "See ../.ai/agents/rev.md\n" }, [STYLE]],
    ["a path of a repository", { "CLAUDE.md": "See .ai/agents/rev.md\n" }, {}, [AGENT, STYLE]],
    ["a hook", { ".claude/settings.json": settings(`cat ${STYLE}`) }, {}, [AGENT]],
    ["a hook with $HOME", { ".claude/settings.json": settings('cat "$HOME"/.ai/*/*.md') }, {}, []],
    ["a hook of the user", {}, { ".claude/settings.json": settings(`cat ${STYLE}`) }, [AGENT]],
  ])("%s", async (_name, repo, home, left) => {
    const { dead } = await load({ "CLAUDE.md": "Work well.\n", ...repo }, { ...HOME, ...home });
    expect(dead).toEqual(left.map((file) => `info ${file}`));
  });

  it("is not a file of the same name in the repository", async () => {
    const { harness } = await load({
      ".daedalyze/config.yaml": `${CONFIG()}  - adapter: custom
    id: team
    root: .ai
    entities: { instruction: { files: ["policies/*.md"] } }
`,
      "CLAUDE.md": `Read \`${STYLE}\`.\n`,
      ".ai/policies/style.md": "- Always use spaces.\n",
    });
    const targets = harness.ir.edges.filter((e) => e.type === "references").map((e) => e.to);
    expect(targets).toEqual(["mine:instruction:user:style"]);
  });
});

it("is not compared with the user's own instructions", async () => {
  const { harness } = await load(
    { "CLAUDE.md": "Work well.\n" },
    { ".ai/policies/style.md": "- Always use tabs.\n", ".claude/CLAUDE.md": "Be brief.\n" },
  );
  const { items } = await driftReport(harness);
  expect(items.filter((item) => item.sides.length > 1)).toEqual([]);
});

it("shows a change of it like one of the repository", async () => {
  const path = put({ ".daedalyze/config.yaml": CONFIG() });
  const home = put(HOME);
  const read = async () => {
    const log = new ReadLog();
    return { harness: await readHarness({ path, home, user: true }, log), log };
  };
  const before = await read();
  writeFileSync(join(home, ".ai/policies/style.md"), "- Always use spaces.\n");
  expect(changedFiles(before, await read())).toEqual([{ file: STYLE, change: "changed" }]);
});

describe("budget and coverage of a source in the home directory", () => {
  it("counts what a hook prints and what is read by a link", async () => {
    const { harness } = await load({
      "CLAUDE.md": `Reviews follow ${AGENT}.\n`,
      ".claude/settings.json": JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: `cat ${STYLE}` }] }] },
      }),
    });
    const [main] = await budgetReports(harness, { vendor: "claude-code" }, localCounter());
    expect(main?.report.lines.map((i) => i.nodeId)).toContain("mine:instruction:user:style");
    expect(main?.report.linked?.map((i) => i.nodeId)).toEqual([
      "mine:agent:user:rev",
      "mine:skill:user:lint",
    ]);
    expect(main?.report.linked?.every((i) => (i.tokens ?? 0) > 0)).toBe(true);
  });

  it("finds reads by the whole path and by ~, and does not advise to delete the rest", async () => {
    const { harness, homeDir } = await load({ "CLAUDE.md": `See ${AGENT}.\n` });
    const session = (n: number): TraceSession => {
      const base = { ts: "2026-12-20T10:00:00Z", sessionId: `s${n}`, vendor: "claude-code" };
      const call = (callId: string, path: string) => ({
        ...base,
        type: "tool.call",
        id: `${n}${callId}`,
        callId,
        tool: "Read",
        inputDigest: "x",
        paths: [path],
      });
      const events = [
        { ...base, type: "session.start", id: `${n}a`, cwd: harness.repo.root },
        call("b", join(homeDir, ".ai/agents/rev.md")),
        call("c", STYLE),
      ] as unknown as TraceEvent[];
      return { vendor: "claude-code", sessionId: `s${n}`, events };
    };
    const report = coverageReport(harness, [1, 2, 3, 4, 5].map(session));
    const uses = Object.fromEntries(
      report.rows.filter((r) => r.vendor === "mine").map((r) => [r.name, r.uses]),
    );
    expect(uses).toEqual({ rev: 5, style: 5, lint: 0 });
    const unused = report.findings.filter((f) => f.nodeId === "mine:skill:user:lint");
    expect(unused).toMatchObject([
      { level: "info", recommendation: expect.stringContaining("other repositories") },
    ]);
  });
});
