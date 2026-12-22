/**
 * What the session touched, beside the event pane: its agents with their
 * token use, the config items it used (to their pages), the ones it used
 * that the config lacks, the log files it was read from, and what the main
 * agent carried at start with whether this session used it.
 */
import type { SessionDetail } from "@daedalyze/server/protocol";
import type { ReactNode } from "react";
import { useRpc } from "../../api.ts";
import { compactTokens, formatNumber, plural, shortTokens } from "../../format.ts";
import { kindLabel } from "../../labels.ts";
import { useUi } from "../../store.ts";
import { Icon, KindIcon, kindStyle, OriginTag, Panel, SectionHeader } from "../../ui/index.ts";
import { type AgentRow, baseName } from "../sessions/model.ts";

function Block({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rl-block">
      <h3 className="rl-h">
        <span>{title}</span>
        {aside}
      </h3>
      {children}
    </section>
  );
}

export function Related({
  detail,
  agents,
  used,
  nameOf,
  onSearch,
}: {
  detail: SessionDetail;
  agents: AgentRow[];
  used: { nodeId: string; uses: number }[];
  nameOf: (nodeId: string) => string | undefined;
  /** Looks for a name among the events (items the config lacks). */
  onSearch: (text: string) => void;
}) {
  const showNode = useUi((s) => s.showNode);
  return (
    <div className="rl">
      <Block title="Agents" aside={<OriginTag origin="logs" />}>
        <ul className="rl-list">
          {agents.map(({ run, depth, label }) => (
            <li key={run.path.join("/")} style={{ paddingLeft: depth * 12 }}>
              <div className="rl-row">
                <span className="rl-name">
                  {depth > 0 && <span aria-hidden="true">└ </span>}
                  {run.nodeId ? (
                    <button
                      type="button"
                      className="dz-link dz-textbtn"
                      title={`Open the page of ${run.nodeId}`}
                      onClick={() => run.nodeId && showNode(run.nodeId)}
                    >
                      {label}
                    </button>
                  ) : (
                    label
                  )}
                </span>
                <span className="rl-r">{plural(run.usage.calls, "call")}</span>
              </div>
              <div className="rl-sub dz-num">
                in {compactTokens(run.usage.input)} · cache read {compactTokens(run.usage.cached)} ·
                write {compactTokens(run.usage.cacheWrite)} · out {compactTokens(run.usage.output)}
                {run.usage.calls > 0 && ` · peak ${shortTokens(run.peakContext)}`}
              </div>
            </li>
          ))}
        </ul>
      </Block>
      <Block title="Components used" aside={<span className="rl-count">{used.length}</span>}>
        {used.length === 0 ? (
          <p className="rl-empty">No event of this session refers to a component of the config.</p>
        ) : (
          <ul className="rl-list">
            {used.map(({ nodeId, uses }) => {
              const kind = nodeId.split(":")[1] ?? "";
              return (
                <li key={nodeId}>
                  <button
                    type="button"
                    className="rl-link"
                    style={kindStyle(kind)}
                    title={`${kindLabel(kind)} · open its page`}
                    onClick={() => showNode(nodeId)}
                  >
                    <KindIcon kind={kind} size={14} />
                    <span className="rl-name">{nameOf(nodeId) ?? nodeId.split(":").pop()}</span>
                    <span className="rl-r">{formatNumber(uses)}×</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Block>
      {detail.unbound.length > 0 && (
        <Block
          title="Not in config"
          aside={<span className="rl-warn">▲ {detail.unbound.length}</span>}
        >
          <ul className="rl-list">
            {detail.unbound.map((u) => (
              <li key={`${u.kind}:${u.name}`}>
                <button
                  type="button"
                  className="rl-link"
                  title={`Find the events of ${u.name}`}
                  onClick={() => onSearch(u.name)}
                >
                  <Icon name="ghost" size={14} />
                  <span className="rl-name">
                    {u.name} <span className="rl-dim">{kindLabel(u.kind)}</span>
                  </span>
                  <span className="rl-r">{formatNumber(u.uses)}×</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="rl-empty">Renamed, removed, or from a layer that was not read.</p>
        </Block>
      )}
      <Block title="Log files">
        <ul className="rl-list">
          {detail.session.sources.map((f) => (
            <li key={f.path} className="rl-row" title={f.path}>
              <Icon name="file" size={13} />
              <span className="rl-name dz-mono">{baseName(f.path)}</span>
              <span className="rl-r">{shortTokens(f.size)} B</span>
            </li>
          ))}
        </ul>
        <p className="rl-empty">Prompts and tool results are not stored; only sizes and digests.</p>
      </Block>
    </div>
  );
}

/**
 * The main agent's loadout (current config) as cards, each with whether this
 * session used it: `✓ 2×`, `not used`, or `n/a` when the logs cannot show it.
 */
export function CarriedAtStart({
  vendor,
  used,
}: {
  vendor: string;
  used: ReadonlyMap<string, number>;
}) {
  const report = useRpc("context/get", { vendor, agent: null });
  const showNode = useUi((s) => s.showNode);
  const lines = report.data?.report.lines ?? [];
  if (report.isPending || lines.length === 0) return null;
  return (
    <section className="ss-section" aria-labelledby="ss-carry">
      <SectionHeader
        id="ss-carry"
        title="Loaded at start"
        flavor="loadout"
        aside="what the main agent carries in the current config, and whether this session used it"
        actions={
          <span className="ss-origins">
            <OriginTag origin="est" label="≈ est size" />
            <OriginTag origin="logs" label="● logs use" />
          </span>
        }
      />
      <div className="ss-carry">
        {lines.map((l) => {
          const n = used.get(l.nodeId) ?? 0;
          const observable = l.usage?.observable ?? true;
          return (
            <Panel
              key={l.nodeId}
              as="button"
              cut="sm"
              className="ss-card"
              style={kindStyle(l.kind)}
              title={`${kindLabel(l.kind)} · ${l.reason}`}
              onClick={() => showNode(l.nodeId)}
            >
              <KindIcon kind={l.kind} size={18} />
              <b className="ss-card-n">{l.name}</b>
              <span className="ss-card-r" data-state={!observable ? "na" : n ? "used" : "unused"}>
                {!observable ? "n/a" : n ? `✓ ${n}×` : "not used"}
              </span>
              <span className="ss-card-d">
                {l.tokens === null ? "size ?" : `≈${formatNumber(l.tokens)} tok at start`}
              </span>
            </Panel>
          );
        })}
      </div>
    </section>
  );
}
