import { type ContextPoint, defaultResolveContext, type LoadedItem } from "@daedalyze/adapter-kit";
import type { AgentNode, HarnessIR, IRNode } from "@daedalyze/ir";
import { isListed as instructionIsListed } from "./instructions.ts";
import { MAX_DESCRIPTION, isListed as skillIsListed } from "./skills.ts";

const byId = (a: LoadedItem, b: LoadedItem): number =>
  a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;

/** The limit of AGENTS.md and CLAUDE.md, of a text that is over it. */
function cutOf(node: IRNode | undefined): Pick<LoadedItem, "truncate"> {
  const max = node?.ext?.truncatedToBytes;
  return typeof max === "number" ? { truncate: { unit: "bytes", max } } : {};
}

/** The limit of a description in the list of skills. */
function listed(name: string, description: string | undefined): Pick<LoadedItem, "truncate"> {
  return description && description.length > MAX_DESCRIPTION
    ? { truncate: { unit: "chars", max: `${name}: `.length + MAX_DESCRIPTION } }
    : {};
}

function atStart(node: IRNode): Omit<LoadedItem, "nodeId" | "origin"> | null {
  switch (node.kind) {
    case "instruction":
      if (node.load === "always")
        return { part: "full", reason: "loaded at start", ...cutOf(node) };
      return instructionIsListed(node)
        ? { part: "metadata", reason: "its description is listed; the model asks for the text" }
        : null;
    case "skill":
      return node.load === "on-invoke" && skillIsListed(node)
        ? {
            part: "metadata",
            reason: "name and description are listed for selection",
            ...listed(node.name, node.description),
          }
        : null;
    case "agent":
      return node.load === "on-invoke"
        ? { part: "metadata", reason: "description shown when choosing a subagent" }
        : null;
    default:
      return null;
  }
}

/**
 * Context semantics of Cursor (documentation of December 2026, and the code of
 * `cursor-agent` 2026.12.23; not compared with a running Cursor):
 *
 * - Main agent at start: AGENTS.md, CLAUDE.md and the rules that always apply in
 *   full; rules by their description, skills and subagents by name and description. Commands are
 *   the user's alone. The definitions of MCP tools are kept in files, so only
 *   their names are counted.
 * - File access: rules, AGENTS.md and skills whose patterns or directory match.
 * - Subagent: its text. It gets none of the conversation, and has every tool;
 *   whether the rules reach it is not documented, so they are given as not known.
 */
export function resolveContext(ir: HarnessIR, at: ContextPoint): LoadedItem[] {
  const byNode = new Map(ir.nodes.map((node) => [node.id, node]));
  if (at.phase !== "session-start")
    return defaultResolveContext(ir, at).flatMap((item) => {
      const node = byNode.get(item.nodeId);
      if (node?.kind === "skill" && at.phase === "file-access" && !skillIsListed(node)) return [];
      return [{ ...item, ...cutOf(node) }];
    });

  const agent = ir.nodes.find(
    (node): node is AgentNode =>
      node.kind === "agent" && node.name === at.agent && node.load !== "never",
  );
  if (at.agent !== undefined && !agent) return [];
  const items = ir.nodes.flatMap((node): LoadedItem[] => {
    if (node.kind === "mcpServer" && node.load === "always")
      return [
        {
          nodeId: node.id,
          part: "name",
          reason: "the model reads the definitions of its tools from files",
          origin: "unknown",
        },
      ];
    const item = atStart(node);
    return item ? [{ nodeId: node.id, ...item, origin: agent ? "unknown" : "computed" }] : [];
  });
  if (agent)
    items.push({
      nodeId: agent.id,
      part: "full",
      reason: "instructions of the subagent",
      origin: "computed",
    });
  // Of itself a subagent needs no line in the list.
  return items.filter((item) => item.nodeId !== agent?.id || item.part === "full").sort(byId);
}
