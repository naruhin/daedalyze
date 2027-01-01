/** What a running session has called so far, for a small picture of it. */
import { isActive, type LiveModel, type NodeKey } from "./live-model.ts";
import type { LiveCrew, LiveCrewMember, LiveSessionInfo } from "./protocol.ts";

/** More of them cannot be told apart in a small picture. */
const MEMBERS = 16;
/** What an agent calls; hooks and instructions come with the harness, the same ones in every session. */
const CALLED = new Set(["tool", "mcpServer", "skill", "command", "agent"]);

/** The components the main agent has called; what its subagents called is theirs. */
export function crewOf(model: LiveModel, session: LiveSessionInfo, now: number): LiveCrew {
  const states = statesOf(model, session, now);
  const members = [...model.edges.values()]
    .filter((e) => e.from === model.mainKey && e.uses > 0)
    .flatMap((e): LiveCrewMember[] => {
      const node = model.nodes.get(e.to);
      const state = states.get(e.to);
      if (!node || !CALLED.has(node.kind)) return [];
      const { key, kind, label } = node;
      return [{ key, kind, label, uses: e.uses, ...(state ? { state } : {}) }];
    })
    .sort((a, b) => Number(!a.state) - Number(!b.state) || b.uses - a.uses);
  return {
    vendor: session.vendor,
    sessionId: session.sessionId,
    calls: model.totals.calls,
    size: members.length,
    members: members.slice(0, MEMBERS),
  };
}

/** Components with an open call, and subagents that work. */
function statesOf(model: LiveModel, session: LiveSessionInfo, now: number) {
  const states = new Map<NodeKey, LiveCrewMember["state"]>();
  for (const run of model.runs.values()) {
    if (!isActive(run, session, now)) continue;
    if (run.parent !== undefined) states.set(run.agent, "open");
    // The session waits for the next prompt: what has no result by now gets none.
    else if (session.status !== "idle")
      for (const id of run.pending) {
        const target = model.calls.get(id)?.target;
        if (target && states.get(target) !== "open")
          states.set(target, session.status === "waiting" ? "held" : "open");
      }
  }
  return states;
}
