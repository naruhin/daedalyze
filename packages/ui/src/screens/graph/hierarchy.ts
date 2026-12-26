/**
 * The harness graph as a tree of groups: vendor → kind → folders → leaves
 * (an agent with its own context, or a component). The screen shows a
 * frontier of that tree: a collapsed group stands for everything under it,
 * and the links of its members are summed into one line per pair of shown
 * nodes. Pure; no DOM.
 */
import type {
  StructureAgent,
  StructureItem,
  StructureLink,
  StructureLinkType,
  StructureResult,
} from "@daedalyze/server/protocol";
import { kindLabel, vendorLabel } from "../../labels.ts";
import { type Relation, relationOf } from "./links.ts";

/** Leaf keys: `a:` agent with its own context (or one only the logs know), `n:` component. */
export type LeafKey = `a:${string}` | `n:${string}`;
/** Group keys: `g:` and the path of names from the root. */
export type GroupKey = `g:${string}`;
export type GKey = LeafKey | GroupKey;

export const endKey = (end: { agent: string } | { node: string }): LeafKey =>
  "agent" in end ? `a:${end.agent}` : `n:${end.node}`;

/** What the logs say about a component. */
export type UseStatus = "used" | "dead" | "never" | "hidden" | "nosessions";

export interface Leaf {
  key: LeafKey;
  kind: string;
  vendor: string;
  name: string;
  /** Repo-relative file; agents without a node have none. */
  file?: string;
  agent?: StructureAgent;
  item?: StructureItem;
  /** Tokens of its text, or of an agent's start context. */
  tokens: number;
  /** Uses of a component in the imported sessions; sessions an agent ran in. */
  uses: number;
  status?: UseStatus;
  parent: GroupKey;
}

export interface Group {
  key: GroupKey;
  /** `vendor`, `kind` or `folder`. */
  level: "vendor" | "kind" | "folder";
  name: string;
  vendor: string;
  /** The kind of a kind group and of the folders under it. */
  kind?: string;
  parent?: GroupKey;
  /** Child groups and leaves, groups first. */
  children: GKey[];
  /** Leaves under it, at any depth. */
  leaves: number;
  tokens: number;
  /** Uses of the components under it in the imported sessions. */
  uses: number;
  /** Sessions the agents under it ran in, summed. */
  runs: number;
  dead: number;
}

export interface Tree {
  roots: GroupKey[];
  groups: Map<GroupKey, Group>;
  leaves: Map<LeafKey, Leaf>;
  links: StructureLink[];
}

const KIND_ORDER = [
  "agent",
  "command",
  "skill",
  "instruction",
  "document",
  "mcpServer",
  "tool",
  "hook",
  "permission",
  "plugin",
];
const kindRank = (k: string) => {
  const i = KIND_ORDER.indexOf(k);
  return i < 0 ? 99 : i;
};

/** A kind group with at most this many leaves shows them without folders. */
const FLAT_UP_TO = 6;

export function statusOf(item: StructureItem, loadedWhole: boolean): UseStatus {
  const u = item.usage;
  if (!u) return "nosessions";
  if (!u.observable || u.uses === null) return "hidden";
  if (u.uses === 0) return loadedWhole ? "dead" : "never";
  return "used";
}

/** Items loaded whole at the start of some agent. */
export function loadedWhole(s: StructureResult): Set<string> {
  const out = new Set<string>();
  for (const l of s.links) {
    if (l.type === "loads" && l.part === "full" && "node" in l.to) out.add(l.to.node);
  }
  return out;
}

const dirOf = (file: string) => {
  const at = file.lastIndexOf("/");
  return at < 0 ? "" : file.slice(0, at);
};

/**
 * Builds the tree. Agents of the config and of the logs go to the Agents
 * group of their vendor; a component that a plugin contains goes under that
 * plugin's name inside its kind; the rest follow their folders, from the
 * deepest folder all files of the group share. A folder with one leaf is
 * that leaf; a folder with one subfolder and nothing else merges with it.
 * `displayName` turns a component into the text shown for it.
 */
export function buildTree(
  s: StructureResult,
  displayName: (item: StructureItem) => string,
  agentName: (agent: StructureAgent) => string,
): Tree {
  const whole = loadedWhole(s);
  const leaves = new Map<LeafKey, Leaf>();
  const groups = new Map<GroupKey, Group>();
  const roots: GroupKey[] = [];

  const plugins = new Map<LeafKey, string>();
  const pluginName = new Map(
    s.items.filter((i) => i.kind === "plugin").map((i) => [i.nodeId, i.name.replace(/@.*$/, "")]),
  );
  for (const l of s.links) {
    if (l.type === "contains" && "node" in l.from && pluginName.has(l.from.node)) {
      plugins.set(endKey(l.to), pluginName.get(l.from.node) as string);
    }
  }

  const group = (
    key: GroupKey,
    init: Omit<Group, "key" | "children" | "leaves" | "tokens" | "uses" | "runs" | "dead">,
  ): Group => {
    let g = groups.get(key);
    if (!g) {
      g = { key, ...init, children: [], leaves: 0, tokens: 0, uses: 0, runs: 0, dead: 0 };
      groups.set(key, g);
      if (init.parent) groups.get(init.parent)?.children.push(key);
      else roots.push(key);
    }
    return g;
  };

  // Leaves by vendor and kind first, then folders inside each kind.
  const byKind = new Map<string, Leaf[]>();
  const add = (leaf: Omit<Leaf, "parent">) => {
    const k = `${leaf.vendor}\u0000${leaf.kind}`;
    byKind.set(k, [...(byKind.get(k) ?? []), { ...leaf, parent: "g:" }]);
  };
  for (const a of s.agents) {
    add({
      key: `a:${a.key}`,
      kind: "agent",
      vendor: a.vendor,
      name: agentName(a),
      ...(a.file ? { file: a.file } : {}),
      agent: a,
      tokens: a.total,
      uses: a.sessions ?? 0,
    });
  }
  for (const i of s.items) {
    const status = statusOf(i, whole.has(i.nodeId));
    add({
      key: `n:${i.nodeId}`,
      kind: i.kind,
      vendor: i.vendor,
      name: displayName(i),
      file: i.file,
      item: i,
      tokens: i.tokens ?? 0,
      uses: i.usage?.uses ?? 0,
      status,
    });
  }

  const vendors = [...new Set([...byKind.keys()].map((k) => k.split("\u0000")[0] as string))];
  vendors.sort((a, b) => a.localeCompare(b));
  for (const vendor of vendors) {
    const vKey: GroupKey = `g:${vendor}`;
    group(vKey, { level: "vendor", name: vendor, vendor });
    const kinds = [...byKind.keys()]
      .filter((k) => k.startsWith(`${vendor}\u0000`))
      .map((k) => k.split("\u0000")[1] as string)
      .sort((a, b) => kindRank(a) - kindRank(b) || a.localeCompare(b));
    for (const kind of kinds) {
      const list = (byKind.get(`${vendor}\u0000${kind}`) ?? []).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      const kKey: GroupKey = `g:${vendor}/${kind}`;
      group(kKey, { level: "kind", name: kind, vendor, kind, parent: vKey });
      placeInFolders(list, kKey, vendor, kind, plugins, group, leaves);
    }
  }

  // Totals bottom-up.
  const total = (key: GroupKey): Group => {
    const g = groups.get(key) as Group;
    for (const child of g.children) {
      if (child.startsWith("g:")) {
        const c = total(child as GroupKey);
        g.leaves += c.leaves;
        g.tokens += c.tokens;
        g.uses += c.uses;
        g.runs += c.runs;
        g.dead += c.dead;
      } else {
        const l = leaves.get(child as LeafKey) as Leaf;
        g.leaves += 1;
        g.tokens += l.tokens;
        if (l.agent) g.runs += l.uses;
        else g.uses += l.uses;
        if (l.status === "dead") g.dead += 1;
      }
    }
    // Kinds keep their order; inside a kind, folders first, then leaves; each by name.
    if (g.level === "vendor") return g;
    const nameOf = (k: GKey) =>
      k.startsWith("g:")
        ? (groups.get(k as GroupKey)?.name ?? "")
        : (leaves.get(k as LeafKey)?.name ?? "");
    g.children.sort(
      (a, b) =>
        Number(!a.startsWith("g:")) - Number(!b.startsWith("g:")) ||
        nameOf(a).localeCompare(nameOf(b)),
    );
    return g;
  };
  for (const r of roots) total(r);
  return { roots, groups, leaves, links: s.links };
}

type GroupMaker = (
  key: GroupKey,
  init: Omit<Group, "key" | "children" | "leaves" | "tokens" | "uses" | "runs" | "dead">,
) => Group;

function placeInFolders(
  list: Leaf[],
  kindKey: GroupKey,
  vendor: string,
  kind: string,
  plugins: ReadonlyMap<LeafKey, string>,
  group: GroupMaker,
  leaves: Map<LeafKey, Leaf>,
) {
  const put = (leaf: Leaf, parent: GroupKey) => {
    leaf.parent = parent;
    leaves.set(leaf.key, leaf);
    group(parent, { level: "folder", name: "", vendor }).children.push(leaf.key);
  };
  if (list.length <= FLAT_UP_TO) {
    for (const leaf of list) put(leaf, kindKey);
    return;
  }
  // Folder path of each leaf: a plugin's name, else its directory below the shared prefix.
  const own = list.filter((l) => !plugins.has(l.key));
  const dirs = own.map((l) =>
    dirOf(l.file ?? "")
      .split("/")
      .filter(Boolean),
  );
  const shared: string[] = [];
  if (dirs.length > 0) {
    for (let i = 0; ; i++) {
      const part = dirs[0]?.[i];
      if (part === undefined || !dirs.every((d) => d[i] === part)) break;
      shared.push(part);
    }
  }
  const pathOf = (leaf: Leaf): string[] => {
    const plugin = plugins.get(leaf.key);
    if (plugin) return [`plugin ${plugin}`];
    return dirOf(leaf.file ?? "")
      .split("/")
      .filter(Boolean)
      .slice(shared.length);
  };

  // A trie of folders, then compressed.
  interface Node {
    name: string;
    folders: Map<string, Node>;
    leaves: Leaf[];
  }
  const root: Node = { name: "", folders: new Map(), leaves: [] };
  for (const leaf of list) {
    let at = root;
    for (const part of pathOf(leaf)) {
      let next = at.folders.get(part);
      if (!next) {
        next = { name: part, folders: new Map(), leaves: [] };
        at.folders.set(part, next);
      }
      at = next;
    }
    at.leaves.push(leaf);
  }
  const count = (n: Node): number =>
    n.leaves.length + [...n.folders.values()].reduce((s, f) => s + count(f), 0);
  const emit = (n: Node, parent: GroupKey) => {
    for (const leaf of n.leaves) put(leaf, parent);
    for (const f of n.folders.values()) {
      let folder = f;
      let name = f.name;
      // Merge a chain of folders that hold nothing but one subfolder.
      while (folder.leaves.length === 0 && folder.folders.size === 1) {
        const only = [...folder.folders.values()][0] as Node;
        name = `${name}/${only.name}`;
        folder = only;
      }
      if (count(folder) === 1) {
        // A folder with one leaf is that leaf.
        const single = folder.leaves[0] ?? firstLeaf(folder);
        if (single) put(single, parent);
        continue;
      }
      const key: GroupKey = `${parent}/${name}` as GroupKey;
      group(key, { level: "folder", name, vendor, kind, parent });
      emit(folder, key);
    }
  };
  const firstLeaf = (n: Node): Leaf | undefined =>
    n.leaves[0] ?? [...n.folders.values()].map(firstLeaf).find(Boolean);
  emit(root, kindKey);
}

/** What a group is called: the vendor, the kind in plural, or the folder. */
export function groupLabel(g: Group): string {
  if (g.level === "vendor") return vendorLabel(g.vendor);
  if (g.level === "kind") return kindLabel(g.kind ?? "", { plural: true });
  return g.name;
}

// ---------- the shown frontier ----------

/** The shown nodes: every child of an expanded group, down from the roots. */
export function frontier(tree: Tree, expanded: ReadonlySet<GroupKey>): GKey[] {
  const out: GKey[] = [];
  const walk = (key: GKey) => {
    if (key.startsWith("g:") && expanded.has(key as GroupKey)) {
      for (const c of tree.groups.get(key as GroupKey)?.children ?? []) walk(c);
    } else out.push(key);
  };
  for (const r of tree.roots) walk(r);
  return out;
}

/** The parent group of a node. */
export function parentOf(tree: Tree, key: GKey): GroupKey | undefined {
  if (key.startsWith("g:")) return tree.groups.get(key as GroupKey)?.parent;
  return tree.leaves.get(key as LeafKey)?.parent;
}

/** Groups from the root down to the node, the node excluded. */
export function ancestors(tree: Tree, key: GKey): GroupKey[] {
  const out: GroupKey[] = [];
  for (let p = parentOf(tree, key); p; p = tree.groups.get(p)?.parent) out.unshift(p);
  return out;
}

/**
 * The groups to expand at first: breadth first from the roots, as long as
 * the shown nodes stay within `budget`. A single root is always opened.
 */
export function initialExpansion(tree: Tree, budget = 16): Set<GroupKey> {
  const expanded = new Set<GroupKey>();
  let queue: GroupKey[] = [...tree.roots];
  let shown = tree.roots.length;
  while (queue.length > 0) {
    const next: GroupKey[] = [];
    for (const key of queue) {
      const g = tree.groups.get(key);
      if (!g) continue;
      const grows = g.children.length - 1;
      if (shown + grows > budget && !(tree.roots.length === 1 && expanded.size === 0)) continue;
      expanded.add(key);
      shown += grows;
      next.push(...(g.children.filter((c) => c.startsWith("g:")) as GroupKey[]));
    }
    queue = next;
  }
  return expanded;
}

// ---------- links between shown nodes ----------

/** The links of one relation between two shown nodes. */
export interface Strand {
  /** Links it stands for, by type. */
  types: Partial<Record<StructureLinkType, number>>;
  count: number;
  /** Uses in the logs over all of them. */
  uses: number;
  /** The vendor docs leave every one of them open (origin `unknown`). */
  assumed: boolean;
}

export interface ShownLink {
  from: GKey;
  to: GKey;
  /** What goes between the two, by relation. */
  strands: Partial<Record<Relation, Strand>>;
  /** Underlying links. */
  count: number;
}

/**
 * The links between the shown nodes: each link of the structure goes from
 * the shown ancestor of its source to the shown ancestor of its target;
 * links inside one shown node vanish, the rest add up per pair and relation.
 */
export function shownLinks(
  tree: Tree,
  shown: readonly GKey[],
  hidden: ReadonlySet<StructureLinkType> = new Set(),
): ShownLink[] {
  const visible = new Set(shown);
  const up = new Map<LeafKey, GKey>();
  const shownOf = (leaf: LeafKey): GKey | undefined => {
    const cached = up.get(leaf);
    if (cached) return cached;
    let at: GKey | undefined = leaf;
    while (at && !visible.has(at)) at = parentOf(tree, at);
    if (at) up.set(leaf, at);
    return at;
  };
  const out = new Map<string, ShownLink>();
  for (const l of tree.links) {
    const relation = relationOf(l, hidden);
    if (!relation) continue;
    const a = endKey(l.from);
    const b = endKey(l.to);
    if (!tree.leaves.has(a) || !tree.leaves.has(b)) continue;
    const from = shownOf(a);
    const to = shownOf(b);
    if (!from || !to || from === to) continue;
    const k = `${from}\u0000${to}`;
    let s = out.get(k);
    if (!s) {
      s = { from, to, strands: {}, count: 0 };
      out.set(k, s);
    }
    s.count += 1;
    let strand = s.strands[relation];
    if (!strand) {
      strand = { types: {}, count: 0, uses: 0, assumed: true };
      s.strands[relation] = strand;
    }
    strand.types[l.type] = (strand.types[l.type] ?? 0) + 1;
    strand.count += 1;
    strand.uses += l.uses ?? 0;
    if (l.origin !== "unknown" && (l.asked?.can ?? "yes") === "yes") strand.assumed = false;
  }
  return [...out.values()];
}

/** The nodes `of` and the shown nodes linked to one of them. */
export function neighbours(links: readonly ShownLink[], of: ReadonlySet<GKey>): Set<GKey> {
  const out = new Set<GKey>(of);
  for (const l of links) {
    if (of.has(l.from)) out.add(l.to);
    if (of.has(l.to)) out.add(l.from);
  }
  return out;
}
