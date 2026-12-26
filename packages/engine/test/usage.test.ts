import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import {
  type ComponentUsage,
  coverage,
  exportUsage,
  mergeUsage,
  parseUsage,
  type TraceSession,
  type UsageExport,
  usageCoverage,
  usageText,
} from "../src/index.ts";

const node = (kind: string, name: string, more: object = {}): IRNode =>
  ({
    id: `cc:${kind}:${(more as { layer?: string }).layer ?? "project"}:${name}`,
    kind,
    name,
    vendor: "cc",
    layer: "project",
    source: { file: `.claude/${name}.md`, range: [1, 2] },
    load: "on-invoke",
    ...more,
  }) as unknown as IRNode;

const ir = {
  schemaVersion: 1,
  vendors: ["cc"],
  nodes: [
    node("skill", "deploy"),
    node("skill", "docs"),
    node("instruction", "CLAUDE.md", { load: "always" }),
    node("skill", "diary", {
      layer: "user",
      source: { file: "~/.claude/diary.md", range: [1, 2] },
    }),
    node("instruction", "CLAUDE.local.md", { layer: "local", load: "always" }),
    node("skill", "bundled", {
      layer: "plugin",
      source: { file: "~/.claude/plugins/p.md", range: [1, 1] },
    }),
  ],
  edges: [],
} as unknown as HarnessIR;

const session = (id: string, day: string, skills: string[]): TraceSession => ({
  vendor: "cc",
  sessionId: id,
  events: [
    { type: "session.start", ts: `${day}T09:00:00Z` },
    ...skills.map((skill) => ({ type: "skill.invoked", ts: `${day}T10:00:00Z`, skill })),
  ].map((e) => ({ vendor: "cc", sessionId: id, agentPath: [], refs: [], ...e })) as never,
});

const exported = (id: string, sessions: TraceSession[], createdAt = "2026-12-20T10:00:00.000Z") =>
  exportUsage(coverage(ir, sessions, { root: "/home/ann/shop" }), sessions, { id, createdAt });

const ann = exported("ann", [
  session("secret-session", "2026-12-01", ["deploy", "deploy", "diary", "my-own-idea"]),
  session("s2", "2026-12-03", ["bundled"]),
]);
const bob = exported("bob", [session("s3", "2026-11-05", ["docs"])]);
const skill = (file: { components: ComponentUsage[] }, name: string) =>
  file.components.find((c) => c.id === `cc:skill:project:${name}`);

describe("usage of a team", () => {
  it("exports counts of the components of the repository, and nothing else", () => {
    expect(ann.file).toEqual({
      kind: "export",
      id: "ann",
      createdAt: "2026-12-20T10:00:00.000Z",
      vendors: { cc: { sessions: 2, from: "2026-12-01", to: "2026-12-03" } },
      components: [
        {
          id: "cc:instruction:project:CLAUDE.md",
          sessions: 0,
          uses: 0,
          searched: 2,
          observable: false,
        },
        { id: "cc:skill:project:deploy", sessions: 1, uses: 2, searched: 2 },
        { id: "cc:skill:project:docs", sessions: 0, uses: 0, searched: 2 },
      ],
    });
    expect(ann.leftOut).toBe(3);
    const text = usageText(ann.file);
    for (const secret of [
      "diary",
      "local",
      "bundled",
      "my-own-idea",
      "secret-session",
      "/home",
      "~",
    ])
      expect(text).not.toContain(secret);
    expect(parseUsage(text)).toEqual(ann.file);
  });

  it("adds exports up, of one machine only the newest, in any order", () => {
    const { file, replaced } = mergeUsage([ann.file, bob.file]);
    expect(replaced).toEqual([]);
    expect(file).toMatchObject({
      kind: "merged",
      exports: 2,
      vendors: { cc: { sessions: 3, from: "2026-11-05", to: "2026-12-03" } },
    });
    expect(skill(file, "deploy")).toEqual({
      id: "cc:skill:project:deploy",
      sessions: 1,
      uses: 2,
      searched: 3,
    });
    // No trace of whose counts these are.
    expect(usageText(file)).not.toMatch(/ann|bob|createdAt/);
    expect(parseUsage(usageText(file))).toEqual(file);

    const old = exported(
      "ann",
      [session("s1", "2026-10-01", ["docs"])],
      "2026-10-02T10:00:00.000Z",
    );
    expect(mergeUsage([ann.file, bob.file, ann.file]).file).toEqual(file);
    const again = mergeUsage([old.file, bob.file, ann.file]);
    expect(again.file).toEqual(file);
    expect(again.replaced).toEqual([0]);
  });

  it("keeps unknown what logs do not show", () => {
    const part = (id: string, c: Partial<ComponentUsage>): UsageExport => ({
      ...ann.file,
      id,
      components: [{ id: "h", sessions: 0, uses: 0, searched: 10, ...c }],
    });
    const of = (...files: UsageExport[]) => mergeUsage(files).file.components[0];
    const never = part("a", { observable: false });
    expect(of(never, part("b", { observable: false }))).toMatchObject({
      observable: false,
      searched: 0,
    });
    // Seen on one machine only: a lower bound, and only its sessions were searched.
    expect(of(never, part("b", {}))).toEqual({
      id: "h",
      sessions: 0,
      uses: 0,
      searched: 10,
      partial: true,
    });
    expect(of(part("a", { partial: true, searched: 4 }), part("b", {}))).toMatchObject({
      partial: true,
      searched: 14,
    });
  });

  it("judges the harness by the counts", () => {
    const { file } = mergeUsage([ann.file, bob.file]);
    const newer = {
      ...ir,
      nodes: [...ir.nodes.filter((n) => n.name !== "docs"), node("skill", "fresh")],
    } as HarnessIR;
    const report = usageCoverage(newer, file, { minSessions: 3 });
    expect(report).toMatchObject({
      sessions: 3,
      basis: { exports: 2, sessions: 3, from: "2026-11-05", to: "2026-12-03" },
      gone: ["cc:skill:project:docs"],
      notCounted: ["cc:skill:project:fresh"],
      // Nobody could use the new skill yet, and the logs never show the instruction.
      findings: [],
    });
    expect(report.rows.map((r) => r.name)).toEqual(["CLAUDE.md", "deploy"]);
    const alone = usageCoverage(ir, bob.file, { minSessions: 1 });
    expect(alone.findings.map((f) => [f.code, f.nodeId, f.searched])).toEqual([
      ["trace/never-used", "cc:skill:project:deploy", 1],
    ]);
  });

  it("refuses other files, newer versions and damaged ones", () => {
    const text = usageText(ann.file);
    const wrong: [string, string][] = [
      ["{", "it is not JSON"],
      ["null", "not a file of `dz usage`"],
      ['{"version": 1}', "not a file of `dz usage`"],
      [text.replace('"version": 1', '"version": 2'), "a newer Daedalyze wrote it (format 2"],
      [text.replace('"version": 1', '"version": "1"'), "it is damaged"],
      [text.replace('"uses": 2', '"uses": -2'), "it is damaged: components.1.uses"],
      [text.replace("project:docs", "project:deploy"), "has cc:skill:project:deploy twice"],
    ];
    for (const [bad, why] of wrong) expect(() => parseUsage(bad)).toThrow(why);
  });
});
