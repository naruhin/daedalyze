/**
 * Sessions (`route: "sessions"`): the imported sessions as a history, newest
 * first and pinned ones before them. One row per session: outcome, name with
 * vendor, branch and models under it, start and duration, a sparkline of the main agent's context with
 * its peak, calls, tools and subagents, the most used skill and badges for
 * errors, failures, denials and compactions. Filters by vendor (server side)
 * and outcome; sorted by start or by peak context. Paged by `sessions/list`
 * and virtualized; the arrow keys move between rows, F2 renames, P pins.
 */
import type { SessionListItem } from "@daedalyze/server/protocol";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useImport, useImporting, useRpc } from "../../api.ts";
import { formatNumber, plural, shortId, shortTokens } from "../../format.ts";
import {
  automaticName,
  sessionName,
  sessionTitle,
  shortDateTime,
  vendorLabel,
} from "../../labels.ts";
import { LabelError, labelKey, useLabel, useNaming } from "../../shell/SessionName.tsx";
import { useUi } from "../../store.ts";
import {
  Button,
  EmptyState,
  ErrorView,
  Icon,
  KindIcon,
  Loading,
  OriginTag,
  PageHeader,
  Panel,
  Segmented,
} from "../../ui/index.ts";
import { ContextSpark } from "./ContextSpark.tsx";
import {
  badgesOf,
  durationOf,
  formatDuration,
  modelsText,
  OUTCOME_HINT,
  OUTCOME_LABEL,
  type OutcomeFilter,
  outcomeOf,
  rangeText,
  type SessionSort,
} from "./list.ts";
import { sessionKey, useSessionPages, useSessionsList } from "./state.ts";
import "./sessions.css";

const ROW_HEIGHT = 74;

const day = (iso: string) => shortDateTime(iso).replace(/,.*$/, "");

/**
 * The kind of the component a logged skill name stands for, per vendor: the
 * most used "skill" of a session can be a command (Claude Code logs both).
 */
function useSkillKinds(): (vendor: string, name: string) => string | undefined {
  const ir = useRpc("workspace/ir");
  return useMemo(() => {
    const kinds = new Map<string, string>();
    for (const node of ir.data?.nodes ?? []) {
      if (node.kind !== "skill" && node.kind !== "command") continue;
      const key = `${node.vendor} ${node.name}`;
      // A skill wins over a command of the same name.
      if (!kinds.has(key) || node.kind === "skill") kinds.set(key, node.kind);
    }
    return (vendor: string, name: string) => kinds.get(`${vendor} ${name}`);
  }, [ir.data]);
}

/** The vendors a filter offers: those whose logs can be imported, and those listed. */
function useVendors(sessions: readonly SessionListItem[], current: string | undefined): string[] {
  const init = useRpc("initialize");
  return useMemo(() => {
    const ids = new Set<string>();
    for (const v of init.data?.vendors ?? []) if (v.traces) for (const id of v.vendors) ids.add(id);
    for (const s of sessions) ids.add(s.vendor);
    if (current) ids.add(current);
    return [...ids].sort();
  }, [init.data, sessions, current]);
}

function Row({
  s,
  index,
  top,
  skillKind,
  onKey,
}: {
  s: SessionListItem;
  index: number;
  /** The top of the context scale every row shares. */
  top: number;
  skillKind: string | undefined;
  onKey: (e: KeyboardEvent<HTMLButtonElement>, index: number) => void;
}) {
  const stats = s.summary;
  const outcome = outcomeOf(stats);
  const took = formatDuration(durationOf(s));
  const models = modelsText(s);
  const badges = badgesOf(stats);
  const label = [
    sessionTitle(s),
    s.label?.pinned && "pinned",
    OUTCOME_LABEL[outcome],
    took && `took ${took}`,
    stats && plural(stats.prompts, "prompt"),
    stats?.peakContext != null &&
      `main agent peak context ${formatNumber(stats.peakContext)} tokens`,
    stats && plural(stats.modelCalls, "model call"),
    stats && plural(stats.toolCalls, "tool call"),
    stats && plural(stats.subagents, "subagent"),
    ...badges.map((b) => b.text),
  ]
    .filter(Boolean)
    .join(", ");
  const points = stats?.sparkline ?? [];
  return (
    <Panel
      as="button"
      className="sx-row"
      data-row={index}
      data-outcome={outcome}
      aria-label={label}
      aria-keyshortcuts="F2 P"
      title={`${sessionName(s)}\n${vendorLabel(s.vendor)} session ${s.sessionId}${s.vendorVersion ? ` · v${s.vendorVersion}` : ""}${s.cwd ? ` · ${s.cwd}` : ""}`}
      onClick={() => {
        useSessionsList.getState().set({ opened: sessionKey(s) });
        useUi.getState().showSession({ vendor: s.vendor, sessionId: s.sessionId });
      }}
      onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => onKey(e, index)}
    >
      <span className="sx-stripe" aria-hidden="true" />
      <span className="sx-cell">
        <span className="sx-outcome" title={OUTCOME_HINT[outcome]}>
          {OUTCOME_LABEL[outcome]}
        </span>
      </span>
      <span className="sx-who sx-cell">
        <b>
          {s.label?.pinned && <Icon name="pin" size={13} />}
          <span className="sx-name">{sessionName(s)}</span>
        </b>
        <span>
          {vendorLabel(s.vendor)}
          {stats?.branch && (
            <>
              {" · "}
              <span className="sx-branch">{stats.branch}</span>
            </>
          )}
          {" · "}
          {models ?? "model unknown"}
          <span className="sx-id"> · {shortId(s.sessionId)}</span>
        </span>
      </span>
      <span className="sx-when sx-cell">
        <b>{shortDateTime(s.startedAt)}</b>
        <span
          title={
            stats?.activeMs !== undefined
              ? "Pauses of more than 10 minutes are left out"
              : undefined
          }
        >
          {[took, stats && plural(stats.prompts, "prompt")].filter(Boolean).join(" · ") || "—"}
        </span>
      </span>
      <span className="sx-ctx sx-cell">
        {points.some((p) => p !== null) ? (
          <ContextSpark
            points={points}
            top={top}
            compactions={stats?.compactions ?? 0}
            width={112}
            height={32}
          />
        ) : (
          <span className="sx-nospark">no context logged</span>
        )}
        <span
          className="sx-peak"
          title="Largest context of one model call of the main agent (logs); subagents can go higher"
        >
          {stats?.peakContext != null ? shortTokens(stats.peakContext) : "—"}
          <small>main peak</small>
        </span>
      </span>
      <span className="sx-kda sx-cell">
        <span>
          <b>{stats ? formatNumber(stats.modelCalls) : "—"}</b>
          <small>calls</small>
        </span>
        <span>
          <b>{stats ? formatNumber(stats.toolCalls) : "—"}</b>
          <small>tools</small>
        </span>
        <span>
          <b>{stats ? formatNumber(stats.subagents) : "—"}</b>
          <small>subs</small>
        </span>
      </span>
      <span
        className="sx-skill sx-cell"
        title={
          stats?.topSkill
            ? `${skillKind === "command" ? "Command" : "Skill"} invoked most${skillKind ? "" : " (not in the config)"}`
            : undefined
        }
      >
        {stats?.topSkill && (
          <>
            {skillKind ? <KindIcon kind={skillKind} size={13} /> : <i aria-hidden="true" />}
            <span>{stats.topSkill}</span>
          </>
        )}
      </span>
      <span className="sx-flags sx-cell">
        {badges.map((b) => (
          <span key={b.text} className="sx-badge" data-tone={b.tone} title={b.title}>
            {b.text}
          </span>
        ))}
      </span>
    </Panel>
  );
}

function ImportAction() {
  const importing = useImport();
  const busy = useImporting();
  return (
    <Button disabled={busy} onClick={() => importing.mutate(undefined)}>
      {busy ? "Importing…" : "Import sessions"}
    </Button>
  );
}

export function SessionsScreen() {
  const { vendor, outcome, sort, set } = useSessionsList();
  const pages = useSessionPages({ vendor, outcome, sort, pinnedFirst: true });
  const loaded = useMemo(() => pages.data?.pages.flatMap((p) => p.sessions) ?? [], [pages.data]);
  const total = pages.data?.pages[0]?.total ?? 0;
  const vendors = useVendors(loaded, vendor);
  const skillKind = useSkillKinds();
  // One context scale for every row, so peaks compare across rows.
  const top = useMemo(
    () =>
      loaded.reduce(
        (max, s) =>
          Math.max(
            max,
            s.summary?.peakContext ?? 0,
            ...(s.summary?.sparkline ?? []).map((p) => p ?? 0),
          ),
        1,
      ),
    [loaded],
  );
  // The server filters and sorts; the rows are shown as they come.
  const shown = loaded;
  const filtered = outcome !== "all";
  const partial = loaded.length < total;

  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [margin, setMargin] = useState(0);
  useEffect(() => {
    const list = listRef.current;
    if (list) setMargin(list.offsetTop);
  });
  const rows = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    // Rows wrap on narrow screens: measure them; without a layout (tests) keep the estimate.
    measureElement: (el) => el.getBoundingClientRect().height || ROW_HEIGHT,
    overscan: 8,
    scrollMargin: margin,
    initialOffset: () => useSessionsList.getState().scrollTop,
  });
  const items = rows.getVirtualItems();
  const lastIndex = items.at(-1)?.index ?? -1;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
  useEffect(() => {
    if (!hasNextPage || isFetchingNextPage) return;
    if (lastIndex >= shown.length - 10) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, lastIndex, shown.length]);

  // A row to focus once rendered: after a scroll the virtualizer renders it a frame later.
  const pendingFocus = useRef<number | undefined>(undefined);
  const focusPending = () => {
    const target = pendingFocus.current;
    if (target === undefined) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row="${target}"]`);
    if (!el) return;
    pendingFocus.current = undefined;
    el.focus({ preventScroll: false });
  };
  useEffect(focusPending);
  // Back from a session: its row takes the focus (once, on the way back).
  const returning = useRef(useSessionsList.getState().opened);
  useEffect(() => {
    const opened = returning.current;
    if (!opened || shown.length === 0) return;
    const index = shown.findIndex((s) => sessionKey(s) === opened);
    returning.current = undefined;
    useSessionsList.getState().set({ opened: undefined });
    if (index < 0) return;
    pendingFocus.current = index;
    const frame = requestAnimationFrame(focusPending);
    return () => cancelAnimationFrame(frame);
  });
  const focusRow = (index: number) => {
    const target = Math.max(0, Math.min(shown.length - 1, index));
    pendingFocus.current = target;
    rows.scrollToIndex(target, { align: "auto" });
    focusPending();
  };
  // A pinned session moves to the top, an unpinned one to its time: the focus goes along.
  const moving = useRef<{ key: string; pinned: boolean } | undefined>(undefined);
  useEffect(() => {
    const at = moving.current;
    if (!at) return;
    const index = shown.findIndex(
      (s) => sessionKey(s) === at.key && (s.label?.pinned ?? false) === at.pinned,
    );
    if (index < 0) return;
    moving.current = undefined;
    focusRow(index);
  });
  const label = useLabel();
  const onRowKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const s = shown[index];
    const act = labelKey(event);
    if (s && act) {
      event.preventDefault();
      const { vendor, sessionId } = s;
      if (act === "name") {
        useNaming
          .getState()
          .open({ vendor, sessionId, own: s.label?.name, automatic: automaticName(s) });
      } else if (!event.repeat && !label.isPending) {
        const pinned = !s.label?.pinned;
        moving.current = { key: sessionKey(s), pinned };
        label.mutate(
          { vendor, sessionId, pinned },
          {
            onError: () => {
              moving.current = undefined;
            },
          },
        );
      }
      return;
    }
    const page = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? 600) / ROW_HEIGHT));
    const moves: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      PageDown: index + page,
      PageUp: index - page,
      Home: 0,
      End: shown.length - 1,
    };
    const move = moves[event.key];
    if (move !== undefined && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      focusRow(move);
    }
  };

  const range = rangeText(loaded, day);
  const chart =
    "The line is the main agent's context per model call, on one log scale for every row; a dashed upright marks a compaction. Open a row to see what the session did.";
  const loadedNote = partial ? ` (${formatNumber(loaded.length)} loaded)` : "";
  const meta = pages.data
    ? filtered
      ? `${plural(total, "session")} ${outcome === "issues" ? "with issues" : "compacted"}${loadedNote}. ${chart}`
      : total === 0
        ? vendor
          ? `No ${vendorLabel(vendor)} sessions imported.`
          : "No sessions imported yet."
        : `${plural(total, "session")} imported${range ? `, ${range}` : ""}${loadedNote}. ${chart}`
    : "Imported session logs, newest first.";

  let body: ReactNode;
  if (pages.isPending) body = <Loading what="sessions" />;
  else if (pages.isError)
    body = <ErrorView error={pages.error} retry={() => void pages.refetch()} />;
  else if (total === 0 && filtered) {
    body = (
      <EmptyState
        icon="search"
        title="No session matches"
        hint={
          outcome === "issues"
            ? "No imported session has errors, failed or denied tool calls."
            : "No imported session was compacted."
        }
        actions={
          <Button kind="secondary" onClick={() => set({ outcome: "all", scrollTop: 0 })}>
            Show any outcome
          </Button>
        }
      />
    );
  } else if (total === 0 && vendor) {
    body = (
      <EmptyState
        icon="session"
        title={`No ${vendorLabel(vendor)} sessions`}
        hint="Sessions of the other vendors are hidden by the filter."
        actions={
          <Button kind="secondary" onClick={() => set({ vendor: undefined, scrollTop: 0 })}>
            Show all vendors
          </Button>
        }
      />
    );
  } else if (total === 0) {
    body = (
      <EmptyState
        icon="import"
        title="No sessions imported yet"
        hint="Import the session logs of this repository to see what each session did: context growth, agents, tools, errors and compactions. Logs stay on this machine; prompts and tool results are not stored."
        actions={
          <>
            <ImportAction />
            <Button kind="secondary" onClick={() => useUi.getState().showScreen("firstrun")}>
              How it works
            </Button>
          </>
        }
      />
    );
  } else {
    body = (
      <>
        {/* Column names for the eye: each row already says its values in its label. */}
        <div className="sx-head" aria-hidden="true">
          <span>Outcome</span>
          <span>Session</span>
          <span>Started</span>
          <span>Main agent context</span>
          <span className="sx-kda">
            <span>Calls</span>
            <span>Tools</span>
            <span>Subs</span>
          </span>
          <span>Top skill</span>
          <span>Issues</span>
        </div>
        <ul
          ref={listRef}
          className="sx-list"
          aria-label={`Sessions, ${sort === "newest" ? "newest first" : "biggest context first"}, pinned ones on top; ${formatNumber(shown.length)} shown`}
          style={{ height: rows.getTotalSize() }}
        >
          {items.map((item) => {
            const s = shown[item.index];
            if (!s) return null;
            return (
              <li
                key={sessionKey(s)}
                ref={rows.measureElement}
                data-index={item.index}
                aria-setsize={shown.length}
                aria-posinset={item.index + 1}
                className="sx-item"
                style={{ transform: `translateY(${item.start - margin}px)` }}
              >
                <Row
                  s={s}
                  index={item.index}
                  top={top}
                  skillKind={
                    s.summary?.topSkill ? skillKind(s.vendor, s.summary.topSkill) : undefined
                  }
                  onKey={onRowKey}
                />
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  return (
    <div
      ref={scrollRef}
      className="dz-page"
      onScroll={(e) => set({ scrollTop: e.currentTarget.scrollTop })}
    >
      <div className="dz-stage sx-stage">
        <PageHeader
          eyebrow={
            <span className="sx-eyebrow">
              History <OriginTag origin="logs" />
            </span>
          }
          title="Sessions"
          meta={meta}
        />
        <div className="sx-filters">
          <Segmented<string>
            label="Vendor"
            size="sm"
            value={vendor ?? "all"}
            onChange={(v) => set({ vendor: v === "all" ? undefined : v, scrollTop: 0 })}
            options={[
              { value: "all", label: "All" },
              ...vendors.map((v) => ({ value: v, label: vendorLabel(v) })),
            ]}
          />
          <Segmented<OutcomeFilter>
            label="Outcome"
            size="sm"
            value={outcome}
            onChange={(v) => set({ outcome: v })}
            options={[
              { value: "all", label: "Any outcome" },
              {
                value: "issues",
                label: "With issues",
                title: "Errors, failed or denied tool calls",
              },
              { value: "compacted", label: "Compacted" },
            ]}
          />
          <Segmented<SessionSort>
            label="Sort"
            size="sm"
            value={sort}
            onChange={(v) => set({ sort: v })}
            options={[
              { value: "newest", label: "Newest" },
              {
                value: "peak",
                label: "Biggest context",
                title: "Largest main-agent context of one model call first",
              },
            ]}
          />
          {pages.data && total > 0 && (
            <span className="sx-count" aria-live="polite">
              {filtered ? `${formatNumber(total)} match` : `${formatNumber(total)} in total`}
            </span>
          )}
          <span className="sx-hint">↑ ↓ move · Enter opens · F2 renames · P pins</span>
        </div>
        <LabelError error={label.error} />
        {body}
        {isFetchingNextPage && <Loading what="more sessions" />}
      </div>
    </div>
  );
}
