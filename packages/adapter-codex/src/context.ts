import { type ContextPoint, defaultResolveContext, type LoadedItem } from "@daedalyze/adapter-kit";
import type { AgentNode, HarnessIR, IRNode } from "@daedalyze/ir";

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

function listings(ir: HarnessIR, withAgents: boolean): LoadedItem[] {
  return ir.nodes.flatMap((node: IRNode): LoadedItem[] => {
    if (node.load !== "on-invoke" && node.load !== "always") return [];
    if (node.kind === "skill") {
      return [
        {
          nodeId: node.id,
          part: "name",
          reason: "skill listing has names and locations only (Codex 0.176+)",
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
    if (node.kind === "agent" && withAgents) {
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
 * Codex context semantics (December 2026 docs and source):
 *
 * - Main agent at start: the AGENTS.md chain (root to launch directory) under
 *   the shared `project_doc_max_bytes` budget computed at parse time; skills
 *   by name and path; custom agents by description; MCP servers by name, as
 *   their tools are deferred to tool search.
 * - Custom agent (`agent`): its TOML (developer instructions) in full, the
 *   same AGENTS.md chain (the child re-discovers it from the inherited
 *   working directory), the inherited skill listing and MCP servers.
 *
 * Not modelled: the global `~/.codex/AGENTS.md`, `allow_implicit_invocation`
 * in `agents/openai.yaml`, `[features] omit_skill_descriptions = false`,
 * `skills.config` of an agent, the listing budget of 2% of the context
 * window, `enabled_tools` / `disabled_tools`.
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
