/**
 * First run (`route: "firstrun"`): opens at start when no session is
 * imported. At the left the steps (config scanned, import the session logs
 * with progress, set a capacity limit, review drift); at the right a live
 * preview of the Context screen built from the config alone, as in the
 * Loadout concept.
 */
import type { ContextSummary } from "@daedalyze/server/protocol";
import { useEffect, useMemo, useState } from "react";
import { useImport, useImporting, useRpc } from "../../api.ts";
import { formatNumber, plural } from "../../format.ts";
import { agentLabel, vendorLabel } from "../../labels.ts";
import { useQueueRows } from "../../shell/data.ts";
import { FixQueue } from "../../shell/FixQueue.tsx";
import { countLevels } from "../../shell/queueModel.ts";
import { useUi } from "../../store.ts";
import {
  BigNumber,
  Button,
  CapacityBar,
  CapacityLegend,
  Chip,
  ErrorView,
  Loading,
  OriginTag,
  Panel,
  SectionHeader,
  SourceLink,
  StatTile,
} from "../../ui/index.ts";
import { day, sortLines } from "../context/model.ts";
import { useFindingsByNode, useNodes } from "../context/parts.tsx";
import { ItemCards } from "../context/views.tsx";
import "../context/loadout.css";
import "./firstrun.css";

const CONFIG_FILE = ".daedalyze/config.yaml";

/** What part of a component loads at start, in plain words. */
const PART: Record<string, string> = {
  full: "full text",
  metadata: "name + description",
  name: "name only",
};

/** A limit with room: twice the largest agent, rounded up to 500, at least 1,000. */
export function suggestLimit(contexts: readonly ContextSummary[]): number {
  const largest = Math.max(0, ...contexts.map((c) => c.total));
  return Math.max(1000, Math.ceil((largest * 2) / 500) * 500);
}

export function budgetSnippet(limit: number): string {
  return `budgets:\n  always_loaded_tokens: { warn: ${limit}, fail: ${limit * 2} }`;
}

export function FirstRunScreen() {
  const init = useRpc("initialize");
  const ir = useRpc("workspace/ir", { rules: true });
  const contexts = useRpc("context/list");
  const sessions = useRpc("sessions/list");
  const list = contexts.data?.contexts ?? [];
  const imported = (sessions.data?.total ?? 0) > 0;

  const items = ir.data?.nodes.filter((n) => n.kind !== "rule").length ?? 0;
  const rules = (ir.data?.nodes.length ?? 0) - items;
  const vendors = ir.data?.vendors ?? init.data?.vendors.flatMap((v) => v.vendors) ?? [];

  return (
    <div className="dz-boot">
      <section className="dz-boot-left" aria-label="Getting started">
        <div className="dz-eyebrow">first run · {init.data?.root ?? "…"}</div>
        <h1 tabIndex={-1}>
          Config <em>scanned</em>.
          <br />
          {imported ? "Sessions imported." : "Session history missing."}
        </h1>
        <p className="dz-boot-lead">
          {imported
            ? "Your config is read and your sessions are imported: Context shows what every agent loads at start, what it uses and what is dead weight."
            : "Your config is read: you can already see what every agent loads at start and what is broken. To tell used items from dead weight, Daedalyze needs your session logs."}
        </p>
        <ol className="dz-steps">
          <Step no="✓" state="done" title="Config scanned">
            <p>
              {ir.data
                ? `${plural(items, "item")} and ${plural(rules, "rule")} from ${vendors.map(vendorLabel).join(" and ") || "no vendor"}.`
                : "Reading the config…"}{" "}
              <OriginTag origin="config" />
            </p>
            <div className="dz-boot-files">
              {(init.data?.vendors ?? []).flatMap((v) =>
                v.files.map((f) => (
                  <span key={`${v.adapter}:${f}`} className="dz-chip dz-mono">
                    {f}
                  </span>
                )),
              )}
            </div>
          </Step>
          <ImportStep imported={imported} sessions={sessions.data} />
          <LimitStep contexts={list} />
          <DriftStep />
        </ol>
      </section>
      <section className="dz-boot-right" aria-label="Context preview">
        {contexts.error ? (
          <ErrorView error={contexts.error} retry={() => void contexts.refetch()} />
        ) : contexts.isPending ? (
          <Loading what="the agents" />
        ) : (
          <Preview contexts={list} imported={imported} />
        )}
      </section>
    </div>
  );
}

function Step({
  no,
  state,
  title,
  children,
}: {
  no: string;
  state: "done" | "now" | "next";
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Panel
      as="li"
      className="dz-step"
      data-state={state}
      tone={state === "now" ? "accent" : "default"}
      aria-current={state === "now" ? "step" : undefined}
    >
      <span className="dz-step-no" aria-hidden="true">
        {no}
      </span>
      <h2>
        {title}
        {state === "done" && <span className="sr-only"> (done)</span>}
      </h2>
      <div className="dz-step-body">{children}</div>
    </Panel>
  );
}

/** `3 sessions · Nov 1 – Dec 2`: the imported sessions and their dates. */
export function importedText(
  list: { total: number; sessions: readonly { startedAt?: string | null }[] } | undefined,
): string {
  if (!list || list.total === 0) return "";
  const dates = list.sessions
    .map((s) => s.startedAt)
    .filter((d): d is string => !!d)
    .sort();
  const first = dates[0];
  const last = dates[dates.length - 1];
  if (!first || !last) return plural(list.total, "session");
  const all = list.sessions.length >= list.total;
  const range =
    day(first) === day(last)
      ? day(last)
      : all
        ? `${day(first)} – ${day(last)}`
        : `latest ${day(last)}`;
  return `${plural(list.total, "session")} · ${range}`;
}

function ImportStep({
  imported,
  sessions,
}: {
  imported: boolean;
  sessions: Parameters<typeof importedText>[0];
}) {
  const init = useRpc("initialize");
  const showScreen = useUi((s) => s.showScreen);
  const importing = useImport();
  const busy = useImporting();
  const progress = useUi((s) => s.importProgress);
  const showContext = useUi((s) => s.showContext);
  const traced = (init.data?.vendors ?? []).filter((v) => v.traces).flatMap((v) => v.vendors);
  const result = importing.data;
  const pct = progress && progress.total > 0 ? (progress.done / progress.total) * 100 : undefined;
  const run = () =>
    importing.mutate(undefined, {
      onSuccess: (r) => {
        if (r.imported > 0) showContext();
      },
    });
  return (
    <Step
      no={imported ? "✓" : "2"}
      state={imported ? "done" : "now"}
      title="Import session history"
    >
      {imported && (
        <p className="dz-boot-done">
          <b>{importedText(sessions)}</b> <OriginTag origin="logs" />{" "}
          <Button kind="text" size="sm" onClick={() => showScreen("sessions")}>
            Open Sessions
          </Button>
        </p>
      )}
      <p>
        Reads the {traced.length ? traced.map(vendorLabel).join(" and ") : "agent"} logs of sessions
        started in this repository. Local only: prompts and tool output are not stored, only sizes
        and digests.
      </p>
      {traced.length === 0 ? (
        <p className="dz-boot-warn">No adapter here can import session logs.</p>
      ) : (
        <>
          <div className="dz-boot-act">
            <Button
              kind={imported ? "secondary" : "primary"}
              size={imported ? "sm" : undefined}
              disabled={busy}
              onClick={run}
            >
              {busy ? "Importing…" : imported ? "Import again" : "Import sessions"}
            </Button>
            <span className="text-xs text-muted">
              or <code className="dz-mono">daedalyze trace import</code>
            </span>
          </div>
          {(busy || result || !imported) && (
            <div
              className="dz-boot-bar"
              role="progressbar"
              aria-label="Import progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct === undefined ? undefined : Math.round(pct)}
              data-busy={busy && pct === undefined ? "" : undefined}
            >
              <i
                style={
                  busy && pct === undefined ? undefined : { width: `${pct ?? (result ? 100 : 0)}%` }
                }
              />
            </div>
          )}
          <div role="status" className="dz-boot-status">
            {busy && progress
              ? `${vendorLabel(progress.vendor)}: ${progress.done} of ${plural(progress.total, "session")}`
              : busy
                ? "Looking for session logs…"
                : importing.error
                  ? `Import failed: ${importing.error.message}`
                  : result
                    ? result.imported > 0
                      ? `Imported ${plural(result.imported, "session")}${result.unchanged ? `, ${result.unchanged} unchanged` : ""}${result.failed.length ? `, ${result.failed.length} failed` : ""}.`
                      : `No new session found${result.unchanged ? ` (${result.unchanged} already imported)` : ""}. Run the agent in this repository first, then import again.`
                    : ""}
          </div>
        </>
      )}
    </Step>
  );
}

function LimitStep({ contexts }: { contexts: readonly ContextSummary[] }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const set = contexts.filter((c) => c.threshold);
  const largest = contexts.reduce<ContextSummary | undefined>(
    (best, c) => (!best || c.total > best.total ? c : best),
    undefined,
  );
  const limit = suggestLimit(contexts);
  const snippet = budgetSnippet(limit);
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  return (
    <Step no="3" state={set.length > 0 ? "done" : "next"} title="Set a capacity limit">
      {set.length > 0 ? (
        <p>
          Limits are set for {plural(set.length, "agent")} in{" "}
          <SourceLink location={{ file: CONFIG_FILE }} />. The capacity bar shows them as WARN and
          FAIL marks.
        </p>
      ) : (
        <>
          <p>
            Get a warning when the start-of-session context grows. Suggested from today's largest
            agent
            {largest
              ? ` (${agentLabel(largest.agent)} of ${vendorLabel(largest.vendor)}, ${formatNumber(largest.total)} tok)`
              : ""}
            , for <SourceLink location={{ file: CONFIG_FILE }} />:
          </p>
          <pre className="dz-boot-code">{snippet}</pre>
          {clipboard && (
            <div className="dz-boot-act">
              <Button
                kind="secondary"
                size="sm"
                onClick={() =>
                  void clipboard.writeText(snippet).then(
                    () => setCopied(true),
                    () => {},
                  )
                }
              >
                {copied ? "Copied" : "Copy snippet"}
              </Button>
              <span role="status" className="sr-only">
                {copied ? "Copied the budget snippet" : ""}
              </span>
            </div>
          )}
        </>
      )}
    </Step>
  );
}

function DriftStep() {
  const drift = useRpc("drift/get");
  const showScreen = useUi((s) => s.showScreen);
  const vendors = drift.data?.vendors ?? [];
  const items = drift.data?.items ?? [];
  const diverged = items.filter((i) => i.status === "diverged").length;
  const only = items.filter((i) => i.status === "only" && !i.intended).length;
  const one = vendors.length < 2;
  return (
    <Step
      no="4"
      state={one || (diverged === 0 && only === 0) ? "done" : "next"}
      title="Review drift"
    >
      {drift.isPending ? (
        <p>Comparing the vendors…</p>
      ) : one ? (
        <p>
          Only {vendors[0] ? vendorLabel(vendors[0]) : "one vendor"} is configured: nothing to
          compare.
        </p>
      ) : (
        <>
          <p>
            {vendors.map(vendorLabel).join(" and ")}:{" "}
            {diverged + only === 0
              ? "the components match."
              : `${plural(diverged, "pair")} out of sync, ${plural(only, "component")} in one vendor only.`}{" "}
            <OriginTag origin="config" />
          </p>
          <div className="dz-boot-act">
            <Button kind="secondary" size="sm" onClick={() => showScreen("vendors")}>
              Compare vendors
            </Button>
          </div>
        </>
      )}
    </Step>
  );
}

// ---------- preview ----------

function Preview({
  contexts,
  imported,
}: {
  contexts: readonly ContextSummary[];
  imported: boolean;
}) {
  const [at, setAt] = useState(0);
  const showNode = useUi((s) => s.showNode);
  const showScreen = useUi((s) => s.showScreen);
  const current = contexts[Math.min(at, Math.max(contexts.length - 1, 0))];
  const report = useRpc(
    "context/get",
    { vendor: current?.vendor ?? "", agent: current?.agent ?? null },
    { enabled: !!current },
  );
  const queue = useQueueRows();
  const nodes = useNodes();
  const findings = useFindingsByNode();
  const lines = useMemo(() => sortLines([...(report.data?.report.lines ?? [])]), [report.data]);
  if (!current) {
    return (
      <p className="dz-boot-lead">
        No agent yet: the repository has no instruction files. Add CLAUDE.md or AGENTS.md, then
        reload.
      </p>
    );
  }
  const unknown = lines.filter((l) => l.tokens === null).length;
  const levels = countLevels(queue.rows);
  return (
    <div className="dz-boot-preview">
      {contexts.length > 1 && (
        <fieldset className="dz-boot-agents" aria-label="Agent to preview">
          {contexts.map((c, i) => (
            <Chip key={`${c.vendor}/${c.agent ?? ""}`} pressed={i === at} onClick={() => setAt(i)}>
              {vendorLabel(c.vendor)} · {agentLabel(c.agent)}
            </Chip>
          ))}
        </fieldset>
      )}
      <header className="dz-hero">
        <div className="min-w-0">
          <div className="dz-eyebrow">
            {vendorLabel(current.vendor)} · {agentLabel(current.agent)} · loadout
          </div>
          <h2 className="dz-boot-title">{agentLabel(current.agent)}</h2>
          <div className="dz-meta">
            What this agent carries into its context at every session start, before the first
            prompt.
          </div>
        </div>
        <BigNumber
          value={formatNumber(current.total)}
          unit="tok"
          origin="est"
          caption={`your items at session start${current.unknown ? ` · +${current.unknown} of unknown size` : ""}`}
        />
      </header>
      {report.error ? (
        <ErrorView error={report.error} retry={() => void report.refetch()} />
      ) : report.isPending ? (
        <Loading what="the context" />
      ) : (
        <>
          <CapacityLegend kinds={[...new Set(lines.map((l) => l.kind))]} unknown={unknown} />
          <CapacityBar
            segments={lines.map((l) => ({
              id: l.nodeId,
              label: l.name,
              kind: l.kind,
              tokens: l.tokens,
              detail: PART[l.part] ?? l.part,
            }))}
            warn={current.threshold?.warn}
            fail={current.threshold?.fail}
            onSelect={showNode}
          />
          {!current.threshold && (
            <p className="dz-boot-nolimit">No capacity limit set for this agent (step 3).</p>
          )}
          <div className="dz-tiles">
            <StatTile
              label="Loaded"
              origin="config"
              value={lines.length}
              unit="items"
              detail={plural(new Set(lines.map((l) => l.kind)).size, "kind")}
            />
            <StatTile
              label="Dead weight"
              origin={current.deadWeight ? "logs" : undefined}
              value={current.deadWeight ? formatNumber(current.deadWeight.tokens) : "—"}
              unit="tok"
              tone={current.deadWeight?.tokens ? "bad" : undefined}
              detail={
                !current.deadWeight
                  ? "needs session history"
                  : current.deadWeight.items
                    ? `${plural(current.deadWeight.items, "item")} never used`
                    : "none: every trackable item was used"
              }
            />
            <StatTile
              label="To fix"
              origin="derived"
              value={queue.isPending ? "…" : queue.rows.length}
              unit="in queue"
              detail={
                queue.isPending
                  ? undefined
                  : `${plural(levels.warn + levels.error, "warning")} · ${levels.info} info`
              }
            />
            <StatTile
              label="Sessions"
              origin="logs"
              value={report.data?.sessions ?? 0}
              unit={vendorLabel(current.vendor)}
              detail={imported ? "open Sessions" : "import to see"}
              onClick={imported ? () => showScreen("sessions") : undefined}
            />
          </div>
          <SectionHeader
            title="Loaded at session start"
            flavor="equipped"
            aside="largest first · click for its page"
          />
          <ItemCards
            model={{
              lines,
              nodes,
              findings,
              sessions: report.data?.sessions ?? 0,
              total: current.total,
              origin: "est",
            }}
          />
        </>
      )}
      <div className="dz-boot-queue">
        <FixQueue limit={50} />
      </div>
    </div>
  );
}
