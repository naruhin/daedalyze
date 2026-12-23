import { groupNodes, overrideChain } from "@daedalyze/adapter-kit";
import type { Edge, IRNode, Layer } from "@daedalyze/ir";

/**
 * Which of several components of one name a session gets (Claude Code docs,
 * December 2026; a smaller rank wins):
 * - Skills: managed, user, project. A skill beats a command of its name.
 *   Skills of a nested directory have the directory in their name and load
 *   next to the others.
 * - Agents: managed, project (the directory nearest to the launch directory
 *   first), user.
 * - MCP servers: managed, local, project, user.
 * - Plugins, on or off: managed, local, project, user, as other settings.
 * Plugin components have the plugin in their name and clash with nothing. A
 * plugin MCP server with the endpoint of another server is dropped by Claude
 * Code; that is not modelled. Instructions and hooks of all layers add up.
 */
const SKILLS: Partial<Record<Layer, number>> = { managed: 0, user: 1, project: 2, local: 2 };
const AGENTS: Partial<Record<Layer, number>> = { managed: 0, project: 1, local: 1, user: 2 };
const SETTINGS: Partial<Record<Layer, number>> = { managed: 0, local: 1, project: 2, user: 3 };

const ownerOf = (name: string): string => name.slice(0, Math.max(0, name.lastIndexOf(":")));

export function overrideEdges(nodes: readonly IRNode[]): Edge[] {
  // What a policy or a setting already keeps out does not compete.
  const live = nodes.filter((n) => n.layer !== "plugin" && n.load !== "never");
  const ranked = (group: IRNode[], ranks: Partial<Record<Layer, number>>): IRNode[] => {
    const rank = (n: IRNode) => (n.kind === "command" ? 10 : 0) + (ranks[n.layer] ?? 9);
    // Agents of one layer: the longer owner path is nearer to the launch directory.
    return [...group].sort(
      (a, b) => rank(a) - rank(b) || ownerOf(b.name).length - ownerOf(a.name).length,
    );
  };
  const edges: Edge[] = [];
  const invocable = live.filter((n) => n.kind === "skill" || n.kind === "command");
  for (const group of groupNodes(invocable, (n) => n.name))
    edges.push(...overrideChain(ranked(group, SKILLS)));
  const agents = live.filter((n) => n.kind === "agent");
  for (const group of groupNodes(agents, (n) => n.name.slice(n.name.lastIndexOf(":") + 1)))
    edges.push(...overrideChain(ranked(group, AGENTS)));
  const servers = live.filter((n) => n.kind === "mcpServer");
  for (const group of groupNodes(servers, (n) => n.name))
    edges.push(...overrideChain(ranked(group, SETTINGS)));
  const plugins = nodes.filter((n) => n.kind === "plugin");
  for (const group of groupNodes(plugins, (n) => n.name))
    edges.push(...overrideChain(ranked(group, SETTINGS), { keepLoad: true }));
  return edges;
}
