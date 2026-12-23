/**
 * A small force layout for the graph (the Obsidian look): nodes repel each
 * other, links pull like springs, siblings of one group gather around their
 * centre, everything drifts gently to the origin, and nodes never overlap.
 * Positions live in a map that outlives the shown set, so expanding or
 * collapsing a group moves only what changed. Deterministic: start
 * positions come from a hash of the key. Pure; no DOM.
 */

export interface SimNode {
  key: string;
  /** Group the node belongs to among the shown ones; siblings gather. */
  cluster?: string;
  /** The groups around that one, nearest first; they hold together more loosely. */
  outer?: string[];
  r: number;
  /** Half the width of the label under the node: labels keep apart too. */
  hw?: number;
  /** Height of that label, when it has more than one line. */
  lh?: number;
  /** Radius of what stands around the circle; others keep out of it. */
  halo?: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Held by the pointer: does not move. */
  fixed?: boolean;
}

export interface SimLink {
  source: string;
  target: string;
  /** 0..1: how hard the spring pulls. */
  strength: number;
}

/** Height of the label under a node. */
export const LABEL_H = 20;

/** A number in [0, 1) from a string, the same every time. */
export function hash01(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

/** A start position near `around`, spread by the key. */
export function seed(key: string, around: { x: number; y: number }, spread: number) {
  const angle = hash01(key) * Math.PI * 2;
  const dist = spread * (0.35 + 0.65 * hash01(`${key}#r`));
  return { x: around.x + Math.cos(angle) * dist, y: around.y + Math.sin(angle) * dist };
}

/** The outermost group around a node. */
const rootOf = (n: SimNode) => n.outer?.at(-1) ?? n.cluster;

export class Simulation {
  nodes: SimNode[] = [];
  links: SimLink[] = [];
  alpha = 1;
  /** Width by height of the area to fill. */
  aspect = 1;
  private byKey = new Map<string, SimNode>();

  set(nodes: SimNode[], links: SimLink[]) {
    this.nodes = nodes;
    this.byKey = new Map(nodes.map((n) => [n.key, n]));
    this.links = links.filter((l) => this.byKey.has(l.source) && this.byKey.has(l.target));
  }

  get(key: string): SimNode | undefined {
    return this.byKey.get(key);
  }

  /** Wakes the layout up after a change; `alpha` 1 is a full restart. */
  reheat(alpha = 0.6) {
    this.alpha = Math.max(this.alpha, alpha);
  }

  get running(): boolean {
    return this.alpha > 0.004;
  }

  /** One step. */
  tick() {
    const { nodes } = this;
    const alpha = this.alpha;
    const n = nodes.length;
    // Repulsion between every pair.
    for (let i = 0; i < n; i++) {
      const a = nodes[i] as SimNode;
      for (let j = i + 1; j < n; j++) {
        const b = nodes[j] as SimNode;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1e-6) {
          dx = (hash01(a.key + b.key) - 0.5) * 0.1;
          dy = (hash01(b.key + a.key) - 0.5) * 0.1;
          d2 = dx * dx + dy * dy;
        }
        // Bigger nodes push harder, and nodes of other groups harder still
        // (less so within one enclosing group); the push fades with the
        // square of the distance.
        const apart =
          a.cluster === b.cluster ? 1 : a.outer?.some((g) => b.outer?.includes(g)) ? 1.3 : 1.6;
        const charge = (-260 - 6 * (a.r + b.r)) * apart * alpha;
        const f = charge / Math.max(d2, 64);
        a.vx += dx * f;
        a.vy += dy * f;
        b.vx -= dx * f;
        b.vy -= dy * f;
      }
    }
    // Springs.
    for (const l of this.links) {
      const a = this.byKey.get(l.source) as SimNode;
      const b = this.byKey.get(l.target) as SimNode;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const rest = 70 + a.r + b.r;
      // A link across groups pulls less, and one across vendors hardly, so
      // that groups stay apart and round.
      const across = a.cluster === b.cluster ? 1 : rootOf(a) === rootOf(b) ? 0.3 : 0.06;
      const f = ((d - rest) / d) * l.strength * across * alpha * 0.5;
      a.vx += dx * f;
      a.vy += dy * f;
      b.vx -= dx * f;
      b.vy -= dy * f;
    }
    // Siblings gather around the centre of their group, and more loosely
    // around the centres of the groups that enclose it.
    const centres = new Map<string, { x: number; y: number; n: number }>();
    const groupsOf = (node: SimNode) => (node.cluster ? [node.cluster, ...(node.outer ?? [])] : []);
    for (const node of nodes) {
      for (const key of groupsOf(node)) {
        const c = centres.get(key) ?? { x: 0, y: 0, n: 0 };
        c.x += node.x;
        c.y += node.y;
        c.n += 1;
        centres.set(key, c);
      }
    }
    for (const node of nodes) {
      groupsOf(node).forEach((key, level) => {
        const c = centres.get(key);
        if (!c || c.n < 2) return;
        const pull = (level === 0 ? 0.16 : 0.08 / level) * alpha;
        node.vx += (c.x / c.n - node.x) * pull;
        node.vy += (c.y / c.n - node.y) * pull;
      });
      // Gentle pull to the origin keeps loose parts in view; harder up and
      // down on a wide canvas, so that the layout takes its shape.
      node.vx -= (node.x * 0.05 * alpha) / this.aspect;
      node.vy -= node.y * 0.05 * alpha * this.aspect;
    }
    for (const node of nodes) {
      if (node.fixed) {
        node.vx = 0;
        node.vy = 0;
        continue;
      }
      node.vx *= 0.6;
      node.vy *= 0.6;
      node.x += node.vx;
      node.y += node.vy;
    }
    this.part();
    this.partGroups();
    this.alpha *= 0.985;
  }

  /**
   * Moves nodes that overlap apart: the circles, and the boxes around them
   * with their labels along the shorter way.
   */
  private part() {
    const { nodes } = this;
    const move = (a: SimNode, b: SimNode, x: number, y: number) => {
      const share = a.fixed || b.fixed ? 0.7 : 0.35;
      if (!a.fixed) {
        a.x -= x * share;
        a.y -= y * share;
      }
      if (!b.fixed) {
        b.x += x * share;
        b.y += y * share;
      }
    };
    // Out of a halo a node keeps with half its label too.
    const room = (n: SimNode, other: SimNode) =>
      n.halo ?? (other.halo === undefined ? n.r : Math.max(n.r, (n.hw ?? 0) * 0.6));
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i] as SimNode;
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j] as SimNode;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1e-3;
        const min = room(a, b) + room(b, a) + 12;
        if (d < min) move(a, b, (dx / d) * (min - d), (dy / d) * (min - d));
        if (!a.hw || !b.hw) continue;
        const ox = Math.max(a.r, a.hw) + Math.max(b.r, b.hw) + 8 - Math.abs(dx);
        const upper = a.y < b.y ? a : b;
        const oy = a.r + b.r + (upper.lh ?? LABEL_H) + 6 - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue;
        if (ox < oy) move(a, b, dx < 0 ? -ox : ox, 0);
        else move(a, b, 0, dy < 0 ? -oy : oy);
      }
    }
  }

  /**
   * Moves whole groups apart, so that their areas do not cross: every group
   * is a circle around its nodes, and keeps clear of the other groups and
   * the loose nodes in the same enclosing group.
   */
  private partGroups() {
    interface Body {
      nodes: SimNode[];
      x: number;
      y: number;
      r: number;
    }
    const groups = new Map<string, { nodes: SimNode[]; parent: string }>();
    const loose = new Map<string, SimNode[]>();
    for (const n of this.nodes) {
      const chain = n.cluster ? [n.cluster, ...(n.outer ?? [])] : [];
      chain.forEach((key, i) => {
        const g = groups.get(key);
        if (g) g.nodes.push(n);
        else groups.set(key, { nodes: [n], parent: chain[i + 1] ?? "" });
      });
      const home = chain[0] ?? "";
      const list = loose.get(home);
      if (list) list.push(n);
      else loose.set(home, [n]);
    }
    const body = (nodes: SimNode[], pad: number): Body => {
      const x = nodes.reduce((a, n) => a + n.x, 0) / nodes.length;
      const y = nodes.reduce((a, n) => a + n.y, 0) / nodes.length;
      const reach = (n: SimNode) => Math.hypot(n.x - x, n.y - y) + Math.max(n.r, (n.hw ?? 0) * 0.7);
      return { nodes, x, y, r: Math.max(...nodes.map(reach)) + pad };
    };
    const siblings = new Map<string, Body[]>();
    for (const g of groups.values()) {
      const list = siblings.get(g.parent) ?? [];
      list.push(body(g.nodes, 22));
      siblings.set(g.parent, list);
    }
    const shift = (b: Body, x: number, y: number) => {
      b.x += x;
      b.y += y;
      for (const n of b.nodes) {
        if (n.fixed) continue;
        n.x += x;
        n.y += y;
      }
    };
    for (const [parent, list] of siblings) {
      const singles = (loose.get(parent) ?? []).map((n) => body([n], 6));
      const all = [...list, ...singles];
      for (let i = 0; i < list.length; i++) {
        const a = list[i] as Body;
        for (let j = i + 1; j < all.length; j++) {
          const b = all[j] as Body;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.hypot(dx, dy) || 1e-3;
          const over = a.r + b.r - d;
          if (over <= 0) continue;
          // The smaller one gives way.
          const share = b.nodes.length / (a.nodes.length + b.nodes.length);
          const push = (over * 0.3) / d;
          shift(a, -dx * push * share, -dy * push * share);
          shift(b, dx * push * (1 - share), dy * push * (1 - share));
        }
      }
    }
  }

  /** Steps until the layout settles or `max` steps passed. */
  settle(max = 300) {
    for (let i = 0; i < max && this.running; i++) this.tick();
  }
}
