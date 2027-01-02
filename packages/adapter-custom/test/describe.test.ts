import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CONFIG_FILE } from "@daedalyze/adapter-kit";
import { type HarnessIR, IR_SCHEMA_VERSION } from "@daedalyze/ir";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeDirectories } from "../src/describe.ts";
import { adapter } from "../src/index.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dz-describe-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
};
const own = (dir = ".ai") => ({
  [`${dir}/README.md`]: "What this is.\n",
  [`${dir}/agents/README.md`]: "Our agents.\n",
  [`${dir}/agents/reviewer.md`]: "---\ndescription: Reviews\n---\nReview.\n",
  [`${dir}/skills/ship/SKILL.md`]: "---\ndescription: Ships\n---\nShip.\n",
  [`${dir}/skills/ship/references/steps.md`]: "Steps.\n",
  [`${dir}/policies/style.md`]: "- Always be brief.\n",
  [`${dir}/knowledge/domain.md`]: "Words.\n",
});
/** Describes a directory and reads the harness as it is then. */
const described = async (
  dir: string | string[],
  config: string | null = null,
  taken: string[] = [],
) => {
  const text = await describeDirectories({ root }, config, [dir].flat(), taken);
  if (typeof text !== "string") throw new Error(text.cannot);
  put({ [CONFIG_FILE]: text });
  const ir = await adapter.parse({ root });
  const gaps = (await adapter.diagnose?.({ root })) ?? [];
  return {
    text,
    ir,
    gaps,
    names: ir.nodes.flatMap((n) => (n.kind === "rule" ? [] : [`${n.kind} ${n.name}`])),
  };
};
const cannot = async (dir: string, config: string | null = null) => {
  const result = await describeDirectories({ root }, config, [dir].flat(), []);
  return typeof result === "string" ? result : result.cannot;
};

describe("the description of a directory", () => {
  it("says what is in it, by the names of the directories", async () => {
    put(own());
    const { text, ir, names, gaps } = await described(".ai");
    expect(ir.vendors).toEqual(["ai"]);
    expect(names.sort()).toEqual([
      "agent reviewer",
      "document domain",
      "instruction style",
      "skill ship",
    ]);
    // Every glob finds something, and the directory is no longer reported.
    expect(gaps).toEqual([]);
    expect(text).toContain(
      '      agent:\n        files: ["agents/*.md"]\n        exclude: ["agents/README.md"]\n',
    );
  });

  it("takes a directory of any name, also one without a known name in it", async () => {
    put({ "team/notes/a.md": "A.\n", "team/tasks/x/SKILL.md": "X.\n", "team/b.mdc": "B.\n" });
    const { ir, names, gaps } = await described("./team/");
    expect(ir.vendors).toEqual(["team"]);
    expect(names.sort()).toEqual(["document a", "document b", "skill x"]);
    expect(gaps).toEqual([]);
  });

  it("takes skills and agents at the root, and nothing else there", async () => {
    put({
      "skills/ship/SKILL.md": "Ship.\n",
      "agents/reviewer.md": "---\ndescription: Reviews\n---\nx\n",
      "docs/guide.md": "x\n",
    });
    const [gap] = (await adapter.diagnose?.({ root })) ?? [];
    expect(gap).toMatchObject({ code: "undeclared-directory", directory: "." });
    expect(gap?.message).toBe(
      "agents/ and skills/ look like a harness, but nothing describes it, so it is not analysed",
    );
    const { names, gaps } = await described(".");
    expect(names.sort()).toEqual(["agent reviewer", "skill ship"]);
    expect(gaps).toEqual([]);
  });

  it("marks what others install, and not what is the repository's own", async () => {
    const offered = async (dir: string | string[]) => {
      rmSync(join(root, ".daedalyze"), { recursive: true, force: true });
      return (await described(dir)).text.includes("offered: true");
    };
    put({
      "skills/ship/SKILL.md": "Ship.\n",
      "team/skills/plan/SKILL.md": "Plan.\n",
      "packs/x/.claude-plugin/plugin.json": "{}",
      "packs/x/skills/go/SKILL.md": "Go.\n",
      ...own(),
    });
    expect(await offered("skills")).toBe(true);
    expect(await offered(".")).toBe(true);
    expect(await offered("packs")).toBe(true);
    expect(await offered("packs/x/skills")).toBe(true);
    expect(await offered("team")).toBe(false);
    expect(await offered(["skills", "team"])).toBe(false);
    // A repository that is a plugin may have a harness of its own.
    put({ ".claude-plugin/plugin.json": "{}" });
    expect(await offered("team")).toBe(true);
    expect(await offered(".ai")).toBe(false);
  });

  it("does not take the code of an application for a harness", async () => {
    put({ "agents/readme.md": "x", "agents/planner.md": "Notes.\n", "skills/list.md": "x" });
    expect(await adapter.diagnose?.({ root })).toEqual([]);
  });
});

describe("the config it is written into", () => {
  const SOURCE = `  - adapter: custom # ours
    id: ai
    root: team
    entities: { document: { files: ["*.md"] } }
`;
  it.each([
    [
      "other sections",
      "budgets:\n  main: 5 # small\n",
      "budgets:\n  main: 5 # small\n\nsources:\n",
    ],
    ["no line break at the end", "budgets: {}", "budgets: {}\n\nsources:\n"],
    ["only a comment", "# ours\n", "# ours\n\nsources:\n"],
    ["a source, and a section after it", `sources:\n${SOURCE}\nlint: {}\n`, `sources:\n${SOURCE}`],
    [
      "a list that is not indented",
      `sources:\n${SOURCE.replace(/^ {2}/gm, "")}`,
      "sources:\n- adapter",
    ],
  ])("keeps the rest: %s", async (_, before, start) => {
    put({ ...own(), "team/a.md": "x" });
    const { text, ir } = await described(".ai", before);
    expect(text.startsWith(start)).toBe(true);
    for (const line of before.split("\n")) expect(text).toContain(line);
    expect(ir.vendors).toContain(before.includes("id: ai") ? "ai-2" : "ai");
  });

  it("takes an id that is nobody's", async () => {
    put(own("apps/web/.ai"));
    expect((await described("apps/web/.ai", null, ["apps-web-ai"])).ir.vendors).toEqual([
      "apps-web-ai-2",
    ]);
  });

  it.each([
    [
      "a list in brackets",
      "sources: [{ adapter: custom, id: x, root: x, entities: {} }]\n",
      /by hand/,
    ],
    ["broken YAML", "sources: [\n", /YAML/],
  ])("refuses %s", async (_, before, reason) => {
    put(own());
    expect(await cannot(".ai", before)).toMatch(reason);
  });

  it("refuses what is no place for a harness", async () => {
    put({ ...own(), "src/a.ts": "x" });
    expect(await cannot("../other")).toMatch(/outside the repository/);
    expect(await cannot(".ai/../../other")).toMatch(/outside the repository/);
    expect(await cannot("C:\\other")).toMatch(/from the root/);
    expect(await cannot("~/.ai")).toMatch(/home directory/);
    expect(await cannot(" ")).toMatch(/name a directory/);
    expect(await cannot("src")).toMatch(/no files in/);
    expect(await cannot("nowhere")).toMatch(/no files in/);
    const { text } = await described(".ai");
    expect(await cannot(".ai", text)).toMatch(/already/);
  });
});

it("is an operation of a patch", async () => {
  put({ ...own(), ...own("apps/web/.ai") });
  const ir: HarnessIR = { schemaVersion: IR_SCHEMA_VERSION, vendors: [], nodes: [], edges: [] };
  const ops = [".ai", "apps/web/.ai"].map((dir) => ({ op: "describe" as const, dirs: [dir] }));
  expect(await adapter.write?.(ir, { ops }, { root })).toMatchObject({
    edits: [
      { file: CONFIG_FILE, create: expect.stringMatching(/id: ai\n[\s\S]*id: apps-web-ai\n/) },
    ],
  });
  expect(
    await adapter.write?.(ir, { ops: [{ op: "describe", dirs: ["x"] }] }, { root }),
  ).toMatchObject({
    refused: [{ op: 0 }],
  });
});
