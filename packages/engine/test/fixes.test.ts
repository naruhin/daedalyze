import { HarnessIR, IR_SCHEMA_VERSION, type IRNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import { fixer, fixPatch, lint } from "../src/index.ts";

interface Copy {
  vendor?: string;
  layer?: IRNode["layer"];
  load?: IRNode["load"];
  paths?: string[];
  line?: number;
}

/** An instruction file with one rule, the same in every file. */
const file = (path: string, copy: Copy = {}): Pick<HarnessIR, "nodes" | "edges"> => {
  const { vendor = "v", layer = "project", load = "always", paths, line = 1 } = copy;
  const base = { vendor, layer, load, raw: null };
  const source = { file: path, range: [line, line] as [number, number] };
  const id = `${vendor}:instruction:${layer}:${path}`;
  return {
    nodes: [
      {
        ...base,
        id,
        kind: "instruction",
        name: path,
        source,
        ...(paths ? { scope: { paths } } : {}),
      },
      { ...base, id: `${id}#1`, kind: "rule", name: "r", source, text: "Never edit dist." },
    ],
    edges: [{ type: "contains", from: id, to: `${id}#1` }],
  };
};
const harness = (...files: Pick<HarnessIR, "nodes" | "edges">[]): HarnessIR =>
  HarnessIR.parse({
    schemaVersion: IR_SCHEMA_VERSION,
    vendors: ["v"],
    nodes: files.flatMap((f) => f.nodes),
    edges: files.flatMap((f) => f.edges),
  });
/** Files a copy can be removed from, with the kind of the fix. */
const removable = (ir: HarnessIR) =>
  lint(ir)
    .filter((f) => f.code === "context/duplicate-rule")
    .flatMap((f) => fixer(ir)(f).map((fix) => `${fix.kind} ${f.vendor ?? ""}${f.source.file}`))
    .sort();

describe("fixes of a duplicated rule", () => {
  it("are mechanical when one copy is loaded at every start and the other is not", () => {
    const ir = harness(file("A.md"), file("src/A.md", { load: "conditional", paths: ["src/**"] }));
    expect(removable(ir)).toEqual(["mechanical src/A.md"]);
  });

  it("are a choice when both are always loaded, and keep the copy further up", () => {
    expect(removable(harness(file("A.md"), file("B.md")))).toEqual(["choice A.md", "choice B.md"]);
    expect(removable(harness(file("A.md"), file("src/A.md")))).toEqual(["choice src/A.md"]);
    expect(removable(harness(file("A.md"), file(".v/rules/x.md")))).toEqual([
      "choice .v/rules/x.md",
      "choice A.md",
    ]);
  });

  it("compare the paths of copies loaded on a condition", () => {
    const on = (path: string, ...paths: string[]) => file(path, { load: "conditional", paths });
    expect(removable(harness(on(".v/a.md", "x/**"), on(".v/b.md", "y/**")))).toEqual([]);
    expect(
      removable(harness(on(".v/a.md", "x/**", "y/**"), on(".v/b.md", "y/**", "x/**"))),
    ).toEqual(["choice .v/a.md", "choice .v/b.md"]);
  });

  it("never rely on a copy others do not have, nor touch one outside the project", () => {
    expect(removable(harness(file("A.md"), file("~/A.md", { layer: "user" })))).toEqual([]);
    expect(removable(harness(file("A.md"), file("A.local.md", { layer: "local" })))).toEqual([
      "choice A.local.md",
    ]);
  });

  it("are left out while another vendor would lose the rule", () => {
    const shared = [file("A.md"), file("B.md"), file("B.md", { vendor: "w" })];
    expect(removable(harness(...shared))).toEqual(["choice A.md"]);
    expect(removable(harness(...shared, file("C.md", { vendor: "w" })))).toContain("choice B.md");
  });
});

describe("fixPatch", () => {
  it("puts what the user typed into the patch, and wants it typed", () => {
    const skill: IRNode = {
      id: "v:skill:project:s",
      kind: "skill",
      name: "s",
      vendor: "v",
      layer: "project",
      load: "on-invoke",
      raw: {},
      source: { file: "s/SKILL.md", range: [1, 1] },
    };
    const ir = harness({ nodes: [skill], edges: [] });
    const [finding] = lint(ir);
    const [fix] = finding ? fixer(ir)(finding) : [];
    expect(fix?.kind).toBe("input");
    if (!fix) return;
    expect(fixPatch(fix, " Use it for s. ")).toEqual({
      ops: [{ op: "setField", id: skill.id, field: "description", value: "Use it for s." }],
    });
    expect(() => fixPatch(fix, " ")).toThrow("a value is needed");
  });

  it("has nothing for a finding without a safe fix", () => {
    expect(fixer(harness())({ code: "security/secret-in-config" })).toEqual([]);
  });
});
