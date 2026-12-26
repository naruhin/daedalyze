/**
 * Structure (`route: "structure"`): the whole harness from its config as
 * one graph in the Obsidian look, folded into groups so that a large harness
 * stays readable. At first the graph shows the vendors and their kinds
 * (agents, skills, documents, ...); a double click on a group, or its arrow
 * in the outline, opens it into its folders and components, and the links of
 * everything inside a closed group add up into one line. The links: what an
 * agent loads at start, may invoke or delegate to, what a plugin contains,
 * which file points at which. Their colour tells how certain they are: used
 * in the imported sessions, set by the config, or only possible. Where the
 * tokens go is the Usage map.
 *
 * The canvas is for the eye; the outline, the details and the Table view
 * carry the same facts for the keyboard and screen readers.
 */
import type {
  AskedLink,
  StructureItem,
  StructureLink,
  StructureLinkType,
  StructureResult,
} from "@daedalyze/server/protocol";
import { visible } from "@daedalyze/server/visible";
import { type KeyboardEvent, type ReactNode, useCallback, useMemo, useState } from "react";
import { useRpc } from "../../api.ts";
import { formatNumber, plural, shortTokens } from "../../format.ts";
import { agentLabel, kindLabel, nodeDisplayName, vendorLabel } from "../../labels.ts";
import { Hold } from "../../shell/HandOffDialog.tsx";
import { type HandOffStart, useHandOff } from "../../shell/handOffState.ts";
import { useNew } from "../../shell/newState.ts";
import { useUi } from "../../store.ts";
import {
  Button,
  Chip,
  EmptyState,
  ErrorView,
  Icon,
  KindIcon,
  Loading,
  OriginTag,
  Segmented,
  SourceLink,
  Term,
} from "../../ui/index.ts";
import { LevelTag } from "../../ui/primitives.tsx";
import { type DrawNode, GraphCanvas, type Halo, strandText } from "./GraphCanvas.tsx";
import {
  ancestors,
  buildTree,
  endKey,
  frontier,
  type GKey,
  type Group,
  type GroupKey,
  groupLabel,
  initialExpansion,
  type Leaf,
  type LeafKey,
  shownLinks,
  type Tree,
  type UseStatus,
} from "./hierarchy.ts";
import {
  LINK_META,
  LINK_ORDER,
  RELATION_TOKEN,
  RELATIONS,
  type Relation,
  relationOf,
  relationOfType,
} from "./links.ts";
import "./graph.css";

type View = "graph" | "table";

const LAYERS = ["managed", "user", "project", "local", "plugin"] as const;

const LOAD_TEXT: Record<string, string> = {
  always: "always in context",
  conditional: "on file access",
  "on-invoke": "on invoke",
  instructed: "when an instruction points to it",
  never: "not in context",
};

const STATUS_TEXT: Record<UseStatus, (leaf: Leaf) => string> = {
  used: (l) =>
    `used ${l.item?.usage?.partial ? "at least " : ""}${plural(l.uses, "time")} in ${plural(l.item?.usage?.sessions ?? 0, "session")}`,
  dead: () => "dead weight: loaded at start, never used in the imported sessions",
  never: () => "never used in the imported sessions",
  hidden: () => "the logs cannot show its use",
  nosessions: () => "no session of its vendor imported",
};

const LEVEL_TEXT: Record<Group["level"], string> = {
  vendor: "Vendor",
  kind: "Kind",
  folder: "Folder",
};

const isGroup = (key: GKey): key is GroupKey => key.startsWith("g:");

const itemName = (i: StructureItem): string =>
  nodeDisplayName({
    kind: i.kind,
    name: i.name,
    ...(i.event ? { rawEvent: i.event } : {}),
    ...(i.matcher ? { matcher: i.matcher } : {}),
  });

/** What a node of the tree is called. */
function nameOf(tree: Tree, key: GKey): string {
  if (isGroup(key)) {
    const g = tree.groups.get(key);
    return g ? groupLabel(g) : key;
  }
  return tree.leaves.get(key)?.name ?? key.slice(2);
}

/** The tree of the config: without the agents that only ran in the logs. */
function treeOf(s: StructureResult, layers: ReadonlySet<string>): Tree {
  const items = layers.size > 0 ? s.items.filter((i) => layers.has(i.layer)) : s.items;
  const agents = s.agents.filter((a) => !a.ghost);
  return buildTree({ ...s, items, agents }, itemName, (a) => agentLabel(a.agent));
}

/** The leaf of a component of the config. */
const leafOf = (tree: Tree, nodeId: string): LeafKey | undefined =>
  [...tree.leaves.values()].find((l) => (l.agent?.nodeId ?? l.item?.nodeId) === nodeId)?.key;

/** Every node under a group, at any depth. */
function descendants(tree: Tree, key: GroupKey): GKey[] {
  const out: GKey[] = [];
  const walk = (k: GKey) => {
    out.push(k);
    if (isGroup(k)) for (const c of tree.groups.get(k)?.children ?? []) walk(c);
  };
  for (const c of tree.groups.get(key)?.children ?? []) walk(c);
  return out;
}

/** The links shown at one leaf. */
function leafLinks(
  tree: Tree,
  key: LeafKey,
  hidden: ReadonlySet<StructureLinkType>,
): StructureLink[] {
  return tree.links.filter((l) => {
    if (!relationOf(l, hidden)) return false;
    const a = endKey(l.from);
    const b = endKey(l.to);
    return (a === key || b === key) && tree.leaves.has(a) && tree.leaves.has(b);
  });
}

const EMPTY = new Set<GroupKey>();

export function GraphScreen() {
  const ui = useUi.getState;
  const query = useRpc("structure/get");
  const [view, setView] = useState<View>("graph");
  const [layers, setLayers] = useState<ReadonlySet<string>>(new Set());
  const [hidden, setHidden] = useState<ReadonlySet<StructureLinkType>>(new Set());
  const [expanded, setExpanded] = useState<Set<GroupKey>>();
  const [selected, setSelected] = useState<GKey>();
  const [fit, setFit] = useState(0);
  /** A component just created: shown as soon as the graph has it. */
  const [made, setMade] = useState<string>();

  const tree = useMemo(
    () => (query.data ? treeOf(query.data, layers) : undefined),
    [query.data, layers],
  );
  // Until the user opens or closes a group, the first expansion of the tree.
  const open = useMemo(() => expanded ?? (tree ? initialExpansion(tree) : EMPTY), [expanded, tree]);
  const shown = useMemo(() => (tree ? frontier(tree, open) : []), [tree, open]);
  const links = useMemo(() => (tree ? shownLinks(tree, shown, hidden) : []), [tree, shown, hidden]);
  const present = useMemo(() => {
    const s = query.data;
    return {
      layers: LAYERS.filter((l) => s?.items.some((i) => i.layer === l)),
      links: LINK_ORDER.filter((t) =>
        s?.links.some((l) => (t === "used" ? !!l.uses : l.type === t)),
      ),
      assumed: s?.links.some((l) => l.origin === "unknown" && relationOf(l, new Set())) ?? false,
      sessions: Object.values(s?.sessions ?? {}).some((n) => n > 0),
      kinds: [...new Set(tree ? [...tree.leaves.values()].map((l) => l.kind) : [])],
    };
  }, [query.data, tree]);
  const draw = useMemo(() => (tree ? drawNodes(tree, shown) : []), [tree, shown]);
  const halos = useMemo(() => (tree ? haloList(tree, shown) : []), [tree, shown]);
  const origin = useCallback(
    (key: GKey) =>
      tree
        ? {
            inside: isGroup(key) ? descendants(tree, key) : [],
            near: ancestors(tree, key).reverse(),
          }
        : { inside: [], near: [] },
    [tree],
  );

  // A selection the filters removed is let go.
  const current =
    selected && tree && (isGroup(selected) ? tree.groups.has(selected) : tree.leaves.has(selected))
      ? selected
      : undefined;

  const setOpen = (key: GroupKey, on: boolean) => {
    if (!tree) return;
    const next = new Set(open);
    if (on) next.add(key);
    else {
      next.delete(key);
      // The selection inside a closing group moves to the group.
      if (current && ancestors(tree, current).includes(key)) setSelected(key);
    }
    setExpanded(next);
  };
  const reveal = (key: GKey) => {
    if (!tree) return;
    const next = new Set(open);
    for (const a of ancestors(tree, key)) next.add(a);
    setExpanded(next);
    setSelected(key);
  };
  const isThere = made !== undefined && tree ? leafOf(tree, made) : undefined;
  if (isThere) {
    setMade(undefined);
    reveal(isThere);
  }
  const add = (kind: "skill" | "agent") => useNew.getState().open({ kind, onMade: setMade });
  const openPage = (leaf: Leaf) => {
    if (leaf.agent?.ghost) ui().showScreen("sessions");
    else if (leaf.agent) ui().showContext({ vendor: leaf.agent.vendor, agent: leaf.agent.agent });
    else if (leaf.item) ui().showNode(leaf.item.nodeId);
  };
  const toggle = <T,>(set: ReadonlySet<T>, value: T): ReadonlySet<T> => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };

  const header = (
    <header className="dz-hero">
      <div className="min-w-0">
        <div className="dz-eyebrow">harness · graph</div>
        <h1 tabIndex={-1}>Structure</h1>
        <div className="dz-meta max-w-[110ch]">
          The whole harness, folded into groups by vendor, kind and folder. Double-click a group to
          open it, a component to go to its page.
        </div>
      </div>
      <div className="dz-gswitches">
        <Button kind="secondary" size="sm" onClick={() => add("skill")}>
          Add skill
        </Button>
        <Button kind="secondary" size="sm" onClick={() => add("agent")}>
          Add agent
        </Button>
        <Segmented<View>
          label="View"
          value={view}
          options={[
            { value: "graph", label: "Graph" },
            { value: "table", label: "Table" },
          ]}
          onChange={setView}
        />
      </div>
    </header>
  );

  if (query.error) {
    return (
      <Page>
        {header}
        <ErrorView error={query.error} retry={() => void query.refetch()} />
      </Page>
    );
  }
  if (query.isPending || !query.data || !tree) {
    return (
      <Page>
        {header}
        <Loading what="the graph" />
      </Page>
    );
  }
  if (query.data.items.length === 0 && query.data.agents.length === 0) {
    return (
      <Page>
        {header}
        <EmptyState
          icon="structure"
          title="Nothing found in the config"
          hint="No agent and no component was found. Add CLAUDE.md or AGENTS.md, then reload."
        />
      </Page>
    );
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && current) {
      e.preventDefault();
      setSelected(undefined);
    }
  };

  return (
    <Page>
      {header}
      <div className="dz-mfilters">
        {present.layers.length > 1 && (
          <fieldset className="dz-mkinds" aria-label="Layers">
            <span className="dz-gfl">Layers</span>
            {present.layers.map((l) => (
              <Chip key={l} pressed={layers.has(l)} onClick={() => setLayers((s) => toggle(s, l))}>
                {l}
              </Chip>
            ))}
          </fieldset>
        )}
        {present.links.length > 0 && (
          <fieldset className="dz-glinks" aria-label="Links shown">
            {[...RELATIONS].reverse().map((r) => {
              const types = present.links.filter((t) => relationOfType(t) === r);
              return types.length === 0 ? null : (
                <span key={r} className="dz-glgroup">
                  {types.map((t) => (
                    <button
                      key={t}
                      type="button"
                      className="dz-glink"
                      aria-pressed={!hidden.has(t)}
                      onClick={() => setHidden((s) => toggle(s, t))}
                      title={`${hidden.has(t) ? "Show" : "Hide"}: ${RELATION_HINT[r]}`}
                    >
                      <Stroke relation={r} />
                      {LINK_META[t].label}
                    </button>
                  ))}
                </span>
              );
            })}
          </fieldset>
        )}
        {view === "graph" && (
          <span className="dz-gactions">
            <Button kind="secondary" size="sm" onClick={() => setFit((f) => f + 1)}>
              Fit
            </Button>
            <Button
              kind="secondary"
              size="sm"
              onClick={() => {
                setExpanded(new Set(tree.roots.length === 1 ? tree.roots : []));
                if (current && !isGroup(current)) setSelected(undefined);
              }}
            >
              Collapse all
            </Button>
            <Button
              kind="secondary"
              size="sm"
              onClick={() => {
                setExpanded(undefined);
                setFit((f) => f + 1);
              }}
            >
              Reset
            </Button>
          </span>
        )}
        <span className="dz-mcount" role="status">
          {plural(shown.length, "node")} of {plural(tree.leaves.size, "item")} ·{" "}
          {plural(links.length, "link")}
        </span>
      </div>
      {tree.leaves.size === 0 ? (
        <EmptyState
          icon="structure"
          title="Nothing in these layers"
          hint="Pick other layers."
          actions={
            <Button kind="secondary" onClick={() => setLayers(new Set())}>
              Show everything
            </Button>
          }
        />
      ) : view === "graph" ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: Escape lets go of the selection made in its parts
        <div className="dz-gbody" data-open={current ? "" : undefined} onKeyDown={onKeyDown}>
          <Outline
            tree={tree}
            open={open}
            selected={current}
            onToggle={(key) => setOpen(key, !open.has(key))}
            onSelect={(key) => setSelected((s) => (s === key ? undefined : key))}
          />
          <GraphCanvas
            nodes={draw}
            links={links}
            halos={halos}
            selected={current}
            origin={origin}
            onSelect={setSelected}
            onOpen={(key) => {
              if (isGroup(key)) setOpen(key, true);
              else {
                const leaf = tree.leaves.get(key);
                if (leaf) openPage(leaf);
              }
            }}
            onClose={(key) => setOpen(key, false)}
            fit={fit}
            source={query.data}
          />
          {current && (
            <Details
              tree={tree}
              nodeKey={current}
              hidden={hidden}
              open={open}
              links={links}
              onOpen={setOpen}
              onReveal={reveal}
              onPage={openPage}
              onClose={() => setSelected(undefined)}
            />
          )}
        </div>
      ) : (
        <GraphTable tree={tree} hidden={hidden} onPage={openPage} />
      )}
      <Legend
        kinds={present.kinds}
        asked={present.links.includes("asks")}
        assumed={present.assumed}
        sessions={present.sessions}
      />
    </Page>
  );
}

const RELATION_HINT: Record<Relation, string> = {
  used: "links the imported sessions went along",
  set: "links the config sets",
  asked: "links a text asks for; the model can leave them out",
  can: "links the model may choose, not used so far",
};

/** The stroke of a relation, as on the canvas. */
function Stroke({ relation }: { relation: Relation }) {
  const color = `var(${RELATION_TOKEN[relation]})`;
  return (
    <svg className="dz-gstroke" width="26" height="10" viewBox="0 0 26 10" aria-hidden="true">
      <path
        d="M1 5H18"
        stroke={color}
        strokeWidth={relation === "used" ? 2 : 1.4}
        strokeDasharray={relation === "can" ? "3.5 4" : relation === "asked" ? "7 3" : undefined}
        strokeLinecap="round"
      />
      <path d="M25 5L16.5 1.6L18.8 5L16.5 8.4Z" fill={color} />
    </svg>
  );
}

function Page({ children }: { children: ReactNode }) {
  return (
    <div className="dz-page">
      <div className="dz-stage">{children}</div>
    </div>
  );
}

// ---------- what the canvas draws ----------

function drawNodes(tree: Tree, shown: readonly GKey[]): DrawNode[] {
  const degree = new Map<string, number>();
  for (const l of tree.links) {
    for (const end of [endKey(l.from), endKey(l.to)]) degree.set(end, (degree.get(end) ?? 0) + 1);
  }
  return shown.map((key): DrawNode => {
    const around = ancestors(tree, key).reverse();
    const cluster = around.length
      ? { cluster: around[0] as GroupKey, ...(around.length > 1 ? { outer: around.slice(1) } : {}) }
      : {};
    if (isGroup(key)) {
      const g = tree.groups.get(key) as Group;
      return {
        key,
        label: groupLabel(g),
        kind: g.kind ?? "vendor",
        r: Math.min(20 + Math.sqrt(g.leaves) * 1.8, 46),
        group: true,
        count: g.leaves,
        ...cluster,
      };
    }
    const l = tree.leaves.get(key) as Leaf;
    const main = !!l.agent && l.agent.agent === null && !l.agent.ghost;
    const r = 11 + Math.min(Math.sqrt(degree.get(key) ?? 0) * 2, 9);
    return {
      key,
      label: l.name,
      kind: l.kind,
      r: main ? r + 5 : r,
      group: false,
      ...cluster,
      ...(main ? { main: true } : {}),
    };
  });
}

/** One halo per open group around its shown members. */
function haloList(tree: Tree, shown: readonly GKey[]): Halo[] {
  const members = new Map<GroupKey, GKey[]>();
  for (const key of shown) {
    for (const g of ancestors(tree, key)) {
      const list = members.get(g);
      if (list) list.push(key);
      else members.set(g, [key]);
    }
  }
  const out: Halo[] = [];
  for (const [key, list] of members) {
    const g = tree.groups.get(key);
    // One vendor: its halo would only frame the whole graph.
    if (!g || list.length < 2 || (g.level === "vendor" && tree.roots.length === 1)) continue;
    out.push({ key, label: groupLabel(g), ...(g.kind ? { kind: g.kind } : {}), members: list });
  }
  return out;
}

// ---------- outline ----------

function Outline({
  tree,
  open,
  selected,
  onToggle,
  onSelect,
}: {
  tree: Tree;
  open: ReadonlySet<GroupKey>;
  selected: GKey | undefined;
  onToggle: (key: GroupKey) => void;
  onSelect: (key: GKey) => void;
}) {
  const row = (key: GKey, depth: number): ReactNode => {
    const pad = { paddingLeft: 4 + depth * 14 };
    if (isGroup(key)) {
      const g = tree.groups.get(key) as Group;
      const label = groupLabel(g);
      const isOpen = open.has(key);
      return (
        <li key={key}>
          <div className="dz-gorow" style={pad} data-selected={selected === key ? "" : undefined}>
            <button
              type="button"
              className="dz-gotoggle"
              aria-expanded={isOpen}
              aria-label={`${isOpen ? "Close" : "Open"} ${label}`}
              onClick={() => onToggle(key)}
            >
              <Icon name="forward" size={12} />
            </button>
            <button
              type="button"
              className="dz-goname"
              aria-pressed={selected === key}
              onClick={() => onSelect(key)}
            >
              <KindIcon kind={g.kind ?? "vendors"} size={15} />
              <span className="dz-golabel">{label}</span>
              <span className="dz-gocount">{formatNumber(g.leaves)}</span>
            </button>
          </div>
          {isOpen && <ul>{g.children.map((c) => row(c, depth + 1))}</ul>}
        </li>
      );
    }
    const l = tree.leaves.get(key) as Leaf;
    return (
      <li key={key}>
        <div className="dz-gorow" style={pad} data-selected={selected === key ? "" : undefined}>
          <span className="dz-gotoggle" aria-hidden="true" />
          <button
            type="button"
            className="dz-goname"
            aria-pressed={selected === key}
            data-dead={l.status === "dead" ? "" : undefined}
            data-ghost={l.agent?.ghost ? "" : undefined}
            onClick={() => onSelect(key)}
          >
            <KindIcon kind={l.kind} size={15} />
            <span className="dz-golabel">{l.name}</span>
          </button>
        </div>
      </li>
    );
  };
  return (
    <nav className="dz-goutline" aria-label="Outline">
      <ul>{tree.roots.map((r) => row(r, 0))}</ul>
    </nav>
  );
}

// ---------- details ----------

function Details({
  tree,
  nodeKey,
  hidden,
  open,
  links,
  onOpen,
  onReveal,
  onPage,
  onClose,
}: {
  tree: Tree;
  nodeKey: GKey;
  hidden: ReadonlySet<StructureLinkType>;
  open: ReadonlySet<GroupKey>;
  links: ReturnType<typeof shownLinks>;
  onOpen: (key: GroupKey, on: boolean) => void;
  onReveal: (key: GKey) => void;
  onPage: (leaf: Leaf) => void;
  onClose: () => void;
}) {
  const name = nameOf(tree, nodeKey);
  const head = (kind: string, what: string) => (
    <div className="dz-sd-head">
      <div className="min-w-0">
        <div className="dz-sd-kind">
          <KindIcon kind={kind} size={15} />
          {what}
        </div>
        <h2>{name}</h2>
      </div>
      <Button kind="text" size="sm" onClick={onClose} title="Let go (Esc)">
        Close
      </Button>
    </div>
  );

  if (isGroup(nodeKey)) {
    const g = tree.groups.get(nodeKey) as Group;
    const isOpen = open.has(nodeKey);
    const own = links.filter((l) => l.from === nodeKey || l.to === nodeKey);
    const MAX = 40;
    return (
      <aside className="dz-sdetails" aria-label={`Details of ${name}`}>
        {head(g.kind ?? "vendors", LEVEL_TEXT[g.level])}
        <dl className="dz-sd-facts">
          <dt>Inside</dt>
          <dd>{plural(g.leaves, "item")}</dd>
          <dt>
            Size <OriginTag origin="est" />
          </dt>
          <dd>{formatNumber(g.tokens)} tokens</dd>
          {g.dead > 0 && (
            <>
              <dt>
                <Term id="dead-weight" />
              </dt>
              <dd>{plural(g.dead, "item")}</dd>
            </>
          )}
        </dl>
        <div className="dz-sd-actions">
          <Button size="sm" onClick={() => onOpen(nodeKey, !isOpen)}>
            {isOpen ? "Close group" : "Open group"}
          </Button>
        </div>
        {own.length > 0 && (
          <section className="dz-sd-group">
            <h3>
              Links <span className="text-muted">{own.length}</span>
            </h3>
            <ul>
              {own.map((l) => {
                const out = l.from === nodeKey;
                const other = out ? l.to : l.from;
                return (
                  <li key={`${l.from}>${l.to}`}>
                    <span className="text-muted">{out ? "to " : "from "}</span>
                    <button
                      type="button"
                      className="dz-link dz-textbtn"
                      onClick={() => onReveal(other)}
                    >
                      {nameOf(tree, other)}
                    </button>
                    {[...RELATIONS].reverse().map((r) => {
                      const strand = l.strands[r];
                      return strand ? (
                        <div key={r} className="dz-sd-strand">
                          <Stroke relation={r} />
                          {strandText(r, strand)}
                        </div>
                      ) : null;
                    })}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        <section className="dz-sd-group">
          <h3>
            Contents <span className="text-muted">{g.children.length}</span>
          </h3>
          <ul>
            {g.children.slice(0, MAX).map((c) => (
              <li key={c}>
                <button type="button" className="dz-link dz-textbtn" onClick={() => onReveal(c)}>
                  {nameOf(tree, c)}
                </button>
                {isGroup(c) && (
                  <span className="dz-sd-facts-line">
                    {" "}
                    · {plural(tree.groups.get(c)?.leaves ?? 0, "item")}
                  </span>
                )}
              </li>
            ))}
            {g.children.length > MAX && (
              <li className="dz-sd-facts-line">and {g.children.length - MAX} more</li>
            )}
          </ul>
        </section>
      </aside>
    );
  }

  const leaf = tree.leaves.get(nodeKey) as Leaf;
  const { agent, item } = leaf;
  const own = leafLinks(tree, nodeKey, hidden);
  const from = handsFrom(leaf);
  const sections = (["out", "in"] as const).flatMap((side) =>
    LINK_ORDER.flatMap((t) => {
      const of = own.filter(
        (l) => l.type === t && endKey(side === "out" ? l.from : l.to) === nodeKey,
      );
      return of.length ? [{ side, type: t, links: of }] : [];
    }),
  );
  return (
    <aside className="dz-sdetails" aria-label={`Details of ${name}`}>
      {head(
        leaf.kind,
        agent
          ? agent.ghost
            ? "Agent in the logs only"
            : agent.agent
              ? "Subagent"
              : "Main agent"
          : kindLabel(leaf.kind),
      )}
      <dl className="dz-sd-facts">
        <dt>Vendor</dt>
        <dd>{vendorLabel(leaf.vendor)}</dd>
        {agent && !agent.ghost && (
          <>
            <dt>
              At start <OriginTag origin="est" />
            </dt>
            <dd>
              {formatNumber(agent.total)} tokens
              {agent.unknown > 0 && ` + ${plural(agent.unknown, "item")} of unknown size`}
            </dd>
          </>
        )}
        {agent?.sessions !== undefined && (
          <>
            <dt>
              Ran <OriginTag origin="logs" />
            </dt>
            <dd>in {plural(agent.sessions, "session")}</dd>
          </>
        )}
        {item && (
          <>
            <dt>
              <Term id="layer" />
            </dt>
            <dd>{item.layer}</dd>
            <dt>
              <Term id="load-mode">Loads</Term>
            </dt>
            <dd>{LOAD_TEXT[item.load] ?? item.load}</dd>
            {item.scope && (
              <>
                <dt>Paths</dt>
                <dd className="font-mono">{item.scope.join(", ")}</dd>
              </>
            )}
            {item.event && (
              <>
                <dt>Event</dt>
                <dd>
                  {item.event}
                  {item.matcher ? ` · ${item.matcher}` : ""}
                </dd>
              </>
            )}
            {item.tokens !== null && (
              <>
                <dt>
                  Size <OriginTag origin="est" />
                </dt>
                <dd>{formatNumber(item.tokens)} tokens</dd>
              </>
            )}
            {item.rules !== undefined && (
              <>
                <dt>Rules</dt>
                <dd>{item.rules}</dd>
              </>
            )}
            {leaf.status && (
              <>
                <dt>
                  Use <OriginTag origin="logs" />
                </dt>
                <dd>{STATUS_TEXT[leaf.status](leaf)}</dd>
              </>
            )}
          </>
        )}
        {leaf.file && (
          <>
            <dt>File</dt>
            <dd className="min-w-0">
              <SourceLink location={{ file: leaf.file }} />
            </dd>
          </>
        )}
      </dl>
      <div className="dz-sd-actions">
        <Button size="sm" onClick={() => onPage(leaf)}>
          {agent ? (agent.ghost ? "Open Sessions" : "Open its context") : "Open component page"}
        </Button>
        {from && (
          <Button kind="secondary" size="sm" onClick={() => useHandOff.getState().open({ from })}>
            Hand work to…
          </Button>
        )}
      </div>
      {own.length === 0 && <p className="dz-sd-none">No link to show.</p>}
      {sections.map((s) => (
        <section key={`${s.side}-${s.type}`} className="dz-sd-group">
          <h3>
            <Stroke relation={relationOfType(s.type)} />
            {LINK_META[s.type][s.side]} <span className="text-muted">{s.links.length}</span>
          </h3>
          {s.type === "asks" && (
            <p className="dz-sd-asked">
              <span>
                <LevelTag level="info" word="only asked for" /> The model can leave it out, and
                nothing stops it.
              </span>
            </p>
          )}
          <ul>
            {s.links.map((l) => {
              const other = endKey(s.side === "out" ? l.to : l.from);
              return (
                <li key={other}>
                  {s.side === "out" && l.asked?.step && `${l.asked.step.number}. `}
                  <button
                    type="button"
                    className="dz-link dz-textbtn"
                    onClick={() => onReveal(other)}
                  >
                    {nameOf(tree, other)}
                  </button>
                  {l.asked ? (
                    <Asked
                      asked={l.asked}
                      vendor={leaf.vendor}
                      to={nameOf(tree, endKey(l.to))}
                      from={handsFrom(tree.leaves.get(endKey(l.from) as LeafKey))}
                    />
                  ) : (
                    <LinkFacts link={l} />
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </aside>
  );
}

/** A component that can hand work on: a skill, command or agent of the repository. */
function handsFrom(leaf: Leaf | undefined): HandOffStart["from"] | undefined {
  const id = leaf?.agent?.nodeId ?? leaf?.item?.nodeId;
  const [, kind = "", layer = ""] = id?.split(":") ?? [];
  if (!leaf || !id || !["skill", "command", "agent"].includes(kind)) return undefined;
  if (layer !== "project" && layer !== "local") return undefined;
  return { id, kind, name: leaf.agent?.agent ?? leaf.item?.name ?? leaf.name };
}

/** What holds a link that a text asks for, its words, and how to change it. */
function Asked({
  asked,
  vendor,
  from,
  to,
}: {
  asked: AskedLink;
  vendor: string;
  from: HandOffStart["from"] | undefined;
  to: string;
}) {
  const { step } = asked;
  const open = useHandOff.getState().open;
  return (
    <div className="dz-sd-asked">
      <div>
        <q>{visible(asked.quote.replace(/^\d+\. /, ""))}</q>{" "}
        <SourceLink location={{ file: asked.file, line: asked.line }} />
      </div>
      <Hold hold={{ vendor, can: asked.can, reason: asked.reason }} />
      {from && step ? (
        <div className="dz-sd-asked-do">
          <Button
            kind="secondary"
            size="sm"
            aria-label={`Change the step for ${to}`}
            onClick={() => open({ from, step: { to, ...step } })}
          >
            Change…
          </Button>
          <Button
            kind="secondary"
            size="sm"
            aria-label={`Take the step for ${to} away`}
            onClick={() => open({ from, step: { to, ...step }, remove: true })}
          >
            Take away…
          </Button>
        </div>
      ) : (
        <div className="text-muted">Written by hand: change it in the file.</div>
      )}
    </div>
  );
}

const PART_TEXT = { full: "", metadata: "name and description", name: "names only" } as const;

function LinkFacts({ link }: { link: StructureLink }) {
  const bits: string[] = [];
  const used = link.type !== "used" && !!link.uses;
  if (link.part && PART_TEXT[link.part]) bits.push(PART_TEXT[link.part]);
  if (link.tokens != null) bits.push(`${shortTokens(link.tokens)} tok`);
  if (link.uses && !used) bits.push(`${link.uses}×`);
  return (
    <span className="dz-sd-facts-line" title={link.reason}>
      {bits.length > 0 && ` · ${bits.join(" · ")}`}
      {used && (
        <span className="dz-sd-used">
          <Stroke relation="used" />
          used {link.uses}×
        </span>
      )}
      {link.origin === "unknown" && (
        <>
          {" "}
          <OriginTag origin="unknown" />
        </>
      )}
    </span>
  );
}

// ---------- table ----------

function GraphTable({
  tree,
  hidden,
  onPage,
}: {
  tree: Tree;
  hidden: ReadonlySet<StructureLinkType>;
  onPage: (leaf: Leaf) => void;
}) {
  // Leaves in the order of the outline, each with the path of its groups.
  const rows: { leaf: Leaf; path: string }[] = [];
  const walk = (key: GKey, path: string[]) => {
    if (isGroup(key)) {
      const g = tree.groups.get(key) as Group;
      const next = g.level === "vendor" ? path : [...path, groupLabel(g)];
      for (const c of g.children) walk(c, next);
    } else rows.push({ leaf: tree.leaves.get(key) as Leaf, path: path.join(" / ") });
  };
  for (const r of tree.roots) walk(r, []);
  const MAX_NAMES = 6;
  const describe = (key: LeafKey, side: "out" | "in") => {
    const list = leafLinks(tree, key, hidden).filter(
      (l) => endKey(side === "out" ? l.from : l.to) === key,
    );
    return LINK_ORDER.flatMap((t) => {
      const of = list.filter((l) => l.type === t);
      if (of.length === 0) return [];
      const names = of.map((l) => nameOf(tree, endKey(side === "out" ? l.to : l.from)));
      const more = names.length > MAX_NAMES ? ` and ${names.length - MAX_NAMES} more` : "";
      return [`${LINK_META[t][side]}: ${names.slice(0, MAX_NAMES).join(", ")}${more}`];
    });
  };
  return (
    <div className="dz-wtable-wrap">
      <table className="dz-wtable">
        <caption className="sr-only">
          Agents and components of the harness by group, with their links
        </caption>
        <thead>
          <tr>
            <th scope="col">Component</th>
            <th scope="col">Vendor</th>
            <th scope="col">Group</th>
            <th scope="col">Layer</th>
            <th scope="col">
              Tokens <OriginTag origin="est" />
            </th>
            <th scope="col">Links out</th>
            <th scope="col">Links in</th>
            <th scope="col">
              Use <OriginTag origin="logs" />
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ leaf, path }) => (
            <tr key={leaf.key}>
              <th scope="row">
                <button type="button" className="dz-link dz-textbtn" onClick={() => onPage(leaf)}>
                  {leaf.name}
                </button>
              </th>
              <td>{vendorLabel(leaf.vendor)}</td>
              <td>{path}</td>
              <td>{leaf.item?.layer ?? "—"}</td>
              <td>
                {leaf.agent
                  ? leaf.agent.ghost
                    ? "—"
                    : `${formatNumber(leaf.agent.total)} at start`
                  : leaf.item?.tokens == null
                    ? "—"
                    : formatNumber(leaf.item.tokens)}
              </td>
              <td>
                {describe(leaf.key, "out").map((t) => (
                  <div key={t}>{t}</div>
                ))}
              </td>
              <td>
                {describe(leaf.key, "in").map((t) => (
                  <div key={t}>{t}</div>
                ))}
              </td>
              <td data-status={leaf.status} className="dz-wtable-st">
                {leaf.status
                  ? STATUS_TEXT[leaf.status](leaf)
                  : leaf.agent?.sessions !== undefined
                    ? `ran in ${plural(leaf.agent.sessions, "session")}`
                    : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- legend ----------

function Legend({
  kinds,
  asked,
  assumed,
  sessions,
}: {
  kinds: readonly string[];
  asked: boolean;
  assumed: boolean;
  sessions: boolean;
}) {
  return (
    <div className="dz-mlegend">
      {kinds.map((k) => (
        <span key={k}>
          <KindIcon kind={k} size={14} />
          {kindLabel(k, { plural: true })}
        </span>
      ))}
      <span>number in a circle = items inside the group</span>
      {asked && <span>long dashes = only a text asks for it, the model can leave it out</span>}
      {assumed && <span>dotted line = the vendor docs do not say for sure</span>}
      {!sessions && <span>import the logs to see which links the sessions used</span>}
    </div>
  );
}
