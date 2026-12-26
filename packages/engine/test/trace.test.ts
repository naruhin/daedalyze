import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HarnessIR, TraceEvent } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import {
  bindEvents,
  coverage,
  orderEvents,
  relativeToRepo,
  type TraceSession,
} from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const ir = HarnessIR.parse(
  JSON.parse(readFileSync(join(fixtures, "basic/expected/claude-code.ir.json"), "utf8")),
);
const golden = JSON.parse(
  readFileSync(join(fixtures, "traces/claude-code/expected/claude-code.events.json"), "utf8"),
) as Record<string, unknown[]>;
const session = (file: string): TraceSession => {
  const events = (golden[file] ?? []).map((e) => TraceEvent.parse(e));
  return { vendor: "claude-code", sessionId: events[0]?.sessionId ?? file, events };
};
const S1 = session("S1.jsonl");
const S2 = session("S2.jsonl");
const options = { root: "/w/basic", builtins: { "claude-code": { agents: ["general-purpose"] } } };
const id = (suffix: string) => ir.nodes.find((n) => n.id.endsWith(suffix))?.id;

describe("bindEvents", () => {
  it("binds skills, commands, agents, MCP servers and hooks by name within the vendor", () => {
    const { events } = bindEvents(ir, S1.events, options);
    const refsOf = (type: string) => events.filter((e) => e.type === type).flatMap((e) => e.refs);
    expect(refsOf("skill.invoked")).toEqual([
      id(":skill:project:security-checklist"),
      id(":command:project:release-notes"),
    ]);
    expect(refsOf("agent.spawned")).toEqual([id(":agent:project:code-reviewer")]);
    expect(refsOf("mcp.call")).toEqual([id(":mcpServer:project:tracker")]);
    expect(refsOf("hook.fired")).toEqual([
      id("PreToolUse:Bash:0.0"),
      id("PostToolUse:Edit|Write:0.0"),
    ]);
  });

  it("reports components the config does not have, except vendor built-ins", () => {
    const s1 = bindEvents(ir, S1.events, options).unbound.map((u) => [u.kind, u.name]);
    expect(s1).toEqual([
      ["instruction", "src/api/CLAUDE.md"],
      ["skill", "deploy-prod"],
    ]);
    const s2 = bindEvents(ir, S2.events, options).unbound.map((u) => [u.kind, u.name]);
    // general-purpose is built in; MultiEdit is outside the matcher Edit|Write (two hooks ran).
    expect(s2).toEqual([
      ["hook", "PostToolUse:MultiEdit"],
      ["hook", "PostToolUse:MultiEdit"],
    ]);
  });

  it("applies a built-in name only to sessions of the versions that ship it", () => {
    // S2 ran Claude Code 1.0.55.
    const names = (since: string) =>
      bindEvents(ir, S2.events, {
        ...options,
        builtins: { "claude-code": { agents: [{ name: "general-purpose", since }] } },
      }).unbound.map((u) => u.name);
    expect(names("1.0.0")).not.toContain("general-purpose");
    expect(names("2.0.0")).toContain("general-purpose");
  });

  it("treats built-in names with a trailing * as prefixes", () => {
    const base = S1.events.find((e) => e.type === "mcp.call");
    if (!base) throw new Error("no mcp.call in S1");
    const calls = ["account_Mail", "accounting"].map((server) => ({ ...base, server }));
    const unbound = bindEvents(ir, calls, {
      ...options,
      builtins: { "claude-code": { mcpServers: ["account_*"] } },
    }).unbound.map((u) => u.name);
    expect(unbound).toEqual(["accounting"]);
  });

  it("does not bind other vendors' components by name", () => {
    const codexSession = S1.events.map((e) => ({ ...e, vendor: "codex" }));
    expect(bindEvents(ir, codexSession, options).events.every((e) => e.refs.length === 0)).toBe(
      true,
    );
  });

  it("binds file reads to components by repo-relative path, across vendors", () => {
    const read = TraceEvent.parse({
      ...S1.events[0],
      type: "tool.call",
      callId: "x",
      tool: "Read",
      paths: ["/w/basic/.claude/agents/code-reviewer.md"],
    });
    expect(bindEvents(ir, [{ ...read, vendor: "other" }], options).events[0]?.refs).toEqual([
      id(":agent:project:code-reviewer"),
    ]);
  });

  it("relativizes logged paths to the repository or home", () => {
    expect(relativeToRepo("/w/basic/src/a.ts", { root: "/w/basic/" })).toBe("src/a.ts");
    expect(relativeToRepo("/home/u/.claude/CLAUDE.md", { root: "/w/basic", home: "/home/u" })).toBe(
      "~/.claude/CLAUDE.md",
    );
    expect(relativeToRepo("/elsewhere/x", { root: "/w/basic" })).toBe("/elsewhere/x");
    // A directory of the vendor that is not in the home, or under another name in it.
    for (const path of ["/data/codex", "/home/u/.codex-work"]) {
      const options = { root: "/w/basic", home: "/home/u", moved: { ".codex": { path } } };
      expect(relativeToRepo(`${path}/AGENTS.md`, options)).toBe("~/.codex/AGENTS.md");
    }
  });
});

describe("coverage", () => {
  it("counts sessions and uses per component", () => {
    const report = coverage(ir, [S1, S2], options);
    const row = (suffix: string) => report.rows.find((r) => r.nodeId === id(suffix));
    expect(report.sessions).toBe(2);
    expect(row(":command:project:release-notes")).toMatchObject({ sessions: 2, uses: 2 });
    expect(row(":skill:project:security-checklist")).toMatchObject({ sessions: 1, uses: 1 });
    expect(row(":instruction:project:CLAUDE.md")?.observable).toBe(false);
    expect(report.unbound.find((u) => u.name === "deploy-prod")).toMatchObject({
      sessions: 1,
      example: { sessionId: "S1", file: "S1.jsonl", line: 29 },
    });
  });

  it("marks hooks the vendor does not log as n/a and partly logged ones as lower bounds", () => {
    const report = coverage(ir, [S1, S2], {
      ...options,
      gaps: {
        "claude-code": {
          hooks: [
            { events: ["PostToolUse"], missing: "all" },
            { since: "2.0.0", except: ["PostToolUse"], missing: "silent" },
          ],
        },
      },
    });
    const hook = (suffix: string) => report.rows.find((r) => r.nodeId.endsWith(suffix));
    expect(hook("PostToolUse:Edit|Write:0.0")).toMatchObject({ observable: false });
    // S1 ran 2.1.200 (silent runs missing), S2 ran 1.0.55 (complete).
    expect(hook("PreToolUse:Bash:0.0")).toMatchObject({ observable: true, partial: true });
    expect(coverage(ir, [S2], options).rows.some((r) => r.partial)).toBe(false);
  });

  it("reports a hook that never ran only over sessions whose logs show all its runs", () => {
    const five = [S2, S2, S2, S2, S2].map((s, i) => ({ ...s, sessionId: `S2-${i}` }));
    const neverUsed = (gaps?: Parameters<typeof coverage>[2]["gaps"]) =>
      coverage(ir, five, { ...options, ...(gaps ? { gaps } : {}) })
        .findings.filter((f) => f.code === "trace/never-used")
        .map((f) => f.nodeId);
    // S2 (1.0.55) ran no Bash command and edited only with MultiEdit.
    expect(neverUsed()).toEqual(
      expect.arrayContaining([id("PreToolUse:Bash:0.0"), id("PostToolUse:Edit|Write:0.0")]),
    );
    // Where silent runs are not logged, zero logged runs proves nothing.
    const silent = neverUsed({
      "claude-code": { hooks: [{ events: ["PreToolUse"], missing: "silent" }] },
    });
    expect(silent).not.toContain(id("PreToolUse:Bash:0.0"));
    expect(silent).toContain(id("PostToolUse:Edit|Write:0.0"));
  });

  it("reports never-used components only with enough sessions of their vendor", () => {
    const few = coverage(ir, [S1, S2], options).findings.filter(
      (f) => f.code === "trace/never-used",
    );
    expect(few).toEqual([]);
    const many = coverage(
      ir,
      [S2, S2, S2, S2, S2].map((s, i) => ({ ...s, sessionId: `S2-${i}` })),
      options,
    );
    const unused = many.findings.filter((f) => f.code === "trace/never-used").map((f) => f.nodeId);
    expect(unused).toContain(id(":skill:project:security-checklist"));
    expect(unused).toContain(id(":mcpServer:project:tracker"));
    expect(unused).not.toContain(id(":command:project:release-notes"));
    expect(many.findings.find((f) => f.nodeId === id(":mcpServer:project:tracker"))?.level).toBe(
      "warn",
    );
  });

  it("checks subagent returns against the budget", () => {
    const report = coverage(ir, [S1], {
      ...options,
      budgets: { subagent_return_tokens: { warn: 50, fail: 90 } },
    });
    expect(report.findings.filter((f) => f.code === "trace/subagent-return")).toEqual([
      expect.objectContaining({
        level: "error",
        nodeId: id(":agent:project:code-reviewer"),
        sessions: ["S1"],
      }),
    ]);
  });

  it("warns of what is not in the config only once the user layer was read", () => {
    const ghost = (more: object) =>
      coverage(ir, [S1], { ...options, ...more }).findings.find(
        (f) => f.code === "trace/unknown-component" && f.message.includes("deploy-prod"),
      );
    expect(ghost({})).toMatchObject({ level: "info" });
    expect(ghost({})?.recommendation).toContain("not read now");
    expect(ghost({ userLayer: true })).toMatchObject({ level: "warn" });
  });

  it("points a finding at its event in the timeline of the example session", () => {
    // Shuffled: the position follows the time, not the place in the log.
    const shuffled = { ...S1, events: [...S1.events].reverse() };
    const report = coverage(ir, [shuffled], {
      ...options,
      budgets: { subagent_return_tokens: { warn: 50 } },
    });
    const timeline = orderEvents(shuffled.events);
    expect(timeline[0]?.type).toBe("session.start");
    const eventOf = (code: string, text: string) => {
      const finding = report.findings.find((f) => f.code === code && f.message.includes(text));
      return timeline[finding?.eventIndex?.S1 ?? -1];
    };
    expect(eventOf("trace/unknown-component", "deploy-prod")).toMatchObject({
      type: "skill.invoked",
      skill: "deploy-prod",
    });
    expect(eventOf("trace/subagent-return", "code-reviewer")).toMatchObject({
      type: "agent.returned",
      agent: "code-reviewer",
    });
    // Findings about the absence of a use have no event.
    expect(report.findings.filter((f) => f.code === "trace/never-used" && f.eventIndex)).toEqual(
      [],
    );
  });

  it("binds to the loaded one of two components with a name; a blocked hook is not unused", () => {
    const skill = ir.nodes.find((n) => n.id === id(":skill:project:security-checklist"));
    const hook = ir.nodes.find((n) => n.id === id("PreToolUse:Bash:0.0"));
    if (!skill || !hook) throw new Error("no skill or hook");
    const overridden = {
      ...skill,
      id: "claude-code:skill:user:security-checklist",
      layer: "user" as const,
      load: "never" as const,
      ext: { notLoaded: "overridden" },
    };
    const both = { ...ir, nodes: [overridden, ...ir.nodes] };
    const used = bindEvents(both, S1.events, options).events.filter(
      (e) => e.type === "skill.invoked" && e.skill === "security-checklist",
    );
    expect(used.map((e) => e.refs)).toEqual([[skill.id]]);

    const unused = (node: typeof hook) =>
      coverage(
        { ...ir, nodes: [node] },
        [{ ...S1, events: S1.events.filter((e) => e.type !== "hook.fired") }],
        { ...options, minSessions: 1 },
      ).findings.map((f) => f.code);
    expect(unused(hook)).toContain("trace/never-used");
    expect(unused({ ...hook, ext: { ...hook.ext, notLoaded: "policy" } })).not.toContain(
      "trace/never-used",
    );
  });

  it("flags hooks that block most of their runs", () => {
    const blocked = S1.events.filter((e) => e.type === "hook.fired" && e.decision === "block");
    const events = [...S1.events, ...blocked, ...blocked, ...blocked, ...blocked];
    const report = coverage(ir, [{ ...S1, events }], options);
    expect(report.findings.find((f) => f.code === "trace/hook-blocks")).toMatchObject({
      nodeId: id("PostToolUse:Edit|Write:0.0"),
    });
  });
});

describe("binding Codex sessions", () => {
  const codexIr = HarnessIR.parse(
    JSON.parse(readFileSync(join(fixtures, "basic/expected/codex.ir.json"), "utf8")),
  );
  const codexGolden = JSON.parse(
    readFileSync(join(fixtures, "traces/codex/expected/codex.events.json"), "utf8"),
  ) as Record<string, unknown[]>;
  const file = Object.keys(codexGolden).find((f) => f.includes("000000000001")) ?? "";
  const events = (codexGolden[file] ?? []).map((e) => TraceEvent.parse(e));

  it("binds skill reads, the spawned agent, MCP calls and AGENTS.md reads", () => {
    const { events: bound, unbound } = bindEvents(codexIr, events, { root: "/w/basic" });
    const refs = (type: string) => bound.filter((e) => e.type === type).flatMap((e) => e.refs);
    const cid = (suffix: string) => codexIr.nodes.find((n) => n.id.endsWith(suffix))?.id;
    expect(refs("skill.invoked")).toEqual([cid(":skill:project:security-checklist")]);
    expect(refs("agent.spawned")).toEqual([cid(":agent:project:reviewer")]);
    expect(refs("mcp.call")).toEqual([cid(":mcpServer:project:tracker")]);
    expect(refs("tool.call")).toContain(cid(":instruction:project:AGENTS.md"));
    expect(unbound.map((u) => [u.kind, u.name])).toEqual([["skill", "deploy-prod"]]);
  });
});

describe("a file that holds several components", () => {
  it("counts a read for each instructed one, not for a hook further down", () => {
    const custom = HarnessIR.parse(
      JSON.parse(readFileSync(join(fixtures, "custom-data/expected/custom.ir.json"), "utf8")),
    );
    const call = S1.events.find((e) => e.type === "tool.call");
    if (call?.type !== "tool.call") throw new Error("S1 has no tool call");
    const read = { ...call, tool: "Read", paths: ["/w/basic/.team/harness.yaml"] };
    const refs = bindEvents(custom, [read], options).events[0]?.refs ?? [];
    expect([...refs].sort()).toEqual([
      "team-data:agent:project:builder",
      "team-data:agent:project:planner",
      "team-data:skill:project:review",
    ]);
  });
});
