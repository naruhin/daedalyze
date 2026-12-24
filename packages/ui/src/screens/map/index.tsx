/**
 * Usage map (`route: "map"`): agents → components → sessions in three
 * columns, as in the Loadout concept. The components column is a tree of
 * groups (vendor → kind → folders): a closed group is one row that carries
 * the wires of everything inside it; open it to see its parts.
 *
 * Left wires: an agent carries a component into its context at start, or
 * used it. Right wires: the sessions that used it. Wires and rows are
 * coloured on a heat scale, blue (least) over green and yellow to red
 * (most), by the tokens they put into contexts over the imported sessions
 * (estimate) or by uses: where the harness eats tokens, and what the
 * sessions called. A dashed wire is dead weight: carried, never used.
 * Hover or focus a node to trace its wires; the Table view lists the same
 * facts for screen readers and narrow windows.
 */
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useImport, useImporting, useRpc } from "../../api.ts";
import { formatNumber, plural, shortId, shortTokens } from "../../format.ts";
import {
  agentLabel,
  kindLabel,
  nodeDisplayName,
  shortDateTime,
  vendorLabel,
  vendorMono,
} from "../../labels.ts";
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
  Term,
} from "../../ui/index.ts";
import {
  type GKey,
  type GroupKey,
  groupLabel,
  initialExpansion,
  type Leaf,
  type Tree,
} from "../graph/hierarchy.ts";
import {
  buildModel,
  curve,
  filterModel,
  HEAT,
  heatColor,
  heatOf,
  heatWidth,
  type ItemStatus,
  layoutMap,
  type MapAgent,
  type MapItem,
  type MapModel,
  type MapSession,
  type Metric,
  mapTree,
  type NodeKey,
  neighbours,
  type Row,
  rowsOf,
  wireValue,
  wiring,
} from "./model.ts";
import "./map.css";

type View = "wires" | "table";

/** Inner padding of the wires panel (map.css `.dz-wires`). */
const PAD = 20;

/** Rows shown at first, at most: the groups open breadth first within it. */
const FIRST_ROWS = 24;

/** Everything the map shows, from two methods. */
function useMapModel() {
  const map = useRpc("usage/map");
  const structure = useRpc("structure/get");
  const model = useMemo(
    () =>
      map.data && structure.data
        ? buildModel({ map: map.data, structure: structure.data })
        : undefined,
    [map.data, structure.data],
  );
  return {
    model,
    structure: structure.data,
    error: map.error ?? structure.error,
    isPending: map.isPending || structure.isPending,
    refetch: () => {
      void map.refetch();
      void structure.refetch();
    },
  };
}

export function MapScreen() {
  const { model, structure, error, isPending, refetch } = useMapModel();
  const sessions = useRpc("sessions/list");
  const [view, setView] = useState<View>("wires");
  const [metric, setMetric] = useState<Metric>("tokens");
  const [vendor, setVendor] = useState("all");
  const [kinds, setKinds] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<GroupKey>>();

  const shown = useMemo(
    () =>
      model
        ? filterModel(model, vendor === "all" ? new Set() : new Set([vendor]), kinds)
        : undefined,
    [model, vendor, kinds],
  );
  const tree = useMemo(() => {
    if (!shown || !structure) return undefined;
    // Hooks are named by their event and matcher, which the structure knows.
    const names = new Map(
      structure.items.map((i) => [
        i.nodeId,
        nodeDisplayName({
          kind: i.kind,
          name: i.name,
          ...(i.event ? { rawEvent: i.event } : {}),
          ...(i.matcher ? { matcher: i.matcher } : {}),
        }),
      ]),
    );
    return mapTree(shown, structure, (it) => names.get(it.nodeId) ?? it.name);
  }, [shown, structure]);
  const open = useMemo(
    () => expanded ?? (tree ? initialExpansion(tree, FIRST_ROWS) : new Set<GroupKey>()),
    [expanded, tree],
  );
  const allKinds = useMemo(() => [...new Set((model?.items ?? []).map((i) => i.kind))], [model]);

  const header = (
    <header className="dz-hero">
      <div className="min-w-0">
        <div className="dz-eyebrow">relationships · wiring</div>
        <h1 tabIndex={-1}>Usage map</h1>
        <div className="dz-meta max-w-[110ch]">
          Who carries what at session start and what the sessions used, folded into groups: open a
          group to see its parts. The colour shows where the harness spends: blue least, then green
          and yellow, red most.
        </div>
      </div>
      <div className="dz-mswitches">
        <Segmented<Metric>
          label="Colour by"
          value={metric}
          options={[
            {
              value: "tokens",
              label: "Tokens",
              title: "Tokens put into contexts over the imported sessions (estimate)",
            },
            { value: "uses", label: "Uses", title: "Uses in the imported sessions" },
          ]}
          onChange={setMetric}
        />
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
      </div>
    </header>
  );

  if (error) {
    return (
      <Page>
        {header}
        <ErrorView error={error} retry={refetch} />
      </Page>
    );
  }
  if (isPending || !model || !shown || !tree) {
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
  const toggleGroup = (key: GroupKey) => {
    const next = new Set(open);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setExpanded(next);
  };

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
        {view === "wires" && (
          <span className="dz-mactions">
            <Button
              kind="secondary"
              size="sm"
              onClick={() => setExpanded(new Set(tree.groups.keys()))}
            >
              Open all
            </Button>
            <Button kind="secondary" size="sm" onClick={() => setExpanded(new Set())}>
              Close all
            </Button>
          </span>
        )}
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
        <Wires model={shown} tree={tree} open={open} metric={metric} onToggle={toggleGroup} />
      ) : (
        <MapTable model={shown} tree={tree} metric={metric} />
      )}
      <Legend metric={metric} />
    </Page>
  );
}

function Page({ children }: { children: ReactNode }) {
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
    <Panel tone="accent" className="dz-mnote">
      <span>
        <b>No session imported.</b> The map shows what each agent carries at start (as one session
        each); import the session logs to see what is used and what is dead weight.
      </span>
      <Button size="sm" disabled={busy} onClick={() => importing.mutate(undefined)}>
        {busy ? "Importing…" : "Import sessions"}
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
  never: (it) => ["never used", `Never used in the imported sessions of ${vendorLabel(it.vendor)}`],
  hidden: () => ["n/a", "The logs cannot show the use of this item"],
  nosessions: (it) => ["—", `No session of ${vendorLabel(it.vendor)} imported`],
  unknown: () => ["…", "Its use is not known"],
};

const statusWord: Record<ItemStatus, string> = {
  used: "Used",
  dead: "Dead weight",
  never: "Never used",
  hidden: "Not visible in logs",
  nosessions: "No sessions imported",
  unknown: "Unknown",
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

/** A value of the metric as text. */
const valueText = (v: number, metric: Metric) =>
  metric === "tokens" ? `${shortTokens(v)} tok` : `${formatNumber(v)}×`;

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

function Wires({
  model,
  tree,
  open,
  metric,
  onToggle,
}: {
  model: MapModel;
  tree: Tree;
  open: ReadonlySet<GroupKey>;
  metric: Metric;
  onToggle: (key: GroupKey) => void;
}) {
  const [ref, width] = useWidth(1100);
  const rows = useMemo(() => rowsOf(tree, open), [tree, open]);
  const wires = useMemo(() => wiring(model, tree, open, metric), [model, tree, open, metric]);
  const layout = useMemo(
    () => layoutMap(model, rows, wires, width - 2 * PAD - 2),
    [model, rows, wires, width],
  );
  const [hot, setHot] = useState<NodeKey>();
  const lit = useMemo(() => (hot ? neighbours(wires, hot) : undefined), [wires, hot]);
  const ui = useUi.getState;
  const items = useMemo(() => new Map(model.items.map((i) => [i.nodeId, i])), [model]);

  // One scale per side: the left wires carry the start contexts, the right ones the uses.
  const maxLeft = Math.max(0, ...wires.left.map((w) => wireValue(w, metric)));
  const maxRight = Math.max(0, ...wires.right.map((w) => wireValue(w, metric)));
  const maxRow = Math.max(0, ...wires.value.values());

  /** Arrows: up and down in a column, left and right to a linked node of the next column. */
  const onKeyDown = (e: KeyboardEvent<HTMLFieldSetElement>) => {
    const from = (e.target as HTMLElement).closest<HTMLElement>("[data-node]");
    const key = from?.dataset.node as NodeKey | undefined;
    if (!key) return;
    const col = key.slice(0, 2);
    const top = (s: MapSession) => layout.sessions.get(s.key)?.y ?? 0;
    const order: Record<string, NodeKey[]> = {
      "a:": model.agents.map((a) => `a:${a.key}` as const),
      "r:": rows.map((r) => `r:${r.key}` as const),
      "s:": [...model.sessions].sort((x, y) => top(x) - top(y)).map((s) => `s:${s.key}` as const),
    };
    let next: NodeKey | undefined;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const list = order[col] ?? [];
      next = list[list.indexOf(key) + (e.key === "ArrowDown" ? 1 : -1)];
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const target =
        e.key === "ArrowRight" ? (col === "a:" ? "r:" : "s:") : col === "s:" ? "r:" : "a:";
      if (target === col) return;
      const linked = neighbours(wires, key);
      next = (order[target] ?? []).find((k) => linked.has(k));
    } else return;
    e.preventDefault();
    if (next) {
      e.currentTarget.querySelector<HTMLElement>(`[data-node="${CSS.escape(next)}"]`)?.focus();
    }
  };

  const litWire = (a: NodeKey, b: NodeKey) =>
    !!lit && lit.has(a) && lit.has(b) && (hot === a || hot === b);
  const [ax, aw] = layout.cols.agents;
  const [sx] = layout.cols.sessions;

  // Wires into one row spread over its height.
  const into = new Map<GKey, number>();
  const count = new Map<GKey, number>();
  for (const w of wires.left)
    if (layout.agents.has(w.agent)) count.set(w.row, (count.get(w.row) ?? 0) + 1);
  const leftWires = wires.left.flatMap((w) => {
    const a = layout.agents.get(w.agent);
    const r = layout.rows.get(w.row);
    if (!a || !r) return [];
    const all = count.get(w.row) ?? 1;
    const k = into.get(w.row) ?? 0;
    into.set(w.row, k + 1);
    const spread = all > 1 ? Math.min(10, 20 / (all - 1)) : 0;
    return [{ w, x2: r.x, y1: a.y + a.h / 2, y2: r.y + r.h / 2 + (k - (all - 1) / 2) * spread }];
  });
  // Hot wires last, so they are drawn over the cool ones.
  leftWires.sort((p, q) => wireValue(p.w, metric) - wireValue(q.w, metric));
  const rightWires = [...wires.right].sort((p, q) => wireValue(p, metric) - wireValue(q, metric));

  return (
    <div className="dz-wires" ref={ref}>
      <fieldset
        className="dz-wires-in"
        aria-label={`Usage map: ${plural(model.agents.length, "agent")}, ${plural(model.items.length, "item")} in ${plural(rows.length, "row")}, ${plural(model.sessions.length, "session")}. Arrow keys move between linked nodes; a group row opens and closes; the Table view lists the same.`}
        style={{ width: layout.width, height: layout.height }}
        data-hot={hot ? "" : undefined}
        onKeyDown={onKeyDown}
        onMouseLeave={() => setHot(undefined)}
      >
        <svg width={layout.width} height={layout.height} aria-hidden="true" className="dz-wsvg">
          {layout.bands.length > 1 &&
            layout.bands.map((b) => (
              <text key={b.vendor} className="dz-mband" x={0} y={b.y - 6}>
                {vendorLabel(b.vendor)}
              </text>
            ))}
          {leftWires.map(({ w, x2, y1, y2 }) => {
            const on = litWire(`a:${w.agent}`, `r:${w.row}`);
            const t = heatOf(wireValue(w, metric), maxLeft);
            return (
              <path
                key={`${w.agent}>${w.row}`}
                data-wire={`${w.agent}>${w.row}`}
                className="dz-wire"
                data-on={on ? "" : undefined}
                data-carry={w.atStart ? "" : undefined}
                data-used={w.uses > 0 ? "" : undefined}
                data-dead={w.dead ? "" : undefined}
                data-cold={t === 0 ? "" : undefined}
                d={curve(ax + aw, y1, x2, y2)}
                stroke={on ? "var(--dz-accent)" : t === 0 ? "var(--dz-muted)" : heatColor(t)}
                strokeWidth={heatWidth(t)}
                strokeDasharray={w.dead ? "6 4" : undefined}
              />
            );
          })}
          {rightWires.map((u) => {
            const r = layout.rows.get(u.row);
            const s = layout.sessions.get(u.session);
            if (!r || !s) return null;
            const on = litWire(`r:${u.row}`, `s:${u.session}`);
            const t = heatOf(wireValue(u, metric), maxRight);
            return (
              <path
                key={`${u.row}>${u.session}`}
                data-wire={`${u.row}>${u.session}`}
                className="dz-wire"
                data-on={on ? "" : undefined}
                data-used=""
                data-cold={t === 0 ? "" : undefined}
                d={curve(r.x + r.w, r.y + r.h / 2, sx, s.y + s.h / 2)}
                stroke={on ? "var(--dz-accent)" : t === 0 ? "var(--dz-muted)" : heatColor(t)}
                strokeWidth={heatWidth(t)}
              />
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
        {rows.map((r) => {
          const v = wires.value.get(r.key) ?? 0;
          const heat = { value: v, t: heatOf(v, maxRow), metric };
          return r.group ? (
            <GroupRow
              key={r.key}
              row={r}
              heat={heat}
              box={layout.rows.get(r.key)}
              lit={lit}
              onHot={setHot}
              onOpen={() => onToggle(r.key as GroupKey)}
            />
          ) : (
            <ItemRow
              key={r.key}
              row={r}
              item={items.get((r.leaf as Leaf).key.slice(2))}
              heat={heat}
              box={layout.rows.get(r.key)}
              lit={lit}
              onHot={setHot}
              onOpen={() => ui().showNode((r.leaf as Leaf).key.slice(2))}
            />
          );
        })}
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

function ColumnHeads({ layout }: { layout: ReturnType<typeof layoutMap> }) {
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
        "Components · carried (left) · used (right)",
        layout.cols.items[1],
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
  expanded,
  "data-ghost": ghost,
}: NodeProps & {
  nodeKey: NodeKey;
  className: string;
  style?: CSSProperties;
  "data-ghost"?: string;
  label: string;
  title?: string;
  expanded?: boolean;
  children: ReactNode;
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
      aria-expanded={expanded}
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
      label={`${name}, ${agentSaid(agent)}${agent.inConfig ? ": open its context" : agent.builtin ? ": comes with the vendor's CLI, open Sessions" : ": not in the config, open Sessions"}`}
      title={
        agent.inConfig
          ? "Open its context"
          : agent.builtin
            ? "Comes with the vendor's CLI, so no file of yours defines it"
            : "Ran in the logs under this name, but no agent of the config has it"
      }
      {...rest}
    >
      <b>
        {name}
        {!agent.inConfig && (
          <i className="dz-wn-ghost"> {agent.builtin ? "(built in)" : "(not in config)"}</i>
        )}
      </b>
      <span>{agentSub(agent, narrow)}</span>
    </Node>
  );
}

interface Heat {
  value: number;
  t: number;
  metric: Metric;
}

/** The value of a row with its heat colour; `text` in place of the value. */
function HeatTag({ heat, text }: { heat: Heat; text?: string }) {
  if (heat.value <= 0) return null;
  return (
    <span
      className="dz-wn-heat"
      style={{ "--heat": heatColor(heat.t) } as CSSProperties}
      title={heat.metric === "tokens" ? "Tokens over the imported sessions (estimate)" : "Uses"}
    >
      {text ?? valueText(heat.value, heat.metric)}
    </span>
  );
}

function GroupRow({ row, heat, ...rest }: NodeProps & { row: Row; heat: Heat }) {
  const g = row.group;
  if (!g) return null;
  const name = groupLabel(g);
  const said = `${name}, ${plural(g.leaves, "item")}${g.dead ? `, ${g.dead} dead` : ""}${heat.value > 0 ? `, ${valueText(heat.value, heat.metric)}` : ""}`;
  return (
    <Node
      nodeKey={`r:${row.key}`}
      className="dz-wn-item dz-wn-group"
      style={{ "--k": `var(--dz-kind-${g.kind ?? "base"})` } as CSSProperties}
      label={`${said}. ${row.open ? "Close" : "Open"} the group`}
      title={`${row.open ? "Close" : "Open"} ${name}`}
      expanded={!!row.open}
      {...rest}
    >
      <span className="dz-wn-chev" aria-hidden="true">
        {row.open ? "▾" : "▸"}
      </span>
      <b>{name}</b>
      <span className="dz-wn-body">{formatNumber(g.leaves)}</span>
      {g.dead > 0 && (
        <span className="dz-wn-tag" data-status="dead">
          {g.dead} DEAD
        </span>
      )}
      {!row.open && <HeatTag heat={heat} />}
    </Node>
  );
}

function ItemRow({
  row,
  item,
  heat,
  ...rest
}: NodeProps & { row: Row; item: MapItem | undefined; heat: Heat }) {
  if (!item || !row.leaf) return null;
  const name = row.leaf.name;
  const [tag, why] = TAG[item.status](item);
  return (
    <Node
      nodeKey={`r:${row.key}`}
      className="dz-wn-item"
      style={{ "--k": `var(--dz-kind-${item.kind})` } as CSSProperties}
      label={`${kindLabel(item.kind)} ${name}, ${vendorLabel(item.vendor)}; ${why}${heat.value > 0 ? `; ${valueText(heat.value, heat.metric)}` : ""}. Open its page`}
      title={`${name} · ${why}`}
      {...rest}
    >
      <b data-dead={item.status === "dead" ? "" : undefined}>{name}</b>
      {heat.metric === "uses" && item.status === "used" ? (
        // The uses are the value: one tag, coloured.
        <HeatTag heat={heat} text={tag} />
      ) : (
        <>
          <HeatTag heat={heat} />
          <span className="dz-wn-tag" data-status={item.status}>
            {tag}
          </span>
        </>
      )}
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

function MapTable({ model, tree, metric }: { model: MapModel; tree: Tree; metric: Metric }) {
  const ui = useUi.getState;
  const agentOf = new Map(model.agents.map((a) => [a.key, a]));
  const sessionOf = new Map(model.sessions.map((s) => [s.key, s]));
  // Every component, as if every group were open: values per component.
  const all = useMemo(() => new Set(tree.groups.keys()), [tree]);
  const values = useMemo(() => wiring(model, tree, all, metric), [model, tree, all, metric]);
  const max = Math.max(0, ...values.value.values());
  const rows = rowsOf(tree, all).filter((r) => r.leaf);
  const pathOf = (key: GKey) => {
    const out: string[] = [];
    let p = tree.leaves.get(key as `n:${string}`)?.parent;
    for (; p; p = tree.groups.get(p)?.parent) {
      const g = tree.groups.get(p);
      if (g && g.level !== "vendor") out.unshift(groupLabel(g));
    }
    return out.join(" / ");
  };
  return (
    <div className="dz-wtable-wrap">
      <table className="dz-wtable">
        <caption className="sr-only">
          Components by group, the agents that carry them at start, the agents and sessions that
          used them, and what they cost
        </caption>
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col">Vendor</th>
            <th scope="col">Group</th>
            <th scope="col">
              Carried at start (tok) <OriginTag origin="est" />
            </th>
            <th scope="col">
              Used by <OriginTag origin="logs" />
            </th>
            <th scope="col">Sessions</th>
            <th scope="col">
              {metric === "tokens" ? "Tokens" : "Uses"}{" "}
              <OriginTag origin={metric === "tokens" ? "est" : "logs"} />
            </th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const id = r.key.slice(2);
            const it = model.items.find((i) => i.nodeId === id);
            if (!it) return null;
            const wires = model.wires.filter((w) => w.nodeId === id);
            const carried = wires.filter((w) => w.atStart);
            const used = wires.filter((w) => w.uses > 0);
            const uses = model.uses.filter((u) => u.nodeId === id);
            const name = (k: string) => agentLabel(agentOf.get(k)?.agent);
            const v = values.value.get(r.key) ?? 0;
            return (
              <tr key={r.key}>
                <th scope="row">
                  <button
                    type="button"
                    className="dz-link dz-textbtn"
                    onClick={() => ui().showNode(id)}
                  >
                    {r.leaf?.name ?? it.name}
                  </button>
                </th>
                <td>{vendorLabel(it.vendor)}</td>
                <td>{pathOf(r.key)}</td>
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
                <td>{v > 0 ? <HeatTag heat={{ value: v, t: heatOf(v, max), metric }} /> : "—"}</td>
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

function Legend({ metric }: { metric: Metric }) {
  return (
    <div className="dz-mlegend">
      <span>
        <span
          className="dz-mheat"
          style={{ background: `linear-gradient(90deg, ${HEAT.join(", ")})` }}
          aria-hidden="true"
        />
        {metric === "tokens" ? (
          <>
            tokens put into contexts: carried at start × sessions the agent ran, plus each use of a
            file not loaded whole <OriginTag origin="est" />
          </>
        ) : (
          <>
            uses in the imported sessions <OriginTag origin="logs" />
          </>
        )}{" "}
        · blue least, red most
      </span>
      <span>
        <svg width="26" height="8" aria-hidden="true">
          <path d="M0 4h26" stroke="var(--dz-muted)" strokeWidth={3} strokeDasharray="6 4" />
        </svg>
        <Term id="dead-weight">dead weight</Term>: carried, never used
      </span>
      <span>▸ a closed group carries the wires of everything inside it</span>
      <span>n/a = the logs can't show its use · — = no session imported</span>
    </div>
  );
}
