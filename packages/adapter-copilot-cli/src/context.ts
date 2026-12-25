import { type ContextPoint, defaultResolveContext, type LoadedItem } from "@daedalyze/adapter-kit";
import type { AgentNode, HarnessIR, IRNode } from "@daedalyze/ir";
import { isListed as agentIsListed, getsInstructions, reachOf } from "./agents.ts";
import { isListed as skillIsListed } from "./skills.ts";

const byId = (a: LoadedItem, b: LoadedItem): number =>
  a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;

/** A file with what it imports: every importer brings a copy of its own. */
function withImports(node: IRNode, reason: string): LoadedItem[] {
  const imports = Array.isArray(node.ext?.imports) ? (node.ext.imports as string[]) : [];
  return [
    { nodeId: node.id, part: "full", reason, origin: "computed" },
    ...imports.map(
      (nodeId): LoadedItem => ({
        nodeId,
        part: "full",
        reason: `imported by ${node.name}`,
        origin: "computed",
      }),
    ),
  ];
}

const isImportedOnly = (node: IRNode): boolean => node.ext?.importedOnly === true;

function instructions(ir: HarnessIR): LoadedItem[] {
  return ir.nodes.flatMap((node): LoadedItem[] => {
    if (node.kind !== "instruction" || isImportedOnly(node)) return [];
    if (node.load === "always") return withImports(node, "loaded at start");
    if (node.load !== "conditional" || node.ext?.listed !== true) return [];
    return [
      {
        nodeId: node.id,
        part: "name",
        reason: "listed with its pattern; the text comes with a matching file",
        origin: "computed",
      },
    ];
  });
}

interface Reach {
  skills: boolean;
  agents: boolean;
  server: (name: string) => boolean;
}

function listings(ir: HarnessIR, reach: Reach): LoadedItem[] {
  return ir.nodes.flatMap((node): LoadedItem[] => {
    if (node.kind === "skill" || node.kind === "command") {
      if (!reach.skills || !skillIsListed(node)) return [];
      return [
        {
          nodeId: node.id,
          part: "metadata",
          reason: "name and description are listed for selection",
          origin: "computed",
        },
      ];
    }
    if (node.kind === "agent") {
      if (!reach.agents || !agentIsListed(node)) return [];
      return [
        {
          nodeId: node.id,
          part: "metadata",
          reason: "description shown when choosing an agent",
          origin: "computed",
        },
      ];
    }
    if (node.kind !== "mcpServer" || node.load !== "always" || !reach.server(node.name)) return [];
    return [
      {
        nodeId: node.id,
        part: "full",
        reason: "tool definitions, unless the model has tool search",
        // Which models have it is not documented.
        origin: "unknown",
      },
    ];
  });
}

const EVERYTHING: Reach = { skills: true, agents: true, server: () => true };

/**
 * Context semantics of Copilot CLI (compared with 1.0.129, see `test/reality`):
 *
 * - Main agent at start: the instructions in full, with a copy of what each of
 *   them imports; scoped instructions by path; skills, commands and agents by
 *   description; the tools of the MCP servers.
 * - Custom agent as a subagent (`agent`): its text; the instructions only with
 *   `include-custom-instructions`; the lists of skills and agents and the
 *   servers as far as its `tools` allow. Started by the user with `--agent` it
 *   gets the instructions too, which is not modelled.
 * - File access: scoped instructions that match, and the instructions of the
 *   directories on the way to the file.
 *
 * Not modelled: servers and hooks of a single agent (`mcp-servers`, `hooks`),
 * and that a folder has to be trusted before its servers start.
 */
export function resolveContext(ir: HarnessIR, at: ContextPoint): LoadedItem[] {
  if (at.phase !== "session-start") {
    const byNode = new Map(ir.nodes.map((node) => [node.id, node]));
    return defaultResolveContext(ir, at)
      .flatMap((item) => {
        const node = byNode.get(item.nodeId);
        if (node?.kind !== "instruction") return [item];
        return isImportedOnly(node) ? [] : withImports(node, item.reason);
      })
      .sort(byId);
  }
  if (at.agent === undefined) return [...instructions(ir), ...listings(ir, EVERYTHING)].sort(byId);

  const agent = ir.nodes.find(
    (node): node is AgentNode =>
      node.kind === "agent" && node.name === at.agent && node.load !== "never",
  );
  if (!agent) return [];
  return [
    {
      nodeId: agent.id,
      part: "full" as const,
      reason: "instructions of the agent",
      origin: "computed" as const,
    },
    ...(getsInstructions(agent) ? instructions(ir) : []),
    ...listings(ir, reachOf(agent)),
  ].sort(byId);
}
