import { posix, relative, sep } from "node:path";
import {
  asString,
  countLines,
  HOME_PREFIX,
  homeDirOf,
  hooksFromEventMap,
  isSensitiveHomePath,
  lineAt,
  listHomeDir,
  nodeId,
  type RepoRef,
  readHomeText,
  walkHome,
} from "@daedalyze/adapter-kit";
import type { Edge, HookNode, IRNode, Layer, McpServerNode, PluginNode } from "@daedalyze/ir";
import { findNodeAtLocation, parse as parseJsonc, parseTree } from "jsonc-parser";

/**
 * Contents of enabled Claude Code plugins, read from their installed copy in
 * the home directory (so only with the user layer). Follows the plugin
 * reference of December 2026:
 * - `.claude-plugin/plugin.json` is optional; its `name` is the namespace,
 *   else the plugin's name without `@marketplace`.
 * - Skills: `skills/<name>/SKILL.md` plus the manifest's `skills` paths; a
 *   listed directory with its own SKILL.md is one skill; a plugin with only a
 *   root SKILL.md is one skill.
 * - `commands` and `agents` of the manifest replace their default directories.
 * - Hooks of `hooks/hooks.json` and of the manifest merge; so do MCP servers of
 *   `.mcp.json` and the manifest, a later server of the same name replacing an
 *   earlier one.
 * Components are named `<plugin>:<name>`; MCP servers `plugin_<plugin>_<server>`,
 * as their tools are named in session logs. Manifest paths must start with `./`
 * and stay in the plugin directory. MCP bundles (`.mcpb`), LSP servers, output
 * styles, monitors and `bin/` are not read.
 */

const VENDOR = "claude-code";
const LAYER: Layer = "plugin";

/** A file to turn into nodes, as the adapter's builders take it. */
export interface PluginSource {
  file: string;
  text: string;
  layer: Layer;
}

/** The adapter's node builders; they push into the same node list. */
export interface PluginBuilders {
  addSkill(source: PluginSource, owner: string, dirName: string): void;
  addAgent(source: PluginSource, owner: string): void;
  addCommand(source: PluginSource, name: string): void;
  mcpNode(name: string, raw: unknown, source: McpServerNode["source"]): McpServerNode;
}

interface Install {
  installPath?: string;
  version?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** `name@marketplace` -> its first install in `~/.claude/plugins/installed_plugins.json`. */
export function installsOf(text: string): Map<string, Install> {
  const out = new Map<string, Install>();
  const root = parseJsonc(text) as { plugins?: Record<string, unknown> } | undefined;
  for (const [name, installs] of Object.entries(root?.plugins ?? {})) {
    const first = Array.isArray(installs) ? installs[0] : installs;
    if (!isRecord(first)) continue;
    const installPath = asString(first.installPath);
    const version = asString(first.version);
    out.set(name, { ...(installPath ? { installPath } : {}), ...(version ? { version } : {}) });
  }
  return out;
}

/** Settings precedence: a later layer overrides an earlier one. */
const RANK: Partial<Record<Layer, number>> = { user: 0, project: 1, local: 2, managed: 3 };

/** For each plugin, the node of the settings layer that decides whether it is on. */
function decidingNodes(nodes: readonly IRNode[]): PluginNode[] {
  const chosen = new Map<string, PluginNode>();
  for (const node of nodes) {
    if (node.kind !== "plugin") continue;
    const before = chosen.get(node.name);
    if (!before || (RANK[node.layer] ?? 0) >= (RANK[before.layer] ?? 0))
      chosen.set(node.name, node);
  }
  return [...chosen.values()];
}

/** Home-relative directory of an installed plugin, or null when it is not there. */
async function rootOf(
  repo: RepoRef,
  id: string,
  install: Install | undefined,
): Promise<string | null> {
  const candidates: string[] = [];
  if (install?.installPath) {
    const rel = relative(homeDirOf(repo), install.installPath).split(sep).join("/");
    if (rel !== "" && !rel.startsWith("..") && !posix.isAbsolute(rel) && !/^[A-Za-z]:/.test(rel))
      candidates.push(rel);
  }
  const at = id.lastIndexOf("@");
  if (at > 0 && install?.version) {
    candidates.push(
      `.claude/plugins/cache/${id.slice(at + 1)}/${id.slice(0, at)}/${install.version}`,
    );
  }
  for (const rel of candidates) {
    if (isSensitiveHomePath(rel)) continue;
    if ((await listHomeDir(repo, rel)).length > 0) return rel;
  }
  return null;
}

/** A manifest path (`./x`) resolved inside the plugin root, or null when it leaves it. */
export function insidePlugin(root: string, path: string): string | null {
  if (path === "." || path === "./") return root;
  if (!path.startsWith("./") || path.includes("\\")) return null;
  const joined = posix.normalize(posix.join(root, path)).replace(/\/$/, "");
  return joined === root || joined.startsWith(`${root}/`) ? joined : null;
}

const pathsOf = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.filter((v): v is string => typeof v === "string")
      : [];

const rangeIn = (text: string, path: (string | number)[]): [number, number] => {
  const tree = parseTree(text);
  const node = tree && findNodeAtLocation(tree, path);
  if (!node) return [1, countLines(text)];
  return [lineAt(text, node.offset), lineAt(text, node.offset + node.length)];
};

/**
 * Reads every enabled plugin that is installed and adds its components to
 * `nodes`, each with a `contains` edge from the plugin node.
 */
export async function addPluginContents(
  repo: RepoRef,
  nodes: IRNode[],
  edges: Edge[],
  build: PluginBuilders,
): Promise<void> {
  const plugins = decidingNodes(nodes).filter((p) => p.ext?.enabled === true);
  if (plugins.length === 0) return;
  const installed = await readHomeText(repo, ".claude/plugins/installed_plugins.json");
  const installs = installed ? installsOf(installed) : new Map<string, Install>();
  const namespaces = new Set<string>();
  for (const plugin of plugins) {
    const root = await rootOf(repo, plugin.name, installs.get(plugin.name));
    if (!root) continue;
    const before = nodes.length;
    await readPlugin(repo, root, plugin, namespaces, nodes, build);
    for (const node of nodes.slice(before)) {
      edges.push({ type: "contains", from: plugin.id, to: node.id });
    }
  }
}

async function readPlugin(
  repo: RepoRef,
  root: string,
  plugin: PluginNode,
  namespaces: Set<string>,
  nodes: IRNode[],
  build: PluginBuilders,
): Promise<void> {
  const read = async (rel: string): Promise<PluginSource | null> => {
    if (isSensitiveHomePath(rel)) return null;
    const text = await readHomeText(repo, rel);
    return text === null ? null : { file: `${HOME_PREFIX}${rel}`, text, layer: LAYER };
  };
  const at = (p: string) => insidePlugin(root, p);
  const manifestSource = await read(`${root}/.claude-plugin/plugin.json`);
  const parsed = manifestSource ? parseJsonc(manifestSource.text) : undefined;
  const m: Record<string, unknown> = isRecord(parsed) ? parsed : {};
  const ns = asString(m.name) ?? plugin.name.replace(/@[^@]*$/, "");
  // Two plugins of one name would give the same node ids; the first one wins.
  if (namespaces.has(ns)) return;
  namespaces.add(ns);

  // Skills.
  const seen = new Set<string>();
  const skillAt = async (dir: string, name: string) => {
    const rel = `${dir}/SKILL.md`;
    if (seen.has(rel)) return;
    seen.add(rel);
    const source = await read(rel);
    if (source) build.addSkill(source, ns, name);
  };
  const skillsDir = async (dir: string) => {
    for (const entry of await listHomeDir(repo, dir)) {
      if (entry.isDirectory) await skillAt(`${dir}/${entry.name}`, entry.name);
    }
  };
  await skillsDir(`${root}/skills`);
  for (const p of pathsOf(m.skills)) {
    const dir = at(p);
    if (!dir) continue;
    if (await read(`${dir}/SKILL.md`)) await skillAt(dir, dir === root ? ns : posix.basename(dir));
    else await skillsDir(dir);
  }
  if (seen.size === 0 && m.skills === undefined) await skillAt(root, ns);

  // Commands: the manifest's paths or map replace `commands/`.
  const commandDir = async (dir: string) => {
    for (const rel of await walkHome(repo, dir, (_p, name) => name.endsWith(".md"))) {
      const source = await read(rel);
      if (source) build.addCommand(source, `${ns}:${rel.slice(dir.length + 1, -".md".length)}`);
    }
  };
  if (m.commands === undefined) {
    await commandDir(`${root}/commands`);
  } else if (isRecord(m.commands)) {
    for (const [name, entry] of Object.entries(m.commands)) {
      if (!isRecord(entry)) continue;
      const file = typeof entry.source === "string" ? at(entry.source) : null;
      if (file) {
        const source = await read(file);
        if (source) build.addCommand(source, `${ns}:${name}`);
      } else if (typeof entry.content === "string" && manifestSource) {
        // An inline command lives in plugin.json; it points at its entry there.
        build.addCommand({ ...manifestSource, text: entry.content }, `${ns}:${name}`);
        const node = nodes.at(-1);
        if (node?.kind === "command") {
          node.source = {
            file: manifestSource.file,
            range: rangeIn(manifestSource.text, ["commands", name]),
          };
        }
      }
    }
  } else {
    for (const p of pathsOf(m.commands)) {
      const rel = at(p);
      if (!rel) continue;
      if (rel.endsWith(".md")) {
        const source = await read(rel);
        if (source) build.addCommand(source, `${ns}:${posix.basename(rel, ".md")}`);
      } else {
        await commandDir(rel);
      }
    }
  }

  // Agents: the manifest's files replace `agents/`.
  const agentFiles =
    m.agents === undefined
      ? await walkHome(repo, `${root}/agents`, (_p, name) => name.endsWith(".md"))
      : pathsOf(m.agents)
          .map(at)
          .filter((rel): rel is string => rel?.endsWith(".md") === true);
  for (const rel of agentFiles) {
    const source = await read(rel);
    if (source) build.addAgent(source, ns);
  }

  // Hooks: `hooks/hooks.json`, then the manifest's files and inline maps.
  const hooks: HookNode[] = [];
  const hookMap = (source: PluginSource, events: unknown, path: (string | number)[]) => {
    hooks.push(
      ...hooksFromEventMap({
        vendor: VENDOR,
        layer: LAYER,
        file: source.file,
        events,
        rangeOf: (event, group, index) =>
          rangeIn(source.text, [...path, event, group, "hooks", index]),
      }),
    );
  };
  const hookFile = async (rel: string) => {
    const source = await read(rel);
    if (!source) return;
    const content = parseJsonc(source.text);
    if (isRecord(content)) hookMap(source, content.hooks, ["hooks"]);
  };
  await hookFile(`${root}/hooks/hooks.json`);
  const declaredHooks = Array.isArray(m.hooks) ? m.hooks : m.hooks === undefined ? [] : [m.hooks];
  for (const [i, entry] of declaredHooks.entries()) {
    if (typeof entry === "string") {
      const rel = at(entry);
      if (rel && rel !== `${root}/hooks/hooks.json`) await hookFile(rel);
    } else if (isRecord(entry) && manifestSource) {
      hookMap(manifestSource, entry, Array.isArray(m.hooks) ? ["hooks", i] : ["hooks"]);
    }
  }
  const taken = new Map<string, number>();
  for (const hook of hooks) {
    // Hooks of several files share positional names: number the repeats.
    const base = `${ns}:${hook.name}`;
    const n = (taken.get(base) ?? 0) + 1;
    taken.set(base, n);
    const name = n === 1 ? base : `${base}#${n}`;
    nodes.push({ ...hook, name, id: nodeId(VENDOR, "hook", LAYER, name) });
  }

  // MCP servers: `.mcp.json`, then the manifest's files and inline maps.
  const servers = new Map<string, McpServerNode>();
  const serverMap = (source: PluginSource, map: unknown, path: (string | number)[]) => {
    if (!isRecord(map)) return;
    for (const server of Object.keys(map).sort()) {
      if (!isRecord(map[server])) continue;
      servers.set(
        server,
        build.mcpNode(`plugin_${ns}_${server}`, map[server], {
          file: source.file,
          range: rangeIn(source.text, [...path, server]),
        }),
      );
    }
  };
  const mcpFile = async (rel: string) => {
    const source = await read(rel);
    if (!source) return;
    const content = parseJsonc(source.text);
    if (isRecord(content) && isRecord(content.mcpServers))
      serverMap(source, content.mcpServers, ["mcpServers"]);
    else serverMap(source, content, []);
  };
  await mcpFile(`${root}/.mcp.json`);
  const declaredMcp = Array.isArray(m.mcpServers)
    ? m.mcpServers
    : m.mcpServers === undefined
      ? []
      : [m.mcpServers];
  for (const [i, entry] of declaredMcp.entries()) {
    if (typeof entry === "string") {
      // `.mcpb` bundles and URLs are not read.
      const rel = entry.endsWith(".json") ? at(entry) : null;
      if (rel && rel !== `${root}/.mcp.json`) await mcpFile(rel);
    } else if (manifestSource) {
      serverMap(
        manifestSource,
        entry,
        Array.isArray(m.mcpServers) ? ["mcpServers", i] : ["mcpServers"],
      );
    }
  }
  nodes.push(...servers.values());
}
