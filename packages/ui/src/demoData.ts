/**
 * Answers of the demo transport (demo.tsx) bent to show states the recording
 * of fixtures/basic does not have. Only for screenshots and UI work; the real
 * server never answers through this.
 *
 * - `empty`: as if no session was imported (First run, the no-session states).
 * - `dead`: a SAMPLE where the Claude Code skill security-checklist was never
 *   used, with a budget of warn 150 / fail 180 on the Claude Code main agent
 *   and the findings and impacts the server would give for that. It shows the
 *   dead-weight hatching, the limit ticks, the total over the limit and the
 *   Tokens order of the Fix queue.
 */
import type {
  ComponentResult,
  ContextListResult,
  ContextResult,
  CoverageResult,
  Finding,
  FindingsResult,
  Method,
  StructureResult,
  UsageMapResult,
} from "@daedalyze/server/protocol";

export type DemoMode = "empty" | "dead";

/** Recorded answer of a call (method and params), else the first one of the method. */
export type Lookup = (method: Method, params?: unknown) => unknown;

/** The skill the `dead` sample turns into dead weight, and its vendor. */
export const DEAD_NODE = "claude-code:skill:project:security-checklist";
const DEAD_VENDOR = "claude-code";
/** Budget of the main agent of Claude Code in the `dead` sample. */
export const DEAD_THRESHOLD = { warn: 150, fail: 180 };

const recount = (findings: Finding[]): FindingsResult => {
  const counts = { error: 0, warn: 0, info: 0 };
  for (const f of findings) counts[f.level] += 1;
  return { findings, counts };
};

const noUse = (usage: ComponentResult["usage"]): ComponentResult["usage"] => {
  const { lastUsed: _, ...rest } = usage;
  return { ...rest, uses: 0, sessions: 0, bySession: [], byAgent: [] };
};

/** `answer` as if no session was imported. */
function empty(method: Method, answer: unknown): unknown {
  switch (method) {
    case "sessions/list":
      return { total: 0, sessions: [] };
    case "context/list": {
      const list = answer as ContextListResult;
      for (const c of list.contexts) delete c.deadWeight;
      return list;
    }
    case "context/get": {
      const r = answer as ContextResult;
      r.sessions = 0;
      for (const line of r.report.lines) delete line.usage;
      return r;
    }
    case "findings/list":
      return recount((answer as FindingsResult).findings.filter((f) => f.source !== "trace"));
    case "coverage/get": {
      const c = answer as CoverageResult;
      const vendors = [...new Set(c.rows.map((r) => r.vendor))];
      const { from: _f, to: _t, ...rest } = c;
      return {
        ...rest,
        sessions: 0,
        vendorsWithoutSessions: vendors,
        rows: c.rows.map(({ lastUsed: _, ...row }) => ({
          ...row,
          uses: 0,
          sessions: 0,
          observable: false,
        })),
      };
    }
    case "component/get": {
      const c = answer as ComponentResult;
      c.usage = { ...noUse(c.usage), observable: false, vendorSessions: 0 };
      c.findings = c.findings.filter((f) => f.source !== "trace");
      return c;
    }
    case "usage/map": {
      const m = answer as UsageMapResult;
      const edges = m.edges.filter((e) => e.atStart).map((e) => ({ ...e, uses: 0, sessions: 0 }));
      const keys = new Set(edges.map((e) => e.agent));
      return {
        agents: m.agents.filter((a) => keys.has(a.key)).map((a) => ({ ...a, sessions: 0 })),
        items: m.items.map(({ usage, ...item }) => ({
          ...item,
          ...(usage ? { usage: { ...usage, ...zero, observable: false, vendorSessions: 0 } } : {}),
        })),
        edges,
      };
    }
    case "structure/get": {
      const st = answer as StructureResult;
      for (const item of st.items) delete item.usage;
      for (const link of st.links) delete link.uses;
      st.sessions = {};
      return st;
    }
    default:
      return answer;
  }
}

const zero = { uses: 0, sessions: 0, bySession: [] };

/** Tokens of the dead node at the start of one agent's context, from its recorded report. */
function deadTokens(lookup: Lookup, vendor: string, agent: string | null): number {
  if (vendor !== DEAD_VENDOR) return 0;
  const r = lookup("context/get", { vendor, agent }) as ContextResult | undefined;
  return (r?.report.lines ?? [])
    .filter((l) => l.nodeId === DEAD_NODE)
    .reduce((sum, l) => sum + (l.tokens ?? 0), 0);
}

/** The findings the server would add for the `dead` sample. */
function deadFindings(lookup: Lookup): Finding[] {
  const main = lookup("context/get", { vendor: DEAD_VENDOR, agent: null }) as ContextResult;
  const ir = lookup("workspace/ir") as {
    nodes: { id: string; name: string; source: NonNullable<Finding["location"]> }[];
  };
  const node = ir.nodes.find((n) => n.id === DEAD_NODE);
  const sessions = main.sessions;
  const total = main.report.total;
  const tokens = deadTokens(lookup, DEAD_VENDOR, null);
  const out: Finding[] = [];
  if (total > DEAD_THRESHOLD.fail) {
    out.push({
      source: "budget",
      code: "budget/always-loaded",
      level: "error",
      message: `context at session start is ${total} tokens, over the fail threshold of ${DEAD_THRESHOLD.fail}`,
      vendor: DEAD_VENDOR,
      agent: null,
      impact: { tokens: total - DEAD_THRESHOLD.fail, per: "session" },
    });
  }
  out.push({
    source: "trace",
    code: "trace/never-used",
    level: "warn",
    message: `skill ${node?.name ?? "security-checklist"} was not used in any of ${sessions} sessions, but is in context at every start`,
    recommendation:
      "Check its description and triggers, or remove it if the work no longer needs it.",
    nodeId: DEAD_NODE,
    ...(node ? { location: node.source } : {}),
    sessions: [],
    searched: sessions,
    impact: { tokens, per: "session", sessions },
    fixes: [
      {
        title: "Remove skill security-checklist",
        kind: "choice",
        patch: { ops: [{ op: "remove", id: DEAD_NODE }] },
      },
    ],
  });
  return out;
}

/** `answer` of the `dead` sample. */
function dead(method: Method, params: unknown, answer: unknown, lookup: Lookup): unknown {
  switch (method) {
    case "context/list": {
      const list = answer as ContextListResult;
      for (const c of list.contexts) {
        if (c.vendor !== DEAD_VENDOR) continue;
        const tokens = deadTokens(lookup, c.vendor, c.agent);
        c.deadWeight = { tokens, items: tokens > 0 ? 1 : 0 };
        if (c.agent === null) c.threshold = { ...DEAD_THRESHOLD };
      }
      return list;
    }
    case "context/get": {
      const r = answer as ContextResult;
      if (r.vendor !== DEAD_VENDOR) return r;
      for (const line of r.report.lines) {
        if (line.nodeId !== DEAD_NODE || !line.usage) continue;
        const { lastUsed: _, ...usage } = line.usage;
        line.usage = { ...usage, uses: 0, sessions: 0 };
      }
      if (r.agent === null) r.report.threshold = { ...DEAD_THRESHOLD };
      return r;
    }
    case "findings/list": {
      const f = answer as FindingsResult;
      return recount([...deadFindings(lookup), ...f.findings]);
    }
    case "coverage/get": {
      const c = answer as CoverageResult;
      c.rows = c.rows.map((row) => {
        if (row.nodeId !== DEAD_NODE) return row;
        const { lastUsed: _, ...rest } = row;
        return { ...rest, uses: 0, sessions: 0 };
      });
      return c;
    }
    case "component/get": {
      const c = answer as ComponentResult;
      if ((params as { nodeId?: string } | undefined)?.nodeId !== DEAD_NODE) return c;
      c.usage = noUse(c.usage);
      c.findings = [...deadFindings(lookup).filter((f) => f.nodeId === DEAD_NODE), ...c.findings];
      return c;
    }
    case "usage/map": {
      const m = answer as UsageMapResult;
      m.edges = m.edges
        .filter((e) => e.nodeId !== DEAD_NODE || e.atStart)
        .map((e) => (e.nodeId === DEAD_NODE ? { ...e, uses: 0, sessions: 0 } : e));
      m.items = m.items.map((item) => {
        if (item.nodeId !== DEAD_NODE || !item.usage) return item;
        const { lastUsed: _, ...usage } = item.usage;
        return { ...item, usage: { ...usage, ...zero } };
      });
      return m;
    }
    case "structure/get": {
      const st = answer as StructureResult;
      for (const item of st.items) {
        if (item.nodeId !== DEAD_NODE || !item.usage) continue;
        const { lastUsed: _, ...usage } = item.usage;
        item.usage = { ...usage, uses: 0, sessions: 0 };
      }
      for (const link of st.links) {
        if ("node" in link.to && link.to.node === DEAD_NODE) delete link.uses;
      }
      return st;
    }
    default:
      return answer;
  }
}

/** The answer of the demo in `mode`; `answer` is a fresh copy of the recorded one. */
export function demoAnswer(
  mode: DemoMode | undefined,
  method: Method,
  params: unknown,
  answer: unknown,
  lookup: Lookup,
): unknown {
  if (mode === "empty") return empty(method, answer);
  if (mode === "dead") return dead(method, params, answer, lookup);
  return answer;
}
