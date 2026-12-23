/** Data hooks the shell and several screens share. */
import type { ContextSummary } from "@daedalyze/server/protocol";
import { useMemo } from "react";
import { useRpc } from "../api.ts";
import { type NamedNode, nodeDisplayName } from "../labels.ts";
import { type ContextRef, useUi } from "../store.ts";
import { buildQueue, type QueueRow } from "./queueModel.ts";
import { dismissalKey, useQueueState } from "./queueState.ts";

/** Readable names of the nodes of `workspace/ir` by id (hooks as `PreToolUse · ^Bash$`). */
export function useNodeNames(): (nodeId: string) => string | undefined {
  const ir = useRpc("workspace/ir");
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const node of ir.data?.nodes ?? []) {
      names.set(node.id, nodeDisplayName(node as NamedNode));
    }
    return (id: string) => names.get(id);
  }, [ir.data]);
}

/** The agents of `context/list`, vendor by vendor (main agent first). */
export function useAgents(): { agents: ContextSummary[]; isPending: boolean; error: Error | null } {
  const list = useRpc("context/list");
  return {
    agents: list.data?.contexts ?? [],
    isPending: list.isPending,
    error: list.error,
  };
}

export const sameAgent = (a: ContextRef | undefined, b: ContextRef | undefined): boolean =>
  !!a && !!b && a.vendor === b.vendor && (a.agent ?? null) === (b.agent ?? null);

/**
 * The agent the Context screen shows: the one in the store (URL), else the
 * first of `context/list`. `undefined` while the list loads or when the
 * harness has no agent.
 */
export function useCurrentAgent(): ContextRef | undefined {
  const chosen = useUi((s) => s.context);
  const { agents } = useAgents();
  if (chosen) return chosen;
  const first = agents[0];
  return first ? { vendor: first.vendor, agent: first.agent } : undefined;
}

/**
 * The Fix queue: rows of `findings/list` in tier order. `rows` leaves out
 * the dismissed ones; `all` keeps them.
 */
export function useQueueRows(): {
  rows: QueueRow[];
  all: QueueRow[];
  isPending: boolean;
  error: Error | null;
  refetch: () => void;
} {
  const findings = useRpc("findings/list");
  const nameOf = useNodeNames();
  const dismissed = useQueueState((s) => s.dismissed);
  const all = useMemo(
    () => buildQueue(findings.data?.findings ?? [], nameOf),
    [findings.data, nameOf],
  );
  const rows = useMemo(
    () => all.filter((r) => !dismissed.has(dismissalKey(r.id))),
    [all, dismissed],
  );
  return {
    rows,
    all,
    isPending: findings.isPending,
    error: findings.error,
    refetch: () => void findings.refetch(),
  };
}

/** Node ids an agent carries at session start (`context/get`), for the agent filter. */
export function useCarried(agent: ContextRef | undefined): ReadonlySet<string> {
  const report = useRpc(
    "context/get",
    { vendor: agent?.vendor ?? "", agent: agent?.agent ?? null },
    { enabled: !!agent },
  );
  return useMemo(
    () => new Set((report.data?.report.lines ?? []).map((l) => l.nodeId)),
    [report.data],
  );
}
