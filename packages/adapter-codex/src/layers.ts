import { posix } from "node:path";
import {
  asString,
  asStringList,
  countLines,
  groupNodes,
  hooksFromEventMap,
  leavesRepo,
  lineAt,
  markNotLoaded,
  nodeId,
  overrideChain,
  readText,
  type SourceDiagnostic,
  walk,
} from "@daedalyze/adapter-kit";
import type { AgentNode, Edge, HookNode, IRNode, Layer, McpServerNode } from "@daedalyze/ir";
import { findNodeAtLocation, parseTree } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";

/**
 * The `.codex/` directories of one session and what they add up to (compared
 * with `codex app-server` of 0.166 and 0.180, see `test/reality`):
 * - Hooks of all directories run; none replaces another. `hooks.json` is strict
 *   JSON with the keys `hooks` and `description`; with any other key Codex
 *   drops the whole file. `[features] hooks = false` switches all of them off.
 * - MCP servers are merged key by key, tables inside them too, and the closest
 *   directory wins. `enabled = false` switches a server off.
 * - Agents: the closest directory wins, and in one directory `[agents.<name>]`
 *   of `config.toml` wins over a file of `agents/`. `config_file` is relative
 *   to the `.codex/` directory; when it is missing the agent does not load.
 * A project that is not trusted has none of this, which the files do not show.
 */
const VENDOR = "codex";

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);

/** One `.codex/` directory. */
export interface ConfigDir {
  layer: Layer;
  /** Directory that holds it, "" for the root: part of the ids. */
  owner: string;
  /** The directory as source files name it. */
  dir: string;
  /** Null when there is no `config.toml`. */
  config: { file: string; text: string; data: Json } | null;
  read(file: string): Promise<string | null>;
  walk(dir: string, match: (path: string, name: string) => boolean): Promise<string[]>;
  /** Whether a path is out of reach, so nothing can be said about the file. */
  outside(path: string): Promise<boolean>;
}

export function safeToml(text: string): Json {
  try {
    return parseToml(text) as Json;
  } catch {
    return {};
  }
}

export async function projectDir(root: string, owner: string): Promise<ConfigDir> {
  const dir = `${owner === "" ? "" : `${owner}/`}.codex`;
  const file = `${dir}/config.toml`;
  const text = await readText(root, file);
  return {
    layer: "project",
    owner,
    dir,
    config: text === null ? null : { file, text, data: safeToml(text) },
    read: (path) => readText(root, path),
    walk: (path, match) => walk(root, path, match),
    outside: (path) => leavesRepo(root, path),
  };
}

/** The value of a key of the merged config: the closest directory that sets it. */
export function setting(dirs: readonly ConfigDir[], ...path: string[]): unknown {
  return dirs
    .map(({ config }) =>
      path.reduce<unknown>((at, key) => (isRecord(at) ? at[key] : undefined), config?.data),
    )
    .findLast((value) => value !== undefined);
}

const qualified = (owner: string, name: string): string =>
  owner === "" ? name : `${owner}:${name}`;

// ---------- hooks ----------

/** The event map of a `hooks.json`, or why Codex does not read the file. */
function eventMap(text: string): { events: unknown } | { problem: string } {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { problem: "it is not valid JSON; comments and trailing commas are not allowed" };
  }
  if (!isRecord(data)) return { problem: "it is not an object" };
  const other = Object.keys(data).find((key) => key !== "hooks" && key !== "description");
  return other === undefined
    ? { events: data.hooks }
    : { problem: `it has the key ${other}; events belong under "hooks"` };
}

export async function hooksOf(dirs: readonly ConfigDir[]): Promise<HookNode[]> {
  const nodes: HookNode[] = [];
  const off = setting(dirs, "features", "hooks") === false;
  for (const { layer, owner, dir, config, read } of dirs) {
    const file = `${dir}/hooks.json`;
    const text = await read(file);
    const map = text === null ? null : eventMap(text);
    const found: HookNode[] = [];
    if (text !== null && map && "events" in map) {
      const tree = parseTree(text);
      found.push(
        ...hooksFromEventMap({
          vendor: VENDOR,
          layer,
          file,
          events: map.events,
          rangeOf: (event, group, index) => {
            const node = tree && findNodeAtLocation(tree, ["hooks", event, group, "hooks", index]);
            if (!node) return [1, countLines(text)];
            return [lineAt(text, node.offset), lineAt(text, node.offset + node.length)];
          },
        }),
      );
    }
    if (config) {
      found.push(
        ...hooksFromEventMap({
          vendor: VENDOR,
          layer,
          file: config.file,
          events: config.data.hooks,
          rangeOf: () => [1, countLines(config.text)],
        }).map((hook) => ({
          ...hook,
          // hooks.json and config.toml may both define hooks; Codex loads both.
          name: `${hook.name}@config.toml`,
          ext: IMPRECISE,
        })),
      );
    }
    for (const hook of found) {
      const name = qualified(owner, hook.name);
      const node = { ...hook, name, id: nodeId(VENDOR, "hook", layer, name) };
      if (off) markNotLoaded(node, "disabled");
      nodes.push(node);
    }
  }
  return nodes;
}

/** `hooks.json` files Codex drops as a whole. */
export async function unreadHooks(dirs: readonly ConfigDir[]): Promise<SourceDiagnostic[]> {
  const found: SourceDiagnostic[] = [];
  for (const { dir, read } of dirs) {
    const file = `${dir}/hooks.json`;
    const text = await read(file);
    const map = text === null ? null : eventMap(text);
    if (map && "problem" in map)
      found.push({
        code: "invalid-metadata",
        vendor: VENDOR,
        message: `Codex reads no hook of ${file}: ${map.problem}`,
        recommendation: 'Write the file as {"hooks": {"<Event>": [...]}} in plain JSON.',
        source: { file, range: [1, 1] },
      });
  }
  return found;
}

// smol-toml reports no positions, so nodes defined in TOML point at the whole
// file. `ext.rangePrecision` tells the UI not to trust the line range.
const IMPRECISE = { rangePrecision: "file" };

// ---------- MCP servers ----------

const merge = (weak: Json, strong: Json): Json => {
  const merged = { ...weak };
  for (const [key, value] of Object.entries(strong)) {
    const old = merged[key];
    merged[key] = isRecord(old) && isRecord(value) ? merge(old, value) : value;
  }
  return merged;
};

/**
 * One node per server with the values in force, at the closest file that
 * defines it; the other definitions follow it as overridden.
 */
export function serversOf(dirs: readonly ConfigDir[]): { nodes: McpServerNode[]; edges: Edge[] } {
  const nodes: McpServerNode[] = [];
  const edges: Edge[] = [];
  const defined = new Map<string, { dir: ConfigDir; raw: Json }[]>();
  for (const dir of dirs) {
    const servers = dir.config?.data.mcp_servers;
    if (!isRecord(servers)) continue;
    for (const name of Object.keys(servers).sort()) {
      const raw = servers[name];
      defined.set(name, [...(defined.get(name) ?? []), { dir, raw: isRecord(raw) ? raw : {} }]);
    }
  }
  for (const [name, places] of defined) {
    const mergedFrom = places.map((place) => place.dir.config?.file);
    const chain = places.toReversed().map(({ dir, raw }, i) => {
      const values = i === 0 ? places.reduce<Json>((all, place) => merge(all, place.raw), {}) : raw;
      const node = serverNode(name, values, dir);
      if (i > 0) node.id = `${node.id}@${dir.config?.file}`;
      if (places.length > 1) node.ext = { ...node.ext, mergedFrom };
      return node;
    });
    edges.push(...overrideChain(chain));
    const [winner] = chain;
    if (winner?.kind === "mcpServer" && (winner.raw as Json).enabled === false)
      markNotLoaded(winner, "disabled");
    nodes.push(...chain);
  }
  return { nodes, edges };
}

function serverNode(name: string, raw: Json, { layer, config }: ConfigDir): McpServerNode {
  const command = asString(raw.command);
  const url = asString(raw.url);
  const args = Array.isArray(raw.args)
    ? raw.args.filter((arg): arg is string => typeof arg === "string")
    : undefined;
  return {
    id: nodeId(VENDOR, "mcpServer", layer, name),
    kind: "mcpServer",
    name,
    vendor: VENDOR,
    layer,
    source: { file: config?.file ?? "", range: [1, countLines(config?.text ?? "")] },
    load: "always",
    raw,
    ext: IMPRECISE,
    transport: command ? "stdio" : url ? "http" : "unknown",
    ...(command ? { command } : {}),
    ...(args && args.length > 0 ? { args } : {}),
    ...(url ? { url } : {}),
  };
}

// ---------- agents ----------

/** Codex drops an agent file that lacks one of the three; a table needs a description only. */
export const isUsable = ({ raw, ext }: AgentNode): boolean => {
  const data = raw as Json;
  const needed = ext?.declaredIn
    ? ["description"]
    : ["name", "description", "developer_instructions"];
  return needed.every((key) => typeof data[key] === "string");
};

export async function agentsOf(
  dirs: readonly ConfigDir[],
): Promise<{ nodes: AgentNode[]; edges: Edge[] }> {
  const nodes: AgentNode[] = [];
  for (const place of dirs.toReversed()) {
    nodes.push(...(await declaredAgents(place)));
    for (const file of await place.walk(`${place.dir}/agents`, (_p, name) =>
      name.endsWith(".toml"),
    )) {
      const text = (await place.read(file)) ?? "";
      const raw = safeToml(text);
      const name = asString(raw.name) ?? posix.basename(file, ".toml");
      nodes.push(agentNode(place, name, raw, { file, range: [1, countLines(text)] }));
    }
  }
  const taken = new Map<string, number>();
  for (const node of nodes) {
    const n = (taken.get(node.id) ?? 0) + 1;
    taken.set(node.id, n);
    if (n > 1) node.id = `${node.id}#${n}`;
  }
  const rivals = nodes.filter((node) => node.load !== "never" && isUsable(node));
  return { nodes, edges: groupNodes(rivals, (node) => node.name).flatMap((g) => overrideChain(g)) };
}

function agentNode(
  { layer, owner }: ConfigDir,
  name: string,
  raw: Json,
  source: IRNode["source"],
): AgentNode {
  const description = asString(raw.description);
  const model = asString(raw.model);
  return {
    id: nodeId(VENDOR, "agent", layer, qualified(owner, name)),
    kind: "agent",
    name,
    vendor: VENDOR,
    layer,
    source,
    load: "on-invoke",
    raw,
    ...(description ? { description } : {}),
    ...(model ? { model } : {}),
  };
}

/** Agents of `[agents.<name>]`; the other keys of `[agents]` are limits. */
async function declaredAgents(place: ConfigDir): Promise<AgentNode[]> {
  const { config, dir } = place;
  const tables = config?.data.agents;
  if (!config || !isRecord(tables)) return [];
  const nodes: AgentNode[] = [];
  for (const name of Object.keys(tables).sort()) {
    const table = tables[name];
    if (!isRecord(table)) continue;
    const declared = { declaredIn: config.file };
    const inConfig = { file: config.file, range: [1, countLines(config.text)] as [number, number] };
    const named = asString(table.config_file);
    const absolute = named !== undefined && /^(?:[/\\~]|[A-Za-z]:)/.test(named);
    const file = named && !absolute ? posix.normalize(posix.join(dir, named)) : undefined;
    // Without a file, or with one that is out of reach, the table is all there is.
    if (file === undefined || (await place.outside(file))) {
      const node = agentNode(place, name, table, inConfig);
      nodes.push({ ...node, ext: { ...IMPRECISE, ...declared } });
      continue;
    }
    const text = await place.read(file);
    if (text === null) {
      const node = agentNode(place, name, table, inConfig);
      node.ext = { ...IMPRECISE, ...declared };
      markNotLoaded(node, "missing-file", { missingFile: file });
      nodes.push(node);
      continue;
    }
    // The file's description wins over that of the table.
    const node = agentNode(
      place,
      name,
      { ...table, ...safeToml(text) },
      {
        file,
        range: [1, countLines(text)],
      },
    );
    nodes.push({ ...node, ext: declared });
  }
  return nodes;
}

/** Names of fallback files for guidance, from the closest config that has them. */
export const fallbackNames = (dirs: readonly ConfigDir[]): readonly string[] =>
  asStringList(setting(dirs, "project_doc_fallback_filenames")) ?? [];
