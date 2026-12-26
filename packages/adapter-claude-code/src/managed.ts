import type { RepoRef } from "@daedalyze/adapter-kit";
import {
  asString,
  asStringList,
  hooksFromEventMap,
  listManagedDir,
  managedFile,
  markNotLoaded,
  nodeId,
  readManagedText,
  walkManaged,
} from "@daedalyze/adapter-kit";
import type { Edge, HookNode, IRNode, Layer, McpServerNode } from "@daedalyze/ir";
import { parse as parseJsonc } from "jsonc-parser";

/**
 * The managed layer: what an organization deploys to a system directory.
 * Follows the managed settings, managed MCP, memory, skills and sub-agents
 * pages of December 2026:
 * - `CLAUDE.md`, `.claude/skills/` and `.claude/agents/` in the directory; the
 *   `claudeMd` key of the settings adds instructions without a file.
 * - `managed-settings.json`, then `managed-settings.d/*.json` by name (hidden
 *   files ignored). Lists combine, a later single value replaces the earlier
 *   one, a later `managedMcpServers` entry replaces the earlier one whole.
 * - `managed-mcp.json` takes exclusive control: servers from anywhere else,
 *   except `managedMcpServers`, do not load.
 * - `allowManagedHooksOnly` and `strictPluginOnlyCustomization` switch off
 *   components of the other layers.
 *
 * Only the files are read. Policies delivered from the claude.ai console, by a
 * macOS profile or in the Windows registry are not, and they outrank the files.
 * `allowedMcpServers` and `deniedMcpServers` are in `mcp-lists.ts`.
 */

const VENDOR = "claude-code";
const LAYER: Layer = "managed";

export function managedDir(platform: NodeJS.Platform): string {
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode";
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode";
  return "/etc/claude-code";
}

interface ManagedSource {
  file: string;
  text: string;
  layer: Layer;
}

/** The adapter's node builders; they push into the same node list. */
export interface ManagedBuilders {
  addInstruction(source: ManagedSource): void;
  /** Instructions written as a string at `path` of a JSON file. */
  addInlineInstruction(source: ManagedSource, path: string[], text: string): void;
  addSkill(source: ManagedSource, dirName: string): void;
  addAgent(source: ManagedSource): void;
  addPlugin(source: ManagedSource, name: string, value: unknown): void;
  mcpNode(name: string, raw: unknown, source: McpServerNode["source"]): McpServerNode;
  rangeOf(text: string, path: (string | number)[]): [number, number];
}

type Surface = "skills" | "agents" | "hooks" | "mcp";
const SURFACES: readonly Surface[] = ["skills", "agents", "hooks", "mcp"];

/** What the policy says about the components of the other layers. */
export interface ManagedPolicy {
  managedHooksOnly: boolean;
  exclusiveMcp: boolean;
  /** Surfaces closed to user and project files. */
  pluginOnly: ReadonlySet<Surface>;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export async function parseManagedLayer(
  repo: RepoRef,
  nodes: IRNode[],
  build: ManagedBuilders,
): Promise<ManagedPolicy> {
  const read = async (rel: string): Promise<ManagedSource | null> => {
    const text = await readManagedText(repo, VENDOR, rel);
    return text === null ? null : { file: managedFile(VENDOR, rel), text, layer: LAYER };
  };

  const memory = await read("CLAUDE.md");
  if (memory) build.addInstruction(memory);
  for (const entry of await listManagedDir(repo, VENDOR, ".claude/skills")) {
    if (!entry.isDirectory) continue;
    const source = await read(`.claude/skills/${entry.name}/SKILL.md`);
    if (source) build.addSkill(source, entry.name);
  }
  for (const rel of await walkManaged(repo, VENDOR, ".claude/agents", (_p, name) =>
    name.endsWith(".md"),
  )) {
    const source = await read(rel);
    if (source) build.addAgent(source);
  }

  const parts = (await listManagedDir(repo, VENDOR, "managed-settings.d"))
    .filter((e) => !e.isDirectory && e.name.endsWith(".json") && !e.name.startsWith("."))
    .map((e) => e.name)
    // Alphabetical as the vendor sorts: by code unit, not by locale.
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => `managed-settings.d/${name}`);

  const hooks: HookNode[] = [];
  const plugins = new Map<string, { source: ManagedSource; value: unknown }>();
  const servers = new Map<string, McpServerNode>();
  const pluginOnly = new Set<Surface>();
  let managedHooksOnly = false;
  let claudeMd: { source: ManagedSource; text: string } | undefined;

  for (const rel of ["managed-settings.json", ...parts]) {
    const source = await read(rel);
    const root: unknown = source && parseJsonc(source.text);
    if (!source || !isRecord(root)) continue;
    hooks.push(
      ...hooksFromEventMap({
        vendor: VENDOR,
        layer: LAYER,
        file: source.file,
        events: root.hooks,
        rangeOf: (event, group, index) =>
          build.rangeOf(source.text, ["hooks", event, group, "hooks", index]),
      }),
    );
    if (isRecord(root.enabledPlugins)) {
      for (const [name, value] of Object.entries(root.enabledPlugins))
        plugins.set(name, { source, value });
    }
    if (isRecord(root.managedMcpServers)) {
      for (const [name, raw] of Object.entries(root.managedMcpServers)) {
        const range = build.rangeOf(source.text, ["managedMcpServers", name]);
        servers.set(name, build.mcpNode(name, raw, { file: source.file, range }));
      }
    }
    if (typeof root.allowManagedHooksOnly === "boolean")
      managedHooksOnly = root.allowManagedHooksOnly;
    const strict = root.strictPluginOnlyCustomization;
    const named = strict === true ? SURFACES : (asStringList(strict) ?? []);
    for (const surface of SURFACES) if (named.includes(surface)) pluginOnly.add(surface);
    const text = asString(root.claudeMd);
    if (text !== undefined) claudeMd = { source, text };
  }

  if (claudeMd) build.addInlineInstruction(claudeMd.source, ["claudeMd"], claudeMd.text);
  for (const [name, { source, value }] of [...plugins].sort(([a], [b]) => (a < b ? -1 : 1)))
    build.addPlugin(source, name, value);
  const taken = new Map<string, number>();
  for (const hook of hooks) {
    // Hooks of several files share positional names: number the repeats.
    const n = (taken.get(hook.name) ?? 0) + 1;
    taken.set(hook.name, n);
    const name = n === 1 ? hook.name : `${hook.name}#${n}`;
    nodes.push({ ...hook, name, id: nodeId(VENDOR, "hook", LAYER, name) });
  }

  const mcp = await read("managed-mcp.json");
  const declared: unknown = mcp && parseJsonc(mcp.text);
  const exclusiveMcp = isRecord(declared) && isRecord(declared.mcpServers);
  if (mcp && exclusiveMcp) {
    // For a name in both places the file's entry wins.
    for (const [name, raw] of Object.entries(declared.mcpServers as Record<string, unknown>)) {
      const range = build.rangeOf(mcp.text, ["mcpServers", name]);
      servers.set(name, build.mcpNode(name, raw, { file: mcp.file, range }));
    }
  }
  nodes.push(...servers.values());
  return { managedHooksOnly, exclusiveMcp, pluginOnly };
}

const SURFACE_OF: Partial<Record<IRNode["kind"], Surface>> = {
  skill: "skills",
  command: "skills",
  agent: "agents",
  hook: "hooks",
  mcpServer: "mcp",
};

/** Marks the components of the other layers that the policy keeps out of the session. */
export function applyManagedPolicy(
  policy: ManagedPolicy,
  nodes: readonly IRNode[],
  edges: readonly Edge[],
): void {
  // Plugins the policy itself turns on keep their hooks.
  const forced = new Set(
    nodes
      .filter((n) => n.kind === "plugin" && n.layer === LAYER && n.ext?.enabled === true)
      .map((n) => n.id),
  );
  const ofForced = new Set(
    edges.filter((e) => e.type === "contains" && forced.has(e.from)).map((e) => e.to),
  );
  for (const node of nodes) {
    if (node.layer === LAYER) continue;
    const surface = SURFACE_OF[node.kind];
    if (surface === undefined) continue;
    if (node.kind === "mcpServer" && policy.exclusiveMcp) markNotLoaded(node, "managed-mcp");
    else if (node.kind === "hook" && policy.managedHooksOnly && !ofForced.has(node.id))
      markNotLoaded(node, "managed-hooks-only");
    else if (policy.pluginOnly.has(surface) && node.layer !== "plugin")
      markNotLoaded(node, "managed-plugin-only");
  }
}
