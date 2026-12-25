import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { IRPatchOp } from "@daedalyze/adapter-kit";
import { type HarnessIR, IR_SCHEMA_VERSION } from "@daedalyze/ir";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";
import { relinkFrontmatter } from "../src/write.ts";

const relink = (yaml: string, field = "skills") => {
  const result = relinkFrontmatter(`---\n${yaml}\n---\nold in the text.\n`, {
    field,
    from: "old",
    to: "new-name",
  });
  if (typeof result !== "string") return result;
  expect(result.endsWith("\n---\nold in the text.\n")).toBe(true);
  return result.slice(4, -"\n---\nold in the text.\n".length);
};

describe("a renamed reference in frontmatter", () => {
  it.each([
    [
      "a list",
      "skills:\n  - a # one\n  - old # two\nother: old",
      "skills:\n  - a # one\n  - new-name # two\nother: old",
    ],
    ["a list in brackets", "skills: [ a, old,b ]", "skills: [ a, new-name,b ]"],
    ["quotes", `skills: ["old", 'old']`, `skills: ["new-name", 'new-name']`],
    ["one name", "skills: old", "skills: new-name"],
    ["names in one text", "skills: a, old, older", "skills: a, new-name, older"],
    [
      "entries with a name",
      "skills:\n  - { name: old, when: old }",
      "skills:\n  - { name: new-name, when: old }",
    ],
  ])("keeps the rest: %s", (_, before, after) => {
    expect(relink(before)).toBe(after);
  });

  it("finds a field inside another one", () => {
    expect(relink("meta:\n  skills: [old]", "meta.skills")).toBe("meta:\n  skills: [new-name]");
  });

  it.each([
    ["an alias", "x: &x old\nskills: [*x]"],
    ["an anchor used elsewhere", "skills: [&x old]\nother: *x"],
    ["two ways to name it", "skills:\n  - { name: old, path: a.md }"],
    ["another name only", "skills: [older]"],
    ["no such field", "other: [old]"],
    ["broken metadata", "skills: [old"],
  ])("refuses %s", (_, before) => {
    expect(relink(before)).toHaveProperty("cannot");
  });
});

it("does not write in the home directory", async () => {
  const source = { file: "~/.ai/agents/a.md", range: [1, 3] as [number, number] };
  const node = {
    id: "mine:agent:user:a",
    kind: "agent" as const,
    name: "a",
    vendor: "mine",
    layer: "user" as const,
    load: "instructed" as const,
    source,
    raw: {},
    ext: { unresolved: { skills: ["old"] }, unresolvedKinds: { skills: ["skill"] } },
  };
  const ir: HarnessIR = {
    schemaVersion: IR_SCHEMA_VERSION,
    vendors: ["mine"],
    nodes: [node],
    edges: [],
  };
  const op = { op: "relink" as const, id: node.id, field: "skills", from: "old", to: "new" };
  expect(await adapter.write?.(ir, { ops: [op] }, { root: tmpdir() })).toMatchObject({
    refused: [{ op: 0, reason: expect.stringContaining("outside the repository") }],
  });
});

describe("write of the custom adapter", () => {
  let root = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "dz-custom-write-"));
    put(
      ".daedalyze/config.yaml",
      `sources:
  - id: team
    adapter: custom
    root: .ai
    entities:
      agent: { files: [agents/*.md], edges: { canInvoke: skills } }
      skill: { files: [skills/*.md] }
`,
    );
    put(".ai/agents/lead.md", "---\nskills: [reveiw, polish]\n---\nLead.\n");
    put(".ai/skills/review.md", "Do.\n");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const put = (file: string, text: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  const LEAD = "team:agent:project:lead";
  const write = async (...ops: IRPatchOp[]) =>
    adapter.write?.(await adapter.parse({ root }), { ops }, { root });
  const relinkTo = (from: string, to: string): IRPatchOp => ({
    op: "relink",
    id: LEAD,
    field: "skills",
    from,
    to,
  });

  it("edits the line with the name", async () => {
    expect(await write(relinkTo("reveiw", "review"))).toEqual({
      edits: [{ file: ".ai/agents/lead.md", range: [2, 2], newText: "skills: [review, polish]\n" }],
    });
  });

  it("refuses names that are not there, targets that are not, and every other change", async () => {
    const reason = async (op: IRPatchOp) => JSON.stringify(await write(op));
    expect(await reason(relinkTo("deploy", "review"))).toContain("no unresolved name deploy");
    expect(await reason(relinkTo("polish", "gloss"))).toContain("no component gloss");
    // An agent is not what `canInvoke` leads to.
    expect(await reason(relinkTo("polish", "lead"))).toContain("no component lead");
    expect(await reason({ op: "remove", id: LEAD })).toContain("cannot be edited");
    expect(await reason({ op: "setText", id: LEAD, text: "x" })).toContain("cannot be edited");
  });
});
