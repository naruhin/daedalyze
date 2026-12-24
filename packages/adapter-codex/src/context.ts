import { type ContextPoint, defaultResolveContext, type LoadedItem } from "@daedalyze/adapter-kit";
import type { AgentNode, HarnessIR, IRNode } from "@daedalyze/ir";
import { isListed } from "./skills.ts";

const byId = (a: LoadedItem, b: LoadedItem): number =>
  a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;

function instructions(ir: HarnessIR): LoadedItem[] {
  return ir.nodes.flatMap((node): LoadedItem[] => {
    if (node.kind !== "instruction" || node.load !== "always") return [];
    const cut = node.ext?.truncatedToBytes;
    return [
      {
        nodeId: node.id,
        part: "full",
        ...(typeof cut === "number" ? { truncate: { unit: "bytes" as const, max: cut } } : {}),
        reason:
          typeof cut === "number"
            ? `AGENTS.md chain, cut at ${cut} bytes by project_doc_max_bytes`
            : "AGENTS.md chain from the project root to the launch directory",
        origin: "computed",
      },
    ];
  });
}

/** Codex drops an agent file that lacks one of the three. */
const isUsable = ({ raw }: AgentNode): boolean => {
  const data = raw as Record<string, unknown>;
  return ["name", "description", "developer_instructions"].every(
    (key) => typeof data[key] === "string",
  );
};

function listings(ir: HarnessIR, withAgents: boolean): LoadedItem[] {
  return ir.nodes.flatMap((node: IRNode): LoadedItem[] => {
    if (node.load !== "on-invoke" && node.load !== "always") return [];
    if (node.kind === "skill") {
      if (!isListed(node) || node.ext?.listing === "none") return [];
      const described = node.ext?.listing === "description";
      return [
        {
          nodeId: node.id,
          part: described ? "metadata" : "name",
          reason: described
            ? "skill listing with descriptions (omit_skill_descriptions = false)"
            : "skill listing has names and locations only (Codex 0.176+)",
          origin: "computed",
        },
      ];
    }
    if (node.kind === "mcpServer") {
      return [
        {
          nodeId: node.id,
          part: "name",
          reason: "MCP tools are deferred to tool search on models that support it",
          origin: "computed",
        },
      ];
    }
    if (node.kind === "agent" && withAgents && isUsable(node)) {
      return [
        {
          nodeId: node.id,
          part: "metadata",
          reason: "description shown when choosing an agent to spawn",
          origin: "computed",
        },
      ];
    }
    return [];
  });
}

/**
 * Codex context semantics (December 2026 docs and source, compared with the prompt
 * of Codex 0.166 and 0.180, see `test/reality`):
 *
 * - Main agent at start: the AGENTS.md chain (root to launch directory) under
 *   the shared `project_doc_max_bytes` budget computed at parse time; skills
 *   by name and path; custom agents by description; MCP servers by name, as
 *   their tools are deferred to tool search.
 * - Custom agent (`agent`): its TOML (developer instructions) in full, the
 *   same AGENTS.md chain (the child re-discovers it from the inherited
 *   working directory), the inherited skill listing and MCP servers.
 *
 * Before 0.176 the listing of skills had their descriptions.
 *
 * Not modelled: the global `~/.codex/AGENTS.md`, `skills.config` and
 * `project_root_markers` of the user, the listing budget of 2% of the context
 * window, `enabled_tools` / `disabled_tools`, the `instructions` an MCP server
 * sends (part of the prompt since 0.180, but only the running server knows them).
 */
export function resolveContext(ir: HarnessIR, at: ContextPoint): LoadedItem[] {
  if (at.phase !== "session-start") return defaultResolveContext(ir, at);
  if (at.agent === undefined) return [...instructions(ir), ...listings(ir, true)].sort(byId);

  const agent = ir.nodes.find(
    (node): node is AgentNode => node.kind === "agent" && node.name === at.agent,
  );
  if (!agent) return [];
  return [
    {
      nodeId: agent.id,
      part: "full" as const,
      reason: "custom agent instructions",
      origin: "computed" as const,
    },
    ...instructions(ir),
    ...listings(ir, false),
  ].sort(byId);
}
