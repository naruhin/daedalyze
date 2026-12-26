/**
 * Context (home): the loadout of one agent, as in the Loadout prototype.
 * The agent rail at the left, the Fix queue at the right, and in the middle:
 * what matters now in the whole harness, then
 * the agent's total at session start, the capacity bar (items by kind, dead
 * weight hatched, unknown sizes as `?` slots, warn/fail limits, the vendor
 * base in "vs first call"), the stat tiles, the items as Cards, List · what-if
 * or Treemap, growth in real sessions, and the shelves (not loaded at start,
 * hooks, ghosts).
 */
import type { ContextSummary, SessionDetail } from "@daedalyze/server/protocol";
import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { keyOf, useLogsRead, useReload, useRpc, useTransport } from "../../api.ts";
import { formatNumber, plural, shortId } from "../../format.ts";
import { agentLabel, vendorLabel } from "../../labels.ts";
import { AgentRail, AgentRailToggle } from "../../shell/AgentRail.tsx";
import {
  sameAgent,
  useAgents,
  useCarried,
  useCurrentAgent,
  useQueueRows,
} from "../../shell/data.ts";
import { FixQueue, FixQueueBar } from "../../shell/FixQueue.tsx";
import { Frame } from "../../shell/Frame.tsx";
import { NoHarness, useNoHarness } from "../../shell/NoHarness.tsx";
import { countToFix, rowConcerns } from "../../shell/queueModel.ts";
import { NotInFilesNote, UserLayerNote } from "../../shell/UserLayer.tsx";
import { type ContextRef, useUi } from "../../store.ts";
import { RpcError } from "../../transport.ts";
import {
  BigNumber,
  Button,
  CapacityBar,
  CapacityLegend,
  type CapacitySegment,
  EmptyState,
  ErrorView,
  Loading,
  OriginTag,
  type OriginTagKind,
  PageHeader,
  SectionHeader,
  Segmented,
  SourceLink,
  StatTile,
  Term,
} from "../../ui/index.ts";
import { useSessionsList } from "../sessions/state.ts";
import { Guide } from "./Guide.tsx";
import { Highlights } from "./Highlights.tsx";
import {
  CONFIG_FILE,
  day,
  type FirstCall,
  firstCallOf,
  firstCallStats,
  isDead,
  levelOf,
  limitOf,
  minus,
  partLabel,
  sortLines,
  thresholdSnippet,
} from "./model.ts";
import { CopyButton, useFindingsByNode, useNodes } from "./parts.tsx";
import { BenchShelf, GhostShelf, GrowthTable, HookShelf, LinkedShelf } from "./shelves.tsx";
import { type ItemsView, LIMIT_ID, useLoadout } from "./state.ts";
import { ItemCards, type ItemsModel, RankList, Treemap, WhatIfBox } from "./views.tsx";
import "./loadout.css";

/** Sessions of a vendor read for "vs first call" (their first model call). */
const FIRST_CALL_SESSIONS = 12;
/** Sessions in the growth table. */
const GROWTH_ROWS = 8;

/** `-32002`: the server does not know the agent (a stale link, or removed before a reload). */
const isUnknown = (error: Error | null): boolean =>
  error instanceof RpcError && error.code === -32002;

export function ContextScreen() {
  return useNoHarness() ? <NoHarness /> : <AgentContext />;
}

function AgentContext() {
  const agent = useCurrentAgent();
  const { agents, isPending, error } = useAgents();
  // Shares the query of the Loadout: only its "unknown agent" answer matters here.
  const report = useRpc(
    "context/get",
    { vendor: agent?.vendor ?? "", agent: agent?.agent ?? null },
    { enabled: !!agent },
  );
  const deadTokens = (ref: ContextRef) =>
    agents.find((a) => sameAgent(ref, a))?.deadWeight?.tokens || undefined;
  const missing =
    !!agent &&
    (isUnknown(report.error) ||
      (!isPending && !error && agents.length > 0 && !agents.some((a) => sameAgent(agent, a))));
  return (
    <Frame
      left={<AgentRail current={agent} deadTokens={deadTokens} />}
      leftBar={<AgentRailToggle current={agent} />}
      right={<FixQueue agent={missing ? undefined : agent} />}
      bar={<FixQueueBar />}
      label={agent ? `Context of ${agentLabel(agent.agent)}` : "Context"}
    >
      <div className="dz-stage ld-stage">
        {!error && !isPending && !missing && (
          <>
            <Highlights agent={agent} />
            <Guide />
          </>
        )}
        {error ? (
          <ErrorView error={error} />
        ) : isPending ? (
          <Loading what="agents" />
        ) : !agent ? (
          <EmptyState
            icon="instruction"
            title="No agent found"
            hint="The harness has no instruction file yet (CLAUDE.md, AGENTS.md). Add one, then reload."
          />
        ) : missing ? (
          <UnknownAgent agent={agent} first={agents[0]} />
        ) : (
          <Loadout
            key={`${agent.vendor}/${agent.agent ?? ""}`}
            agent={agent}
            summary={agents.find((a) => sameAgent(agent, a))}
          />
        )}
      </div>
    </Frame>
  );
}

/**
 * The agent of the place is not in the data: a stale link, or an agent removed
 * before a reload. As the not-found page, but inside the frame: the agent rail
 * at the left already lists the agents there are.
 */
function UnknownAgent({ agent, first }: { agent: ContextRef; first?: ContextSummary }) {
  const showContext = useUi((s) => s.showContext);
  const reload = useReload();
  return (
    <>
      <PageHeader
        eyebrow="Agent not found"
        title="This agent is not in the current data"
        meta={
          <>
            <span className="dz-mono">{`${agent.vendor}/${agent.agent ?? "main"}`}</span>: the link
            is stale or the agent was removed. Pick an agent at the left, or reload the config if
            you just added it.
          </>
        }
      />
      <div className="flex flex-wrap gap-3">
        {first && (
          <Button onClick={() => showContext({ vendor: first.vendor, agent: first.agent })}>
            Open {agentLabel(first.agent)} ({vendorLabel(first.vendor)})
          </Button>
        )}
        <Button
          kind="secondary"
          disabled={reload.isPending}
          onClick={() => reload.mutate()}
          title="Read the harness files again: it may have been added since"
        >
          {reload.isPending ? "Reloading…" : "Reload config"}
        </Button>
      </div>
    </>
  );
}

/** Opens the Fix queue: focuses the rail on wide screens, opens the drawer on narrow ones. */
function openQueue(): void {
  const rail = document.getElementById("dz-fix-queue");
  if (rail && getComputedStyle(rail).position !== "fixed") rail.focus();
  else useUi.getState().setQueueOpen(true);
}

/** The first model call of the agent in the vendor's latest sessions (logs), when asked for. */
function useFirstCalls(
  sessions: readonly { vendor: string; sessionId: string }[],
  agent: ContextRef,
  agentNodeId: string | undefined,
  enabled: boolean,
): { calls: FirstCall[]; pending: boolean } {
  const transport = useTransport();
  const results = useQueries({
    queries: sessions.map((s) => {
      const ref = { vendor: s.vendor, sessionId: s.sessionId };
      return {
        queryKey: keyOf("sessions/get", ref),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          transport.request("sessions/get", ref, signal),
        enabled,
      };
    }),
  });
  const calls = results.flatMap((r) =>
    r.data ? [firstCallOf(r.data as SessionDetail, agent.agent, agentNodeId)] : [],
  );
  return {
    calls: calls.filter((c): c is FirstCall => c !== undefined),
    pending: enabled && results.some((r) => r.isPending),
  };
}

function Loadout({ agent, summary }: { agent: ContextRef; summary?: ContextSummary }) {
  const report = useRpc("context/get", { vendor: agent.vendor, agent: agent.agent });
  const nodes = useNodes();
  const findings = useFindingsByNode();
  const list = useRpc("sessions/list", { vendor: agent.vendor, limit: FIRST_CALL_SESSIONS });
  const coverage = useRpc("coverage/get");
  const logsRead = useLogsRead(agent.vendor);
  const { rows } = useQueueRows();
  const carried = useCarried(agent);
  const off = useLoadout((s) => s.off);
  const view = useLoadout((s) => s.view);
  const setView = useLoadout((s) => s.setView);
  const bar = useLoadout((s) => s.bar);
  const setBar = useLoadout((s) => s.setBar);
  const resetOff = useLoadout((s) => s.resetOff);
  const showScreen = useUi((s) => s.showScreen);
  const showNode = useUi((s) => s.showNode);

  const vendorSessions = useMemo(
    () => (list.data?.sessions ?? []).filter((s) => s.vendor === agent.vendor),
    [list.data, agent.vendor],
  );
  const sessionCount = report.data?.sessions ?? 0;
  const mode = bar === "first" && sessionCount > 0 ? "first" : "items";
  const first = useFirstCalls(vendorSessions, agent, summary?.nodeId, mode === "first");

  if (report.error) return <ErrorView error={report.error} retry={() => void report.refetch()} />;
  if (!report.data) return <Loading what="the context" />;

  const r = report.data.report;
  const lines = sortLines(r.lines);
  const name = agentLabel(agent.agent);
  const vendor = vendorLabel(agent.vendor);
  const origin: OriginTagKind = r.counter.method === "local" ? "est" : "config";
  const saved = lines.reduce((s, l) => s + (off.has(l.nodeId) ? (l.tokens ?? 0) : 0), 0);
  const eff = r.total - saved;
  const limit = limitOf(r.threshold);
  const level = levelOf(eff, limit);
  const unknown = lines.filter((l) => l.tokens === null).length;
  // Dead weight of unknown size (MCP tool schemas) is not 0: say so instead of "0 tok".
  const deadUnknown = lines.filter((l) => l.usage?.uses === 0 && l.tokens === null).length;
  const deadKnown = summary?.deadWeight?.tokens ?? 0;
  // Instructions are always on: with nothing else loaded, 0 would claim a check that was not made.
  const trackable = lines.some((l) => l.usage?.observable && l.usage.uses !== null);
  const deadValue =
    !summary?.deadWeight || !trackable
      ? "—"
      : deadUnknown === 0
        ? formatNumber(deadKnown)
        : deadKnown > 0
          ? `≥${formatNumber(deadKnown)}`
          : "?";
  const kinds = [...new Set(lines.map((l) => l.kind))];
  const anyDead = lines.some(isDead);
  const anyOff = lines.some((l) => off.has(l.nodeId));
  const own = countToFix(rows.filter((row) => rowConcerns(row, agent, carried, summary?.nodeId)));
  const stats = firstCallStats(first.calls);
  const base = mode === "first" && stats ? Math.max(stats.median - eff, 0) : 0;
  const agentNode = summary?.nodeId ? nodes.get(summary.nodeId) : undefined;
  const model = agentNode?.kind === "agent" ? agentNode.model : undefined;

  const segments: CapacitySegment[] = lines.map((l) => ({
    id: l.nodeId,
    label: nodes.get(l.nodeId)?.name ?? l.name,
    kind: l.kind,
    tokens: l.tokens,
    detail: partLabel(l.part),
    dead: isDead(l),
    off: off.has(l.nodeId),
    title: `${nodes.get(l.nodeId)?.name ?? l.name}: ${l.tokens === null ? "size unknown" : `${formatNumber(l.tokens)} tok`} (${partLabel(l.part)}) — ${l.reason}${isDead(l) ? " — dead weight: never used" : ""}${off.has(l.nodeId) ? " — off (what-if)" : ""}`,
  }));
  if (base > 0) {
    segments.push({
      id: "vendor-base",
      label: "Vendor base + prompt",
      kind: "base",
      tokens: base,
      base: true,
      detail: "not in your config",
      title: `Vendor base + first prompt ≈${formatNumber(base)} tok (derived): median first call minus your items`,
    });
  }

  const itemsModel: ItemsModel = {
    lines,
    nodes,
    findings,
    sessions: sessionCount,
    logsRead,
    total: r.total,
    origin,
  };
  const carriedIds = new Set(lines.map((l) => l.nodeId));
  const vendorNodes = [...nodes.values()].filter((n) => n.vendor === agent.vendor);
  const bench = vendorNodes.filter(
    (n) =>
      !carriedIds.has(n.id) && n.kind !== "rule" && n.kind !== "hook" && n.id !== summary?.nodeId,
  );
  const hooks = vendorNodes.filter((n) => n.kind === "hook");
  const coverageRows = new Map((coverage.data?.rows ?? []).map((row) => [row.nodeId, row]));
  const ghosts = (coverage.data?.unbound ?? []).filter((g) => g.vendor === agent.vendor);
  const offNames = [...off].map((id) => nodes.get(id)?.name ?? id);

  return (
    <>
      {off.size > 0 && (
        <output className="ld-wibanner" aria-label="What-if">
          <span className="ld-wtag">What-if</span>
          <span>
            <b>{plural(off.size, "item")} off</b>: {offNames.slice(0, 3).join(", ")}
            {offNames.length > 3 ? ` +${offNames.length - 3}` : ""}
          </span>
          <span className="ld-sav dz-num">
            {minus(saved)} tok on {name} ({vendor})
          </span>
          <OriginTag origin={origin} />
          <span className="ld-dim">Nothing changes on disk.</span>
          <span className="ml-auto flex gap-3">
            {view !== "list" && (
              <Button kind="text" onClick={() => setView("list")}>
                Edit
              </Button>
            )}
            <Button kind="secondary" size="sm" onClick={resetOff}>
              Reset
            </Button>
          </span>
        </output>
      )}
      <PageHeader
        eyebrow={`${vendor} · ${agent.agent === null ? "main agent" : "subagent"}`}
        title={name}
        meta={
          <>
            What this agent carries into its <Term id="context">context</Term> at every session
            start, before the first prompt.
            {model ? (
              <>
                {" "}
                Model: <b>{model}</b>.
              </>
            ) : null}
          </>
        }
        aside={
          <BigNumber
            value={
              <>
                {saved > 0 && <s className="ld-was">{formatNumber(r.total)}</s>}
                {formatNumber(eff)}
              </>
            }
            unit="tok"
            origin={origin}
            tone={level ? "bad" : undefined}
            caption={
              <>
                your items at session start
                {unknown > 0 && ` · +${unknown} of unknown size`}
                {saved > 0 && <span className="text-ok"> · what-if {minus(saved)}</span>}
                {level && (
                  <span className={level === "error" ? "text-error" : "text-warn"}>
                    {" "}
                    · over the {level === "error" ? "fail" : "warn"} limit
                  </span>
                )}
              </>
            }
          />
        }
      />

      <UserLayerNote />
      <NotInFilesNote vendor={agent.vendor} />

      <div className="ld-barhead">
        <CapacityLegend
          kinds={kinds}
          dead={anyDead}
          off={anyOff}
          base={mode === "first"}
          unknown={unknown}
        />
        {sessionCount > 0 && (
          <Segmented<"items" | "first">
            label="Scale of the bar"
            size="sm"
            value={mode}
            options={[
              { value: "items", label: "Your items", title: "Only the items of your config" },
              {
                value: "first",
                label: "vs first call",
                title: "Your items against the first model call seen in the logs",
              },
            ]}
            onChange={setBar}
          />
        )}
      </div>
      {lines.length > 0 || base > 0 ? (
        <CapacityBar
          segments={segments}
          warn={mode === "items" ? limit?.warn : undefined}
          fail={mode === "items" ? limit?.fail : undefined}
          onSelect={showNode}
          label={`Context of ${name} at session start, by item`}
        />
      ) : null}
      {mode === "first" && (
        <FirstCallNote
          name={name}
          eff={eff}
          base={base}
          stats={stats}
          calls={first.calls}
          pending={first.pending}
          vendor={agent.vendor}
        />
      )}
      {limit ? (
        <p className="ld-capfoot">
          <Term id="limit">Limits</Term>:{" "}
          {limit.warn !== undefined && (
            <span className="text-warn">warn {formatNumber(limit.warn)}</span>
          )}{" "}
          {limit.fail !== undefined && (
            <span className="text-error">fail {formatNumber(limit.fail)}</span>
          )}{" "}
          <OriginTag origin="config" />
        </p>
      ) : (
        <ThresholdHint agent={agent.agent} total={r.total} />
      )}

      <div className="dz-tiles ld-tiles">
        <StatTile
          label="Loaded"
          value={lines.length}
          unit={lines.length === 1 ? "item" : "items"}
          detail={
            <>
              {plural(kinds.length, "kind")} <OriginTag origin="config" />
            </>
          }
        />
        <StatTile
          label={<Term id="dead-weight" />}
          value={deadValue}
          unit={
            summary?.deadWeight && trackable && deadUnknown < summary.deadWeight.items
              ? "tok"
              : undefined
          }
          tone={summary?.deadWeight?.items ? "bad" : undefined}
          detail={
            !summary?.deadWeight ? (
              logsRead ? (
                "needs session history"
              ) : (
                "its session logs are not read"
              )
            ) : (
              <>
                {summary.deadWeight.items
                  ? `${plural(summary.deadWeight.items, "item")} never used${deadUnknown ? `, ${deadUnknown} of unknown size` : ""}`
                  : trackable
                    ? "none: every item the logs can show was used"
                    : "the logs cannot show the use of these items"}{" "}
                <OriginTag origin="logs" />
              </>
            )
          }
        />
        <StatTile
          label="To fix"
          value={own.toFix}
          unit="for this agent"
          detail={own.notes > 0 ? `and ${plural(own.notes, "note")}` : "no notes"}
          onClick={openQueue}
          title={`Open the fix queue: ${own.toFix} to fix about ${name}`}
        />
        <StatTile
          label="Sessions"
          value={sessionCount}
          unit={vendor}
          detail={
            <>
              {vendorSessions[0]
                ? `last ${day(vendorSessions[0].startedAt)}`
                : logsRead
                  ? "import sessions to see use"
                  : "its session logs are not read"}{" "}
              <OriginTag origin="logs" /> ·{" "}
              <button
                type="button"
                className="dz-link dz-textbtn"
                onClick={() => {
                  useSessionsList.getState().set({ vendor: agent.vendor, scrollTop: 0 });
                  showScreen("sessions");
                }}
                title={`The ${vendor} sessions`}
              >
                history
              </button>
            </>
          }
        />
      </div>

      <section aria-labelledby="ld-items" className="ld-sec">
        <SectionHeader
          id="ld-items"
          title="Loaded at session start"
          flavor="equipped"
          aside="largest first · % of these tokens · click for its page"
          actions={
            <Segmented<ItemsView>
              label="Show the items as"
              size="sm"
              value={view}
              options={[
                { value: "cards", label: "Details" },
                { value: "list", label: "What-if" },
                { value: "treemap", label: "Treemap" },
              ]}
              onChange={setView}
            />
          }
        />
        {lines.length === 0 ? (
          <EmptyState
            icon="instruction"
            title="This agent loads nothing at session start"
            hint="Add an instruction file or a skill for it, then reload."
          />
        ) : view === "list" ? (
          <>
            <WhatIfBox model={itemsModel} saved={saved} />
            <RankList model={itemsModel} />
          </>
        ) : view === "treemap" ? (
          <>
            <div className="ld-tmwrap">
              <Treemap model={itemsModel} />
              <p className="ld-note">
                Area = tokens at start <OriginTag origin={origin} />. Items under 3% fold into one
                tile that opens the list; sizes not known are left out.
              </p>
            </div>
            <div className="ld-tmfallback">
              <RankList model={itemsModel} />
            </div>
          </>
        ) : (
          <ItemCards model={itemsModel} />
        )}
      </section>

      {vendorSessions.length > 0 && (
        <GrowthTable
          sessions={vendorSessions.slice(0, GROWTH_ROWS)}
          total={sessionCount}
          vendorName={vendor}
        />
      )}
      <LinkedShelf lines={r.linked ?? []} />
      <BenchShelf nodes={bench} />
      <HookShelf hooks={hooks} coverage={coverageRows} sessions={sessionCount} />
      <GhostShelf ghosts={ghosts} />
    </>
  );
}

/** "No capacity limit set": a button that shows a `budgets` snippet to copy into the config. */
function ThresholdHint({ agent, total }: { agent: string | null; total: number }) {
  const open = useLoadout((s) => s.limitOpen);
  const setOpen = useLoadout((s) => s.setLimitOpen);
  const snippet = thresholdSnippet(agent, total);
  return (
    <>
      <p className="ld-capfoot">
        No <Term id="limit">token limit</Term> set for this agent.{" "}
        <button
          type="button"
          className="dz-link dz-textbtn"
          aria-expanded={open}
          aria-controls={LIMIT_ID}
          onClick={() => setOpen(!open)}
        >
          Set one
        </button>
      </p>
      {open && (
        <div id={LIMIT_ID} tabIndex={-1} className="ld-snippet">
          <p>
            Add this to <SourceLink location={{ file: CONFIG_FILE }} /> at the workspace root. The
            numbers are about 25 % and 50 % above today's size, rounded up to 500.
          </p>
          <div className="ld-snippet-row">
            <pre>{snippet}</pre>
            <CopyButton text={snippet} what="budgets snippet" />
          </div>
        </div>
      )}
    </>
  );
}

/** What "vs first call" compares: the median first call, your items, the vendor base, warnings. */
function FirstCallNote({
  name,
  eff,
  base,
  stats,
  calls,
  pending,
  vendor,
}: {
  name: string;
  eff: number;
  base: number;
  stats: ReturnType<typeof firstCallStats>;
  calls: FirstCall[];
  pending: boolean;
  vendor: string;
}) {
  const showSession = useUi((s) => s.showSession);
  if (!stats) {
    return (
      <p className="ld-capfoot ld-firstnote">
        {pending
          ? "Reading the first model calls of the latest sessions…"
          : `No first model call of ${name} in the latest ${vendorLabel(vendor)} sessions.`}
      </p>
    );
  }
  const below = calls.filter((c) => c.context < eff);
  const open = (c: FirstCall) => (
    <button
      key={c.sessionId}
      type="button"
      className="dz-link dz-textbtn"
      onClick={() => showSession({ vendor, sessionId: c.sessionId }, c.index)}
    >
      {shortId(c.sessionId)}: {formatNumber(c.context)}
    </button>
  );
  return (
    <>
      <p className="ld-capfoot ld-firstnote">
        First model call of {name}: <b className="dz-num">≈{formatNumber(stats.median)}</b> tok,{" "}
        {stats.n === 1
          ? "one session"
          : `median of ${stats.n} sessions, range ${formatNumber(stats.min)}–${formatNumber(stats.max)}`}{" "}
        <OriginTag origin="logs" />
        {stats.n === 1 && (
          <>
            {" "}
            <OriginTag
              origin="check"
              label="▲ single session"
              title="Only one session has a first call for this agent: the base may come from another config or prompt."
            />
          </>
        )}
        . Your items <b className="dz-num">{formatNumber(eff)}</b> <OriginTag origin="est" />.
        Vendor base + prompt <b className="dz-num">≈{formatNumber(base)}</b>{" "}
        <OriginTag origin="derived" title="Median first call minus your items, floored at 0" />.
        Latest:{" "}
        <button
          type="button"
          className="dz-link dz-textbtn"
          onClick={() =>
            showSession({ vendor, sessionId: stats.latest.sessionId }, stats.latest.index)
          }
        >
          {shortId(stats.latest.sessionId)}
        </button>
        .
      </p>
      {stats.median < eff ? (
        <p className="ld-capwarn">
          <OriginTag origin="check" /> The median first call is below your items, so no vendor base
          is shown.
        </p>
      ) : null}
      {below.length > 0 && (
        <p className="ld-capwarn">
          <OriginTag origin="check" /> In {below.length} of {stats.n} sessions the first call (
          {below.map((c, i) => (
            <span key={c.sessionId}>
              {i > 0 && ", "}
              {open(c)}
            </span>
          ))}
          ) was smaller than your items ({formatNumber(eff)}). That log predates the current config,
          or the vendor deferred part of it. The base is never drawn negative.
        </p>
      )}
    </>
  );
}
