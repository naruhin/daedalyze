import { isOutsideRepo, type OtherRun, type RepoRef } from "@daedalyze/adapter-kit";
import type { HarnessIR } from "@daedalyze/ir";
import { parse as parseJsonc } from "jsonc-parser";
import { settingsFiles } from "./permissions.ts";

/**
 * Settings whose value is a command that Claude Code runs, those it takes from
 * the files of a repository (settings reference, December 2026). They start
 * once the folder is trusted, `awsAuthRefresh` and `gcpAuthRefresh` only when
 * the credentials have run out.
 */
const COMMANDS = [
  "apiKeyHelper",
  "awsAuthRefresh",
  "awsCredentialExport",
  "fileSuggestion",
  "gcpAuthRefresh",
  "otelHeadersHelper",
  "statusLine",
] as const;

/** Those settings, and hooks and MCP servers in the header of a skill, command or agent. */
export async function otherRuns(
  ir: HarnessIR,
  repo: RepoRef,
  rangeOf: (text: string, path: (string | number)[]) => [number, number],
): Promise<OtherRun[]> {
  const found: OtherRun[] = [];
  for (const { file, text } of await settingsFiles(repo, ["project", "local"])) {
    const settings = parseJsonc(text) as Record<string, unknown>;
    for (const name of COMMANDS)
      if (settings[name] !== undefined && settings[name] !== null)
        found.push({ name, value: settings[name], source: { file, range: rangeOf(text, [name]) } });
  }
  for (const node of ir.nodes) {
    if (node.kind !== "skill" && node.kind !== "command" && node.kind !== "agent") continue;
    if (node.ext?.notLoaded !== undefined) continue;
    if (isOutsideRepo(node.source.file) && node.layer !== "plugin") continue;
    const { hooks, mcpServers } = (node.raw ?? {}) as Record<string, unknown>;
    if (isFilled(hooks))
      found.push({ name: `hooks of ${node.kind} ${node.name}`, value: hooks, source: node.source });
    if (node.kind === "agent" && isFilled(mcpServers))
      found.push({
        name: `MCP servers of agent ${node.name}`,
        value: mcpServers,
        source: node.source,
      });
  }
  return found;
}

const isFilled = (value: unknown): boolean =>
  value !== null && typeof value === "object" && Object.keys(value).length > 0;
