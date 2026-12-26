import {
  asString,
  isRecord,
  type Json,
  type JsonAt,
  join,
  jsonOf,
  makeUnique,
  nodeId,
  overrideChain,
  type Place,
  rangeOfJson,
  redactServer,
} from "@daedalyze/adapter-kit";
import type { Edge, McpServerNode } from "@daedalyze/ir";
import { VENDOR } from "./common.ts";
import type { Plugin } from "./plugins.ts";

/**
 * MCP servers as Cursor finds them (documentation of December 2026, and the code
 * of `cursor-agent` 2026.12.23): `mcpServers` in `.cursor/mcp.json` of the opened
 * folder, then of the home. The first of a name wins. A server of a plugin is
 * called `plugin-<plugin>-<server>`. Servers a user switches off in the app, those
 * of a team and `.mcp.json` of Claude Code are not in these files.
 */
export const SERVER_FILE = ".cursor/mcp.json";

export async function serversOf(
  { repo, home }: { repo: Place | null; home: Place | null },
  launch: string,
  plugins: readonly Plugin[],
): Promise<{ nodes: McpServerNode[]; edges: Edge[] }> {
  const nodes: McpServerNode[] = [];
  const byName = new Map<string, McpServerNode[]>();
  const add = ({ source, data, path }: JsonAt, outside: boolean, prefix = "") => {
    if (!isRecord(data.mcpServers)) return;
    for (const [key, entry] of Object.entries(data.mcpServers)) {
      if (!isRecord(entry)) continue;
      const command = asString(entry.command);
      const url = asString(entry.url);
      if (!command && !url) continue;
      const name = `${prefix}${key}`;
      // Files outside the repository often hold keys.
      const raw: Json = outside ? redactServer(entry) : entry;
      const shownUrl = asString(raw.url);
      const args = Array.isArray(raw.args)
        ? raw.args.filter((arg): arg is string => typeof arg === "string")
        : [];
      const node: McpServerNode = {
        id: nodeId(VENDOR, "mcpServer", source.layer, name),
        kind: "mcpServer",
        name,
        vendor: VENDOR,
        layer: source.layer,
        source: {
          file: source.file,
          range: rangeOfJson(source.text, [...path, "mcpServers", key]),
        },
        load: "always",
        raw,
        transport: command ? "stdio" : entry.type === "sse" ? "sse" : "http",
        ...(command ? { command } : {}),
        ...(args.length > 0 ? { args } : {}),
        ...(shownUrl ? { url: shownUrl } : {}),
      };
      nodes.push(node);
      byName.set(name, [...(byName.get(name) ?? []), node]);
    }
  };
  for (const [place, rel] of [
    [repo, join(launch, SERVER_FILE)],
    [home, SERVER_FILE],
  ] as const) {
    const text = place && (await place.read(rel));
    const data = text ? jsonOf(text) : null;
    if (place && text && data)
      add(
        { source: { file: place.show(rel), text, layer: place.layer }, data, path: [] },
        place === home,
      );
  }
  for (const { name, servers } of plugins)
    for (const at of servers) add(at, true, `plugin-${name}-`);
  makeUnique(nodes);
  return { nodes, edges: [...byName.values()].flatMap((group) => overrideChain(group)) };
}
