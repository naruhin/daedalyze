import { HarnessIR, IR_SCHEMA_VERSION, type IRNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import { graphView, toDot, toMermaid } from "../src/index.ts";

const node = (id: string, kind: IRNode["kind"], vendor: string, load: IRNode["load"] = "always") =>
  ({
    id,
    kind,
    vendor,
    name: id.split(":").at(-1) ?? id,
    load,
    layer: "project",
    source: { file: "x.md", range: [1, 1] },
    raw: "",
  }) as IRNode;

const ir: HarnessIR = {
  schemaVersion: IR_SCHEMA_VERSION,
  vendors: ["a", "b"],
  nodes: [
    node('a:instruction:"quoted"', "instruction", "a"),
    node("a:rule:r1", "rule", "a"),
    node("b:skill:s", "skill", "b", "instructed"),
  ],
  edges: [
    { from: 'a:instruction:"quoted"', to: "a:rule:r1", type: "contains" },
    { from: 'a:instruction:"quoted"', to: "b:skill:s", type: "references" },
  ],
};

describe("graph export", () => {
  it("drops rules and their edges unless asked", () => {
    expect(graphView(ir).nodes.map((n) => n.kind)).toEqual(["instruction", "skill"]);
    expect(graphView(ir).edges.map((e) => e.type)).toEqual(["references"]);
    expect(graphView(ir, { rules: true }).edges).toHaveLength(2);
  });

  it("writes DOT with one cluster per vendor, escaped ids and dashed instructed nodes", () => {
    const dot = toDot(ir);
    expect(dot).toContain('label="a"');
    expect(dot).toContain('label="b"');
    expect(dot).toContain('"a:instruction:\\"quoted\\""');
    expect(dot).toMatch(
      /"b:skill:s" \[label="skill\\ns\\n\(instructed\)", shape=component, style="dashed"\]/,
    );
    expect(dot).toContain('-> "b:skill:s" [label="references"]');
  });

  it("writes Mermaid with positional ids, escaped labels and dotted references", () => {
    const mermaid = toMermaid(ir);
    expect(mermaid).toContain('n0["instruction<br/>#quot;quoted#quot;<br/>(always)"]');
    expect(mermaid).toContain("n0 -.->|references| n1");
    expect(HarnessIR.safeParse(graphView(ir)).success).toBe(true);
  });
});
