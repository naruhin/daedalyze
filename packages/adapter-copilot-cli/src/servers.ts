import { asString, markNotLoaded, nodeId, overrideChain, readText } from "@daedalyze/adapter-kit";
import type { Edge, McpServerNode } from "@daedalyze/ir";
import { isRecord, type Json, join, jsonOf, rangeOfJson, VENDOR } from "./common.ts";

/**
 * MCP servers as Copilot CLI finds them in a repository it trusts (compared with
 * 1.0.129, see `test/reality`): `.mcp.json` of the launch directory and of
 * every directory above it, the nearest first. `.github/mcp.json` counts only
 * in a directory without `.mcp.json`. The first server of a name wins. The
 * servers stand under `mcpServers` or directly in the file. `disabled: true`
 * keeps a server off. `.vscode/mcp.json` is not read.
 */
export const SERVER_FILES = [".mcp.json", ".github/mcp.json"] as const;

export async function serversOf(
  root: string,
  /** Root first. */
  launchPath: readonly string[],
  disabled: readonly string[],
): Promise<{ nodes: McpServerNode[]; edges: Edge[] }> {
  const nodes: McpServerNode[] = [];
  const byName = new Map<string, McpServerNode[]>();
  const taken = new Set<string>();
  for (const dir of [...launchPath].reverse()) {
    let used: string | undefined;
    for (const place of SERVER_FILES) {
      const file = join(dir, place);
      const text = await readText(root, file);
      if (text === null) continue;
      const data = jsonOf(text) ?? {};
      const wrapped = isRecord(data.mcpServers);
      const servers = (wrapped ? data.mcpServers : data) as Json;
      for (const [name, entry] of Object.entries(servers)) {
        if (!isRecord(entry) || !(asString(entry.command) ?? asString(entry.url))) continue;
        const range = rangeOfJson(text, wrapped ? ["mcpServers", name] : [name]);
        const node = serverNode(name, entry, { file, range });
        if (taken.has(node.id)) node.id = `${node.id}@${file}`;
        taken.add(node.id);
        nodes.push(node);
        if (used) markNotLoaded(node, "shadowed", { shadowedBy: used });
        else if (entry.disabled === true || disabled.includes(name))
          markNotLoaded(node, "disabled");
        else byName.set(name, [...(byName.get(name) ?? []), node]);
      }
      used ??= file;
    }
  }
  return { nodes, edges: [...byName.values()].flatMap((group) => overrideChain(group)) };
}

function serverNode(name: string, raw: Json, source: McpServerNode["source"]): McpServerNode {
  const command = asString(raw.command);
  const url = asString(raw.url);
  const args = Array.isArray(raw.args)
    ? raw.args.filter((arg): arg is string => typeof arg === "string")
    : [];
  return {
    id: nodeId(VENDOR, "mcpServer", "project", name),
    kind: "mcpServer",
    name,
    vendor: VENDOR,
    layer: "project",
    source,
    load: "always",
    raw,
    transport: command ? "stdio" : raw.type === "sse" ? "sse" : "http",
    ...(command ? { command } : {}),
    ...(args.length > 0 ? { args } : {}),
    ...(url ? { url } : {}),
  };
}
