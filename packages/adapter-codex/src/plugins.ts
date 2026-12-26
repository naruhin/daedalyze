import { posix } from "node:path";
import {
  asString,
  countLines,
  HOME_PREFIX,
  hooksFromEventMap,
  insidePlugin,
  isSensitiveHomePath,
  lineAt,
  listHomeDir,
  markNotLoaded,
  nodeId,
  OVERRIDDEN,
  overrideChain,
  parseFrontmatter,
  type RepoRef,
  readHomeText,
  redactServer,
  walkHome,
} from "@daedalyze/adapter-kit";
import type { Edge, HookNode, IRNode, Layer, McpServerNode, PluginNode } from "@daedalyze/ir";
import { findNodeAtLocation, parse as parseJsonc, parseTree } from "jsonc-parser";
import { eventLabel } from "./hook-review.ts";
import { type HookState, noteApproval } from "./layers.ts";
import type { AllowsServer } from "./managed.ts";

/**
 * Codex plugins, by the sources of `openai/codex` as of December 2026
 * (`core-plugins`, `plugin-materialization`, `utils/plugins`):
 * - `[plugins."<name>@<marketplace>"]` of the merged config turns a plugin on
 *   or off (`enabled`, on by default). A plugin installed from the account's
 *   catalog has no entry, only an install record next to its versions; whether
 *   the account keeps it on is not in the files (`ext.enabledOrigin: "unknown"`).
 * - The installed copy is `~/.codex/plugins/cache/<marketplace>/<name>/<version>/`:
 *   version `local` if present, otherwise the highest.
 * - Manifest: a root `plugin.json` with the Agent Plugins schema, otherwise
 *   `.codex-plugin/`, `.claude-plugin/`, `.cursor-plugin/plugin.json`, the first
 *   that exists. Without a manifest the plugin does not load.
 * - Skills are named `<plugin>:<skill>`: every SKILL.md below `skills/` or the
 *   manifest's `skills` paths, and commands converted on installation. Agent
 *   Plugins: only direct children of `skills/`.
 * - MCP servers keep their plain names: the manifest's `mcpServers` or
 *   `.mcp.json` (Agent Plugins: `mcp.json`). A server of config.toml with the
 *   same name wins; among plugins, the first by plugin id.
 * - Hooks: the manifest's `hooks`, otherwise `hooks/hooks.json` (Agent Plugins:
 *   only the `com.openai` extension).
 * Managed requirements may switch off all plugins, those of a marketplace, or
 * single MCP servers (see `managed.ts`). Apps (`.app.json`) are not read.
 */

const VENDOR = "codex";
const LAYER: Layer = "plugin";
const CACHE = ".codex/plugins/cache";
const INSTALL_RECORD = ".codex-remote-plugin-install.json";
const AGENT_SCHEMAS = "https://agent-plugins.org/schemas/";
const AGENT_SCHEMA = `${AGENT_SCHEMAS}1.0.0/plugin.schema.json`;
const MANIFESTS = [".codex-plugin", ".claude-plugin", ".cursor-plugin"].map(
  (dir) => `${dir}/plugin.json`,
);

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string");

export interface PluginConfigSource {
  layer: Layer;
  file: string;
  text: string;
  data: Json;
}

interface Source {
  file: string;
  text: string;
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** As Codex orders installed versions: by semver when both are, otherwise as text. */
export function comparePluginVersions(a: string, b: string): number {
  const [x, y] = [SEMVER.exec(a), SEMVER.exec(b)];
  const text = (p: string, q: string) => (p < q ? -1 : p > q ? 1 : 0);
  if (!x || !y) return text(a, b);
  for (const i of [1, 2, 3]) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d;
  }
  const [p, q] = [x[4], y[4]];
  // A release is above its pre-releases.
  if (p === undefined || q === undefined) return p === q ? text(a, b) : p === undefined ? 1 : -1;
  const [ps, qs] = [p.split("."), q.split(".")];
  for (let i = 0; i < Math.max(ps.length, qs.length); i++) {
    const [l, r] = [ps[i], qs[i]];
    if (l === undefined || r === undefined) return l === undefined ? -1 : 1;
    const [ln, rn] = [/^\d+$/.test(l), /^\d+$/.test(r)];
    const d = ln && rn ? Number(l) - Number(r) : ln !== rn ? (ln ? -1 : 1) : text(l, r);
    if (d !== 0) return d;
  }
  return text(a, b);
}

const SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9._+-]+$/;

/** `<name>@<marketplace>` as its cache directory, or null for an id Codex rejects. */
function cacheDirOf(id: string): string | null {
  const at = id.lastIndexOf("@");
  const [name, market] = [id.slice(0, at), id.slice(at + 1)];
  return at > 0 && SEGMENT.test(name) && SEGMENT.test(market) ? `${CACHE}/${market}/${name}` : null;
}

async function installedVersion(repo: RepoRef, dir: string): Promise<string | undefined> {
  const versions = (await listHomeDir(repo, dir))
    .filter((e) => e.isDirectory && SEGMENT.test(e.name))
    .map((e) => e.name);
  return versions.includes("local") ? "local" : versions.sort(comparePluginVersions).at(-1);
}

/** Plugins of the account's catalog that are installed: `<name>@<marketplace>`. */
async function catalogInstalls(repo: RepoRef): Promise<string[]> {
  const ids: string[] = [];
  for (const market of await listHomeDir(repo, CACHE)) {
    if (!market.isDirectory) continue;
    for (const plugin of await listHomeDir(repo, `${CACHE}/${market.name}`)) {
      if (!plugin.isDirectory) continue;
      const entries = await listHomeDir(repo, `${CACHE}/${market.name}/${plugin.name}`);
      if (entries.some((e) => e.name === INSTALL_RECORD)) ids.push(`${plugin.name}@${market.name}`);
    }
  }
  return ids;
}

/**
 * Adds the plugin nodes of the configs (weakest first) and, with
 * `withContents`, the components of the enabled ones.
 */
export async function addPlugins(
  repo: RepoRef,
  nodes: IRNode[],
  edges: Edge[],
  options: {
    configs: readonly PluginConfigSource[];
    withContents: boolean;
    /** Why no plugin of this marketplace may load, if so. */
    blocked(marketplace: string): string | undefined;
    allowsServer: AllowsServer;
    /** What the user's config says about hooks; undefined when it was not read. */
    hookStates: readonly HookState[] | undefined;
  },
): Promise<void> {
  /** Per plugin id: the node of the strongest config and the merged settings. */
  const plugins = new Map<string, { node: PluginNode; settings: Json }>();
  const declared: PluginNode[] = [];
  const versionOf = async (id: string) => {
    const dir = options.withContents ? cacheDirOf(id) : null;
    return dir ? installedVersion(repo, dir) : undefined;
  };
  for (const config of options.configs) {
    if (!isRecord(config.data.plugins)) continue;
    for (const [id, raw] of Object.entries(config.data.plugins)) {
      if (!isRecord(raw)) continue;
      const settings = { ...plugins.get(id)?.settings, ...raw };
      const version = await versionOf(id);
      const node: PluginNode = {
        id: nodeId(VENDOR, "plugin", config.layer, id),
        kind: "plugin",
        name: id,
        vendor: VENDOR,
        layer: config.layer,
        source: { file: config.file, range: [1, countLines(config.text)] },
        load: "never",
        raw,
        ext: { enabled: settings.enabled !== false, rangePrecision: "file" },
        ...(version ? { version } : {}),
      };
      plugins.set(id, { node, settings });
      // Several directories of one layer may name a plugin: the nearest one stays.
      const same = declared.findIndex((n) => n.id === node.id);
      if (same >= 0) declared.splice(same, 1);
      declared.push(node);
    }
  }
  if (options.withContents) {
    for (const id of await catalogInstalls(repo)) {
      if (plugins.has(id)) continue;
      const version = await versionOf(id);
      const node: PluginNode = {
        id: nodeId(VENDOR, "plugin", "user", id),
        kind: "plugin",
        name: id,
        vendor: VENDOR,
        layer: "user",
        source: { file: `${HOME_PREFIX}${cacheDirOf(id)}/${INSTALL_RECORD}`, range: [1, 1] },
        load: "never",
        raw: {},
        ext: { enabled: true, enabledOrigin: "unknown" },
        ...(version ? { version } : {}),
      };
      plugins.set(id, { node, settings: {} });
      declared.push(node);
    }
  }
  const blocked = (id: string) => options.blocked(id.slice(id.lastIndexOf("@") + 1));
  for (const node of declared) {
    const by = blocked(node.name);
    if (by && node.ext?.enabled) node.ext = { ...node.ext, enabled: false, disabledBy: by };
  }
  nodes.push(...declared);
  if (!options.withContents) return;

  const servers = new Set<string>();
  const namespaces = new Set<string>();
  const byId = [...plugins].sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [id, { node, settings }] of byId) {
    const dir = cacheDirOf(id);
    if (settings.enabled === false || blocked(id) || !dir || !node.version) continue;
    const policies = isRecord(settings.mcp_servers) ? settings.mcp_servers : {};
    const found = await readPlugin(repo, `${dir}/${node.version}`, {
      namespaces,
      takenServers: servers,
      policies,
      allowsServer: (name, server) => options.allowsServer(name, server, id),
      approve: (hook, file, at) => {
        const state = options.hookStates?.find((s) => s.at === at && s.file === `${id}:${file}`);
        noteApproval(hook, options.hookStates !== undefined, state?.state);
        // Codex also compares the files of the plugin with the reviewed ones.
        if (hook.ext?.approval === "given") hook.ext.approval = "unknown";
        if (state?.state.enabled === false) markNotLoaded(hook, "disabled");
      },
    });
    nodes.push(...found);
    for (const child of found) edges.push({ type: "contains", from: node.id, to: child.id });
  }
}

async function readPlugin(
  repo: RepoRef,
  root: string,
  {
    namespaces,
    takenServers,
    policies,
    allowsServer,
    approve,
  }: {
    namespaces: Set<string>;
    takenServers: Set<string>;
    policies: Json;
    allowsServer: AllowsServer;
    /** `file` and `at` as in the keys of `[hooks.state]`. */
    approve(hook: HookNode, file: string, at: string): void;
  },
): Promise<IRNode[]> {
  const nodes: IRNode[] = [];
  const read = async (rel: string): Promise<Source | null> => {
    if (isSensitiveHomePath(rel)) return null;
    const text = await readHomeText(repo, rel);
    return text === null ? null : { file: `${HOME_PREFIX}${rel}`, text };
  };
  const json = (source: Source | null): Json | null => {
    const value: unknown = source && parseJsonc(source.text);
    return isRecord(value) ? value : null;
  };
  // Codex takes `./x` and nothing that is the root itself.
  const at = (path: string) => {
    const rel = insidePlugin(root, path);
    return rel === root ? null : rel;
  };
  const rangeIn = (text: string, path: (string | number)[]): [number, number] => {
    const tree = parseTree(text);
    const found = tree && findNodeAtLocation(tree, path);
    if (!found) return [1, countLines(text)];
    return [lineAt(text, found.offset), lineAt(text, found.offset + found.length)];
  };

  let manifest = await read(`${root}/plugin.json`);
  const schema = asString(json(manifest)?.$schema);
  const portable = schema?.startsWith(AGENT_SCHEMAS) === true;
  if (portable && schema !== AGENT_SCHEMA) return [];
  if (!portable) {
    manifest = null;
    for (const path of MANIFESTS) {
      manifest = await read(`${root}/${path}`);
      if (manifest) break;
    }
  }
  const m = json(manifest);
  if (!manifest || !m) return [];
  const ns = asString(m.name)?.trim() || posix.basename(root);
  // Two plugins of one name would give the same node ids; the first one stays.
  if (namespaces.has(ns)) return [];
  namespaces.add(ns);

  // Skills.
  const files = new Set<string>();
  if (portable) {
    for (const entry of await listHomeDir(repo, `${root}/skills`))
      if (entry.isDirectory) files.add(`${root}/skills/${entry.name}/SKILL.md`);
  } else {
    const paths = strings(m.skills).flatMap((p) => at(p) ?? []);
    const roots = paths.length > 0 ? paths : [`${root}/skills`];
    for (const dir of [...roots, `${root}/.codex-plugin/migrated-command-skills`])
      for (const file of await walkHome(repo, dir, (_p, name) => name === "SKILL.md"))
        files.add(file);
  }
  const names = new Set<string>();
  for (const rel of [...files].sort()) {
    const source = await read(rel);
    if (!source) continue;
    const { data } = parseFrontmatter(source.text);
    const name = `${ns}:${asString(data.name) ?? posix.basename(posix.dirname(rel))}`;
    if (names.has(name)) continue;
    names.add(name);
    const description = asString(data.description);
    nodes.push({
      id: nodeId(VENDOR, "skill", LAYER, name),
      kind: "skill",
      name,
      vendor: VENDOR,
      layer: LAYER,
      source: { file: source.file, range: [1, countLines(source.text)] },
      load: "on-invoke",
      raw: data,
      ...(description ? { description } : {}),
    });
  }

  // MCP servers.
  const addServers = (source: Source, map: unknown, path: (string | number)[]) => {
    if (!isRecord(map)) return;
    for (const name of Object.keys(map).sort()) {
      if (!isRecord(map[name]) || takenServers.has(name)) continue;
      takenServers.add(name);
      const server = serverNode(name, map[name], {
        file: source.file,
        range: rangeIn(source.text, [...path, name]),
      });
      const policy = policies[name];
      if (isRecord(policy) && policy.enabled === false) markNotLoaded(server, "disabled");
      else if (!allowsServer(name, map[name])) markNotLoaded(server, "managed-mcp");
      nodes.push(server);
    }
  };
  /** A file or object holds the servers bare or under `mcpServers`. */
  const serversOf = (source: Source, value: Json | null, path: string[]) =>
    isRecord(value?.mcpServers)
      ? addServers(source, value.mcpServers, [...path, "mcpServers"])
      : addServers(source, value, path);
  if (!portable && isRecord(m.mcpServers)) {
    serversOf(manifest, m.mcpServers, ["mcpServers"]);
  } else {
    const named = !portable && typeof m.mcpServers === "string" ? at(m.mcpServers) : null;
    const source = await read(named ?? `${root}/${portable ? "mcp.json" : ".mcp.json"}`);
    if (source) serversOf(source, json(source), []);
  }

  // Hooks.
  const hooks: HookNode[] = [];
  const addHooks = (source: Source, value: unknown, path: (string | number)[], key?: string) => {
    if (!isRecord(value)) return;
    const file = key ?? source.file.slice(`${HOME_PREFIX}${root}/`.length);
    for (const hook of hooksFromEventMap({
      vendor: VENDOR,
      layer: LAYER,
      file: source.file,
      events: value.hooks,
      rangeOf: (event, group, index) =>
        rangeIn(source.text, [...path, "hooks", event, group, "hooks", index]),
    })) {
      const [, group, index] = /:(\d+)\.(\d+)$/.exec(hook.name) ?? [];
      approve(hook, file, `${eventLabel(hook.rawEvent)}:${group}:${index}`);
      hooks.push(hook);
    }
  };
  const extensions = isRecord(m.extensions) ? m.extensions["com.openai"] : undefined;
  const holder = portable ? (isRecord(extensions) ? extensions : {}) : m;
  const base = portable ? ["extensions", "com.openai"] : [];
  const hookFiles = strings(holder.hooks).flatMap((p) => at(p) ?? []);
  const inline = isRecord(holder.hooks)
    ? [{ value: holder.hooks, path: [...base, "hooks"] }]
    : Array.isArray(holder.hooks)
      ? holder.hooks.map((value: unknown, i) => ({ value, path: [...base, "hooks", i] }))
      : [];
  if (hookFiles.length > 0) {
    for (const rel of hookFiles) {
      const source = await read(rel);
      if (source) addHooks(source, json(source), []);
    }
  } else if (inline.some((h) => isRecord(h.value))) {
    for (const [i, h] of inline.entries())
      addHooks(manifest, h.value, h.path, `plugin.json#hooks[${i}]`);
  } else if (!portable) {
    const source = await read(`${root}/hooks/hooks.json`);
    if (source) addHooks(source, json(source), []);
  }
  const taken = new Map<string, number>();
  for (const hook of hooks) {
    // Hooks of several files share positional names: number the repeats.
    const plain = `${ns}:${hook.name}`;
    const n = (taken.get(plain) ?? 0) + 1;
    taken.set(plain, n);
    const name = n === 1 ? plain : `${plain}#${n}`;
    nodes.push({ ...hook, name, id: nodeId(VENDOR, "hook", LAYER, name) });
  }
  return nodes;
}

function serverNode(name: string, entry: Json, source: McpServerNode["source"]): McpServerNode {
  const raw = redactServer(entry);
  const command = asString(raw.command);
  const url = asString(raw.url);
  const args = strings(raw.args ?? []);
  return {
    id: nodeId(VENDOR, "mcpServer", LAYER, name),
    kind: "mcpServer",
    name,
    vendor: VENDOR,
    layer: LAYER,
    source,
    load: "always",
    raw,
    transport: command ? "stdio" : url ? "http" : "unknown",
    ...(command ? { command } : {}),
    ...(args.length > 0 ? { args } : {}),
    ...(url ? { url } : {}),
  };
}

/**
 * Name clashes Codex resolves: a server of config.toml wins over a plugin's,
 * and the project's setting of a plugin over the user's. Skills of one name are
 * all listed, so they do not override each other.
 */
export function pluginOverrides(nodes: readonly IRNode[]): Edge[] {
  const edges: Edge[] = [];
  for (const node of nodes) {
    if (node.kind === "mcpServer" && node.layer === "plugin" && node.load !== "never") {
      const own = nodes.find(
        (n) =>
          n.kind === "mcpServer" &&
          n.layer !== "plugin" &&
          n.name === node.name &&
          n.ext?.notLoaded !== OVERRIDDEN,
      );
      if (own) edges.push(...overrideChain([own, node]));
    } else if (node.kind === "plugin" && node.layer === "user") {
      const own = nodes.find(
        (n) => n.kind === "plugin" && n.layer === "project" && n.name === node.name,
      );
      if (own) edges.push(...overrideChain([own, node], { keepLoad: true }));
    }
  }
  return edges;
}
