import {
  listManagedDir,
  markNotLoaded,
  type RepoRef,
  readHomeText,
  readManagedText,
} from "@daedalyze/adapter-kit";
import type { IRNode, Layer } from "@daedalyze/ir";
import { parse as parseJsonc } from "jsonc-parser";

/**
 * Which instruction files Claude Code reads (documentation of December 2026,
 * `AGENTS.md` since 2.1.277). By default `AGENTS.md` stands in for a missing `CLAUDE.md`.
 */
export type InstructionFiles =
  "claude-md-or-agents-md" | "claude-md-and-agents-md" | "claude-md" | "managed-only";

const MODES: readonly string[] = [
  "claude-md-or-agents-md",
  "claude-md-and-agents-md",
  "claude-md",
  "managed-only",
] satisfies InstructionFiles[];

/** The built-in plugin that reads the files; the second id is the one before 2.1.285. */
const PLUGIN_IDS = ["cc-plugin-agents-md@builtin", "agents-md@builtin"];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The choice of one settings file; undefined when it makes none. */
export function instructionFilesOf(settings: unknown): InstructionFiles | undefined {
  if (!isRecord(settings)) return undefined;
  const { enabledPlugins, pluginConfigs } = settings;
  if (isRecord(enabledPlugins) && PLUGIN_IDS.some((id) => enabledPlugins[id] === false)) {
    return "claude-md";
  }
  if (!isRecord(pluginConfigs)) return undefined;
  for (const id of PLUGIN_IDS) {
    const config = pluginConfigs[id];
    const mode = isRecord(config) && isRecord(config.options) && config.options.instructionFiles;
    if (typeof mode === "string" && MODES.includes(mode)) return mode as InstructionFiles;
  }
  return undefined;
}

/**
 * The mode in force: managed settings win over the user's. Project and local
 * settings are ignored by the vendor. Layers that are not read leave the default.
 */
export async function instructionMode(
  repo: RepoRef,
  vendor: string,
  wants: (layer: Layer) => boolean,
): Promise<InstructionFiles> {
  let mode: InstructionFiles | undefined;
  if (wants("user")) {
    mode = instructionFilesOf(
      parseJsonc((await readHomeText(repo, ".claude/settings.json")) ?? ""),
    );
  }
  if (wants("managed")) {
    const parts = (await listManagedDir(repo, vendor, "managed-settings.d"))
      .filter((e) => !e.isDirectory && e.name.endsWith(".json") && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((name) => `managed-settings.d/${name}`);
    for (const rel of ["managed-settings.json", ...parts]) {
      mode =
        instructionFilesOf(parseJsonc((await readManagedText(repo, vendor, rel)) ?? "")) ?? mode;
    }
  }
  return mode ?? "claude-md-or-agents-md";
}

/** `managed-only`: what would load at launch from the other layers does not. */
export function keepManagedOnly(nodes: readonly IRNode[]): void {
  for (const node of nodes) {
    if (node.kind !== "instruction" && node.kind !== "rule") continue;
    if (node.layer !== "managed" && node.load === "always") markNotLoaded(node, "setting");
  }
}
