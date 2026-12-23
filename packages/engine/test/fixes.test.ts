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

  it("do not take a second path to the same file for a copy", () => {
    const ir = harness(file("A.md"), file("B.md"));
    const [finding] = lint(ir);
    expect(finding && fixer(ir)(finding)).toHaveLength(1);
    expect(finding && fixer(ir, { realFile: () => "A.md" })(finding)).toEqual([]);
  });

  it("are left out while another vendor would lose the rule", () => {
    const shared = [file("A.md"), file("B.md"), file("B.md", { vendor: "w" })];
    expect(removable(harness(...shared))).toEqual(["choice A.md"]);
    expect(removable(harness(...shared, file("C.md", { vendor: "w" })))).toContain("choice B.md");
  });
});

describe("removal of a component no session used", () => {
  const skill = (path: string, more: Partial<IRNode> = {}) =>
    ({
      id: `v:skill:project:${path}`,
      kind: "skill",
      name: "s",
      description: "Use it when a release is due.",
      vendor: "v",
      layer: "project",
      load: "on-invoke",
      raw: {},
      source: { file: `${path}/SKILL.md`, range: [1, 9] },
      ...more,
    }) as IRNode;
  const unused = (node: IRNode, searched = 20) => ({
    code: "trace/never-used",
    nodeId: node.id,
    searched,
  });

  it("is offered as a choice, from 20 sessions on", () => {
    const node = skill("a");
    const fixes = fixer(harness({ nodes: [node], edges: [] }));
    expect(fixes(unused(node))).toEqual([
      {
        title: "Remove skill s",
        kind: "choice",
        patch: { ops: [{ op: "remove", id: node.id }] },
      },
    ]);
    expect(fixes(unused(node, 19))).toEqual([]);
  });

  it("is not offered outside the project, or while another component relies on it", () => {
    const home = skill("~/a", { layer: "user" });
    expect(fixer(harness({ nodes: [home], edges: [] }))(unused(home))).toEqual([]);
    const [node, other] = [skill("a"), skill("b")];
    const to = (type: "references" | "overrides") =>
      fixer(harness({ nodes: [node, other], edges: [{ type, from: other.id, to: node.id }] }));
    expect(to("references")(unused(node))).toEqual([]);
    expect(to("overrides")(unused(node))).toHaveLength(1);
  });

  it("is not offered while something else is read from the same file, by a link too", () => {
    const [node, other] = [skill("a"), skill("b", { vendor: "w" })];
    const ir = harness({ nodes: [node, other], edges: [] });
    expect(fixer(ir)(unused(node))).toHaveLength(1);
    expect(fixer(ir, { realFile: () => "same" })(unused(node))).toEqual([]);
  });
});

describe("repair of an unresolved reference", () => {
  const node = (kind: "agent" | "skill", name: string, more: Partial<IRNode> = {}) =>
    ({
      id: `v:${kind}:project:${name}`,
      kind,
      name,
      vendor: "v",
      layer: "project",
      load: "instructed",
      raw: {},
      source: { file: `${kind}/${name}.md`, range: [1, 9] },
      ...more,
    }) as IRNode;
  const lead = (...unresolved: string[]) =>
    node("agent", "lead", {
      ext: { unresolved: { skills: unresolved }, unresolvedKinds: { skills: ["skill"] } },
    });
  const titles = (nodes: IRNode[], edges: HarnessIR["edges"] = []) => {
    const ir = harness({ nodes, edges });
    return lint(ir)
      .filter((f) => f.code === "references/unresolved")
      .flatMap((f) => fixer(ir)(f).map((fix) => `${fix.kind}: ${fix.title}`));
  };
  const skill = (name: string) => node("skill", name);

  it("takes the one name of a fitting kind that is a typo away", () => {
    expect(titles([lead("db-migraton", "human"), skill("db-migration"), skill("review")])).toEqual([
      "mechanical: In skills, replace db-migraton with db-migration",
    ]);
    expect(titles([lead("reveiw"), skill("review")])).toHaveLength(1);
    // An agent of that name is not what a list of skills means.
    expect(titles([lead("reveiw"), node("agent", "review")])).toEqual([]);
  });

  it("does not guess between two names, versions, short names or what is listed already", () => {
    expect(titles([lead("lints"), skill("lint"), skill("links")])).toEqual([]);
    expect(titles([lead("deploy-v1"), skill("deploy-v2")])).toEqual([]);
    expect(titles([lead("add"), skill("ad")])).toEqual([]);
    expect(titles([lead("deploy"), skill("review")])).toEqual([]);
    const [from, to] = [lead("reveiw"), skill("review")];
    expect(titles([from, to], [{ type: "canInvoke", from: from.id, to: to.id }])).toEqual([]);
    expect(titles([lead("reveiw", "reviw"), skill("review")])).toEqual([]);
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
