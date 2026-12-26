import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeProjectDir } from "@daedalyze/adapter-claude-code";
import type { TraceEvent } from "@daedalyze/ir";
import { TraceStore } from "@daedalyze/store";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type CallContext,
  dispatch,
  downsample,
  ErrorCodes,
  HarnessService,
  sessionStats,
  shareText,
} from "../src/index.ts";

// Views of the redesigned UI: dead weight, usage per line, impact of findings, session
// totals, the component page, the usage map and the swimlane marks.

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-views-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// fixtures/basic with a skill no session uses, a budget threshold that is crossed, and the
// Claude Code sessions S1, S2 and four copies of S2: enough sessions to report "never used".
const repo = join(tmp, "basic");
cpSync(join(fixtures, "basic/repo"), repo, { recursive: true });
mkdirSync(join(repo, ".claude/skills/unused-skill"), { recursive: true });
writeFileSync(
  join(repo, ".claude/skills/unused-skill/SKILL.md"),
  "---\nname: unused-skill\ndescription: Formats changelog entries for the release page of the project.\n---\nSteps.\n",
);
mkdirSync(join(repo, ".daedalyze"), { recursive: true });
writeFileSync(
  join(repo, ".daedalyze/config.yaml"),
  "budgets:\n  always_loaded_tokens: { warn: 10 }\n",
);
const home = join(tmp, "home");
const project = join(home, ".claude", "projects", encodeProjectDir(repo));
const posixRepo = repo.replace(/\\/g, "/");
const SESSIONS = new Set(["S1.jsonl", "S1", "S2.jsonl", "agent-old1.jsonl"]);
function copyLogs(from: string, to: string, top = true) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (top && !SESSIONS.has(name)) continue;
    const source = join(from, name);
    if (statSync(source).isDirectory()) copyLogs(source, join(to, name), false);
    else
      writeFileSync(join(to, name), readFileSync(source, "utf8").replaceAll("/w/basic", posixRepo));
  }
}
copyLogs(join(fixtures, "traces/claude-code/project"), project);
const s2 = readFileSync(join(project, "S2.jsonl"), "utf8");
for (const id of ["S3", "S4", "S5", "S6"]) {
  writeFileSync(
    join(project, `${id}.jsonl`),
    s2.replaceAll('"sessionId": "S2"', `"sessionId": "${id}"`),
  );
}

const SKILL = "claude-code:skill:project:unused-skill";
const REVIEWER = "claude-code:agent:project:code-reviewer";
const context: CallContext = { signal: new AbortController().signal, notify: () => {} };

let svc: HarnessService;
beforeAll(async () => {
  svc = new HarnessService({ path: repo, logsHome: home, store: join(tmp, "store.sqlite") });
  const result = await svc.importTraces({});
  expect(result).toMatchObject({ imported: 6, failed: [] });
});
afterAll(() => svc.close());

describe("shareText", () => {
  it("does not round a part to nothing or to all", () => {
    const texts = [0, 0.0004, 0.01, 0.256, 0.99, 0.996, 1].map(shareText);
    expect(texts).toEqual(["0%", "<1%", "1%", "26%", "99%", ">99%", "100%"]);
  });
});

describe("context", () => {
  it("weighs the lines at start that no session used", async () => {
    const { contexts } = await svc.contextList();
    const main = contexts.find((c) => c.vendor === "claude-code" && c.agent === null);
    const report = await svc.context({ vendor: "claude-code" });
    const line = report.report.lines.find((l) => l.nodeId === SKILL);
    expect(line?.tokens).toBeGreaterThan(0);
    expect(main?.deadWeight).toEqual({ tokens: line?.tokens, items: 1 });
    // No Codex session was imported: its components cannot be judged.
    expect(contexts.find((c) => c.vendor === "codex")?.deadWeight).toBeUndefined();
  });

  it("gives every judged line its use in the logs and the vendor's session count", async () => {
    const report = await svc.context({ vendor: "claude-code" });
    expect(report.sessions).toBe(6);
    const byId = new Map(report.report.lines.map((l) => [l.nodeId, l]));
    expect(byId.get(SKILL)?.usage).toEqual({ uses: 0, sessions: 0, observable: true });
    expect(byId.get(REVIEWER)?.usage).toMatchObject({ uses: 2, sessions: 1, observable: true });
    expect(byId.get("claude-code:instruction:project:CLAUDE.md")?.usage).toMatchObject({
      uses: null,
      observable: false,
    });
    const codex = await svc.context({ vendor: "codex" });
    expect(codex.sessions).toBe(0);
    expect(codex.report.lines.every((l) => l.usage === undefined)).toBe(true);
  });
});

describe("findings", () => {
  it("prices never-used components and crossed budgets per session", async () => {
    const report = await svc.context({ vendor: "claude-code" });
    const tokens = report.report.lines.find((l) => l.nodeId === SKILL)?.tokens;
    const { findings } = await svc.findings();
    const never = findings.find((f) => f.code === "trace/never-used" && f.nodeId === SKILL);
    expect(never?.impact).toEqual({ tokens, per: "session", sessions: 6 });
    expect(never?.searched).toBe(6);
    const budget = findings.find((f) => f.code === "budget/always-loaded");
    expect(budget?.impact).toEqual({ tokens: report.report.total - 10, per: "session" });
  });
});

describe("sessions", () => {
  it("lists each session with its totals from the logs", async () => {
    const list = await svc.sessionList({});
    expect(list.total).toBe(6);
    const s1 = list.sessions.find((s) => s.sessionId === "S1");
    const detail = await svc.session({ vendor: "claude-code", sessionId: "S1" });
    expect(s1?.summary).toMatchObject({
      modelCalls: detail.counts["model.call"],
      toolCalls: detail.counts["tool.call"],
      prompts: detail.counts["prompt.submitted"],
      compactions: detail.counts["context.compacted"] ?? 0,
      subagents: detail.counts["agent.spawned"],
      branch: "main",
    });
    const main = detail.context.filter((p) => p.agentPath.length <= 1 && !p.compactedFrom);
    expect(s1?.summary?.peakContext).toBe(Math.max(...main.map((p) => p.context ?? 0)));
    expect(s1?.summary?.sparkline.length).toBeLessThanOrEqual(24);
    expect(s1?.summary?.sparkline).not.toContain(0);
    expect(s1?.summary?.models.length).toBeGreaterThan(0);
    expect(s1?.summary?.durationMs).toBeGreaterThan(0);
  });

  it("filters by outcome and start time and sorts by peak context on the server", async () => {
    const all = (await svc.sessionList({ limit: 500 })).sessions;
    const issues = await svc.sessionList({ outcome: "issues" });
    const expected = all.filter(
      ({ summary: t }) => t && (t.errors > 0 || t.toolFailures > 0 || t.denied > 0),
    );
    expect(issues.total).toBe(expected.length);
    expect(issues.sessions.map((s) => s.sessionId)).toEqual(expected.map((s) => s.sessionId));
    const compacted = await svc.sessionList({ outcome: "compacted" });
    expect(compacted.sessions.every((s) => (s.summary?.compactions ?? 0) > 0)).toBe(true);

    const peak = await svc.sessionList({ sort: "peak", limit: 2 });
    expect(peak.total).toBe(all.length);
    const top = Math.max(...all.map((s) => s.summary?.peakContext ?? -1));
    expect(peak.sessions[0]?.summary?.peakContext ?? -1).toBe(top);
    const peaks = (await svc.sessionList({ sort: "peak", limit: 500 })).sessions.map(
      (s) => s.summary?.peakContext ?? -1,
    );
    expect(peaks).toEqual([...peaks].sort((a, b) => b - a));

    const starts = all.map((s) => s.startedAt).filter((t): t is string => t !== null);
    const middle = [...starts].sort()[Math.floor(starts.length / 2)] ?? "";
    const later = await svc.sessionList({ from: middle });
    const earlier = await svc.sessionList({ to: middle });
    expect(later.total + earlier.total).toBe(starts.length);
    expect(later.sessions.every((s) => (s.startedAt ?? "") >= middle)).toBe(true);
  });

  it("reads the events of a session once per import", async () => {
    const spy = vi.spyOn(TraceStore.prototype, "events");
    await svc.sessionList({});
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("keeps peaks and unknown points when it shrinks a sparkline", () => {
    const values = Array.from({ length: 100 }, (_, i) => (i === 50 ? 999 : i < 10 ? null : i));
    const points = downsample(values);
    expect(points).toHaveLength(24);
    expect(points).toContain(999);
    expect(points[0]).toBeNull();
    expect(downsample([1, null, 3])).toEqual([1, null, 3]);
  });

  it("counts failures, denials and errors, and names the most used skill", () => {
    const base = { sessionId: "x", agentPath: ["main"], vendor: "v", origin: "observed", refs: [] };
    const events = [
      { ...base, ts: "2026-01-01T00:00:00Z", type: "session.start", from: "log", gitBranch: "b" },
      ...["a", "b", "b"].map((skill) => ({
        ...base,
        ts: "2026-01-01T00:00:01Z",
        type: "skill.invoked",
        skill,
      })),
      {
        ...base,
        ts: "2026-01-01T00:00:02Z",
        type: "tool.result",
        callId: "1",
        tool: "Bash",
        status: "error",
      },
      {
        ...base,
        ts: "2026-01-01T00:00:03Z",
        type: "tool.result",
        callId: "2",
        tool: "Bash",
        status: "denied",
      },
      { ...base, ts: "2026-01-01T00:00:04Z", type: "error", errorType: "api", message: "" },
      {
        ...base,
        ts: "2026-01-01T00:00:05Z",
        type: "model.call",
        model: "m",
        inputTokens: 0,
        outputTokens: 1,
      },
    ] as TraceEvent[];
    const stats = sessionStats(events, {
      startedAt: "2026-01-01T00:00:00Z",
      endedAt: "2026-01-01T00:00:05Z",
      model: null,
    });
    expect(stats).toMatchObject({
      toolFailures: 1,
      denied: 1,
      errors: 1,
      topSkill: "b",
      branch: "b",
      durationMs: 5000,
      models: ["m"],
      peakContext: null,
      sparkline: [null],
    });
  });

  it("returns compact marks of a whole session for the swimlane", async () => {
    const ref = { vendor: "claude-code", sessionId: "S1" };
    const marks = await svc.marks(ref);
    const events = await svc.events({ ...ref, limit: 5000 });
    expect(marks.total).toBe(events.total);
    expect(marks.marks.map((m) => m.i)).toEqual(events.events.map((e) => e.index));
    expect(marks.marks.every((m) => m.t >= 0)).toBe(true);
    const calls = marks.marks.filter((m) => m.type === "model.call");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((m) => typeof m.tokens === "number" && m.tokens > 0)).toBe(true);
    expect(marks.marks.some((m) => m.status === "denied")).toBe(true);
    expect(marks.marks.find((m) => m.nodeId === REVIEWER)?.type).toBe("agent.spawned");
    expect((await svc.marks({ ...ref, limit: 3 })).marks).toHaveLength(3);
    await expect(
      dispatch(svc, "sessions/marks", { ...ref, limit: 20_001 }, context),
    ).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
  });
});

describe("component/get", () => {
  it("shows where a component loads, its use per agent and session, and its twin", async () => {
    const page = await svc.component({ nodeId: REVIEWER });
    expect(page.node.tokens?.count).toBe(page.bodyTokens);
    expect(page.atStart).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ vendor: "claude-code", agent: null, part: "metadata" }),
        expect.objectContaining({ vendor: "claude-code", agent: "code-reviewer", part: "full" }),
      ]),
    );
    expect(page.usage).toMatchObject({
      observable: true,
      uses: 2,
      sessions: 1,
      vendorSessions: 6,
      byAgent: [{ agent: null, uses: 2 }],
      bySession: [{ vendor: "claude-code", sessionId: "S1", uses: 2 }],
    });
    expect(page.twin).toMatchObject({ nodeId: "codex:agent:project:reviewer", vendor: "codex" });
    expect(page.findings.every((f) => f.nodeId === REVIEWER)).toBe(true);
  });

  it("gives a component the share and the place that the context has for it", async () => {
    const { atStart } = await svc.component({ nodeId: REVIEWER });
    expect(atStart.length).toBeGreaterThan(1);
    for (const { vendor, agent, share, rank, ranked } of atStart) {
      const { report } = await svc.context({ vendor, agent });
      const line = report.lines.find((l) => l.nodeId === REVIEWER);
      expect({ share, rank }).toEqual({ share: line?.share, rank: line?.rank });
      expect(share).toBeCloseTo((line?.tokens ?? 0) / report.total, 3);
      expect(ranked).toBe(report.lines.filter((l) => l.tokens !== null).length);
    }
  });

  it("lists the findings of a never-used skill and the instruction that holds a rule", async () => {
    const skill = await svc.component({ nodeId: SKILL });
    expect(skill.usage).toMatchObject({ observable: true, uses: 0, bySession: [] });
    expect(skill.findings.map((f) => f.code)).toContain("trace/never-used");
    expect(skill.twin).toMatchObject({ vendor: "codex", status: "only" });
    const ir = await svc.ir({ rules: true });
    const rule = ir.nodes.find((n) => n.kind === "rule" && n.vendor === "claude-code");
    const page = await svc.component({ nodeId: rule?.id ?? "" });
    expect(page.loadedBy).toEqual([
      ir.edges.find((e) => e.type === "contains" && e.to === rule?.id)?.from,
    ]);
  });

  it("refuses an unknown node", async () => {
    await expect(
      dispatch(svc, "component/get", { nodeId: "claude-code:skill:project:nope" }, context),
    ).rejects.toMatchObject({ code: ErrorCodes.NotFound });
    await expect(dispatch(svc, "component/get", {}, context)).rejects.toMatchObject({
      code: ErrorCodes.InvalidParams,
    });
  });
});

describe("usage/map", () => {
  it("links agents to what they used and to what they carry at start", async () => {
    const map = await svc.usageMap();
    const main = map.agents.find((a) => a.vendor === "claude-code" && a.agent === null);
    expect(main?.sessions).toBe(6);
    expect(map.edges).toContainEqual({
      agent: main?.key,
      nodeId: REVIEWER,
      uses: 2,
      sessions: 1,
      atStart: true,
    });
    expect(map.edges).toContainEqual({
      agent: main?.key,
      nodeId: SKILL,
      uses: 0,
      sessions: 0,
      atStart: true,
    });
    const items = new Set(map.items.map((i) => i.nodeId));
    expect(map.edges.every((e) => items.has(e.nodeId))).toBe(true);
    const keys = new Set(map.agents.map((a) => a.key));
    expect(map.edges.every((e) => keys.has(e.agent))).toBe(true);
    // A command is not listed at start: it has no start size.
    const command = map.items.find((i) => i.kind === "command");
    expect(command && "tokensAtStart" in command).toBe(false);
    // A reviewer that ran in a session is found by its config node.
    expect(map.agents.find((a) => a.agent === "code-reviewer")).toMatchObject({
      nodeId: REVIEWER,
      sessions: 1,
    });

    const codex = await svc.usageMap({ vendor: "codex" });
    expect(codex.agents.length).toBeGreaterThan(0);
    expect(codex.agents.every((a) => a.vendor === "codex" && a.sessions === 0)).toBe(true);
    expect(codex.edges.every((e) => e.atStart && e.uses === 0)).toBe(true);
  });

  it("lists every component but rules, wired or not, with its use", async () => {
    const map = await svc.usageMap();
    const ir = await svc.ir();
    const expected = ir.nodes.filter((n) => n.kind !== "rule").map((n) => n.id);
    expect(map.items.map((i) => i.nodeId).sort()).toEqual([...expected].sort());
    const wired = new Set(map.edges.map((e) => e.nodeId));
    // Codex has hooks no agent carries at start and no session used: still on the map.
    const loose = map.items.filter((i) => !wired.has(i.nodeId));
    expect(loose.length).toBeGreaterThan(0);
    expect(loose.every((i) => !("tokensAtStart" in i))).toBe(true);
    // The use of an item is the one of component/get, with fewer sessions.
    const skill = map.items.find((i) => i.nodeId === SKILL);
    const page = await svc.component({ nodeId: SKILL });
    const { byAgent: _, ...usage } = page.usage;
    expect(skill?.usage).toEqual({ ...usage, bySession: usage.bySession.slice(0, 20) });
    const reviewer = map.items.find((i) => i.nodeId === REVIEWER);
    expect(reviewer?.usage).toMatchObject({ uses: 2, sessions: 1, vendorSessions: 6 });
    expect(reviewer?.usage?.bySession).toHaveLength(1);

    const codex = await svc.usageMap({ vendor: "codex" });
    expect(codex.items.length).toBeGreaterThan(0);
    expect(codex.items.every((i) => i.vendor === "codex")).toBe(true);
    expect(codex.items.every((i) => i.usage?.vendorSessions === 0)).toBe(true);
  });
});

describe("structure/get", () => {
  it("links each agent to what it loads, may invoke and may delegate to, with the uses", async () => {
    const s = await svc.structure();
    expect(s.vendors).toEqual(["claude-code", "codex"]);
    expect(s.sessions).toEqual({ "claude-code": 6 });
    const main = { agent: "claude-code:main" };
    const reviewer = { agent: "claude-code:agent:code-reviewer" };
    expect(s.agents.find((a) => a.key === reviewer.agent)).toMatchObject({ nodeId: REVIEWER });
    // A subagent is an agent of the graph, not an item.
    expect(s.items.some((i) => i.nodeId === REVIEWER)).toBe(false);
    expect(s.items.some((i) => i.kind === "rule")).toBe(false);
    expect(s.links).toContainEqual(
      expect.objectContaining({ type: "canDelegate", from: main, to: reviewer, uses: 2 }),
    );
    const listed = s.links.filter(
      (l) => l.type === "canInvoke" && "node" in l.to && l.to.node === SKILL,
    );
    expect(listed.find((l) => "agent" in l.from && l.from.agent === main.agent)).toMatchObject({
      part: "metadata",
      origin: "computed",
    });
    // Whether a subagent sees the skill listing is not documented.
    expect(listed.find((l) => "agent" in l.from && l.from.agent === reviewer.agent)).toMatchObject({
      origin: "unknown",
    });
    expect(listed.every((l) => l.uses === undefined)).toBe(true);
    expect(s.links).toContainEqual(
      expect.objectContaining({
        type: "loads",
        from: main,
        to: { node: "claude-code:instruction:project:CLAUDE.md" },
        part: "full",
      }),
    );
    // Every end is an agent or an item of the answer.
    const agents = new Set(s.agents.map((a) => a.key));
    const items = new Set(s.items.map((i) => i.nodeId));
    const known = (e: { agent: string } | { node: string }) =>
      "agent" in e ? agents.has(e.agent) : items.has(e.node);
    expect(s.links.every((l) => known(l.from) && known(l.to))).toBe(true);
  });

  it("describes each item: layer, load, size, rules, scope, hook event and use", async () => {
    const s = await svc.structure();
    const item = (id: string) => s.items.find((i) => i.nodeId === id);
    expect(item("claude-code:instruction:project:CLAUDE.md")).toMatchObject({
      layer: "project",
      load: "always",
      file: "CLAUDE.md",
      rules: 3,
    });
    expect(item("claude-code:instruction:project:.claude/rules/api.md")).toMatchObject({
      load: "conditional",
      scope: ["src/api/**"],
    });
    expect(item("claude-code:hook:project:PreToolUse:Bash:0.0")).toMatchObject({
      event: "PreToolUse",
      matcher: "Bash",
    });
    expect(item(SKILL)?.usage).toMatchObject({ uses: 0, observable: true });
    expect(typeof item(SKILL)?.tokens).toBe("number");
    // No session of Codex: its items carry no use.
    expect(s.items.filter((i) => i.vendor === "codex").every((i) => !i.usage)).toBe(true);

    const codex = await svc.structure({ vendor: "codex" });
    expect(codex.vendors).toEqual(["codex"]);
    expect([...codex.agents, ...codex.items].every((x) => x.vendor === "codex")).toBe(true);
    await expect(dispatch(svc, "structure/get", { vendor: 3 }, context)).rejects.toMatchObject({
      code: ErrorCodes.InvalidParams,
    });
  });

  it("adds what only the logs know: agents no config defines and links with uses alone", async () => {
    const s = await svc.structure();
    const ghosts = s.agents.filter((a) => a.ghost);
    expect(ghosts.length).toBeGreaterThan(0);
    for (const g of ghosts) {
      expect(g).toMatchObject({ total: 0, unknown: 0 });
      expect(g.nodeId).toBeUndefined();
      expect(g.sessions).toBeGreaterThan(0);
    }
    expect(s.agents.find((a) => a.key === "claude-code:main")?.sessions).toBeGreaterThan(0);
    const used = s.links.filter((l) => l.type === "used");
    expect(used.length).toBeGreaterThan(0);
    const pair = (l: (typeof s.links)[number]) => JSON.stringify([l.from, l.to]);
    const config = new Set(s.links.filter((l) => l.type !== "used").map(pair));
    for (const l of used) {
      expect(l.uses).toBeGreaterThan(0);
      // A pair the config links already carries its uses on that link.
      expect(config.has(pair(l))).toBe(false);
    }
  });
});
