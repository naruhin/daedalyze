import { describe, expect, it } from "vitest";
import { z } from "zod";
import { HarnessIR, IR_SCHEMA_VERSION, TraceEvent } from "../src/index.ts";

const node = {
  id: "claude-code:skill:project:security-checklist",
  kind: "skill",
  name: "security-checklist",
  vendor: "claude-code",
  layer: "project",
  source: { file: ".claude/skills/security-checklist/SKILL.md", range: [1, 12] },
  load: "on-invoke",
  raw: { name: "security-checklist" },
  description: "Checks a change against the security checklist",
};

describe("HarnessIR", () => {
  it("accepts a minimal valid IR", () => {
    const ir = {
      schemaVersion: IR_SCHEMA_VERSION,
      vendors: ["claude-code"],
      nodes: [node],
      edges: [],
    };
    expect(HarnessIR.parse(ir).nodes).toHaveLength(1);
  });

  it("rejects a node without a source", () => {
    const { source: _source, ...broken } = node;
    const ir = {
      schemaVersion: IR_SCHEMA_VERSION,
      vendors: ["claude-code"],
      nodes: [broken],
      edges: [],
    };
    expect(HarnessIR.safeParse(ir).success).toBe(false);
  });

  it("rejects an unknown schema version", () => {
    const ir = { schemaVersion: "9.9.9", vendors: [], nodes: [], edges: [] };
    expect(HarnessIR.safeParse(ir).success).toBe(false);
  });

  it("requires hook handlers to be one of the known shapes", () => {
    const hook = {
      ...node,
      id: "claude-code:hook:project:PreToolUse:Bash:0.0",
      kind: "hook",
      name: "PreToolUse:Bash:0.0",
      load: "never",
      event: "pre-tool-use",
      rawEvent: "PreToolUse",
      handler: { type: "shell" },
    };
    const ir = {
      schemaVersion: IR_SCHEMA_VERSION,
      vendors: ["claude-code"],
      nodes: [hook],
      edges: [],
    };
    expect(HarnessIR.safeParse(ir).success).toBe(false);
  });
});

describe("HarnessIR 0.2.0 additions", () => {
  const wrap = (nodes: unknown[], edges: unknown[] = []) => ({
    schemaVersion: IR_SCHEMA_VERSION,
    vendors: ["ai-spec"],
    nodes,
    edges,
  });
  const doc = {
    ...node,
    id: "ai-spec:document:project:glossary",
    kind: "document",
    name: "glossary",
    vendor: "ai-spec",
    source: { file: ".ai/knowledge/glossary.md", range: [1, 20] },
    load: "instructed",
    raw: {},
    docKind: "knowledge",
  };

  it("is version 0.3.0", () => {
    expect(IR_SCHEMA_VERSION).toBe("0.3.0");
  });

  it("accepts a document node with and without docKind", () => {
    const { docKind: _docKind, ...plain } = doc;
    const parsed = HarnessIR.parse(wrap([doc, { ...plain, id: `${doc.id}-2` }]));
    expect(parsed.nodes.map((n) => n.kind)).toEqual(["document", "document"]);
  });

  it("accepts the instructed load mode and a references edge", () => {
    const instruction = {
      ...node,
      id: "claude-code:instruction:project:CLAUDE.md",
      kind: "instruction",
      name: "CLAUDE.md",
      load: "always",
    };
    const edge = { type: "references", from: instruction.id, to: doc.id };
    expect(HarnessIR.parse(wrap([instruction, doc], [edge])).edges).toEqual([edge]);
  });

  it("accepts agent status and skill triggers, and rejects an unknown status", () => {
    const agent = { ...node, id: "a:agent:project:x", kind: "agent", status: "deprecated" };
    const skill = { ...node, triggers: ["review this", "check security"] };
    expect(HarnessIR.safeParse(wrap([agent, skill])).success).toBe(true);
    expect(HarnessIR.safeParse(wrap([{ ...agent, status: "retired" }])).success).toBe(false);
  });

  it("rejects an unknown load mode", () => {
    expect(HarnessIR.safeParse(wrap([{ ...doc, load: "maybe" }])).success).toBe(false);
  });
});

describe("TraceEvent", () => {
  it("accepts a tool result event", () => {
    const event = {
      type: "tool.result",
      ts: "2026-12-20T14:00:00Z",
      sessionId: "s1",
      agentPath: ["root"],
      vendor: "claude-code",
      origin: "observed",
      refs: [],
      callId: "c1",
      tool: "Bash",
      status: "ok",
      resultTokens: 420,
    };
    expect(TraceEvent.parse(event).type).toBe("tool.result");
  });

  it("accepts the 0.3.0 fields: log source, paths, sizes, optional compaction result", () => {
    const common = {
      ts: "2026-12-20T14:00:00Z",
      sessionId: "s1",
      agentPath: ["main"],
      vendor: "claude-code",
      origin: "observed",
      refs: [],
      source: { file: "/logs/s1.jsonl", line: 3 },
    };
    expect(
      TraceEvent.parse({
        ...common,
        type: "tool.call",
        callId: "c",
        tool: "Read",
        paths: ["a.ts"],
      }),
    ).toHaveProperty("source.line", 3);
    expect(TraceEvent.parse({ ...common, type: "context.compacted", tokensBefore: 100 }).type).toBe(
      "context.compacted",
    );
    expect(TraceEvent.parse({ ...common, type: "session.start", from: "log" }).type).toBe(
      "session.start",
    );
    expect(
      TraceEvent.safeParse({ ...common, source: { file: "x", line: 0 }, type: "session.end" })
        .success,
    ).toBe(false);
  });

  it("rejects an event of an unknown type", () => {
    expect(TraceEvent.safeParse({ type: "nope" }).success).toBe(false);
  });
});

describe("JSON Schema export", () => {
  it("produces a schema for both roots", () => {
    expect(z.toJSONSchema(HarnessIR)).toHaveProperty("properties.nodes");
    expect(z.toJSONSchema(TraceEvent)).toHaveProperty("oneOf");
  });
});
