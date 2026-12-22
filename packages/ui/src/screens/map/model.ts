/**
 * The Usage map as data and as a three-column layout: agents → items →
 * sessions. Built from `usage/map` (agents, items, agent → item edges),
 * `context/list` and `context/get` (tokens at each agent's start) and
 * `component/get` (use per session, whether the logs can show the use).
 * Pure; no DOM.
 */
import type {
  ComponentResult,
  ContextResult,
  ContextSummary,
  UsageMapResult,
} from "@daedalyze/server/protocol";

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
  /** `component/get` has not answered (yet). */
  | "unknown";

export interface MapAgent {
  key: string;
  vendor: string;
  agent: string | null;
  nodeId?: string;
  /** Sessions in which it ran (logs). */
  sessions: number;
  /** In `context/list`: the config defines it. Logged-only agents are not. */
  inConfig: boolean;
  /** Known tokens at its session start (config); absent for logged-only agents. */
  total?: number;
  unknown?: number;
}

export interface MapItem {
  nodeId: string;
  kind: string;
  name: string;
  vendor: string;
  tokensAtStart?: number | null;
  /** Tokens of the whole text; `null` unknown; absent while loading. */
  body?: number | null;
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
  /** Tokens of the item at this agent's start; `null` unknown; absent when not known. */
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

const KIND_ORDER = ["instruction", "agent", "skill", "command", "mcpServer", "hook", "plugin"];
const kindRank = (k: string) => {
  const i = KIND_ORDER.indexOf(k);
  return i < 0 ? 99 : i;
};

export function statusOf(
  usage: ComponentResult["usage"] | undefined,
  atStart: boolean,
): ItemStatus {
  if (!usage) return "unknown";
  if (usage.vendorSessions === 0) return "nosessions";
  if (!usage.observable) return "hidden";
  if (usage.uses === 0) return atStart ? "dead" : "never";
  return "used";
}

export const sessionKey = (vendor: string, sessionId: string) => `${vendor}/${sessionId}`;

export function buildModel(input: {
  map: UsageMapResult;
  contexts: readonly ContextSummary[];
  /** `context/get` of the agents of `contexts`, where answered. */
  reports: readonly (ContextResult | undefined)[];
  /** `component/get` by node id, where answered. */
  components: ReadonlyMap<string, ComponentResult>;
  perVendor?: number;
}): MapModel {
  const { map, contexts, reports, components } = input;
  const perVendor = input.perVendor ?? SESSIONS_PER_VENDOR;
  const vendors = [
    ...new Set([...map.agents.map((a) => a.vendor), ...map.items.map((i) => i.vendor)]),
  ];
  const vendorRank = (v: string) => vendors.indexOf(v);

  const summaryOf = (vendor: string, agent: string | null) =>
    contexts.find((c) => c.vendor === vendor && c.agent === agent);
  const agents: MapAgent[] = map.agents
    .map((a) => {
      const s = summaryOf(a.vendor, a.agent);
      return {
        key: a.key,
        vendor: a.vendor,
        agent: a.agent,
        ...(a.nodeId ? { nodeId: a.nodeId } : {}),
        sessions: a.sessions,
        inConfig: !!s,
        ...(s ? { total: s.total, unknown: s.unknown } : {}),
      };
    })
    .sort(
      (x, y) =>
        vendorRank(x.vendor) - vendorRank(y.vendor) ||
        Number(x.agent !== null) - Number(y.agent !== null) ||
        Number(!x.inConfig) - Number(!y.inConfig) ||
        (x.agent ?? "").localeCompare(y.agent ?? ""),
    );

  const startTokens = new Map<string, Map<string, number | null>>();
  for (const r of reports) {
    if (!r) continue;
    const agent = agents.find((a) => a.vendor === r.vendor && a.agent === r.agent);
    if (!agent) continue;
    startTokens.set(agent.key, new Map(r.report.lines.map((l) => [l.nodeId, l.tokens])));
  }

  const loadsAtStart = new Set(map.edges.filter((e) => e.atStart).map((e) => e.nodeId));
  const items: MapItem[] = map.items
    .map((it) => {
      const c = components.get(it.nodeId);
      const atStart = it.tokensAtStart !== undefined || loadsAtStart.has(it.nodeId);
      return {
        nodeId: it.nodeId,
        kind: it.kind,
        name: it.name,
        vendor: it.vendor,
        ...(it.tokensAtStart !== undefined ? { tokensAtStart: it.tokensAtStart } : {}),
        ...(c ? { body: c.bodyTokens } : {}),
        status: statusOf(c?.usage, atStart),
        uses: c?.usage.uses ?? 0,
        sessions: c?.usage.sessions ?? 0,
        ...(c?.usage.partial ? { partial: true } : {}),
      };
    })
    .sort(
      (x, y) =>
        vendorRank(x.vendor) - vendorRank(y.vendor) ||
        kindRank(x.kind) - kindRank(y.kind) ||
        (y.tokensAtStart ?? -1) - (x.tokensAtStart ?? -1) ||
        x.name.localeCompare(y.name),
    );

  const wires: MapWire[] = map.edges.map((e) => {
    const tokens = startTokens.get(e.agent)?.get(e.nodeId);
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
  for (const it of items) {
    for (const s of components.get(it.nodeId)?.usage.bySession ?? []) {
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
  for (const it of items) {
    for (const s of components.get(it.nodeId)?.usage.bySession ?? []) {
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
  items: Map<string, Box>;
  sessions: Map<string, Box>;
  /** Vertical bands of the vendors: top and height. */
  bands: { vendor: string; y: number; h: number }[];
}

export const ROW = { item: 34, agent: 58, session: 34 };
export const NODE_H = { item: 26, agent: 46, session: 26 };
const TOP = 44;
const BAND_GAP = 22;
const BOTTOM = 18;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/**
 * Positions of every node for a map `width` px wide: agents at the left,
 * items in the middle, sessions at the right; each vendor gets a band, each
 * column is centred in it.
 */
export function layoutMap(model: MapModel, width: number): MapLayout {
  const W = Math.max(width, 640);
  const aw = Math.round(clamp(W * 0.17, 172, 230));
  const iw = Math.round(clamp(W * 0.27, 210, 340));
  const sw = Math.round(clamp(W * 0.16, 136, 210));
  const ix = Math.round((W - iw) / 2);
  const sx = W - sw;
  const agents = new Map<string, Box>();
  const items = new Map<string, Box>();
  const sessions = new Map<string, Box>();
  const bands: MapLayout["bands"] = [];
  let y = TOP;
  for (const vendor of model.vendors) {
    const va = model.agents.filter((a) => a.vendor === vendor);
    const vi = model.items.filter((i) => i.vendor === vendor);
    const vs = model.sessions.filter((s) => s.vendor === vendor);
    if (va.length + vi.length + vs.length === 0) continue;
    const h = Math.max(vi.length * ROW.item, va.length * ROW.agent, vs.length * ROW.session);
    const place = <T>(
      list: T[],
      row: number,
      nodeH: number,
      x: number,
      w: number,
      out: Map<string, Box>,
      key: (t: T) => string,
    ) => {
      const start = y + (h - list.length * row) / 2;
      list.forEach((t, k) => {
        out.set(key(t), { x, y: start + k * row + (row - nodeH) / 2, w, h: nodeH });
      });
    };
    place(va, ROW.agent, NODE_H.agent, 0, aw, agents, (a) => a.key);
    place(vi, ROW.item, NODE_H.item, ix, iw, items, (i) => i.nodeId);
    placeSessions(model, vs, items, { y, h, x: sx, w: sw }, sessions);
    bands.push({ vendor, y, h });
    y += h + BAND_GAP;
  }
  return {
    width: W,
    height: Math.max(y - BAND_GAP + BOTTOM, TOP + 60),
    cols: { agents: [0, aw], items: [ix, iw], sessions: [sx, sw] },
    agents,
    items,
    sessions,
    bands,
  };
}

/**
 * Sessions of one vendor band: spread over evenly spaced slots across the
 * band, in the order of the mean height of the items each one used, so each
 * session sits near its items and the wires fan out instead of meeting in
 * one point.
 */
function placeSessions(
  model: MapModel,
  list: readonly MapSession[],
  items: ReadonlyMap<string, Box>,
  band: { y: number; h: number; x: number; w: number },
  out: Map<string, Box>,
) {
  const mid = (s: MapSession) => {
    const ys = model.uses
      .filter((u) => u.session === s.key)
      .flatMap((u) => {
        const b = items.get(u.nodeId);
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

/** Stroke width of a wire that carries `uses` uses: 1.2 for none, up to 7. */
export const wireWidth = (uses: number): number =>
  uses <= 0 ? 1.2 : Math.min(1.6 + Math.log2(uses + 1) * 1.3, 7);

/**
 * Stroke width of a wire that carries an item into an agent's start context:
 * grows with the tokens, from 1 to 7; 1.5 when the size is unknown.
 */
export const carryWidth = (tokens: number | null | undefined): number =>
  tokens == null ? 1.5 : Math.min(1 + Math.log10(tokens + 1) * 1.4, 7);

/** Node keys of the map: `a:` agent, `i:` item, `s:` session. */
export type NodeKey = `a:${string}` | `i:${string}` | `s:${string}`;

/** The nodes linked to `key` by one wire, `key` included. */
export function neighbours(model: MapModel, key: NodeKey): Set<NodeKey> {
  const out = new Set<NodeKey>([key]);
  const id = key.slice(2);
  if (key.startsWith("a:")) {
    for (const w of model.wires) if (w.agent === id) out.add(`i:${w.nodeId}`);
  } else if (key.startsWith("i:")) {
    for (const w of model.wires) if (w.nodeId === id) out.add(`a:${w.agent}`);
    for (const u of model.uses) if (u.nodeId === id) out.add(`s:${u.session}`);
  } else {
    for (const u of model.uses) if (u.session === id) out.add(`i:${u.nodeId}`);
  }
  return out;
}
