/**
 * The Usage map as data and as a three-column layout: agents → components →
 * sessions. The components column is a tree of groups (vendor → kind →
 * folders, as on the Structure graph): a closed group is one row that carries
 * the wires of everything inside it. Each wire and row has a value, the
 * tokens it puts into contexts over the imported sessions (estimate) or its
 * uses, and a colour on a heat scale from blue (least) over green and yellow
 * to red (most). Built from `usage/map` and `structure/get`. Pure; no DOM.
 */
import type {
  ComponentUsage,
  StructureItem,
  StructureResult,
  UsageMapResult,
} from "@daedalyze/server/protocol";
import {
  buildTree,
  type GKey,
  type Group,
  type GroupKey,
  type Leaf,
  type LeafKey,
  type Tree,
} from "../graph/hierarchy.ts";

/** What the logs say about an item. */
export type ItemStatus =
  /** Used in at least one session. */
  | "used"
  /** Loaded at start, observable, never used: dead weight. */
  | "dead"
  /** Not loaded at start, observable, never used. */
  | "never"
  /** The logs cannot show its use. */
  | "hidden"
  /** Its vendor has no imported session. */
  | "nosessions"
  /** The server sent no use for it. */
  | "unknown";

export interface MapAgent {
  key: string;
  vendor: string;
  agent: string | null;
  nodeId?: string;
  /** Sessions in which it ran (logs). */
  sessions: number;
  /** The config defines it. Logged-only agents are not. */
  inConfig: boolean;
  /** Not in the config because it comes with the vendor's CLI. */
  builtin?: true;
  /** Known tokens at its session start (config); absent for logged-only agents. */
  total?: number;
  unknown?: number;
}

export interface MapItem {
  nodeId: string;
  kind: string;
  name: string;
  vendor: string;
  file?: string;
  tokensAtStart?: number | null;
  /**
   * Tokens one use brings into a context: the whole text, or for a subagent
   * its start context; `null` unknown.
   */
  body: number | null;
  /** Loaded whole at the start of some agent: a use does not load it again. */
  whole: boolean;
  status: ItemStatus;
  uses: number;
  sessions: number;
  partial?: boolean;
}

export interface MapWire {
  agent: string;
  nodeId: string;
  uses: number;
  sessions: number;
  atStart: boolean;
  /** Tokens of the item at this agent's start; `null` unknown; absent when not loaded at start. */
  tokens?: number | null;
}

export interface MapSession {
  /** `vendor/sessionId`, or `more:<vendor>` for the older sessions folded into one node. */
  key: string;
  vendor: string;
  sessionId?: string;
  startedAt?: string;
  /** Sessions folded into this node (`more:` nodes). */
  more?: number;
}

export interface MapUse {
  nodeId: string;
  session: string;
  uses: number;
}

export interface MapModel {
  vendors: string[];
  agents: MapAgent[];
  items: MapItem[];
  wires: MapWire[];
  sessions: MapSession[];
  uses: MapUse[];
}

/** Sessions per vendor drawn as their own node; older ones fold into one. */
export const SESSIONS_PER_VENDOR = 8;

export function statusOf(usage: ComponentUsage | undefined, atStart: boolean): ItemStatus {
  if (!usage) return "unknown";
  if (usage.vendorSessions === 0) return "nosessions";
  if (!usage.observable) return "hidden";
  if (usage.uses === 0) return atStart ? "dead" : "never";
  return "used";
}

export const sessionKey = (vendor: string, sessionId: string) => `${vendor}/${sessionId}`;

export function buildModel(input: {
  map: UsageMapResult;
  structure: StructureResult;
  perVendor?: number;
}): MapModel {
  const { map, structure } = input;
  const perVendor = input.perVendor ?? SESSIONS_PER_VENDOR;
  const vendors = [
    ...new Set([...map.agents.map((a) => a.vendor), ...map.items.map((i) => i.vendor)]),
  ];
  const vendorRank = (v: string) => vendors.indexOf(v);

  const shape = new Map(structure.agents.map((a) => [a.key, a]));
  const agents: MapAgent[] = map.agents
    .map((a) => {
      const s = shape.get(a.key);
      const inConfig = !!s && !s.ghost;
      return {
        key: a.key,
        vendor: a.vendor,
        agent: a.agent,
        ...(a.nodeId ? { nodeId: a.nodeId } : {}),
        sessions: a.sessions,
        inConfig,
        ...(a.builtin ? { builtin: true as const } : {}),
        ...(s && inConfig ? { total: s.total, unknown: s.unknown } : {}),
      };
    })
    .sort(
      (x, y) =>
        vendorRank(x.vendor) - vendorRank(y.vendor) ||
        Number(x.agent !== null) - Number(y.agent !== null) ||
        Number(!x.inConfig) - Number(!y.inConfig) ||
        (x.agent ?? "").localeCompare(y.agent ?? ""),
    );

  // Files and text sizes from the structure; subagents are agents there, items here.
  const file = new Map<string, string>();
  const body = new Map<string, number | null>();
  for (const i of structure.items) {
    file.set(i.nodeId, i.file);
    body.set(i.nodeId, i.tokens);
  }
  // A delegation starts the subagent: one use costs its start context.
  const agentNode = new Map<string, string>();
  for (const a of structure.agents) {
    if (!a.nodeId) continue;
    agentNode.set(a.key, a.nodeId);
    if (a.file) file.set(a.nodeId, a.file);
    body.set(a.nodeId, a.unknown > 0 && a.total === 0 ? null : a.total);
  }
  // Tokens of each item at each agent's start, and the items loaded whole.
  const startTokens = new Map<string, number | null>();
  const whole = new Set<string>();
  for (const l of structure.links) {
    if (!("agent" in l.from)) continue;
    if (l.type !== "loads" && l.type !== "canInvoke" && l.type !== "canDelegate") continue;
    const to = "node" in l.to ? l.to.node : agentNode.get(l.to.agent);
    if (!to) continue;
    if (l.type === "loads" && l.part === "full") whole.add(to);
    if (l.tokens !== undefined) startTokens.set(`${l.from.agent}\u0000${to}`, l.tokens);
  }

  const loadsAtStart = new Set(map.edges.filter((e) => e.atStart).map((e) => e.nodeId));
  const items: MapItem[] = map.items.map((it) => {
    const atStart = it.tokensAtStart !== undefined || loadsAtStart.has(it.nodeId);
    const u = it.usage;
    const f = file.get(it.nodeId);
    return {
      nodeId: it.nodeId,
      kind: it.kind,
      name: it.name,
      vendor: it.vendor,
      ...(f ? { file: f } : {}),
      ...(it.tokensAtStart !== undefined ? { tokensAtStart: it.tokensAtStart } : {}),
      body: body.get(it.nodeId) ?? null,
      whole: whole.has(it.nodeId),
      status: statusOf(u, atStart),
      uses: u?.uses ?? 0,
      sessions: u?.sessions ?? 0,
      ...(u?.partial ? { partial: true } : {}),
    };
  });

  const wires: MapWire[] = map.edges.map((e) => {
    const tokens = startTokens.get(`${e.agent}\u0000${e.nodeId}`);
    return {
      agent: e.agent,
      nodeId: e.nodeId,
      uses: e.uses,
      sessions: e.sessions,
      atStart: !!e.atStart,
      ...(e.atStart && tokens !== undefined ? { tokens } : {}),
    };
  });

  // Sessions: those that used an item, newest first per vendor; older ones fold into one node.
  const seen = new Map<string, MapSession>();
  for (const it of map.items) {
    for (const s of it.usage?.bySession ?? []) {
      const key = sessionKey(s.vendor, s.sessionId);
      if (!seen.has(key)) {
        seen.set(key, {
          key,
          vendor: s.vendor,
          sessionId: s.sessionId,
          ...(s.startedAt ? { startedAt: s.startedAt } : {}),
        });
      }
    }
  }
  const sessions: MapSession[] = [];
  const folded = new Map<string, string>();
  for (const vendor of vendors) {
    const list = [...seen.values()]
      .filter((s) => s.vendor === vendor)
      .sort((x, y) => (y.startedAt ?? "").localeCompare(x.startedAt ?? ""));
    const shown = list.length > perVendor ? list.slice(0, perVendor - 1) : list;
    sessions.push(...shown);
    const rest = list.slice(shown.length);
    if (rest.length > 0) {
      const key = `more:${vendor}`;
      sessions.push({ key, vendor, more: rest.length });
      for (const s of rest) folded.set(s.key, key);
    }
  }

  const useOf = new Map<string, MapUse>();
  for (const it of map.items) {
    for (const s of it.usage?.bySession ?? []) {
      const raw = sessionKey(s.vendor, s.sessionId);
      const session = folded.get(raw) ?? raw;
      const k = `${it.nodeId}\n${session}`;
      const u = useOf.get(k);
      if (u) u.uses += s.uses;
      else useOf.set(k, { nodeId: it.nodeId, session, uses: s.uses });
    }
  }

  return { vendors, agents, items, wires, sessions, uses: [...useOf.values()] };
}

/** The model limited to some vendors and kinds; empty sets keep everything. */
export function filterModel(
  model: MapModel,
  vendors: ReadonlySet<string>,
  kinds: ReadonlySet<string>,
): MapModel {
  const vOk = (v: string) => vendors.size === 0 || vendors.has(v);
  const items = model.items.filter((i) => vOk(i.vendor) && (kinds.size === 0 || kinds.has(i.kind)));
  const ids = new Set(items.map((i) => i.nodeId));
  const uses = model.uses.filter((u) => ids.has(u.nodeId));
  const used = new Set(uses.map((u) => u.session));
  return {
    vendors: model.vendors.filter(vOk),
    agents: model.agents.filter((a) => vOk(a.vendor)),
    items,
    wires: model.wires.filter((w) => ids.has(w.nodeId)),
    sessions: model.sessions.filter((s) => used.has(s.key)),
    uses,
  };
}

// ---------- groups ----------

/**
 * The tree of the components column: the groups of the Structure graph
 * (vendor → kind → folders, plugin members under their plugin).
 * `structure` gives the plugins. Uses and dead weight are the map's: a
 * component carried at any start and never used is dead, also in part.
 */
export function mapTree(
  model: MapModel,
  structure: StructureResult,
  name: (item: MapItem) => string,
): Tree {
  const byId = new Map(model.items.map((i) => [i.nodeId, i]));
  const items: StructureItem[] = model.items.map((i) => ({
    nodeId: i.nodeId,
    kind: i.kind as StructureItem["kind"],
    name: i.name,
    vendor: i.vendor,
    layer: "project",
    load: i.whole ? "always" : "on-invoke",
    file: i.file ?? "",
    tokens: i.body,
  }));
  const tree = buildTree(
    { vendors: model.vendors, agents: [], items, links: structure.links, sessions: {} },
    (s) => {
      const i = byId.get(s.nodeId);
      return i ? name(i) : s.name;
    },
    () => "",
  );
  for (const l of tree.leaves.values()) {
    const i = byId.get(l.key.slice(2));
    if (!i) continue;
    l.uses = i.uses;
    l.status = i.status === "unknown" ? "nosessions" : i.status;
  }
  const count = (key: GroupKey): [uses: number, dead: number] => {
    const g = tree.groups.get(key) as Group;
    g.uses = 0;
    g.dead = 0;
    for (const c of g.children) {
      if (c.startsWith("g:")) {
        const [u, d] = count(c as GroupKey);
        g.uses += u;
        g.dead += d;
      } else {
        const l = tree.leaves.get(c as LeafKey) as Leaf;
        g.uses += l.uses;
        if (l.status === "dead") g.dead += 1;
      }
    }
    return [g.uses, g.dead];
  };
  for (const r of tree.roots) count(r);
  return tree;
}

/** A row of the components column: an open or closed group, or a component. */
export interface Row {
  key: GKey;
  vendor: string;
  depth: number;
  group?: Group;
  leaf?: Leaf;
  /** An open group: a header over its rows, no wires of its own. */
  open?: boolean;
}

/** The rows in tree order: each group, and under an open group its children. */
export function rowsOf(tree: Tree, expanded: ReadonlySet<GroupKey>): Row[] {
  const out: Row[] = [];
  const walk = (key: GKey, depth: number) => {
    if (key.startsWith("g:")) {
      const group = tree.groups.get(key as GroupKey) as Group;
      const open = expanded.has(key as GroupKey);
      out.push({ key, vendor: group.vendor, depth, group, ...(open ? { open } : {}) });
      if (open) for (const c of group.children) walk(c, depth + 1);
    } else {
      const leaf = tree.leaves.get(key as LeafKey) as Leaf;
      out.push({ key, vendor: leaf.vendor, depth, leaf });
    }
  };
  for (const r of tree.roots) walk(r, 0);
  return out;
}

/** The row that carries a component: its own, or the outermost closed group around it. */
export function carrierOf(
  tree: Tree,
  expanded: ReadonlySet<GroupKey>,
  nodeId: string,
): GKey | undefined {
  const leaf = tree.leaves.get(`n:${nodeId}`);
  if (!leaf) return undefined;
  const chain: GroupKey[] = [];
  for (let p: GroupKey | undefined = leaf.parent; p; p = tree.groups.get(p)?.parent)
    chain.unshift(p);
  return chain.find((g) => !expanded.has(g)) ?? leaf.key;
}

// ---------- values and wires between shown nodes ----------

export type Metric = "tokens" | "uses";

/** A wire from an agent to a row. */
export interface LeftWire {
  agent: string;
  row: GKey;
  uses: number;
  /** Loaded at that agent's start. */
  atStart: boolean;
  /** Tokens at that agent's start, summed over the row; `null` some unknown. */
  tokens: number | null | undefined;
  /** Tokens put into that agent's contexts over its sessions (estimate). */
  cost: number;
  /** Every item behind it is dead weight. */
  dead: boolean;
  /** Items behind it. */
  count: number;
}

/** A wire from a row to a session. */
export interface RightWire {
  row: GKey;
  session: string;
  uses: number;
  /** Tokens the uses loaded (estimate). */
  cost: number;
}

export interface Wiring {
  left: LeftWire[];
  right: RightWire[];
  /** Value of each row with wires (metric of the view). */
  value: Map<GKey, number>;
}

/**
 * The wires of the shown rows. A wire's tokens: what the agent carries at its
 * start times the sessions it ran in (at least one, so a harness without
 * logs still shows its weight), plus what each use loads when the item is
 * not in the context whole already (its text). A row's value: the sum of its
 * left wires, or its uses.
 */
export function wiring(
  model: MapModel,
  tree: Tree,
  expanded: ReadonlySet<GroupKey>,
  metric: Metric,
): Wiring {
  const item = new Map(model.items.map((i) => [i.nodeId, i]));
  const runs = new Map(model.agents.map((a) => [a.key, Math.max(a.sessions, 1)]));
  const carrier = new Map<string, GKey | undefined>();
  const rowOf = (nodeId: string) => {
    if (!carrier.has(nodeId)) carrier.set(nodeId, carrierOf(tree, expanded, nodeId));
    return carrier.get(nodeId);
  };
  const perUse = (i: MapItem | undefined) => (i && !i.whole ? (i.body ?? 0) : 0);

  const left = new Map<string, LeftWire>();
  for (const w of model.wires) {
    const row = rowOf(w.nodeId);
    if (!row) continue;
    const i = item.get(w.nodeId);
    const k = `${w.agent}\u0000${row}`;
    let x = left.get(k);
    if (!x) {
      x = {
        agent: w.agent,
        row,
        uses: 0,
        atStart: false,
        tokens: undefined,
        cost: 0,
        dead: true,
        count: 0,
      };
      left.set(k, x);
    }
    x.count += 1;
    x.uses += w.uses;
    if (w.atStart) {
      x.atStart = true;
      if (w.tokens === null || x.tokens === null) x.tokens = null;
      else if (w.tokens !== undefined) x.tokens = (x.tokens ?? 0) + w.tokens;
      x.cost += (w.tokens ?? 0) * (runs.get(w.agent) ?? 1);
    }
    x.cost += w.uses * perUse(i);
    if (!(w.atStart && i?.status === "dead" && w.uses === 0)) x.dead = false;
  }

  const right = new Map<string, RightWire>();
  for (const u of model.uses) {
    const row = rowOf(u.nodeId);
    if (!row) continue;
    const k = `${row}\u0000${u.session}`;
    let x = right.get(k);
    if (!x) {
      x = { row, session: u.session, uses: 0, cost: 0 };
      right.set(k, x);
    }
    x.uses += u.uses;
    x.cost += u.uses * perUse(item.get(u.nodeId));
  }

  const value = new Map<GKey, number>();
  const add = (row: GKey, v: number) => value.set(row, (value.get(row) ?? 0) + v);
  if (metric === "tokens") for (const x of left.values()) add(x.row, x.cost);
  else {
    for (const i of model.items) {
      const row = rowOf(i.nodeId);
      if (row) add(row, i.uses);
    }
  }
  return { left: [...left.values()], right: [...right.values()], value };
}

/** The value of a wire in the metric of the view. */
export const wireValue = (w: { cost: number; uses: number }, metric: Metric) =>
  metric === "tokens" ? w.cost : w.uses;

// ---------- heat ----------

/** The heat scale: blue, green, yellow, red. */
export const HEAT = ["#3b82f6", "#22c55e", "#eab308", "#ef4444"] as const;
const RGB = HEAT.map((h) => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16)));

/** Where `value` sits between nothing and `max`, on a log scale: 0..1. */
export function heatOf(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(Math.log1p(value) / Math.log1p(max), 1);
}

/** The colour of a heat in 0..1. */
export function heatColor(t: number): string {
  const x = Math.min(Math.max(t, 0), 1) * (RGB.length - 1);
  const i = Math.min(Math.floor(x), RGB.length - 2);
  const f = x - i;
  const a = RGB[i] as number[];
  const b = RGB[i + 1] as number[];
  const c = a.map((v, k) => Math.round(v + ((b[k] as number) - v) * f));
  return `rgb(${c.join(" ")})`;
}

// ---------- layout ----------

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MapLayout {
  width: number;
  height: number;
  /** Left edges and widths of the three columns. */
  cols: { agents: [number, number]; items: [number, number]; sessions: [number, number] };
  agents: Map<string, Box>;
  rows: Map<GKey, Box>;
  sessions: Map<string, Box>;
  /** Vertical bands of the vendors: top and height. */
  bands: { vendor: string; y: number; h: number }[];
}

export const ROW = { item: 32, agent: 58, session: 34 };
export const NODE_H = { item: 26, agent: 46, session: 26 };
/** Indent of a row per level of the tree. */
export const INDENT = 14;
const TOP = 44;
/** Room above each band for its vendor name, when there are several. */
const BAND_HEAD = 18;
const BAND_GAP = 22;
const BOTTOM = 18;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/**
 * Positions of every node for a map `width` px wide: agents at the left, the
 * rows of components in the middle, sessions at the right; each vendor gets
 * a band, agents and sessions are centred in it.
 */
export function layoutMap(
  model: MapModel,
  rows: readonly Row[],
  wires: Wiring,
  width: number,
): MapLayout {
  const W = Math.max(width, 640);
  const aw = Math.round(clamp(W * 0.17, 172, 230));
  const iw = Math.round(clamp(W * 0.32, 250, 400));
  const sw = Math.round(clamp(W * 0.16, 136, 210));
  const ix = Math.round((W - iw) / 2);
  const sx = W - sw;
  const agents = new Map<string, Box>();
  const rowBoxes = new Map<GKey, Box>();
  const sessions = new Map<string, Box>();
  const bands: MapLayout["bands"] = [];
  const named = model.vendors.length > 1;
  let y = TOP + (named ? BAND_HEAD : 0);
  for (const vendor of model.vendors) {
    const va = model.agents.filter((a) => a.vendor === vendor);
    const vr = rows.filter((r) => r.vendor === vendor);
    const vs = model.sessions.filter((s) => s.vendor === vendor);
    if (va.length + vr.length + vs.length === 0) continue;
    const h = Math.max(vr.length * ROW.item, va.length * ROW.agent, vs.length * ROW.session);
    const top = y + (h - vr.length * ROW.item) / 2;
    vr.forEach((r, k) => {
      const indent = r.depth * INDENT;
      rowBoxes.set(r.key, {
        x: ix + indent,
        y: top + k * ROW.item + (ROW.item - NODE_H.item) / 2,
        w: iw - indent,
        h: NODE_H.item,
      });
    });
    const start = y + (h - va.length * ROW.agent) / 2;
    va.forEach((a, k) => {
      agents.set(a.key, {
        x: 0,
        y: start + k * ROW.agent + (ROW.agent - NODE_H.agent) / 2,
        w: aw,
        h: NODE_H.agent,
      });
    });
    placeSessions(vs, wires, rowBoxes, { y, h, x: sx, w: sw }, sessions);
    bands.push({ vendor, y, h });
    y += h + BAND_GAP + (named ? BAND_HEAD : 0);
  }
  return {
    width: W,
    height: Math.max(y - BAND_GAP - (named ? BAND_HEAD : 0) + BOTTOM, TOP + 60),
    cols: { agents: [0, aw], items: [ix, iw], sessions: [sx, sw] },
    agents,
    rows: rowBoxes,
    sessions,
    bands,
  };
}

/**
 * Sessions of one vendor band: spread over evenly spaced slots across the
 * band, in the order of the mean height of the rows each one used, so each
 * session sits near its rows and the wires fan out.
 */
function placeSessions(
  list: readonly MapSession[],
  wires: Wiring,
  rows: ReadonlyMap<GKey, Box>,
  band: { y: number; h: number; x: number; w: number },
  out: Map<string, Box>,
) {
  const mid = (s: MapSession) => {
    const ys = wires.right
      .filter((u) => u.session === s.key)
      .flatMap((u) => {
        const b = rows.get(u.row);
        return b ? [b.y + b.h / 2] : [];
      });
    return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : band.y + band.h / 2;
  };
  const order = list
    .map((s, k) => ({ s, k, m: mid(s) }))
    .sort((a, b) => a.m - b.m || a.k - b.k)
    .map((x) => x.s);
  const slot = Math.max(band.h / Math.max(order.length, 1), ROW.session);
  const top = band.y + (band.h - slot * order.length) / 2;
  order.forEach((s, k) => {
    const y = top + slot * (k + 0.5) - NODE_H.session / 2;
    out.set(s.key, { x: band.x, y, w: band.w, h: NODE_H.session });
  });
}

/** A horizontal S-curve from (x1, y1) to (x2, y2). */
export function curve(x1: number, y1: number, x2: number, y2: number): string {
  const mx = (x1 + x2) / 2;
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
}

/** Stroke width of a wire at heat `t`: 1.2 to 6. */
export const heatWidth = (t: number): number => 1.2 + t * 4.8;

/** Node keys of the map: `a:` agent, `r:` row (a group or a component), `s:` session. */
export type NodeKey = `a:${string}` | `r:${GKey}` | `s:${string}`;

/** The nodes linked to `key` by one wire, `key` included. */
export function neighbours(wires: Wiring, key: NodeKey): Set<NodeKey> {
  const out = new Set<NodeKey>([key]);
  const id = key.slice(2);
  if (key.startsWith("a:")) {
    for (const w of wires.left) if (w.agent === id) out.add(`r:${w.row}`);
  } else if (key.startsWith("r:")) {
    for (const w of wires.left) if (w.row === id) out.add(`a:${w.agent}`);
    for (const u of wires.right) if (u.row === id) out.add(`s:${u.session}`);
  } else {
    for (const u of wires.right) if (u.session === id) out.add(`r:${u.row}`);
  }
  return out;
}
