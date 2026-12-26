import {
  asString,
  type Base,
  countLines,
  type HarnessAdapter,
  makeUnique,
  markNotLoaded,
  nodeId,
  type OnUnread,
  overrideChain,
} from "@daedalyze/adapter-kit";
import type { AgentNode, Edge } from "@daedalyze/ir";
import { headerOf, VENDOR } from "./common.ts";

/**
 * Subagents as Cursor finds them (documentation of December 2026, and the code
 * of `cursor-agent` 2026.12.23): the Markdown files at any depth below
 * `.cursor/agents`, `.claude/agents` and `.grok/agents` of the opened folder, then of
 * the home. The first of a name wins. Without a `name` an agent is called by its
 * file. One without a text does not load. `cursor-agent` reads none of the home,
 * the editor does. The `tools` of an agent for Claude Code are not named in the
 * documentation, so they are kept only as they are written.
 */
export const AGENT_DIRS = [".cursor/agents", ".claude/agents", ".grok/agents"] as const;

export async function agentsOf(
  /** The strongest first; `plugin`: the one they are from. */
  places: readonly (Base & { plugin?: string })[],
  onUnread: OnUnread,
): Promise<{ nodes: AgentNode[]; edges: Edge[] }> {
  const nodes: AgentNode[] = [];
  const byName = new Map<string, AgentNode[]>();
  const isAgent = /\.(?:mdc?|markdown)$/i;
  for (const { place, dir, plugin } of places) {
    const layer = plugin ? "plugin" : place.layer;
    const unread = place.layer === "project" ? onUnread : undefined;
    for (const rel of isAgent.test(dir) ? [dir] : await place.files(dir, unread)) {
      const text = isAgent.test(rel) ? await place.read(rel) : null;
      if (text === null) continue;
      const { data, body, present } = headerOf(text);
      // A README next to the agents.
      if (!present) continue;
      const plain = (rel.split("/").at(-1) ?? rel).replace(isAgent, "").replace(/[\s_]+/g, "-");
      const name = asString(data.name) ?? plain;
      const description = asString(data.description);
      const model = asString(data.model);
      const node: AgentNode = {
        id: nodeId(VENDOR, "agent", layer, plugin ? `${plugin}:${name}` : name),
        kind: "agent",
        name,
        vendor: VENDOR,
        layer,
        source: { file: place.show(rel), range: [1, countLines(text)] },
        load: "on-invoke",
        raw: data,
        ...(description ? { description } : {}),
        ...(model ? { model } : {}),
      };
      nodes.push(node);
      if (body.trim() === "") markNotLoaded(node, "no-text");
      else byName.set(name, [...(byName.get(name) ?? []), node]);
    }
  }
  makeUnique(nodes);
  return { nodes, edges: [...byName.values()].flatMap((group) => overrideChain(group)) };
}

/** Subagents documentation, December 2026: "within a nesting limit". */
export const handsOn: NonNullable<HarnessAdapter["handsOn"]> = (from) =>
  from.kind === "agent"
    ? {
        can: "yes",
        reason: "a subagent may start others, unless it was started by a subagent itself",
      }
    : { can: "yes", reason: "the main agent may start any subagent" };
