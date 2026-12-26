import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useOpener, useRpc } from "../api.ts";
import { Button, ErrorView, Segmented, SourceLink } from "../components.tsx";
import { formatLocation, plural, shortId } from "../format.ts";
import { agentLabel, vendorLabel } from "../labels.ts";
import { type ContextRef, useUi } from "../store.ts";
import { Chip, EmptyState, KeyHint, LevelTag, OriginTag, Panel } from "../ui/primitives.tsx";
import { Term } from "../ui/Term.tsx";
import { useCarried, useQueueRows } from "./data.ts";
import { openQueue, useRailScroll } from "./Frame.tsx";
import { fixesOf, useFix } from "./fixState.ts";
import { rescueFocus } from "./focus.ts";
import {
  countToFix,
  type QueueOrder,
  type QueueRow,
  rowConcerns,
  sortQueue,
  TIERS,
} from "./queueModel.ts";
import { type QueueScope, useQueueState } from "./queueState.ts";

const LEVEL_COLOR: Record<string, string> = {
  error: "var(--dz-error)",
  warn: "var(--dz-warn)",
  info: "var(--dz-info)",
};

/** Above this many rows the queue renders only the rows in view. */
const VIRTUAL_FROM = 80;

/** Opens an example session of a row, at the event the finding is about when it is known. */
function showExample({ vendor, sessionId, eventIndex }: QueueRow["sessions"][number]): void {
  useUi.getState().showSession({ vendor, sessionId }, eventIndex);
}

/** Where C (inspect) and the row title lead: the component, the agent, a session or the file. */
export function useInspectRow(): (row: QueueRow) => void {
  const opener = useOpener();
  return useCallback(
    (row: QueueRow) => {
      const ui = useUi.getState();
      const firstSession = row.sessions[0];
      const vendor = row.vendors[0];
      if (row.nodeId) ui.showNode(row.nodeId);
      else if (row.agent !== undefined && vendor) ui.showContext({ vendor, agent: row.agent });
      else if (firstSession) showExample(firstSession);
      else if (row.location) opener(row.location)?.();
    },
    [opener],
  );
}

/** Rows of the queue as shown: dismissed ones out, then the filter and the order. */
function useShownRows(agent: ContextRef | undefined) {
  const { rows, all, isPending, error, refetch } = useQueueRows();
  const scope = useQueueState((s) => s.scope);
  const order = useQueueState((s) => s.order);
  const carried = useCarried(agent);
  const ofAgent = useMemo(
    () => (agent ? rows.filter((r) => rowConcerns(r, agent, carried)) : rows),
    [rows, agent, carried],
  );
  const effective: QueueScope = scope === "agent" && !agent ? "all" : scope;
  const filtered = effective === "agent" ? ofAgent : rows;
  const shown = useMemo(() => sortQueue(filtered, order), [filtered, order]);
  return {
    shown,
    rows,
    all,
    counts: { all: countToFix(rows), agent: countToFix(ofAgent), shown: countToFix(shown) },
    scope: effective,
    order,
    isPending,
    error,
    refetch,
  };
}

/** `3 to fix · 44 notes`. */
export const countText = ({ toFix, notes }: { toFix: number; notes: number }): string =>
  `${toFix} to fix${notes > 0 ? ` · ${plural(notes, "note")}` : ""}`;

type Item =
  | { type: "tier"; tier: (typeof TIERS)[number]; count: number }
  | { type: "row"; row: QueueRow; index: number };

/**
 * The Fix queue, as the right rail of a screen (`<Frame right={<FixQueue/>}>`)
 * or anywhere else. Rows come from `findings/list`, grouped into tiers that
 * share one unit (Costs tokens, Broken, Drift, and the folded Notes) and ranked by
 * `Finding.impact` when the server gives it; each row names its level, its
 * origin, its figure, why it ranks there, and leads to `file:line`, the
 * component page and its sessions.
 *
 * Props: `agent` (the agent of the screen: adds the filter "<agent> N"),
 * `limit` (a preview of the first rows, without filters and tiers; shows an
 * "Open fix queue" button), `heading` (replace the title, e.g. "To fix").
 *
 * Keys, while the focus is in the list: J / K or ↓ / ↑ move, O opens the
 * file, C or Enter inspects the component, F opens the preview of its fix, D
 * dismisses the row (kept in the browser), U undoes the last dismissal.
 */
export function FixQueue({
  agent,
  limit,
  heading,
}: {
  agent?: ContextRef;
  limit?: number;
  heading?: ReactNode;
}) {
  const q = useShownRows(agent);
  const setScope = useQueueState((s) => s.setScope);
  const setOrder = useQueueState((s) => s.setOrder);
  const restoreAll = useQueueState((s) => s.restoreAll);
  const undo = useQueueState((s) => s.undo);
  const last = useQueueState((s) => s.last);
  const setQueueOpen = useUi((s) => s.setQueueOpen);
  const preview = limit !== undefined;
  const dismissedCount = q.all.length - q.rows.length;
  const titleId = preview ? "dz-fq-preview-title" : "dz-fq-title";

  if (q.error) return <ErrorView error={q.error} retry={q.refetch} />;

  const rows = preview ? q.rows.slice(0, limit) : q.shown;

  return (
    <section aria-labelledby={titleId} className="min-w-0">
      <div className="dz-qhead">
        <h2 id={titleId} tabIndex={-1}>
          {heading ?? "Fix queue"}
        </h2>
        <span>
          {q.isPending ? "loading…" : preview ? countText(q.counts.all) : countText(q.counts.shown)}
        </span>
        {!preview && (
          <Button
            kind="secondary"
            size="sm"
            className="dz-qclose"
            onClick={() => setQueueOpen(false)}
            aria-label="Close the fix queue"
          >
            ✕ Close
          </Button>
        )}
      </div>
      {!preview && (
        <>
          <p className="dz-qintro">
            What to change, most important first. Each row names the file; the notes at the end need
            no fix.
          </p>
          <fieldset className="dz-qfilters min-w-0" aria-label="Filter the fix queue">
            <Chip pressed={q.scope === "all"} onClick={() => setScope("all")}>
              Whole harness {q.counts.all.toFix}
            </Chip>
            {agent && (
              <Chip
                pressed={q.scope === "agent"}
                onClick={() => setScope("agent")}
                title={`Rows about ${agentLabel(agent.agent)} (${vendorLabel(agent.vendor)})`}
              >
                {agentLabel(agent.agent)} {q.counts.agent.toFix}
              </Chip>
            )}
          </fieldset>
          <div className="dz-qsort">
            <span>Order</span>
            <Segmented<QueueOrder>
              label="Order of the fix queue"
              size="sm"
              value={q.order}
              options={[
                { value: "tiers", label: "Groups", title: "Grouped by what is wrong, notes last" },
                { value: "severity", label: "Severity", title: "Errors first" },
                { value: "tokens", label: "Tokens", title: "Most tokens first" },
              ]}
              onChange={setOrder}
            />
          </div>
        </>
      )}
      {!q.isPending && rows.length === 0 ? (
        <EmptyState
          title={q.rows.length === 0 ? "Nothing to fix" : "Nothing in this filter"}
          hint={
            q.rows.length === 0
              ? dismissedCount > 0
                ? `${dismissedCount} dismissed. Restore them to see them again.`
                : "No finding in the config or the logs. Import sessions to check what is never used."
              : "Show all rows to see the rest."
          }
          actions={
            q.rows.length > 0 ? (
              <Button kind="secondary" size="sm" onClick={() => setScope("all")}>
                Show all
              </Button>
            ) : dismissedCount > 0 ? (
              <Button kind="secondary" size="sm" onClick={restoreAll}>
                Restore {dismissedCount}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <QueueList rows={rows} tiers={!preview && q.order === "tiers"} compact={preview} />
      )}
      {!preview && rows.length > 0 && (
        <KeyHint
          className="mt-4"
          keys={[
            [["J", "K"], "move"],
            [["O"], "open file"],
            [["C"], "inspect"],
            ...(rows.some((r) => fixesOf(r).length > 0)
              ? [[["F"], "fix"] as [string[], string]]
              : []),
            [["D"], "dismiss"],
          ]}
        />
      )}
      {preview && q.rows.length > rows.length && (
        <Button kind="secondary" size="sm" onClick={openQueue}>
          Open fix queue ({q.rows.length})
        </Button>
      )}
      {!preview && dismissedCount > 0 && (
        <p className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted">
          <span>{dismissedCount} dismissed</span>
          {last && (
            <Button kind="text" onClick={undo} aria-keyshortcuts="U">
              Undo (U)
            </Button>
          )}
          <Button kind="text" onClick={restoreAll}>
            Restore all
          </Button>
        </p>
      )}
      {!preview && <Accepted />}
    </section>
  );
}

/** What the exceptions of the config accept: not to fix, but not hidden either. */
function Accepted() {
  const accepted = useRpc("findings/list").data?.accepted ?? [];
  if (accepted.length === 0) return null;
  return (
    <details className="mt-3 text-xs text-muted">
      <summary>{accepted.length} accepted by an exception in the config</summary>
      <ul className="mt-2 grid gap-2">
        {accepted.map((f) => (
          <li key={`${f.code} ${f.message} ${f.location.file}:${f.location.range[0]}`}>
            <div>{f.message}</div>
            <div>
              Reason: {f.reason}
              {f.until && ` · until ${f.until}`}
            </div>
            <SourceLink location={{ file: f.location.file, line: f.location.range[0] }} />
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The rows, with tier headings; virtualized when long. Holds the keyboard model. */
function QueueList({
  rows,
  tiers,
  compact,
}: {
  rows: QueueRow[];
  tiers: boolean;
  compact: boolean;
}) {
  const opener = useOpener();
  const inspect = useInspectRow();
  const dismiss = useQueueState((s) => s.dismiss);
  const undo = useQueueState((s) => s.undo);
  const [selected, setSelected] = useState(0);
  const [status, setStatus] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const railScroll = useRailScroll();

  const notes = useQueueState((s) => s.notes);
  const setNotes = useQueueState((s) => s.setNotes);
  // Only the notes left: folded, the queue would look empty.
  const foldable = tiers && rows.some((r) => r.tier !== "notes");
  const folded = foldable && !notes;
  const items = useMemo<Item[]>(() => {
    if (!tiers) return rows.map((row, index) => ({ type: "row", row, index }));
    const out: Item[] = [];
    let index = 0;
    for (const tier of TIERS) {
      const inTier = rows.filter((r) => r.tier === tier.id);
      if (inTier.length === 0) continue;
      out.push({ type: "tier", tier, count: inTier.length });
      if (tier.id === "notes" && folded) continue;
      for (const row of inTier) out.push({ type: "row", row, index: index++ });
    }
    return out;
  }, [rows, tiers, folded]);
  /** Rows in the order shown (tiers regroup them). */
  const ordered = useMemo(() => items.flatMap((i) => (i.type === "row" ? [i.row] : [])), [items]);
  const current = Math.min(selected, Math.max(ordered.length - 1, 0));

  const virtual = items.length > VIRTUAL_FROM;
  const virtualizer = useVirtualizer({
    count: virtual ? items.length : 0,
    getScrollElement: () => railScroll ?? box.current?.parentElement ?? null,
    estimateSize: (i) => (items[i]?.type === "tier" ? 40 : 150),
    overscan: 6,
  });

  const focusRow = (index: number) => {
    const row = ordered[index];
    if (!row) return;
    setSelected(index);
    const at = items.findIndex((i) => i.type === "row" && i.row.id === row.id);
    if (virtual) virtualizer.scrollToIndex(at, { align: "auto" });
    requestAnimationFrame(() => {
      const rows = box.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [];
      [...rows].find((el) => el.dataset.row === row.id)?.focus({ preventScroll: virtual });
    });
  };

  // After D the row to focus is known only once the list without the dismissed row renders.
  const pendingFocus = useRef<string | undefined>(undefined);
  useEffect(() => {
    const id = pendingFocus.current;
    if (id === undefined) return;
    pendingFocus.current = undefined;
    const index = ordered.findIndex((r) => r.id === id);
    if (index >= 0) focusRow(index);
  });

  // A statement of "What matters now" leads to its row.
  const wanted = useQueueState((s) => s.wanted);
  useEffect(() => {
    if (!wanted || compact) return;
    // The row is among the folded notes: unfold them first, the next render finds it.
    const exact = (r: QueueRow) =>
      r.level === wanted.level && r.findings.some((f) => wanted.codes.includes(f.code));
    if (folded && !ordered.some(exact) && rows.some(exact)) {
      setNotes(true);
      return;
    }
    useQueueState.setState({ wanted: undefined });
    const about = ordered.filter((r) => r.findings.some((f) => wanted.codes.includes(f.code)));
    const row = about.find((r) => r.level === wanted.level) ?? about[0];
    if (row) focusRow(ordered.indexOf(row));
  });

  // A written fix takes its row away, once the server has read the files again: go on to the next.
  const fixing = useFix((s) => s.row?.id);
  const written = useFix((s) => s.written);
  const leaving = useRef<{ id: string; next?: string } | undefined>(undefined);
  useEffect(() => {
    if (fixing !== undefined) {
      const at = ordered.findIndex((r) => r.id === fixing);
      if (at >= 0) leaving.current = { id: fixing, next: (ordered[at + 1] ?? ordered[at - 1])?.id };
      return;
    }
    const left = leaving.current;
    if (!left) return;
    if (left.id !== written) leaving.current = undefined;
    else if (!ordered.some((r) => r.id === left.id)) {
      leaving.current = undefined;
      const index = ordered.findIndex((r) => r.id === left.next);
      if (index >= 0) focusRow(index);
    }
  });

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, select")) return;
    const onRow = target.hasAttribute("data-row");
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const row = ordered[current];
    if (key === "j" || key === "ArrowDown") focusRow(Math.min(current + 1, ordered.length - 1));
    else if (key === "k" || key === "ArrowUp") focusRow(Math.max(current - 1, 0));
    else if (key === "Home") focusRow(0);
    else if (key === "End") focusRow(ordered.length - 1);
    else if (row && key === "o") {
      const open = row.location && opener(row.location);
      if (!row.location) {
        setStatus("This row has no file: it comes from the logs.");
      } else if (open) {
        open();
      } else {
        const path = formatLocation(row.location.file, row.location.line);
        void navigator.clipboard?.writeText(path).then(
          () => setStatus(`Copied ${path}`),
          () => setStatus(path),
        );
      }
    } else if (row && (key === "c" || (key === "Enter" && onRow))) inspect(row);
    else if (row && key === "d") {
      const next = ordered[current + 1] ?? ordered[current - 1];
      pendingFocus.current = next?.id;
      // The last row: the list gives way to its empty state; the heading keeps the focus.
      if (!next) box.current?.closest("section")?.querySelector<HTMLElement>("h2")?.focus();
      dismiss(row.id);
      setStatus(`Dismissed: ${row.title}. U undoes.`);
    } else if (key === "u") {
      undo();
      setStatus("Restored the last dismissed row.");
    } else return;
    e.preventDefault();
  };

  const render = (item: Item) =>
    item.type === "tier" ? (
      <div className="dz-tierh">
        <h3>
          {item.tier.id === "drift" ? <Term id="drift">{item.tier.label}</Term> : item.tier.label}
        </h3>
        <span className="dz-tier-n">{item.count}</span>
        {item.tier.id === "notes" && foldable ? (
          <span className="dz-tier-u">
            <Button kind="text" size="sm" onClick={() => setNotes(folded)}>
              {folded ? "Show the notes" : "Hide the notes"}
            </Button>
          </span>
        ) : (
          <span className="dz-tier-u">ranked by {item.tier.unit}</span>
        )}
      </div>
    ) : (
      <QueueItem
        row={item.row}
        compact={compact}
        showTier={!tiers && !compact}
        tabIndex={item.index === current ? 0 : -1}
        onFocus={() => setSelected(item.index)}
      />
    );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the rows inside are focusable; the keys act on the focused row
    <div ref={box} className="dz-qfeed" onKeyDown={onKey}>
      {virtual ? (
        <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
          {virtualizer.getVirtualItems().map((v) => {
            const item = items[v.index];
            if (!item) return null;
            return (
              <div
                key={item.type === "row" ? item.row.id : item.tier.id}
                data-index={v.index}
                ref={virtualizer.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  transform: `translateY(${v.start}px)`,
                }}
              >
                {render(item)}
              </div>
            );
          })}
        </div>
      ) : (
        items.map((item) => (
          <div
            key={item.type === "row" ? item.row.id : item.tier.id}
            className={item.type === "tier" ? "mt-1" : ""}
          >
            {render(item)}
          </div>
        ))
      )}
      <div role="status" className="sr-only">
        {status}
      </div>
    </div>
  );
}

/**
 * One row of the queue: level, origin, figure, title (inspect), message,
 * fix, rank reason, then `file:line` and its sessions. A focus stop of the
 * queue's keyboard model.
 */
export function QueueItem({
  row,
  compact = false,
  showTier = false,
  tabIndex = 0,
  onFocus,
}: {
  row: QueueRow;
  compact?: boolean;
  showTier?: boolean;
  tabIndex?: number;
  onFocus?: () => void;
}) {
  const inspect = useInspectRow();
  const tier = TIERS.find((t) => t.id === row.tier);
  const titleId = useId();
  const fixable = fixesOf(row).length > 0;
  const fix = () => useFix.getState().open(row);
  const wasFixed = useFix((s) => s.written === row.id);
  useEffect(() => (wasFixed ? rescueFocus : undefined), [wasFixed]);
  return (
    <Panel
      as="article"
      className={`dz-qi ${compact ? "compact" : ""}`}
      style={{ "--c": LEVEL_COLOR[row.level] } as CSSProperties}
      tabIndex={tabIndex}
      data-row={row.id}
      aria-labelledby={titleId}
      onFocus={(e: FocusEvent) => {
        if (e.target === e.currentTarget) onFocus?.();
      }}
      onKeyDown={(e: KeyboardEvent) => {
        if (!fixable || e.key.toLowerCase() !== "f") return;
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
        e.preventDefault();
        fix();
      }}
    >
      <div className="dz-qrow1">
        <LevelTag level={row.level} />
        <OriginTag origin={row.origin} />
        {showTier && tier && <span className="dz-tiertag">{tier.label}</span>}
        <span
          className="dz-imp"
          title={[row.impactTitle, `Ranked by ${row.reason}`].filter(Boolean).join(". ")}
        >
          {row.impact}
        </span>
      </div>
      <div className="dz-qt" id={titleId}>
        <button type="button" tabIndex={-1} onClick={() => inspect(row)}>
          {row.title}
        </button>
      </div>
      {!compact && row.detail !== row.title && <div className="dz-dsc">{row.detail}</div>}
      {!compact && row.fix && <div className="dz-fix">→ {row.fix}</div>}
      <div className="dz-why" title="Why this row ranks here">
        rank: {row.reason}
      </div>
      <div className="dz-acts">
        {fixable && (
          <Button
            kind="secondary"
            size="sm"
            onClick={fix}
            aria-label={`Fix: ${row.title}`}
            aria-keyshortcuts="F"
          >
            Fix
          </Button>
        )}
        {row.location && <SourceLink location={row.location} />}
        {!compact &&
          row.sessions.slice(0, 3).map((s) => (
            <button
              key={`${s.vendor}/${s.sessionId}`}
              type="button"
              className="dz-link dz-textbtn"
              onClick={() => showExample(s)}
            >
              {vendorLabel(s.vendor)} {shortId(s.sessionId)}
            </button>
          ))}
        {!compact && row.sessions.length > 3 && (
          <span className="text-muted">+{row.sessions.length - 3}</span>
        )}
      </div>
    </Panel>
  );
}

/**
 * The sticky bar that opens the queue drawer below 1180 px: `▲ To fix 13 ·
 * <first row> · Open ›`. Pass it as `bar` of the Frame; hidden on wide screens.
 */
export function FixQueueBar() {
  const { rows } = useQueueRows();
  const setQueueOpen = useUi((s) => s.setQueueOpen);
  const { toFix, notes } = countToFix(rows);
  const first = toFix > 0 ? rows[0] : undefined;
  return (
    <button
      type="button"
      className="dz-qbar"
      aria-controls="dz-fix-queue"
      onClick={() => setQueueOpen(true)}
    >
      <span className="dz-lvl" data-level={toFix > 0 ? "warn" : "ok"}>
        <span aria-hidden="true">{toFix > 0 ? "▲" : "✓"}</span> To fix
      </span>
      <b className="dz-num">{toFix}</b>
      <span className="dz-qbar-t">
        {first ? first.title : notes > 0 ? plural(notes, "note") : "Nothing to fix"}
      </span>
      <span className="dz-qbar-go">Open ›</span>
    </button>
  );
}
