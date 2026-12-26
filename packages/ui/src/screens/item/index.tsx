/**
 * The page of one component (`route: "item"`, `nodeId`), as the item page of
 * the Loadout prototype: the hero with its file, cost at start per
 * agent, body size, uses and status, use by session and by agent, the agents
 * that carry it, its findings with files, its twin in the other vendor, the
 * what-if (switch it off → new totals) and the sessions that used it.
 */
import type { ComponentResult, MarksResult, SessionRef } from "@daedalyze/server/protocol";
import { SHARE_OF, shareText } from "@daedalyze/server/share-text";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { keyOf, useLogsRead, useOpener, useRpc, useTransport } from "../../api.ts";
import { formatLocation, formatNumber, formatOffset, plural, shortId } from "../../format.ts";
import {
  agentLabel,
  kindLabel,
  nodeDisplayName,
  sessionTitle,
  shortDateTime,
  vendorLabel,
} from "../../labels.ts";
import { useAgents, useNodeNames } from "../../shell/data.ts";
import { QueueItem } from "../../shell/FixQueue.tsx";
import { buildQueue } from "../../shell/queueModel.ts";
import { useUi } from "../../store.ts";
import { RpcError } from "../../transport.ts";
import {
  Button,
  ErrorView,
  Icon,
  kindStyle,
  Loading,
  OriginTag,
  Panel,
  SectionHeader,
  SourceLink,
  Term,
} from "../../ui/index.ts";
import { day, loadText, minus, partLabel } from "../context/model.ts";
import { type IRNode, KeepSwitch, MiniCard, useNodes, Wrap } from "../context/parts.tsx";
import { useLoadout } from "../context/state.ts";
import { NotFoundScreen } from "../notfound/index.tsx";
import "../context/loadout.css";

/** From this many sessions the use by session is drawn as bars instead of labelled cells. */
const BARS_FROM = 8;
/** Sessions read for the use by session (`sessions/list`, newest first). */
const SESSIONS = 50;
/** Rows of "Seen in sessions", each with the time of its first use (`sessions/marks`). */
const SEEN = 12;

export function ItemScreen() {
  const nodeId = useUi((s) => s.nodeId);
  if (!nodeId) return <NotFoundScreen what="Item" id="" />;
  return <Item key={nodeId} nodeId={nodeId} />;
}

function Item({ nodeId }: { nodeId: string }) {
  const component = useRpc("component/get", { nodeId });
  if (component.error) {
    if (component.error instanceof RpcError && component.error.code === -32002) {
      return <NotFoundScreen what="Item" id={nodeId} />;
    }
    return (
      <div className="dz-page">
        <div className="dz-stage">
          <ErrorView error={component.error} retry={() => void component.refetch()} />
        </div>
      </div>
    );
  }
  if (!component.data) {
    return (
      <div className="dz-page">
        <Loading what="the component" />
      </div>
    );
  }
  return <ItemPage data={component.data} />;
}

type Transport = ReturnType<typeof useTransport>;

/** The `sessions/marks` query of a session, shared with the session page's cache. */
const marksQuery = (transport: Transport, ref: SessionRef) => {
  const params = { vendor: ref.vendor, sessionId: ref.sessionId };
  return {
    queryKey: keyOf("sessions/marks", params),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      transport.request("sessions/marks", params, signal),
  };
};

/** The first mark that refers to `nodeId`. */
const firstUse = (marks: MarksResult | undefined, nodeId: string) =>
  marks?.marks.find((m) => m.nodeId === nodeId);

/** `+5s`: time from the session start, from a mark's `t` (ms). */
const offsetOf = (ms: number): string =>
  formatOffset(new Date(0).toISOString(), new Date(ms).toISOString());

/** Opens a session at the first event that refers to `nodeId` (`sessions/marks`), else at its start. */
function useOpenAtFirstUse(nodeId: string): (ref: SessionRef) => void {
  const client = useQueryClient();
  const transport = useTransport();
  return useCallback(
    (ref: SessionRef) => {
      const show = useUi.getState().showSession;
      client.fetchQuery(marksQuery(transport, ref)).then(
        (marks) => show(ref, firstUse(marks, nodeId)?.i),
        () => show(ref),
      );
    },
    [client, transport, nodeId],
  );
}

function status(
  data: ComponentResult,
  logsRead: boolean,
): {
  word: string;
  tone: "ok" | "dead" | "warn" | "muted";
  detail: string;
} {
  const u = data.usage;
  const hook = data.node.kind === "hook";
  if (!u.vendorSessions)
    return {
      word: "No sessions",
      tone: "muted",
      detail: logsRead ? "Import sessions to judge its use" : "Its session logs are not read",
    };
  if (!u.observable)
    return { word: "Not trackable", tone: "muted", detail: "Logs can't show when it is used" };
  if (u.uses === 0 && data.atStart.length > 0)
    return {
      word: "Dead weight",
      tone: "dead",
      detail: `Carried, never used in ${plural(u.vendorSessions, "session")}`,
    };
  if (u.uses === 0)
    return {
      word: hook ? "Never fired" : "Never used",
      tone: "warn",
      detail: `0 uses in ${plural(u.vendorSessions, "session")}`,
    };
  return {
    word: "Active",
    tone: "ok",
    detail: `${hook ? "Fired" : "Used"} in ${u.sessions} of ${plural(u.vendorSessions, "session")}`,
  };
}

function ItemPage({ data }: { data: ComponentResult }) {
  const node = data.node;
  const transport = useTransport();
  const opener = useOpener();
  const back = useUi((s) => s.back);
  const canBack = useUi((s) => s.history.length > 0);
  const showContext = useUi((s) => s.showContext);
  const showNode = useUi((s) => s.showNode);
  const setView = useLoadout((s) => s.setView);
  const isOff = useLoadout((s) => s.off.has(node.id));
  const nameOf = useNodeNames();
  const nodes = useNodes();
  const { agents } = useAgents();
  const openAt = useOpenAtFirstUse(node.id);
  const sessions = useRpc(
    "sessions/list",
    { vendor: node.vendor, limit: SESSIONS },
    { enabled: data.usage.vendorSessions > 0 },
  );
  const rulesIr = useRpc("workspace/ir", { rules: true }, { enabled: node.kind === "instruction" });

  const name = nodeDisplayName(node);
  const line = node.source.range?.[0];
  const location = { file: node.source.file, line };
  const open = opener(location);
  const rows = useMemo(() => buildQueue(data.findings, nameOf), [data.findings, nameOf]);
  const logsRead = useLogsRead(node.vendor);
  const st = status(data, logsRead);
  const u = data.usage;
  const hook = node.kind === "hook";
  const description = "description" in node ? node.description : undefined;

  const vendorSessions = useMemo(
    () => (sessions.data?.sessions ?? []).filter((s) => s.vendor === node.vendor),
    [sessions.data, node.vendor],
  );
  const usesBy = new Map(u.bySession.map((s) => [s.sessionId, s.uses]));
  const chron = [...vendorSessions].reverse();
  const rules =
    node.kind === "instruction"
      ? (rulesIr.data?.nodes ?? []).filter(
          (n) =>
            n.kind === "rule" && n.vendor === node.vendor && n.source.file === node.source.file,
        )
      : [];
  const totalOf = (agent: string | null) =>
    agents.find((a) => a.vendor === node.vendor && a.agent === agent)?.total;
  const saving = data.atStart.filter((a) => (a.tokens ?? 0) > 0);
  const twinNode = data.twin?.nodeId ? nodes.get(data.twin.nodeId) : undefined;
  const maxAgentUses = Math.max(1, ...u.byAgent.map((a) => a.uses));
  const seen = u.bySession.slice(0, SEEN);
  const seenMarks = useQueries({
    queries: seen.map((b) => marksQuery(transport, { vendor: b.vendor, sessionId: b.sessionId })),
  });
  const ge = u.partial ? "≥" : "";
  const isSelf = (a: { vendor: string; agent: string | null }) =>
    node.kind === "agent" && a.agent !== null && a.vendor === node.vendor && a.agent === node.name;

  const pills = [
    node.kind === "agent" && node.model ? `model: ${node.model}` : undefined,
    node.kind === "agent" && node.tools?.length ? `tools: ${node.tools.join(", ")}` : undefined,
    node.kind === "hook" && node.handler.type === "command" ? node.handler.command : undefined,
    node.kind === "hook" && node.matcher ? `matcher: ${node.matcher}` : undefined,
    node.scope?.paths.length ? `paths: ${node.scope.paths.join(", ")}` : undefined,
    node.kind === "mcpServer" ? `transport: ${node.transport}` : undefined,
  ].filter((p): p is string => !!p);

  return (
    <div className="dz-page">
      <div className="dz-stage ld-itempage" style={kindStyle(node.kind)}>
        <div className="ld-ihead min-w-0">
          <button
            type="button"
            className="ld-back"
            onClick={() => (canBack ? back() : showContext())}
          >
            <Icon name="back" size={14} /> {canBack ? "Back" : "Context"}
          </button>
          <Panel className="ld-ihero">
            <div className="ld-iframe" aria-hidden="true">
              <Icon name={node.kind} size={56} />
            </div>
            <div className="min-w-0">
              <div className="ld-ikind">
                {kindLabel(node.kind)} · {vendorLabel(node.vendor)}
              </div>
              <h1 tabIndex={-1} title={name === node.name ? undefined : node.name}>
                <Wrap text={name} />
              </h1>
              {open && node.source.file ? (
                <Button
                  size="sm"
                  className="ld-iopen"
                  onClick={open}
                  title={`Open ${formatLocation(location.file, location.line)}`}
                >
                  <Icon name="file" size={14} /> Open{" "}
                  <span className="ld-iopen-path dz-mono normal-case tracking-normal">
                    {formatLocation(location.file, location.line)}
                  </span>
                </Button>
              ) : (
                <SourceLink location={location} />
              )}
              {description && <p className="ld-idesc">{description}</p>}
              <div className="ld-pills">
                <span className="dz-chip">
                  <Term id="load-mode">{loadText(node.kind, node.load)}</Term>
                </span>
                <span className="dz-chip">
                  <Term id="layer">layer</Term>: {node.layer}
                </span>
                {pills.map((p) => (
                  <span key={p} className="dz-chip">
                    {p}
                  </span>
                ))}
                {data.loadedBy.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className="dz-chip dz-link"
                    onClick={() => showNode(id)}
                  >
                    in {nameOf(id) ?? id}
                  </button>
                ))}
              </div>
            </div>
          </Panel>

          <div className="ld-istats">
            <Panel className="dz-tile">
              <span className="dz-tile-l">Cost at start</span>
              {hook ? (
                <>
                  <span className="dz-tile-v block">
                    0<small>tok</small>
                  </span>
                  <span className="dz-tile-d block">runs outside the context window</span>
                </>
              ) : data.atStart.length ? (
                <>
                  <span className="ld-costlist">
                    {data.atStart.map((a) => (
                      <span
                        key={`${a.vendor}/${a.agent ?? ""}`}
                        title={`${agentLabel(a.agent)}: ${partLabel(a.part)}`}
                      >
                        <b className="dz-num">{a.tokens === null ? "?" : formatNumber(a.tokens)}</b>
                        <small>tok</small>
                        {a.share !== undefined && (
                          <small title={`${shareText(a.share)} ${SHARE_OF}`}>
                            {shareText(a.share)}
                          </small>
                        )}
                        <span>{agentLabel(a.agent)}</span>
                      </span>
                    ))}
                  </span>
                  <span className="dz-tile-d block">
                    at session start, per agent <OriginTag origin="est" />
                  </span>
                </>
              ) : (
                <>
                  <span className="dz-tile-v block">
                    0<small>tok</small>
                  </span>
                  <span className="dz-tile-d block">not loaded at any start</span>
                </>
              )}
            </Panel>
            <Panel className="dz-tile">
              <span className="dz-tile-l">Body</span>
              <span className="dz-tile-v block dz-num">
                {data.bodyTokens === null ? "?" : formatNumber(data.bodyTokens)}
                {data.bodyTokens !== null && <small>tok</small>}
              </span>
              <span className="dz-tile-d block">
                {data.bodyTokens === null ? (
                  hook ? (
                    "a command, not text for the model"
                  ) : (
                    "size unknown"
                  )
                ) : (
                  <>
                    {node.load === "always"
                      ? "whole file, loaded at start"
                      : node.load === "on-invoke"
                        ? "whole file, loaded on invoke"
                        : node.load === "conditional"
                          ? "whole file, loaded by path"
                          : "whole file"}{" "}
                    <OriginTag origin="est" />
                  </>
                )}
              </span>
            </Panel>
            <Panel className="dz-tile">
              <span className="dz-tile-l">{hook ? "Runs" : "Uses"}</span>
              <span className="dz-tile-v block dz-num">
                {u.observable ? `${u.partial ? "≥" : ""}${formatNumber(u.uses)}` : "—"}
              </span>
              <span className="dz-tile-d block">
                {u.observable ? (
                  <>
                    in {u.sessions} of {plural(u.vendorSessions, "session")}{" "}
                    <OriginTag origin="logs" />
                    {u.lastUsed ? ` · last ${day(u.lastUsed)}` : ""}
                  </>
                ) : u.vendorSessions ? (
                  "not visible in logs"
                ) : logsRead ? (
                  "no sessions imported"
                ) : (
                  "session logs not read"
                )}
              </span>
            </Panel>
            <Panel className="dz-tile" tone={st.tone === "dead" ? "bad" : undefined}>
              <span className="dz-tile-l">Status</span>
              <span className="dz-tile-v block ld-status" data-tone={st.tone}>
                {st.tone === "dead" ? <Term id="dead-weight">{st.word}</Term> : st.word}
              </span>
              <span className="dz-tile-d block">{st.detail}</span>
            </Panel>
          </div>
        </div>

        {/* After the stat tiles in the reading order: the verdict leads at narrow widths. */}
        <div className="ld-iright min-w-0">
          <section className="ld-sec" aria-labelledby="ld-i-fix">
            <SectionHeader
              id="ld-i-fix"
              title="Verdict & fixes"
              aside={rows.length ? plural(rows.length, "finding") : "none"}
            />
            {rows.length ? (
              rows.map((row) => <QueueItem key={row.id} row={row} />)
            ) : (
              <p className="ld-note">Nothing to fix on this item.</p>
            )}
            {saving.length > 0 && (
              <Panel className="ld-whatif" data-on={isOff ? "" : undefined}>
                <div>
                  <b>What-if</b> ·{" "}
                  {isOff ? "switched off. Every start without it:" : "every start without it:"}{" "}
                  {saving.map((a, i) => {
                    const total = totalOf(a.agent);
                    return (
                      <span key={`${a.vendor}/${a.agent ?? ""}`}>
                        {i > 0 && ", "}
                        {agentLabel(a.agent)}{" "}
                        {total !== undefined ? (
                          <span className="dz-num">
                            {formatNumber(total)} → <b>{formatNumber(total - (a.tokens ?? 0))}</b>{" "}
                            tok
                          </span>
                        ) : null}{" "}
                        <span className="ld-sav dz-num">({minus(a.tokens ?? 0)})</span>
                      </span>
                    );
                  })}{" "}
                  <OriginTag origin="est" />. Nothing changes on disk.
                </div>
                <div className="ld-acts">
                  <KeepSwitch nodeId={node.id} name={name} />
                  {saving[0] && (
                    <Button
                      kind="text"
                      onClick={() => {
                        setView("list");
                        showContext({
                          vendor: saving[0]?.vendor ?? "",
                          agent: saving[0]?.agent ?? null,
                        });
                      }}
                    >
                      See it in {agentLabel(saving[0].agent)}'s context
                    </Button>
                  )}
                </div>
              </Panel>
            )}
          </section>

          <section className="ld-sec" aria-labelledby="ld-i-twin">
            <SectionHeader id="ld-i-twin" title="Twin in the other vendor" />
            <Twin data={data} self={node} twin={twinNode} />
          </section>

          <section className="ld-sec" aria-labelledby="ld-i-seen">
            <SectionHeader
              id="ld-i-seen"
              title="Seen in sessions"
              aside="opens the session at its first use"
            />
            {u.bySession.length ? (
              <ul className="ld-rows">
                {seen.map((b, i) => {
                  const s = vendorSessions.find((v) => v.sessionId === b.sessionId);
                  const first = firstUse(seenMarks[i]?.data, node.id);
                  const at = first ? offsetOf(first.t) : undefined;
                  const title = sessionTitle(
                    s ?? {
                      vendor: b.vendor,
                      sessionId: b.sessionId,
                      startedAt: b.startedAt ?? null,
                      model: null,
                    },
                  );
                  return (
                    <li key={`${b.vendor}/${b.sessionId}`}>
                      <button
                        type="button"
                        className="ld-row"
                        onClick={() => openAt({ vendor: b.vendor, sessionId: b.sessionId })}
                        aria-label={`${title}: ${ge ? "at least " : ""}${plural(b.uses, "use")}${at ? `, first at ${at}` : ""}. Open at its first use`}
                      >
                        <span className="ld-row-n">{shortId(b.sessionId)}</span>
                        <span className="ld-row-v dz-num">
                          {ge}
                          {b.uses}×
                        </span>
                        <span className="ld-row-s">
                          {at && (
                            <>
                              first at <span className="dz-num">{at}</span>{" "}
                              <OriginTag origin="logs" /> ·{" "}
                            </>
                          )}
                          {shortDateTime(b.startedAt)}
                          {s?.model ? ` · ${s.model}` : ""}
                          {s?.summary?.branch ? ` · ${s.summary.branch}` : ""}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="ld-note">
                {!u.vendorSessions
                  ? logsRead
                    ? "No sessions imported for this vendor."
                    : "Its session logs are not read."
                  : u.observable
                    ? "Never used in any session."
                    : "Logs can't show this kind of use."}
              </p>
            )}
          </section>
        </div>

        <div className="ld-ibody min-w-0">
          <section className="ld-sec" aria-labelledby="ld-i-use">
            <SectionHeader
              id="ld-i-use"
              title="Usage by session"
              aside={
                chron.length
                  ? `${vendorLabel(node.vendor)}, oldest → newest${chron.length >= BARS_FROM ? " · red = not used" : ""}`
                  : undefined
              }
            />
            {!u.vendorSessions ? (
              <p className="ld-note">
                {logsRead
                  ? `No ${vendorLabel(node.vendor)} session is imported yet: import sessions to see its use.`
                  : `Daedalyze does not read the session logs of ${vendorLabel(node.vendor)}, so its use is not known.`}
              </p>
            ) : sessions.isPending ? (
              <Loading what="sessions" />
            ) : chron.length < BARS_FROM ? (
              <ul className="ld-ustrip" aria-label="Uses per session">
                {chron.map((s) => {
                  const n = usesBy.get(s.sessionId) ?? 0;
                  const na = !u.observable;
                  return (
                    <li key={s.sessionId}>
                      <button
                        type="button"
                        className="ld-ucell"
                        data-zero={!na && !n ? "" : undefined}
                        data-na={na ? "" : undefined}
                        onClick={() => openAt({ vendor: s.vendor, sessionId: s.sessionId })}
                        aria-label={`${sessionTitle(s)}: ${na ? "use not visible" : `${ge ? "at least " : ""}${plural(n, "use")}`}`}
                      >
                        <b className="dz-num">{na ? "n/a" : `${n ? ge : ""}${n}×`}</b>
                        <span>{shortId(s.sessionId)}</span>
                        <small>{day(s.startedAt)}</small>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <>
                <ul className="ld-track" aria-label="Uses per session">
                  {chron.map((s) => {
                    const n = usesBy.get(s.sessionId) ?? 0;
                    const max = Math.max(1, ...u.bySession.map((b) => b.uses));
                    return (
                      <li key={s.sessionId}>
                        <button
                          type="button"
                          onClick={() => openAt({ vendor: s.vendor, sessionId: s.sessionId })}
                          title={`${shortId(s.sessionId)} · ${day(s.startedAt)} · ${n ? ge : ""}${plural(n, "use")}`}
                          aria-label={`${sessionTitle(s)}: ${u.observable ? `${n && ge ? "at least " : ""}${plural(n, "use")}` : "use not visible"}`}
                        >
                          {!u.observable ? (
                            <i data-na="" />
                          ) : n ? (
                            <i style={{ height: `${14 + (n / max) * 66}px` }} />
                          ) : (
                            <i data-zero="" />
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <div className="ld-trackaxis">
                  <span>{day(chron[0]?.startedAt)}</span>
                  <span>{day(chron.at(-1)?.startedAt)}</span>
                </div>
              </>
            )}
          </section>

          {u.byAgent.length > 0 && (
            <section className="ld-sec" aria-labelledby="ld-i-agents">
              <SectionHeader
                id="ld-i-agents"
                title="Used by"
                aside={
                  <>
                    uses per agent in the logs <OriginTag origin="logs" />
                  </>
                }
              />
              <ul className="ld-rows">
                {u.byAgent.map((a) => (
                  <li key={a.agent ?? ""}>
                    <div className="ld-row">
                      <span className="ld-row-n">
                        {agentLabel(a.agent)} <small>{vendorLabel(node.vendor)}</small>
                      </span>
                      <span className="ld-row-v dz-num">
                        {ge}
                        {a.uses}×
                      </span>
                      <span className="ld-row-bar" aria-hidden="true">
                        <i style={{ width: `${((a.uses / maxAgentUses) * 100).toFixed(1)}%` }} />
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="ld-sec" aria-labelledby="ld-i-carried">
            <SectionHeader
              id="ld-i-carried"
              title="Carried by"
              aside="which agents load it at start, why, and what it costs each"
            />
            {data.atStart.length ? (
              <ul className="ld-rows">
                {data.atStart.map((a) => (
                  <li key={`${a.vendor}/${a.agent ?? ""}`}>
                    <button
                      type="button"
                      className="ld-row"
                      onClick={() => showContext({ vendor: a.vendor, agent: a.agent })}
                    >
                      <span className="ld-row-n">
                        {agentLabel(a.agent)}{" "}
                        <small>
                          {vendorLabel(a.vendor)}
                          {isSelf(a) ? " · itself" : ""}
                        </small>
                      </span>
                      <span className="ld-row-v dz-num">
                        {a.tokens === null ? "?" : formatNumber(a.tokens)}
                        <small>tok at start</small>
                        {a.share !== undefined && (
                          <small title={`${shareText(a.share)} ${SHARE_OF}`}>
                            {" "}
                            · {shareText(a.share)}, #{a.rank} of {a.ranked}
                          </small>
                        )}
                      </span>
                      <span className="ld-row-s">
                        {isSelf(a)
                          ? `its own context: ${a.reason.replace(/^subagent /, "")}`
                          : `${partLabel(a.part)} · ${a.reason}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ld-note">
                No agent carries it at session start. {loadText(node.kind, node.load)}
              </p>
            )}
          </section>

          {rules.length > 0 && (
            <section className="ld-sec" aria-labelledby="ld-i-rules">
              <SectionHeader
                id="ld-i-rules"
                title="Rules inside"
                aside={plural(rules.length, "statement")}
              />
              <ul className="ld-rows">
                {rules.map((rule) => (
                  <li key={rule.id}>
                    <div className="ld-row">
                      <span className="min-w-0">{rule.name}</span>
                      <span className="ld-row-v dz-num">
                        {rule.tokens ? formatNumber(rule.tokens.count) : "?"}
                        <small>tok</small>
                      </span>
                      <span className="ld-row-s">
                        <SourceLink
                          location={{ file: rule.source.file, line: rule.source.range?.[0] }}
                        />
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

const TWIN_WORDS: Record<string, string> = {
  manual: "paired by hand in drift.match",
  name: "matched by name",
  text: "matched by text",
  similar: "matched by similar text",
};

/** This item, how alike, and its counterpart; or what to do when it has none. */
function Twin({ data, self, twin }: { data: ComponentResult; self: IRNode; twin?: IRNode }) {
  const showNode = useUi((s) => s.showNode);
  const t = data.twin;
  if (!t) return <p className="ld-note">No counterpart matched.</p>;
  const other = vendorLabel(t.vendor);
  if (t.status === "intended") {
    return (
      <p className="ld-note">
        Meant for {vendorLabel(self.vendor)} only: listed under drift.single.
      </p>
    );
  }
  if (t.status === "noCounterpart") {
    return <p className="ld-note">{other} has no such kind of component.</p>;
  }
  if (!t.nodeId || t.status === "only") {
    return (
      <div className="ld-emptyslot">
        No counterpart in {other}. Port it, pair it under drift.match, or list it under
        drift.single.
      </div>
    );
  }
  const pct = t.similarity !== undefined ? `${Math.round(t.similarity * 100)}%` : "";
  const same = t.status === "same";
  return (
    <>
      <div className="ld-twin">
        <MiniCard
          kind={self.kind}
          name={nodeDisplayName(self)}
          sub={`${vendorLabel(self.vendor)} · this item`}
        />
        <div
          className="ld-twin-cx"
          data-same={same ? "" : undefined}
          data-diverged={same ? undefined : ""}
          title={same ? "Identical after normalisation" : "Texts differ"}
        >
          <b aria-hidden="true">{same ? "=" : "≠"}</b>
          {pct}
        </div>
        <MiniCard
          kind={twin?.kind ?? self.kind}
          name={twin ? nodeDisplayName(twin) : t.nodeId}
          sub={`${other} · ${twin?.source.file ?? ""}`}
          onClick={() => t.nodeId && showNode(t.nodeId)}
          label={`Twin in ${other}: ${twin ? nodeDisplayName(twin) : t.nodeId}`}
        />
      </div>
      <p className="ld-note">
        {same ? "Identical after normalisation" : `Texts differ (${pct || "?"} alike)`}
        {t.by ? `, ${TWIN_WORDS[t.by] ?? t.by}` : ""}.
      </p>
    </>
  );
}
