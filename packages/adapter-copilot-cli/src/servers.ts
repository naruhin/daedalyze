import type { Place } from "@daedalyze/adapter-kit";
import {
  asString,
  markNotLoaded,
  nodeId,
  overrideChain,
  redactServer,
} from "@daedalyze/adapter-kit";
import type { Edge, Layer, McpServerNode } from "@daedalyze/ir";
import {
  isRecord,
  type Json,
  type JsonAt,
  join,
  jsonOf,
  makeUnique,
  opened,
  rangeOfJson,
  type Source,
  VENDOR,
} from "./common.ts";
import type { Plugin } from "./plugins.ts";
import type { Policy } from "./policy.ts";

/**
 * MCP servers as Copilot CLI finds them in a repository it trusts (compared with
 * 1.0.129, see `test/reality`): `.mcp.json` of the launch directory and of
 * every directory above it, the nearest first. `.github/mcp.json` counts only
 * in a directory without `.mcp.json`. The first server of a name wins. The
 * servers stand under `mcpServers` or directly in the file. `disabled: true`
 * keeps a server off, and with it the weaker ones of its name.
 * `.vscode/mcp.json` is not read.
 *
 * Servers of plugins are stronger, those of `~/.copilot/mcp-config.json` weaker
 * than the ones of the repository. Of two plugins the one installed last wins;
 * the order is in a file with the account, which is not opened, so the order
 * of `enabledPlugins` stands for it: installing a plugin adds it at the end.
 */
const USER_FILE = ".copilot/mcp-config.json";
export const SERVER_FILES = [".mcp.json", ".github/mcp.json"] as const;

export async function serversOf(
  { repo, home }: { repo: Place; home: Place | null },
  /** Root first. */
  launchPath: readonly string[],
  /** In the order they are enabled in. */
  plugins: readonly Plugin[],
  options: { disabled: readonly string[]; policy: Policy },
): Promise<{ nodes: McpServerNode[]; edges: Edge[] }> {
  const nodes: McpServerNode[] = [];
  const byName = new Map<string, { node: McpServerNode; off: string | null }[]>();
  const add = ({ source, data, path }: JsonAt, outside: boolean, shadowedBy?: string) => {
    for (const [name, entry] of Object.entries(data)) {
      if (!isRecord(entry) || !(asString(entry.command) ?? asString(entry.url))) continue;
      const range = rangeOfJson(source.text, [...path, name]);
      const node = serverNode(name, outside ? redacted(entry) : entry, source, range);
      nodes.push(node);
      if (shadowedBy) markNotLoaded(node, "shadowed", { shadowedBy });
      if (shadowedBy || options.policy.blocks(node, "mcp")) continue;
      const off =
        entry.disabled === true || options.disabled.includes(name)
          ? "disabled"
          : options.policy.allows(name, entry)
            ? null
            : "managed-mcp";
      byName.set(name, [...(byName.get(name) ?? []), { node, off }]);
    }
  };
  for (const { place, servers } of [...plugins].reverse())
    for (const at of servers) add(at, place !== repo);
  for (const dir of [...launchPath].reverse()) {
    let used: string | undefined;
    for (const name of SERVER_FILES) {
      const at = await read(repo, join(dir, name), "project");
      if (!at) continue;
      add(opened(at, "mcpServers"), false, used);
      used ??= at.source.file;
    }
  }
  const own = home && (await read(home, USER_FILE, "user"));
  // Unlike in a repository, the servers have to stand under `mcpServers`.
  if (own && isRecord(own.data.mcpServers)) add(opened(own, "mcpServers"), true);

  makeUnique(nodes);
  const edges: Edge[] = [];
  for (const group of byName.values()) {
    edges.push(...overrideChain(group.map(({ node }) => node)));
    // The first of a name counts even when it is off: none of the others starts then.
    const [first] = group;
    if (first?.off) markNotLoaded(first.node, first.off);
  }
  return { nodes, edges };
}

async function read(place: Place, rel: string, layer: Layer): Promise<JsonAt | null> {
  const text = await place.read(rel);
  if (text === null) return null;
  return { source: { file: place.show(rel), text, layer }, data: jsonOf(text) ?? {}, path: [] };
}

/** Files outside the repository often hold keys. */
function redacted(entry: Json): Json {
  const { tools, disabled } = entry;
  return {
    ...redactServer(entry),
    ...(Array.isArray(tools) ? { tools } : {}),
    ...(disabled === undefined ? {} : { disabled }),
  };
}

function serverNode(
  name: string,
  raw: Json,
  { file, layer }: Source,
  range: [number, number],
): McpServerNode {
  const command = asString(raw.command);
  const url = asString(raw.url);
  const args = Array.isArray(raw.args)
    ? raw.args.filter((arg): arg is string => typeof arg === "string")
    : [];
  return {
    id: nodeId(VENDOR, "mcpServer", layer, name),
    kind: "mcpServer",
    name,
    vendor: VENDOR,
    layer,
    source: { file, range },
    load: "always",
    raw,
    transport: command ? "stdio" : raw.type === "sse" ? "sse" : "http",
    ...(command ? { command } : {}),
    ...(args.length > 0 ? { args } : {}),
    ...(url ? { url } : {}),
  };
}
