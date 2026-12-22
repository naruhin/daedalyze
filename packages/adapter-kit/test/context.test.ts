import { type HarnessIR, IR_SCHEMA_VERSION, type IRNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import { defaultResolveContext, instructedBy } from "../src/index.ts";

const src = (file: string) => ({ file, range: [1, 1] as [number, number] });

const nodes: IRNode[] = [
  {
    id: "v:instruction:project:CLAUDE.md",
    kind: "instruction",
    name: "CLAUDE.md",
    vendor: "v",
    layer: "project",
    source: src("CLAUDE.md"),
    load: "always",
    raw: {},
  },
  {
    id: "s:document:project:glossary",
    kind: "document",
    name: "glossary",
    vendor: "s",
    layer: "project",
    source: src(".ai/knowledge/glossary.md"),
    load: "instructed",
    raw: {},
    docKind: "knowledge",
  },
  {
    id: "s:skill:project:review",
    kind: "skill",
    name: "review",
    vendor: "s",
    layer: "project",
    source: src(".ai/skills/review.md"),
    load: "instructed",
    raw: {},
  },
  {
    id: "s:instruction:project:policy",
    kind: "instruction",
    name: "policy",
    vendor: "s",
    layer: "project",
    source: src(".ai/policies/policy.md"),
    load: "instructed",
    raw: {},
    scope: { paths: ["**"] },
  },
];

const ir: HarnessIR = {
  schemaVersion: IR_SCHEMA_VERSION,
  vendors: ["s", "v"],
  nodes,
  edges: [
    {
      type: "references",
      from: "v:instruction:project:CLAUDE.md",
      to: "s:document:project:glossary",
    },
    { type: "references", from: "s:skill:project:review", to: "s:document:project:glossary" },
    { type: "contains", from: "v:instruction:project:CLAUDE.md", to: "s:skill:project:review" },
  ],
};

describe("defaultResolveContext with instructed nodes", () => {
  it("leaves instructed nodes out of every phase", () => {
    const points = [
      { phase: "session-start" },
      { phase: "file-access", path: "src/x.ts" },
      { phase: "skill-invoke", skill: "review" },
    ] as const;
    for (const at of points) {
      const ids = defaultResolveContext(ir, at).map((item) => item.nodeId);
      expect(
        ids.filter((id) => id.startsWith("s:")),
        at.phase,
      ).toEqual([]);
    }
    expect(defaultResolveContext(ir, { phase: "session-start" }).map((i) => i.nodeId)).toEqual([
      "v:instruction:project:CLAUDE.md",
    ]);
  });
});

describe("instructedBy", () => {
  it("returns the nodes with a references edge to the node, sorted by id", () => {
    expect(instructedBy(ir, "s:document:project:glossary").map((n) => n.id)).toEqual([
      "s:skill:project:review",
      "v:instruction:project:CLAUDE.md",
    ]);
  });

  it("ignores other edge types and unknown ids", () => {
    expect(instructedBy(ir, "s:skill:project:review")).toEqual([]);
    expect(instructedBy(ir, "nope")).toEqual([]);
  });
});
