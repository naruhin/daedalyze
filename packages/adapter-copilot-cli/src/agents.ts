import {
  asString,
  asStringList,
  countLines,
  markNotLoaded,
  nodeId,
  overrideChain,
  readText,
  walkLinked,
} from "@daedalyze/adapter-kit";
import type { AgentNode, Edge, McpServerNode } from "@daedalyze/ir";
import { headerOf, join, VENDOR } from "./common.ts";
import type { OnUnread } from "./skills.ts";

/**
 * Custom agents as Copilot CLI finds them (compared with 1.0.129, see
 * `test/reality`): `.github/agents` of the launch directory and of every
 * directory above it, then `.claude/agents` in the same way.
 * - Agents are the same when their paths below `agents/` are: `team/rev.agent.md`
 *   is `team--rev`. The first one found wins. A `name` only changes what the
 *   agent is called, by the model too.
 * - An agent without a description does not load.
 * - `infer: false` and `disable-model-invocation: true` keep it out of the list
 *   the model chooses from; the user can still start it.
 */
export const AGENT_DIRS = [".github/agents", ".claude/agents"] as const;

const raw = (node: AgentNode): Record<string, unknown> => node.raw as Record<string, unknown>;

export async function agentsOf(
  root: string,
  /** Root first. */
  launchPath: readonly string[],
  directories: readonly string[],
  onUnread: OnUnread = () => {},
): Promise<{ nodes: AgentNode[]; edges: Edge[] }> {
  const upward = [...launchPath].reverse();
  const nodes: AgentNode[] = [];
  const edges: Edge[] = [];
  const byPath = new Map<string, AgentNode[]>();
  const taken = new Set<string>();
  const bases = [
    ...AGENT_DIRS.flatMap((place) => upward.map((dir) => join(dir, place))),
    ...directories,
  ];
  for (const base of bases) {
    for (const file of await walkLinked(root, base, onUnread)) {
      if (!file.endsWith(".md")) continue;
      const text = await readText(root, file);
      if (text === null) continue;
      const { data, present, broken } = headerOf(text);
      // A README next to the agents.
      if (!present && !file.endsWith(".agent.md")) continue;
      const path = file
        .slice(base.length + 1)
        .replace(/(?:\.agent)?\.md$/, "")
        .replaceAll("/", "--");
      const name = asString(data.name) ?? path;
      const description = asString(data.description);
      const tools = asStringList(data.tools);
      const model = asString(data.model) ?? asStringList(data.models)?.[0];
      let id = nodeId(VENDOR, "agent", "project", name);
      if (taken.has(id)) id = `${id}@${file}`;
      taken.add(id);
      const node: AgentNode = {
        id,
        kind: "agent",
        name,
        vendor: VENDOR,
        layer: "project",
        source: { file, range: [1, countLines(text)] },
        load: "on-invoke",
        raw: data,
        ...(description ? { description } : {}),
        ...(tools ? { tools } : {}),
        ...(model ? { model } : {}),
      };
      nodes.push(node);
      if (broken || !description) markNotLoaded(node, "no-metadata");
      else byPath.set(path, [...(byPath.get(path) ?? []), node]);
    }
  }
  for (const group of byPath.values()) edges.push(...overrideChain(group));
  return { nodes, edges };
}

/** Whether the model gets to see it in its list. */
export const isListed = (node: AgentNode): boolean =>
  node.load === "on-invoke" &&
  raw(node).infer !== false &&
  raw(node)["disable-model-invocation"] !== true;

/** As a subagent it gets the instructions of the repository only when it asks for them. */
export const getsInstructions = (node: AgentNode): boolean =>
  raw(node)["include-custom-instructions"] === true;

const SKILL_TOOL = /^skill$/i;
const AGENT_TOOL = /^(?:agent|custom-agent|task)$/i;

/** What the `tools` of an agent leave it; without them it has everything. */
export function reachOf(node: AgentNode) {
  const { tools } = raw(node);
  const names =
    Array.isArray(tools) || typeof tools === "string" ? (asStringList(tools) ?? []) : null;
  const all = names === null || names.includes("*");
  return {
    skills: all || names.some((t) => SKILL_TOOL.test(t)),
    agents: all || names.some((t) => AGENT_TOOL.test(t)),
    server: (name: string) => all || names.some((t) => t.startsWith(`${name}/`)),
  };
}

/** Servers an agent names among its tools, which it would miss. */
export function serverReferences(
  agents: readonly AgentNode[],
  servers: readonly McpServerNode[],
): Edge[] {
  return agents.flatMap((agent) =>
    agent.load === "never" || !agent.tools || agent.tools.includes("*")
      ? []
      : servers
          .filter((s) => s.load !== "never" && reachOf(agent).server(s.name))
          .map((s): Edge => ({ type: "references", from: agent.id, to: s.id })),
  );
}
