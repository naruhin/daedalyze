/**
 * Usage map (`route: "map"`): agents → items → sessions in three columns, as
 * in the Loadout concept. Left wires: which agent carries an item into its
 * context at start (solid, width and label = tokens at that agent's start,
 * brighter when that agent used it; red dashed when it is dead weight), and
 * thin wires for an agent that used an item it does not carry. Right wires:
 * the sessions that used it (width = uses).
 * Hover or focus a node to trace its wires in red; the Table view lists the
 * same facts for screen readers and narrow windows.
 */
import type {
  ComponentResult,
  ContextResult,
  Method,
  ParamsOf,
  ResultOf,
} from "@daedalyze/server/protocol";
import { useQueries } from "@tanstack/react-query";
import {
  type CSSProperties,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { keyOf, useImport, useImporting, useRpc, useTransport } from "../../api.ts";
import { formatNumber, plural, shortId, shortTokens } from "../../format.ts";
import { agentLabel, kindLabel, shortDateTime, vendorLabel, vendorMono } from "../../labels.ts";
import { useNodeNames } from "../../shell/data.ts";
import { useUi } from "../../store.ts";
import {
  Button,
  Chip,
  EmptyState,
  ErrorView,
  KindDot,
  Loading,
  OriginTag,
  Panel,
  Segmented,
} from "../../ui/index.ts";
import {
  buildModel,
  carryWidth,
  curve,
  filterModel,
  type ItemStatus,
  layoutMap,
  type MapAgent,
  type MapItem,
  type MapLayout,
  type MapModel,
  type MapSession,
  type NodeKey,
  neighbours,
  wireWidth,
} from "./model.ts";
import "./map.css";

type View = "wires" | "table";

/** Inner padding of the wires panel (map.css `.dz-wires`). */
const PAD = 20;

/**
 * Calls one method with many params, sharing the cache of `useRpc`. `stamp`
 * changes when any answer arrives: a dependency for memos over `data`.
 */
function useMany<M extends Method>(
  method: M,
  list: ParamsOf<M>[],
): { data: (ResultOf<M> | undefined)[]; stamp: string } {
  const transport = useTransport();
  const results = useQueries({
    queries: list.map((params) => ({
      queryKey: keyOf(method, params),
      queryFn: ({ signal }: { signal: AbortSignal }) => transport.request(method, params, signal),
    })),
  });
  return {
    data: results.map((r) => r.data as ResultOf<M> | undefined),
    stamp: results.map((r) => r.dataUpdatedAt).join(","),
  };
}

/** Everything the map shows, from five methods. */
function useMapModel() {
  const map = useRpc("usage/map");
  const contexts = useRpc("context/list");
  const reports = useMany(
    "context/get",
    (contexts.data?.contexts ?? []).map((c) => ({ vendor: c.vendor, agent: c.agent })),
  );
  const components = useMany(
    "component/get",
    (map.data?.items ?? []).map((i) => ({ nodeId: i.nodeId })),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stamps say when the answers change
  const model = useMemo(() => {
    if (!map.data) return undefined;
    const byId = new Map<string, ComponentResult>();
    for (const c of components.data as (ComponentResult | undefined)[])
      if (c) byId.set(c.node.id, c);
    return buildModel({
      map: map.data,
      contexts: contexts.data?.contexts ?? [],
      reports: reports.data as (ContextResult | undefined)[],
      components: byId,
    });
  }, [map.data, contexts.data, reports.stamp, components.stamp]);
  return { model, error: map.error, isPending: map.isPending, refetch: map.refetch };
}

export function MapScreen() {
  const { model, error, isPending, refetch } = useMapModel();
  const sessions = useRpc("sessions/list");
  const [view, setView] = useState<View>("wires");
  const [vendor, setVendor] = useState("all");
  const [kinds, setKinds] = useState<ReadonlySet<string>>(new Set());

  const shown = useMemo(
    () =>
      model
        ? filterModel(model, vendor === "all" ? new Set() : new Set([vendor]), kinds)
        : undefined,
    [model, vendor, kinds],
  );
  const allKinds = useMemo(() => [...new Set((model?.items ?? []).map((i) => i.kind))], [model]);

  const header = (
    <header className="dz-hero">
      <div className="min-w-0">
        <div className="dz-eyebrow">relationships · wiring</div>
        <h1 tabIndex={-1}>Usage map</h1>
        <div className="dz-meta max-w-[110ch]">
          Left: which agent carries which item into its context at session start, and which agent
          used it. Right: which sessions used it. An item with wires on the left and nothing on the
          right is dead weight. Hover or focus a node to trace its wires.
        </div>
      </div>
      <Segmented<View>
        className="dz-mview"
        label="View"
        value={view}
        options={[
          { value: "wires", label: "Wires" },
          { value: "table", label: "Table" },
        ]}
        onChange={setView}
      />
    </header>
  );

  if (error) {
    return (
      <Page>
        {header}
        <ErrorView error={error} retry={() => void refetch()} />
      </Page>
    );
  }
  if (isPending || !model || !shown) {
    return (
      <Page>
        {header}
        <Loading what="the usage map" />
      </Page>
    );
  }
  if (model.items.length === 0 && model.agents.length === 0) {
    return (
      <Page>
        {header}
        <EmptyState
          icon="map"
          title="Nothing to map yet"
          hint="No agent and no component was found in the config. Add CLAUDE.md or AGENTS.md, then reload."
        />
      </Page>
    );
  }

  const toggleKind = (k: string) =>
    setKinds((s) => {
      const next = new Set(s);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  return (
    <Page>
      {header}
      <div className="dz-mfilters">
        {model.vendors.length > 1 && (
          <Segmented
            label="Vendor"
            size="sm"
            value={vendor}
            options={[
              { value: "all", label: "All vendors" },
              ...model.vendors.map((v) => ({ value: v, label: vendorLabel(v) })),
            ]}
            onChange={setVendor}
          />
        )}
        <fieldset className="dz-mkinds" aria-label="Kinds">
          {allKinds.map((k) => (
            <Chip key={k} pressed={kinds.has(k)} onClick={() => toggleKind(k)}>
              <KindDot kind={k} />
              {kindLabel(k, { plural: true })}
            </Chip>
          ))}
          {kinds.size > 0 && (
            <Button kind="text" size="sm" onClick={() => setKinds(new Set())}>
              All kinds
            </Button>
          )}
        </fieldset>
        <span className="dz-mcount" role="status">
          {plural(shown.agents.length, "agent")} · {plural(shown.items.length, "item")} ·{" "}
          {plural(
            shown.sessions.reduce((n, s) => n + (s.more ?? 1), 0),
            "session",
          )}
        </span>
      </div>
      {sessions.data?.total === 0 && <NoSessions />}
      {shown.items.length === 0 ? (
        <EmptyState
          icon="map"
          title="No item of these kinds"
          hint="Pick other kinds or vendors."
          actions={
            <Button
              kind="secondary"
              onClick={() => {
                setKinds(new Set());
                setVendor("all");
              }}
            >
              Show everything
            </Button>
          }
        />
      ) : view === "wires" ? (
        <Wires model={shown} />
      ) : (
        <MapTable model={shown} />
      )}
      <Legend />
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="dz-page">
      <div className="dz-stage">{children}</div>
    </div>
  );
}

function NoSessions() {
  const importing = useImport();
  const busy = useImporting();
  return (
    <Panel tone="accent" cut="sm" className="dz-mnote">
      <span>
        <b>No session imported.</b> The map shows what each agent carries at start; import the
        session logs to see what is used and what is dead weight.
      </span>
      <Button size="sm" disabled={busy} onClick={() => importing.mutate(undefined)}>
        {busy ? "Importing…" : "Import logs"}
      </Button>
    </Panel>
  );
}

// ---------- wires ----------

const TAG: Record<ItemStatus, (it: MapItem) => [text: string, title: string]> = {
  used: (it) => [
    `${it.partial ? "≥" : ""}${it.uses}×`,
    `Used ${plural(it.uses, "time")} in ${plural(it.sessions, "session")}${it.partial ? " (at least: not every run is logged)" : ""}`,
  ],
  dead: () => ["DEAD", "Dead weight: loaded at every start, never used in the imported sessions"],
  never: (it) => ["NEVER", `Never used in the imported sessions of ${vendorLabel(it.vendor)}`],
  hidden: () => ["n/a", "The logs cannot show the use of this item"],
  nosessions: (it) => ["—", `No session of ${vendorLabel(it.vendor)} imported`],
  unknown: () => ["…", "Loading its use"],
};

const statusWord: Record<ItemStatus, string> = {
  used: "Used",
  dead: "Dead weight",
  never: "Never used",
  hidden: "Not visible in logs",
  nosessions: "No sessions imported",
  unknown: "Loading",
};

function agentSub(a: MapAgent, short = false): string {
  const v = short ? vendorMono(a.vendor) : vendorLabel(a.vendor);
  if (!a.inConfig) return `${v} · ${plural(a.sessions, "session")} in logs`;
  const unknown = a.unknown ? ` + ${formatNumber(a.unknown)} unknown` : "";
  return `${v} · ${formatNumber(a.total ?? 0)} tok${unknown}`;
}

/** Spoken form of `agentSub`. */
function agentSaid(a: MapAgent): string {
  if (!a.inConfig) return `${vendorLabel(a.vendor)}, ran in ${plural(a.sessions, "session")}`;
  const unknown = a.unknown ? ` and ${plural(a.unknown, "item")} of unknown size` : "";
  return `${vendorLabel(a.vendor)}, ${formatNumber(a.total ?? 0)} tokens at start${unknown}`;
}

const day = (iso: string | undefined) => (iso ? shortDateTime(iso).split(",")[0] : "");

function itemBody(it: MapItem): string {
  if (it.kind === "hook") return "0 tok";
  if (it.body === undefined) return "";
  return it.body === null ? "body ?" : `body ${shortTokens(it.body)}`;
}

/** Width of the element, followed as it resizes. */
function useWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0) setWidth(el.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

function Wires({ model }: { model: MapModel }) {
  const [ref, width] = useWidth(1100);
  const layout = useMemo(() => layoutMap(model, width - 2 * PAD - 2), [model, width]);
  const [hot, setHot] = useState<NodeKey>();
  const lit = useMemo(() => (hot ? neighbours(model, hot) : undefined), [model, hot]);
  const nameOf = useNodeNames();
  const ui = useUi.getState;
  const itemName = (it: MapItem) => nameOf(it.nodeId) ?? it.name;

  /** Arrows: up and down in a column, left and right to a linked node of the next column. */
  const onKeyDown = (e: KeyboardEvent<HTMLFieldSetElement>) => {
    const from = (e.target as HTMLElement).closest<HTMLElement>("[data-node]");
    const key = from?.dataset.node as NodeKey | undefined;
    if (!key) return;
    const col = key.slice(0, 2);
    const top = (s: MapSession) => layout.sessions.get(s.key)?.y ?? 0;
    const order: Record<string, NodeKey[]> = {
      "a:": model.agents.map((a) => `a:${a.key}` as const),
      "i:": model.items.map((i) => `i:${i.nodeId}` as const),
      "s:": [...model.sessions].sort((x, y) => top(x) - top(y)).map((s) => `s:${s.key}` as const),
    };
    let next: NodeKey | undefined;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const list = order[col] ?? [];
      const at = list.indexOf(key);
      next = list[at + (e.key === "ArrowDown" ? 1 : -1)];
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const target =
        e.key === "ArrowRight" ? (col === "a:" ? "i:" : "s:") : col === "s:" ? "i:" : "a:";
      if (target === col) return;
      const linked = neighbours(model, key);
      next = (order[target] ?? []).find((k) => linked.has(k));
    } else return;
    e.preventDefault();
    if (next) {
      e.currentTarget.querySelector<HTMLElement>(`[data-node="${CSS.escape(next)}"]`)?.focus();
    }
  };

  const litWire = (a: NodeKey, b: NodeKey) =>
    !!lit && lit.has(a) && lit.has(b) && (hot === a || hot === b);
  const itemsById = new Map(model.items.map((i) => [i.nodeId, i]));
  const [ax, aw] = layout.cols.agents;
  const [ix, iw] = layout.cols.items;
  const [sx] = layout.cols.sessions;

  // Wires into one item spread over its height.
  const into = new Map<string, number>();
  const leftWires = model.wires.flatMap((w) => {
    const a = layout.agents.get(w.agent);
    const i = layout.items.get(w.nodeId);
    const it = itemsById.get(w.nodeId);
    if (!a || !i || !it) return [];
    const all = model.wires.filter((x) => x.nodeId === w.nodeId && layout.agents.has(x.agent));
    const k = into.get(w.nodeId) ?? 0;
    into.set(w.nodeId, k + 1);
    const spread = all.length > 1 ? Math.min(12, 22 / (all.length - 1)) : 0;
    const y2 = i.y + i.h / 2 + (k - (all.length - 1) / 2) * spread;
    return [{ w, it, y1: a.y + a.h / 2, y2 }];
  });
  const labels = tokenLabels(leftWires, layout);

  return (
    <div className="dz-wires" ref={ref}>
      <fieldset
        className="dz-wires-in"
        aria-label={`Usage map: ${plural(model.agents.length, "agent")}, ${plural(model.items.length, "item")}, ${plural(model.sessions.length, "session")}. Arrow keys move between linked nodes; the Table view lists the same.`}
        style={{ width: layout.width, height: layout.height }}
        data-hot={hot ? "" : undefined}
        onKeyDown={onKeyDown}
        onMouseLeave={() => setHot(undefined)}
      >
        <svg width={layout.width} height={layout.height} aria-hidden="true" className="dz-wsvg">
          {leftWires.map(({ w, it, y1, y2 }) => {
            const on = litWire(`a:${w.agent}`, `i:${w.nodeId}`);
            const dead = w.atStart && it.status === "dead" && w.uses === 0;
            return (
              <path
                key={`${w.agent}>${w.nodeId}`}
                className="dz-wire"
                data-on={on ? "" : undefined}
                data-carry={w.atStart ? "" : undefined}
                data-used={w.uses > 0 ? "" : undefined}
                data-dead={dead ? "" : undefined}
                d={curve(ax + aw, y1, ix, y2)}
                stroke={
                  on ? "var(--dz-accent)" : dead ? "var(--dz-dead)" : `var(--dz-kind-${it.kind})`
                }
                strokeWidth={w.atStart ? carryWidth(w.tokens) : Math.min(wireWidth(w.uses), 2.4)}
                strokeDasharray={dead ? "6 4" : undefined}
              />
            );
          })}
          {model.uses.map((u) => {
            const i = layout.items.get(u.nodeId);
            const s = layout.sessions.get(u.session);
            const it = itemsById.get(u.nodeId);
            if (!i || !s || !it) return null;
            const on = litWire(`i:${u.nodeId}`, `s:${u.session}`);
            return (
              <path
                key={`${u.nodeId}>${u.session}`}
                className="dz-wire"
                data-on={on ? "" : undefined}
                d={curve(ix + iw, i.y + i.h / 2, sx, s.y + s.h / 2)}
                stroke={on ? "var(--dz-accent)" : `var(--dz-kind-${it.kind})`}
                strokeWidth={Math.min(1 + u.uses * 0.8, 6)}
              />
            );
          })}
          {labels.map((l) => {
            const on = l.agents.some((a) => litWire(`a:${a}`, `i:${l.nodeId}`));
            if (l.crowded && !on) return null;
            return (
              <text
                key={l.key}
                className="dz-wlab"
                data-on={on ? "" : undefined}
                x={ix - 6}
                y={l.y + 4}
                textAnchor="end"
              >
                {l.text}
              </text>
            );
          })}
        </svg>
        <ColumnHeads layout={layout} />
        {model.agents.map((a) => (
          <AgentNode
            key={a.key}
            agent={a}
            box={layout.agents.get(a.key)}
            lit={lit}
            onHot={setHot}
            onOpen={() =>
              a.inConfig
                ? ui().showContext({ vendor: a.vendor, agent: a.agent })
                : ui().showScreen("sessions")
            }
          />
        ))}
        {model.items.map((it) => (
          <ItemNode
            key={it.nodeId}
            item={it}
            name={itemName(it)}
            box={layout.items.get(it.nodeId)}
            lit={lit}
            onHot={setHot}
            carriers={model.agents.filter((a) =>
              model.wires.some((w) => w.nodeId === it.nodeId && w.agent === a.key && w.atStart),
            )}
            onOpen={() => ui().showNode(it.nodeId)}
          />
        ))}
        {model.sessions.map((s) => (
          <SessionNode
            key={s.key}
            session={s}
            box={layout.sessions.get(s.key)}
            lit={lit}
            onHot={setHot}
            onOpen={() =>
              s.sessionId
                ? ui().showSession({ vendor: s.vendor, sessionId: s.sessionId })
                : ui().showScreen("sessions")
            }
          />
        ))}
      </fieldset>
    </div>
  );
}

interface TokenLabel {
  key: string;
  nodeId: string;
  /** The agents whose wires it labels. */
  agents: string[];
  y: number;
  text: string;
  crowded: boolean;
}

/**
 * The token labels at the item end of the carried wires. Where every agent
 * carries an item at the same size one label serves them all, at the item's
 * middle; different sizes get one label each, at the end of its wire (the
 * wires into an item are spread 11 to 12 px apart).
 */
function tokenLabels(
  wires: { w: MapModel["wires"][number]; y2: number }[],
  layout: MapLayout,
): TokenLabel[] {
  const text = (t: number | null) => (t === null ? "?" : shortTokens(t));
  const byItem = new Map<string, { w: MapModel["wires"][number]; y2: number }[]>();
  for (const x of wires) {
    if (!x.w.atStart || x.w.tokens === undefined) continue;
    byItem.set(x.w.nodeId, [...(byItem.get(x.w.nodeId) ?? []), x]);
  }
  const out: TokenLabel[] = [];
  for (const [nodeId, list] of byItem) {
    const box = layout.items.get(nodeId);
    if (!box) continue;
    const texts = new Set(list.map((x) => text(x.w.tokens ?? null)));
    if (texts.size === 1) {
      out.push({
        key: `t:${nodeId}`,
        nodeId,
        agents: list.map((x) => x.w.agent),
        y: box.y + box.h / 2,
        text: [...texts][0] ?? "",
        crowded: false,
      });
      continue;
    }
    for (const x of list) {
      out.push({
        key: `t:${x.w.agent}>${nodeId}`,
        nodeId,
        agents: [x.w.agent],
        y: x.y2,
        text: text(x.w.tokens ?? null),
        crowded: list.length > 3,
      });
    }
  }
  return out;
}

function ColumnHeads({ layout }: { layout: MapLayout }) {
  const head = (x: number, text: string, w?: number) => (
    <div className="dz-whead" style={{ left: x, width: w }} aria-hidden="true">
      {text}
    </div>
  );
  return (
    <>
      {head(layout.cols.agents[0], "Agents")}
      {head(
        layout.cols.items[0],
        "Items · carried (left) · used (right)",
        layout.cols.items[1] + 80,
      )}
      {head(layout.cols.sessions[0], "Sessions")}
    </>
  );
}

interface NodeProps {
  box: { x: number; y: number; w: number; h: number } | undefined;
  lit: Set<NodeKey> | undefined;
  onHot: (key: NodeKey | undefined) => void;
  onOpen: () => void;
}

/** A node button: positioned, lit with its wires, a hover or focus traces it. */
function Node({
  nodeKey,
  box,
  lit,
  onHot,
  onOpen,
  className,
  style,
  label,
  title,
  children,
  "data-ghost": ghost,
}: NodeProps & {
  nodeKey: NodeKey;
  className: string;
  style?: CSSProperties;
  "data-ghost"?: string;
  label: string;
  title?: string;
  children: React.ReactNode;
}) {
  if (!box) return null;
  return (
    <button
      type="button"
      className={`dz-wn ${className}`}
      data-node={nodeKey}
      data-lit={lit?.has(nodeKey) ? "" : undefined}
      data-ghost={ghost}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h, ...style }}
      aria-label={label}
      title={title}
      onClick={onOpen}
      onMouseEnter={() => onHot(nodeKey)}
      onFocus={() => onHot(nodeKey)}
      onBlur={() => onHot(undefined)}
    >
      {children}
    </button>
  );
}

function AgentNode({ agent, ...rest }: NodeProps & { agent: MapAgent }) {
  const narrow = (rest.box?.w ?? 999) < 200;
  const name = agentLabel(agent.agent);
  return (
    <Node
      nodeKey={`a:${agent.key}`}
      className="dz-wn-agent"
      style={
        {
          "--k": agent.agent ? "var(--dz-kind-agent)" : "var(--dz-control-border)",
        } as CSSProperties
      }
      data-ghost={agent.inConfig ? undefined : ""}
      label={`${name}, ${agentSaid(agent)}${agent.inConfig ? ": open its context" : ": not in the config, open Sessions"}`}
      title={
        agent.inConfig
          ? "Open its context"
          : "Ran in the logs under this name, but no agent of the config has it"
      }
      {...rest}
    >
      <b>
        {name}
        {!agent.inConfig && <i className="dz-wn-ghost"> (not in config)</i>}
      </b>
      <span>{agentSub(agent, narrow)}</span>
    </Node>
  );
}

function ItemNode({
  item,
  name,
  carriers,
  ...rest
}: NodeProps & { item: MapItem; name: string; carriers: MapAgent[] }) {
  const [tag, why] = TAG[item.status](item);
  const atStart = carriers.length
    ? `carried at start by ${carriers.map((a) => agentLabel(a.agent)).join(", ")}`
    : "not loaded at start";
  return (
    <Node
      nodeKey={`i:${item.nodeId}`}
      className="dz-wn-item"
      style={{ "--k": `var(--dz-kind-${item.kind})` } as CSSProperties}
      label={`${kindLabel(item.kind)} ${name}, ${vendorLabel(item.vendor)}, ${atStart}; ${why}. Open its page`}
      title={`${name} · ${why}`}
      {...rest}
    >
      <b data-dead={item.status === "dead" ? "" : undefined}>{name}</b>
      <span className="dz-wn-body">{itemBody(item)}</span>
      <span className="dz-wn-tag" data-status={item.status}>
        {tag}
      </span>
    </Node>
  );
}

function SessionNode({ session, ...rest }: NodeProps & { session: MapSession }) {
  if (session.more) {
    return (
      <Node
        nodeKey={`s:${session.key}`}
        className="dz-wn-session"
        label={`${plural(session.more, "older session")} of ${vendorLabel(session.vendor)}: open Sessions`}
        {...rest}
      >
        <b className="text-muted">+{plural(session.more, "older session")}</b>
      </Node>
    );
  }
  const when = session.startedAt ? shortDateTime(session.startedAt) : "";
  return (
    <Node
      nodeKey={`s:${session.key}`}
      className="dz-wn-session"
      label={`Session of ${vendorLabel(session.vendor)}${when ? `, ${when}` : ""}, ${session.sessionId}: open it`}
      title={`${vendorLabel(session.vendor)} · ${when} · ${session.sessionId}`}
      {...rest}
    >
      <b>
        {vendorMono(session.vendor)} · {shortId(session.sessionId ?? "")}
      </b>
      <span>{day(session.startedAt)}</span>
    </Node>
  );
}

// ---------- table ----------

function MapTable({ model }: { model: MapModel }) {
  const nameOf = useNodeNames();
  const ui = useUi.getState;
  const agentOf = new Map(model.agents.map((a) => [a.key, a]));
  const sessionOf = new Map(model.sessions.map((s) => [s.key, s]));
  return (
    <div className="dz-wtable-wrap">
      <table className="dz-wtable">
        <caption className="sr-only">
          Items, the agents that carry them at start, the agents and sessions that used them
        </caption>
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col">Kind</th>
            <th scope="col">Vendor</th>
            <th scope="col">
              Carried at start (tok) <OriginTag origin="est" />
            </th>
            <th scope="col">
              Used by <OriginTag origin="logs" />
            </th>
            <th scope="col">Sessions</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {model.items.map((it) => {
            const wires = model.wires.filter((w) => w.nodeId === it.nodeId);
            const carried = wires.filter((w) => w.atStart);
            const used = wires.filter((w) => w.uses > 0);
            const uses = model.uses.filter((u) => u.nodeId === it.nodeId);
            const name = (k: string) => agentLabel(agentOf.get(k)?.agent);
            return (
              <tr key={it.nodeId}>
                <th scope="row">
                  <button
                    type="button"
                    className="dz-link dz-textbtn"
                    onClick={() => ui().showNode(it.nodeId)}
                  >
                    {nameOf(it.nodeId) ?? it.name}
                  </button>
                </th>
                <td>
                  <KindDot kind={it.kind} /> {kindLabel(it.kind)}
                </td>
                <td>{vendorLabel(it.vendor)}</td>
                <td>
                  {carried.length
                    ? carried
                        .map(
                          (w) =>
                            `${name(w.agent)}: ${w.tokens === undefined ? "loaded" : w.tokens === null ? "?" : formatNumber(w.tokens)}`,
                        )
                        .join("; ")
                    : "not at start"}
                </td>
                <td>
                  {used.length ? used.map((w) => `${name(w.agent)} ${w.uses}×`).join("; ") : "—"}
                </td>
                <td>
                  {uses.length === 0
                    ? "—"
                    : uses.map((u, k) => {
                        const s = sessionOf.get(u.session);
                        return (
                          <span key={u.session}>
                            {k > 0 && ", "}
                            {s?.sessionId ? (
                              <button
                                type="button"
                                className="dz-link dz-textbtn"
                                onClick={() =>
                                  ui().showSession({
                                    vendor: s.vendor,
                                    sessionId: s.sessionId ?? "",
                                  })
                                }
                              >
                                {vendorMono(s.vendor)} {shortId(s.sessionId)} ({u.uses}×)
                              </button>
                            ) : (
                              `${s?.more ?? ""} older (${u.uses}×)`
                            )}
                          </span>
                        );
                      })}
                </td>
                <td data-status={it.status} className="dz-wtable-st">
                  {statusWord[it.status]}
                  {it.status === "used" && ` ${it.uses}×`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------- legend ----------

function Legend() {
  const line = (stroke: string, width: number, dash?: string) => (
    <svg width="26" height="8" aria-hidden="true">
      <path d="M0 4h26" stroke={stroke} strokeWidth={width} strokeDasharray={dash} />
    </svg>
  );
  return (
    <div className="dz-mlegend">
      <span>
        {line("var(--dz-kind-skill)", 4)}
        carried at start: width and the number at its end = tokens at that agent's start{" "}
        <OriginTag origin="est" /> · brighter where that agent used it <OriginTag origin="logs" />
      </span>
      <span>
        {line("var(--dz-kind-skill)", 1.4)}
        used by an agent that does not carry it at start <OriginTag origin="logs" />
      </span>
      <span>
        {line("var(--dz-dead)", 3, "6 4")}
        dead weight: carried, never used
      </span>
      <span>
        {line("var(--dz-kind-mcpServer)", 3)}
        used in a session (width = uses) <OriginTag origin="logs" />
      </span>
      <span>
        <b>body N</b> = size of the whole file <OriginTag origin="est" />
      </span>
      <span>n/a = the logs can't show its use · — = no session imported</span>
    </div>
  );
}
