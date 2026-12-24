import { type ContextPoint, defaultResolveContext, type LoadedItem } from "@daedalyze/adapter-kit";
import type { AgentNode, Edge, HarnessIR, IRNode } from "@daedalyze/ir";

/**
 * Limits from the Claude Code docs, December 2026 (skills, sub-agents, mcp
 * pages). They belong to the vendor and live here, not in the engine.
 */
export const CLAUDE_CODE_LIMITS = {
  /** `description` + `when_to_use` of one skill in the listing (`skillListingMaxDescChars`). */
  skillDescriptionChars: 1536,
  /** Skills of an agent's `skills` frontmatter that are preloaded. */
  agentPreloadedSkills: 32,
} as const;

const raw = (node: IRNode): Record<string, unknown> =>
  node.raw && typeof node.raw === "object" ? (node.raw as Record<string, unknown>) : {};
const flag = (node: IRNode, key: string): boolean => raw(node)[key] === true;
const list = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : typeof value === "string"
      ? value
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean)
      : [];
/** `apps/web:deploy` answers to `deploy` and to `apps/web:deploy`. */
const plainName = (name: string): string => name.slice(name.lastIndexOf(":") + 1);
const byId = (a: LoadedItem, b: LoadedItem): number =>
  a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;

/** Skills and commands the model may pick by itself are listed with their description. */
function listing(node: IRNode): LoadedItem | null {
  if (node.load !== "on-invoke") return null;
  if (node.kind === "skill" || node.kind === "command") {
    if (flag(node, "disable-model-invocation")) return null;
    return {
      nodeId: node.id,
      part: "metadata",
      truncate: {
        unit: "chars",
        max: node.name.length + 2 + CLAUDE_CODE_LIMITS.skillDescriptionChars,
      },
      reason: "listed for selection; description cut at 1,536 characters",
      origin: "computed",
    };
  }
  return null;
}

/** Session-start context shared by the main agent and subagents: instructions and MCP. */
function shared(ir: HarnessIR, withInstructions: (node: IRNode) => boolean): LoadedItem[] {
  const items: LoadedItem[] = [];
  for (const node of ir.nodes) {
    if (node.kind === "instruction" && node.load === "always" && withInstructions(node)) {
      items.push({ nodeId: node.id, part: "full", reason: "loaded at launch", origin: "computed" });
    } else if (node.kind === "mcpServer" && node.load === "always") {
      const upfront = flag(node, "alwaysLoad");
      items.push({
        nodeId: node.id,
        part: upfront ? "full" : "name",
        reason: upfront
          ? "alwaysLoad: tool schemas loaded up front"
          : "tool search defers schemas; only tool names and server instructions at start",
        origin: "computed",
      });
    }
  }
  return items;
}

function findAgent(ir: HarnessIR, name: string): AgentNode | undefined {
  const agents = ir.nodes.filter((n): n is AgentNode => n.kind === "agent" && n.load !== "never");
  return agents.find((a) => a.name === name) ?? agents.find((a) => plainName(a.name) === name);
}

/** The skills of an agent's `skills` list that load with it, each once. */
function preloadedSkills(nodes: readonly IRNode[], agent: IRNode): IRNode[] {
  const names = list(raw(agent).skills).slice(0, CLAUDE_CODE_LIMITS.agentPreloadedSkills);
  const found = names.flatMap(
    (name) =>
      nodes.find(
        (n) =>
          n.kind === "skill" &&
          n.load !== "never" &&
          (n.name === name || plainName(n.name) === name) &&
          !flag(n, "disable-model-invocation"),
      ) ?? [],
  );
  return [...new Set(found)];
}

const MCP_TOOL = /^mcp__(.+?)(?:__.*)?$/;

/**
 * What a component names in its frontmatter and would miss: the skills an
 * agent preloads, and the MCP servers in `mcpServers` of an agent or among the
 * tools of an agent, skill or command.
 */
export function frontmatterReferences(nodes: readonly IRNode[]): Edge[] {
  const edges: Edge[] = [];
  const servers = nodes.filter((n) => n.kind === "mcpServer" && n.load !== "never");
  for (const node of nodes) {
    if (node.load === "never") continue;
    const agent = node.kind === "agent";
    if (!agent && node.kind !== "skill" && node.kind !== "command") continue;
    const { tools, mcpServers, "allowed-tools": allowed } = raw(node);
    const named = new Set(agent ? list(mcpServers) : []);
    for (const tool of list(agent ? tools : allowed)) {
      const server = MCP_TOOL.exec(tool)?.[1];
      if (server) named.add(server);
    }
    const targets = [
      ...(agent ? preloadedSkills(nodes, node) : []),
      ...servers.filter((server) => named.has(server.name)),
    ];
    for (const to of targets) edges.push({ type: "references", from: node.id, to: to.id });
  }
  return edges;
}

/**
 * Claude Code context semantics (December 2026 docs):
 *
 * - Main agent at start: CLAUDE.md chain and unscoped rules in full; skills
 *   and commands listed with descriptions unless `disable-model-invocation`;
 *   every subagent's description; MCP servers by name only, because tool
 *   search defers schemas unless the server sets `alwaysLoad`.
 * - Subagent (`agent`): its body as system prompt, the same CLAUDE.md chain
 *   unless `omitClaudeMd` (managed files stay), the full bodies of the first 32 skills of its
 *   `skills` frontmatter, the inherited MCP servers. Whether it also sees the
 *   skill listing is not documented: those items carry `origin: "unknown"`.
 * - File access and skill invocation follow `load` and `scope` (default).
 *
 * Imported files (`@path`) are instructions of their own with the load mode of
 * the file that imports them.
 *
 * Not modelled: imports of the user and managed layers, auto memory (MEMORY.md), the listing budget
 * of 1% of the context window, `claudeMdExcludes`.
 */
export function resolveContext(ir: HarnessIR, at: ContextPoint): LoadedItem[] {
  if (at.phase !== "session-start") return defaultResolveContext(ir, at);

  if (at.agent === undefined) {
    const items = shared(ir, () => true);
    for (const node of ir.nodes) {
      const listed = listing(node);
      if (listed) items.push(listed);
      if (node.kind === "agent" && node.load === "on-invoke") {
        items.push({
          nodeId: node.id,
          part: "metadata",
          reason: "description shown to choose a subagent",
          origin: "computed",
        });
      }
    }
    return items.sort(byId);
  }

  const agent = findAgent(ir, at.agent);
  if (!agent) return [];
  const items: LoadedItem[] = [
    { nodeId: agent.id, part: "full", reason: "subagent system prompt", origin: "computed" },
    // `omitClaudeMd` leaves the organization's instructions in, except for its own agents.
    ...shared(
      ir,
      (node) =>
        !flag(agent, "omitClaudeMd") || (node.layer === "managed" && agent.layer !== "managed"),
    ),
  ];
  const preloaded = new Set<string>();
  for (const skill of preloadedSkills(ir.nodes, agent)) {
    preloaded.add(skill.id);
    items.push({
      nodeId: skill.id,
      part: "full",
      reason: "preloaded by the agent's skills list",
      origin: "computed",
    });
  }
  for (const node of ir.nodes) {
    const listed = listing(node);
    if (listed && !preloaded.has(node.id)) {
      items.push({
        ...listed,
        reason: "skill listing in a subagent (not documented)",
        origin: "unknown",
      });
    }
  }
  return items.sort(byId);
}
