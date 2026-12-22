import type { ContextSummary } from "@daedalyze/server/protocol";
import { useEffect } from "react";
import { Button } from "../components.tsx";
import { formatNumber, shortTokens } from "../format.ts";
import { agentLabel, vendorLabel } from "../labels.ts";
import { type ContextRef, useUi } from "../store.ts";
import { Emblem, Kbd, kindStyle, Panel } from "../ui/primitives.tsx";
import { sameAgent, useAgents, useCarried, useCurrentAgent, useQueueRows } from "./data.ts";
import { rowConcerns } from "./queueModel.ts";

const refOf = (c: ContextSummary): ContextRef => ({ vendor: c.vendor, agent: c.agent });

/** True while the user types: single-key shortcuts stay out of the way. */
export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || !!target.closest("input, textarea, select, [role='combobox']"));

/**
 * The agent switcher of the Loadout, for the left rail of a Frame: one card
 * per agent (main agent and subagents, vendor by vendor) with its emblem,
 * tokens at start, warnings and a mini bar by kind. A click opens the agent's
 * Context. Props: `current` (default: the agent of the store, else the
 * first), `deadTokens` (tokens of dead weight per agent, when the screen knows
 * them: shown in red and hatched in the mini bar). `[` and `]` switch agent
 * while it is shown (single-key shortcuts can be turned off in the palette).
 */
export function AgentRail({
  current,
  deadTokens,
}: {
  current?: ContextRef;
  deadTokens?: (agent: ContextRef) => number | undefined;
}) {
  const { agents, isPending } = useAgents();
  const shown = useCurrentAgent();
  const active = current ?? shown;
  const showContext = useUi((s) => s.showContext);
  const shortcuts = useUi((s) => s.shortcuts);
  const setRailOpen = useUi((s) => s.setRailOpen);

  useEffect(() => {
    if (!shortcuts || agents.length < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || isTyping(e.target)) return;
      if (e.key !== "[" && e.key !== "]") return;
      const at = agents.findIndex((a) => sameAgent(refOf(a), active));
      const step = e.key === "]" ? 1 : agents.length - 1;
      const next = agents[(Math.max(at, 0) + step) % agents.length];
      if (next) showContext(refOf(next));
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [agents, active, shortcuts, showContext]);

  if (isPending) return <p className="text-xs text-muted">Loading agents…</p>;
  if (agents.length === 0) {
    return (
      <p className="text-xs text-muted">No agent: the harness has no instruction files yet.</p>
    );
  }
  const vendors = [...new Set(agents.map((a) => a.vendor))];
  return (
    <nav aria-label="Agents">
      <div className="dz-railhead">
        <h2>Agents</h2>
        <Button
          kind="secondary"
          size="sm"
          onClick={() => setRailOpen(false)}
          aria-label="Close the agent list"
        >
          ✕ Close
        </Button>
      </div>
      {vendors.map((vendor) => (
        <fieldset
          key={vendor}
          className="m-0 min-w-0 border-0 p-0"
          aria-labelledby={`dz-rail-${vendor}`}
        >
          <div className="dz-rail-group" id={`dz-rail-${vendor}`}>
            {vendorLabel(vendor)}
          </div>
          {agents
            .filter((a) => a.vendor === vendor)
            .map((a) => (
              <AgentCard
                key={`${a.vendor}/${a.agent ?? ""}`}
                summary={a}
                current={sameAgent(refOf(a), active)}
                dead={deadTokens?.(refOf(a))}
                onOpen={() => showContext(refOf(a))}
              />
            ))}
        </fieldset>
      ))}
      <div className="dz-rail-foot">
        <p>
          Each <b>agent</b> has its own context window: the main agent and every subagent, per
          vendor. Pick one to see what it loads at start.
        </p>
        {shortcuts && (
          <p>
            <Kbd>[</Kbd> <Kbd>]</Kbd> switch agent · <Kbd>/</Kbd> find
          </p>
        )}
      </div>
    </nav>
  );
}

/**
 * The button that opens the agent rail as a drawer in narrow windows (pass it
 * as `leftBar` of the Frame; hidden while the rail is a column): the current
 * agent with its vendor, and how many agents there are.
 */
export function AgentRailToggle({ current }: { current?: ContextRef }) {
  const { agents } = useAgents();
  const shown = useCurrentAgent();
  const open = useUi((s) => s.railOpen);
  const setRailOpen = useUi((s) => s.setRailOpen);
  const active = current ?? shown;
  if (agents.length === 0) return null;
  const at = Math.max(
    agents.findIndex((a) => sameAgent(refOf(a), active)),
    0,
  );
  const summary = agents[at];
  if (!summary) return null;
  const name = agentLabel(summary.agent);
  const vendor = vendorLabel(summary.vendor);
  return (
    <button
      type="button"
      className="dz-railtoggle"
      aria-controls="dz-agent-rail"
      aria-expanded={open}
      aria-label={`Switch agent: ${name}, ${vendor} (${at + 1} of ${agents.length})`}
      onClick={() => setRailOpen(!open)}
    >
      <Emblem vendor={summary.vendor} subagent={summary.agent !== null} size={28} />
      <span className="dz-railtoggle-t">
        <b className="dz-railtoggle-nm">{name}</b>
        <small className="dz-railtoggle-sub">
          {vendor} · {at + 1}/{agents.length}
        </small>
      </span>
      <span className="dz-railtoggle-go" aria-hidden="true">
        ▾
      </span>
    </button>
  );
}

function AgentCard({
  summary,
  current,
  dead,
  onOpen,
}: {
  summary: ContextSummary;
  current: boolean;
  dead?: number;
  onOpen: () => void;
}) {
  const ref = refOf(summary);
  const { rows } = useQueueRows();
  const carried = useCarried(ref);
  const warnings = rows.filter(
    (r) => r.level !== "info" && rowConcerns(r, ref, carried, summary.nodeId),
  ).length;
  const kinds = Object.entries(summary.byKind ?? {})
    .filter(([, n]) => (n ?? 0) > 0)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  const name = agentLabel(summary.agent);
  return (
    <Panel
      as="button"
      className="dz-char"
      current={current}
      onClick={onOpen}
      aria-label={`${name}, ${vendorLabel(summary.vendor)}, ${formatNumber(summary.total)} tokens at start${summary.unknown ? `, ${summary.unknown} of unknown size` : ""}${warnings ? `, ${warnings} warnings` : ""}`}
    >
      <Emblem vendor={summary.vendor} subagent={summary.agent !== null} />
      <span className="dz-char-nm">{name}</span>
      <span className="dz-char-sub">
        <span>
          <span className="dz-num text-fg">{formatNumber(summary.total)}</span> tok
        </span>
        {dead ? <span className="text-accent-text">{shortTokens(dead)} dead</span> : null}
        {summary.level && (
          <span className={summary.level === "error" ? "text-error" : "text-warn"}>
            over {summary.level === "error" ? "fail" : "warn"}
          </span>
        )}
        {warnings > 0 && (
          <span className="text-warn">
            <span aria-hidden="true">▲</span>
            {warnings}
          </span>
        )}
      </span>
      <span className="dz-mini" aria-hidden="true">
        {dead ? <i data-dead="" style={{ flexGrow: dead }} /> : null}
        {kinds.map(([kind, n]) => (
          <i key={kind} style={kindStyle(kind, { flexGrow: n ?? 0 })} />
        ))}
        {summary.unknown > 0 && <i data-unknown="" style={{ flex: "0 0 8px" }} />}
      </span>
    </Panel>
  );
}
