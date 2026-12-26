import { join, posix } from "node:path";
import {
  asString,
  asStringList,
  countLines,
  type Detection,
  type HarnessAdapter,
  HOME_PREFIX,
  hooksFromEventMap,
  type LayerSet,
  launchDirOf,
  lineAt,
  linkTarget,
  listDir,
  listHomeDir,
  markNotLoaded,
  missingHookScripts,
  nodeId,
  parseFrontmatter,
  placeOf,
  type RepoRef,
  type RuleOptions,
  readConfig,
  readHomeJsonPart,
  readHomeText,
  readText,
  realFile,
  redactServer,
  rulesOf,
  type SourceDiagnostic,
  samePath,
  sortIR,
  underDir,
  unreadLink,
  walk,
  walkHome,
  walkLinked,
} from "@daedalyze/adapter-kit";
import {
  type Edge,
  type HarnessIR,
  type HookNode,
  type InstructionNode,
  IR_SCHEMA_VERSION,
  type IRNode,
  type Layer,
  type LoadMode,
  type McpServerNode,
  type PluginNode,
} from "@daedalyze/ir";
import { findNodeAtLocation, parse as parseJsonc, parseTree } from "jsonc-parser";
import { instructionMode, keepManagedOnly } from "./agents-md.ts";
import { frontmatterReferences, resolveContext } from "./context.ts";
import { forbiddenGrants } from "./grants.ts";
import { handsOn } from "./handoff.ts";
import { headless } from "./headless.ts";
import { addImports } from "./imports.ts";
import { followTrace, liveSessions } from "./live.ts";
import { applyManagedPolicy, managedDir, parseManagedLayer } from "./managed.ts";
import { type ConfiguredServer, mcpLists } from "./mcp-lists.ts";
import { model } from "./model.ts";
import { otherRuns } from "./other-runs.ts";
import { overrideEdges } from "./overrides.ts";
import { unrestrictedShell } from "./permissions.ts";
import { addPluginContents } from "./plugins.ts";
import { runs } from "./runs.ts";
import { importTrace, minePrompts, traceSources } from "./trace.ts";
import { instructionFile, ownParts, write } from "./write.ts";

export { CLAUDE_CODE_LIMITS, resolveContext } from "./context.ts";
export { CLAUDE_CODE_VERSION, headless } from "./headless.ts";
export { followTrace, liveSessions } from "./live.ts";
export { CLAUDE_MODEL, model } from "./model.ts";
export {
  encodeProjectDir,
  importTrace,
  minePrompts,
  parseMcpTool,
  runDetails,
  traceSources,
} from "./trace.ts";

const VENDOR = "claude-code";
const DEFAULT_LAYERS: LayerSet = ["project", "local"];

/**
 * Claude Code adapter: project, local, user and managed layers.
 *
 * Loading follows the Claude Code docs as of December 2026 (memory, skills,
 * sub-agents, settings pages):
 * - `CLAUDE.md`, `CLAUDE.local.md`, rules, skills, agents and commands of the
 *   launch directory and of every ancestor up to the repository root load at
 *   start.
 * - `CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules` and `.claude/skills` of a
 *   directory below the launch directory load once a file there is touched:
 *   `load: "conditional"` with `scope.paths: ["<dir>/**"]`. Nested agents and
 *   commands are not documented to load and are not read.
 * - `settings.json`, `settings.local.json` and `.mcp.json` are read from the
 *   launch directory only.
 * - `AGENTS.md` stands in for a missing `CLAUDE.md`, unless the user or managed
 *   settings choose otherwise (see `agents-md.ts`).
 * - The user layer is `~/.claude`: CLAUDE.md, rules, skills, agents, commands,
 *   hooks of settings.json, enabled plugins of every settings layer.
 * - With the user layer, `~/.claude.json` is read only for MCP servers of the
 *   user and local scopes and for `disabledMcpjsonServers` of the launch
 *   directory; server entries are redacted (see `redactServer`).
 * - With the user layer, enabled plugins are opened from their installed copy
 *   under `~/.claude/plugins/` (see `plugins.ts`): skills, agents, commands,
 *   hooks and MCP servers, in the `plugin` layer.
 *
 * - The managed layer is read from the system directory in
 *   `RepoRef.managedDirs`; its policy can switch off components of the other
 *   layers (see `managed.ts`).
 * - Of several components of one name only the strongest loads (see
 *   `overrides.ts`).
 *
 * `CLAUDE_CONFIG_DIR` moves `~/.claude`, and `~/.claude.json` into it (checked with
 * `claude mcp list` of 2.1.358). Paths in the IR stay `~/.claude/...`.
 */
export const adapter: HarnessAdapter = {
  id: VENDOR,
  upstream: ">=2.1.0",
  cli: { command: "claude" },
  homeVariable: { name: "CLAUDE_CONFIG_DIR", directory: ".claude", files: [".claude.json"] },
  harnessFiles: {
    upward: [
      ".claude/agents/**",
      ".claude/commands/**",
      ".claude/hooks/**",
      ".claude/settings.json",
      ".mcp.json",
    ],
    // AGENTS.md counts where it is read, which the parsed files tell.
    anywhere: ["**/CLAUDE.md", "**/.claude/rules/**", "**/.claude/skills/**"],
  },
  kinds: ["instruction", "rule", "skill", "agent", "command", "hook", "mcpServer", "plugin"],
  capabilities: {
    // Session-start loads are not in the transcript; only lazy nested CLAUDE.md loads are.
    instructionLoad: "computed",
    hooks: "declarative",
    traceImport: true,
    headlessRun: true,
    mcpMock: false,
    write: true,
  },
  // Names extracted from the bundles of npm releases 1.0.0, 1.0.60, 1.0.128, 2.0.0, 2.0.40
  // (2.0.37 and 2.0.41), 2.0.77, 2.1.0, 2.1.100, 2.1.200, 2.1.280 and 2.1.353. Ranges are
  // widened to the sampled releases around a change: `since` is the last sample without the
  // name, `until` the first sample without it again. A name gated by a flag or a plan counts
  // as built in. Sessions without a version match every entry.
  builtins: {
    tools: [
      { name: "Bash", shell: true, about: "runs a shell command" },
      { name: "Read", about: "reads a file" },
      { name: "Edit", about: "edits a file" },
      { name: "Write", about: "writes a file" },
      { name: "Grep", about: "searches file contents" },
      { name: "Glob", about: "finds files by pattern" },
      { name: "Agent", about: "starts a subagent" },
      { name: "Skill", about: "invokes a skill" },
      { name: "WebFetch", about: "fetches a URL" },
      { name: "WebSearch", about: "searches the web" },
    ],
    toolUse: {
      edits: ["Edit", "Write", "MultiEdit", "NotebookEdit"],
      commands: ["Bash", "PowerShell"],
    },
    agents: [
      { name: "Bash", since: "2.0.40", until: "2.1.100" },
      { name: "claude", since: "2.1.100" },
      { name: "claude-code-guide", since: "2.0.40" },
      { name: "comment-thread-analyst", since: "2.1.200" },
      { name: "Explore", since: "2.0.0" },
      { name: "fork", since: "2.1.0" },
      { name: "general-purpose", since: "1.0.0" },
      { name: "output-style-setup", since: "1.0.60", until: "2.0.40" },
      { name: "Plan", since: "2.0.0" },
      { name: "statusline-setup", since: "1.0.60" },
      { name: "web-fetch", since: "2.1.200" },
      { name: "worker", since: "2.1.100" },
      { name: "workflow-subagent", since: "2.1.100" },
    ],
    // Bundled skills and prompt commands that inject a body like a skill does.
    skills: [
      { name: "artifact-capabilities", since: "2.1.200" },
      { name: "artifact-components", since: "2.1.200", until: "2.1.353" },
      { name: "artifact-dashboard", since: "2.1.200", until: "2.1.353" },
      { name: "artifact-data-table", since: "2.1.200", until: "2.1.353" },
      { name: "artifact-design", since: "2.1.100" },
      { name: "artifact-diagramming", since: "2.1.200" },
      { name: "artifact-explainer", since: "2.1.200", until: "2.1.353" },
      { name: "artifact-pr-review", since: "2.1.200", until: "2.1.353" },
      { name: "artifact-report", since: "2.1.200", until: "2.1.353" },
      { name: "auto-mode-setup", since: "2.1.100", until: "2.1.280" },
      { name: "batch", since: "2.1.0" },
      { name: "claude-api", since: "2.1.0" },
      { name: "claude-code-docs", since: "2.1.100" },
      { name: "claude-in-chrome", since: "2.1.0" },
      { name: "code-review", since: "2.1.100" },
      { name: "code-walkthrough", since: "2.1.100", until: "2.1.280" },
      { name: "commit", since: "2.1.200" },
      { name: "commit-push-pr", since: "2.1.100" },
      { name: "cowork-plugin", since: "2.1.100" },
      { name: "dataviz", since: "2.1.100" },
      { name: "debug", since: "2.1.0" },
      { name: "design", since: "2.1.100" },
      { name: "design-sync", since: "2.1.100" },
      { name: "doc", since: "2.1.200", until: "2.1.353" },
      { name: "doctor", since: "2.1.200" },
      { name: "dream", since: "2.1.0", until: "2.1.200" },
      { name: "explain-usage", since: "2.1.200" },
      { name: "fewer-permission-prompts", since: "2.1.100" },
      "init",
      { name: "insights", since: "2.1.0" },
      { name: "keybindings-help", since: "2.1.0" },
      { name: "loop", since: "2.1.0" },
      { name: "memory-types", since: "2.1.100", until: "2.1.353" },
      { name: "output-style:new", since: "1.0.60", until: "2.0.40" },
      { name: "plan-artifact", since: "2.1.100", until: "2.1.280" },
      { name: "plugin-authoring", since: "2.1.200" },
      { name: "pr", since: "2.1.200" },
      { name: "pr-comments", until: "2.1.100" },
      { name: "pr-explainer", since: "2.1.100", until: "2.1.280" },
      { name: "prototype", since: "2.1.200", until: "2.1.353" },
      "review",
      { name: "run", since: "2.1.100" },
      { name: "run-skill-generator", since: "2.1.100" },
      { name: "schedule", since: "2.1.0" },
      { name: "security-review", since: "1.0.60" },
      { name: "send-to-project", since: "2.1.280" },
      { name: "setup-claude", since: "2.1.200" },
      { name: "setup-cowork", since: "2.1.100" },
      { name: "simplify", since: "2.1.0" },
      { name: "slides", since: "2.1.200" },
      { name: "statusline", since: "1.0.60" },
      { name: "team-onboarding", since: "2.1.0" },
      { name: "update-config", since: "2.1.0" },
      { name: "verify", since: "2.1.100" },
      { name: "whiteboard", since: "2.1.200" },
      { name: "workflow-authoring", since: "2.1.200" },
      { name: "workshop", since: "2.1.200", until: "2.1.353" },
    ],
    // Connectors of the claude.ai account appear as `mcp__claude_ai_<Name>__<tool>`.
    mcpServers: ["claude_ai_*"],
  },
  managedDir,
  detect,
  parse,
  diagnose,
  forbiddenGrants: (ir, repo, layers, denied) =>
    forbiddenGrants(ir, repo, layers, denied, rangeOfJson),
  otherRuns: (ir, repo) => otherRuns(ir, repo, rangeOfJson),
  resolveContext,
  traceSources,
  importTrace,
  liveSessions,
  followTrace,
  minePrompts,
  headless,
  model,
  write,
  instructionFile,
  ownParts,
  handsOn,
  runs,
  // Not Bash, which can change files too.
  readTools: ["Read", "Grep", "Glob"],
  // Bump when a fix changes the events of unchanged logs.
  traceVersion: 6,
  // Checked against the bundled code of the npm releases (see SPEC, "Claude Code session logs").
  traceGaps: {
    hooks: [
      // Run outside the conversation; failures go to stderr only.
      {
        events: ["SessionEnd", "Notification", "StopFailure", "InstructionsLoaded"],
        missing: "all",
      },
      // 1.0.x: result lines per hook, none for JSON output without plain text.
      { until: "2.0.0", missing: "silent" },
      // Progress lines and attachments dropped; Stop summaries from 2.0.41.
      { since: "2.0.0", until: "2.0.41", missing: "all" },
      { since: "2.0.41", until: "2.1.8", except: ["Stop", "SubagentStop"], missing: "all" },
      // 2.1.8 to 2.1.84: one hook_progress line per matched hook, complete.
      { since: "2.1.85", until: "2.1.97", except: ["Stop", "SubagentStop"], missing: "all" },
      // 2.1.97+: hook_success without output is dropped; Stop summaries list every hook.
      { since: "2.1.97", except: ["Stop", "SubagentStop"], missing: "silent" },
    ],
  },
};

async function detect(repo: RepoRef): Promise<Detection | null> {
  const files: string[] = [];
  for (const candidate of [
    "CLAUDE.md",
    ".claude/CLAUDE.md",
    ".claude/settings.json",
    ".mcp.json",
  ]) {
    if ((await readText(repo.root, candidate)) !== null) files.push(candidate);
  }
  for (const dir of [".claude/agents", ".claude/skills", ".claude/rules", ".claude/commands"]) {
    if ((await listDir(repo.root, dir)).length > 0) files.push(dir);
  }
  if (files.length > 0) return { vendor: VENDOR, files };
  // Without files of its own Claude Code reads AGENTS.md (since 2.1.277).
  return (await readText(repo.root, "AGENTS.md")) === null
    ? null
    : { vendor: VENDOR, files: ["AGENTS.md"], borrowed: true };
}

/** Collects nodes and edges of one parse. */
class Sink {
  readonly nodes: IRNode[] = [];
  readonly edges: Edge[] = [];
  /** `.mcp.json` servers turned off by `disabledMcpjsonServers` of any settings layer. */
  readonly disabledMcpjson = new Set<string>();
  /** MCP servers as they are configured, secrets included: only to compare them, never for the IR. */
  readonly servers: ConfiguredServer[] = [];
  /** What was skipped or could not be read, for `diagnose`. */
  readonly diagnostics: SourceDiagnostic[] = [];
  constructor(readonly ruleOptions: RuleOptions) {}
}

/** A file to turn into nodes: where it is shown (`file`) and its text. */
interface Source {
  file: string;
  text: string;
  layer: Layer;
}

const MEMORY = /(?:^|\/)CLAUDE(?:\.local)?\.md$/;
/** Read instead of or next to CLAUDE.md, see `agents-md.ts`. */
const AGENTS = /^(?!(?:.*\/)?\.agents\/)(?:.*\/)?AGENTS\.md$/;
const IN_CLAUDE_DIR = /^(?:(.*)\/)?\.claude\/(rules|skills|agents|commands)\/(.+)$/;

/** `apps/web:deploy` for a skill of `apps/web`, plain `deploy` at the root. */
const qualify = (owner: string, name: string): string => (owner === "" ? name : `${owner}:${name}`);

async function parse(repo: RepoRef, layers: LayerSet = DEFAULT_LAYERS): Promise<HarnessIR> {
  const sink = await collect(repo, layers);
  return sortIR({
    schemaVersion: IR_SCHEMA_VERSION,
    vendors: [VENDOR],
    nodes: sink.nodes,
    edges: sink.edges,
  });
}

/** With `args` the command is started without a shell. PowerShell lines are not taken apart. */
function hookWords({ raw, handler }: HookNode): string[] | undefined {
  const { args, shell } = raw as { args?: unknown; shell?: unknown };
  if (handler.type !== "command" || (shell === "powershell" && !args)) return [];
  return Array.isArray(args) ? [handler.command, ...args.map(String)] : undefined;
}

async function diagnose(
  repo: RepoRef,
  layers: LayerSet = DEFAULT_LAYERS,
): Promise<SourceDiagnostic[]> {
  const { nodes, diagnostics } = await collect(repo, DEFAULT_LAYERS);
  const all = layers === DEFAULT_LAYERS ? nodes : (await collect(repo, layers)).nodes;
  const launch = launchDirOf(repo);
  return [
    ...diagnostics,
    ...(await missingHookScripts(repo, nodes, {
      // Hooks run in the current directory, which starts as the launch directory.
      from: () => [launch, ""],
      variables: { CLAUDE_PROJECT_DIR: launch },
      words: hookWords,
    })),
    ...(await unrestrictedShell(repo, all, layers, rangeOfJson)),
  ];
}

const AREA = /(?:^|\/)\.claude(?:\/(rules|skills|agents|commands)(?:\/(.+))?)?$/;

/**
 * Memory files and the files of `.claude/`. Links to skill folders and to rules
 * are followed, as documented. For agents and commands the documentation does not
 * say, so a linked directory of them is reported instead of guessed.
 */
async function projectFiles(repo: RepoRef, diagnostics: SourceDiagnostic[]): Promise<string[]> {
  const files: string[] = [];
  const lost = (file: string, target: "outside" | "missing") =>
    diagnostics.push(unreadLink(VENDOR, file, target));
  for (const path of await walk(
    repo.root,
    "",
    (p) => MEMORY.test(p) || AGENTS.test(p) || AREA.test(p),
  )) {
    const [, area, inner = ""] = AREA.exec(path) ?? [];
    const target = AREA.test(path) ? await linkTarget(repo.root, path) : null;
    if (target === null) {
      files.push(path);
    } else if (area === "skills" && inner.includes("/")) {
      // Links inside a skill folder are its own business.
    } else if (typeof target === "string") {
      lost(path, target);
    } else if (!target.isDirectory) {
      files.push(path);
    } else if (area === "agents" || area === "commands") {
      diagnostics.push({
        code: "unread-link",
        vendor: VENDOR,
        message: `link ${path} is not read: the documentation does not say that Claude Code follows it`,
        recommendation: "Check in a session that they load, or copy the files instead of linking.",
        source: { file: path, range: [1, 1] },
      });
    } else {
      files.push(...(await walkLinked(repo.root, path, lost)));
    }
  }
  return files.sort((a, b) => a.localeCompare(b, "en"));
}

async function collect(repo: RepoRef, layers: LayerSet): Promise<Sink> {
  const launch = launchDirOf(repo);
  const sink = new Sink((await readConfig(repo.root)).rules);
  const wants = (layer: Layer): boolean => layers.includes(layer);
  const read = async (file: string, layer: Layer): Promise<Source | null> => {
    const text = await readText(repo.root, file);
    return text === null ? null : { file, text, layer };
  };

  const files = await projectFiles(repo, sink.diagnostics);
  /** Memory files that may import others. */
  const memory: { source: Source; node: InstructionNode }[] = [];
  const remember = (source: Source, load: LoadMode, paths?: string[]) =>
    memory.push({ source, node: addInstruction(sink, source, load, paths) });
  const skillFiles = new Set<string>();

  /** `.claude/CLAUDE.md` belongs to the directory that holds `.claude/`. */
  const ownerOf = (file: string): string => {
    const dir = posix.dirname(file).replace(/(?:^|\/)\.claude$/, "");
    return dir === "." ? "" : dir;
  };
  const mode = await instructionMode(repo, VENDOR, wants);
  const withMemory = files.filter((file) => MEMORY.test(file)).map(ownerOf);
  const hasMemory = withMemory.some((owner) => placeOf(owner, launch) === "on-path");
  /** Whether AGENTS.md of a directory is read; a CLAUDE.md of the user's own counts too. */
  const readsAgents = (owner: string): boolean =>
    mode === "claude-md-and-agents-md" ||
    (mode === "claude-md-or-agents-md" && !hasMemory && !withMemory.includes(owner));
  const memoryFiles = new Set<string>();
  for (const file of files) {
    if (MEMORY.test(file)) memoryFiles.add(await realFile(repo.root, file));
  }

  for (const file of files) {
    if (MEMORY.test(file)) {
      const layer: Layer = file.endsWith("CLAUDE.local.md") ? "local" : "project";
      if (!wants(layer)) continue;
      const owner = ownerOf(file);
      const place = placeOf(owner, launch);
      if (place === "aside") continue;
      const source = await read(file, layer);
      if (!source) continue;
      if (place === "on-path") remember(source, "always");
      else remember(source, "conditional", [`${owner}/**`]);
      continue;
    }

    if (!wants("project")) continue;
    const match = IN_CLAUDE_DIR.exec(file);
    if (!match) {
      if (!AGENTS.test(file)) continue;
      const owner = ownerOf(file);
      const place = placeOf(owner, launch);
      if (place === "aside" || !readsAgents(owner)) continue;
      // A CLAUDE.md that is a link to this file has brought it in already.
      if (memoryFiles.has(await realFile(repo.root, file))) continue;
      const source = await read(file, "project");
      if (!source) continue;
      if (place === "on-path") remember(source, "always");
      else remember(source, "conditional", [`${owner}/**`]);
      continue;
    }
    const owner = match[1] ?? "";
    const area = match[2] as "rules" | "skills" | "agents" | "commands";
    const inner = match[3] ?? "";
    const place = placeOf(owner, launch);
    if (place === "aside") continue;
    if (!inner.endsWith(".md")) continue;

    if (area === "rules") {
      const source = await read(file, "project");
      if (!source) continue;
      // `paths` are relative to the directory that holds `.claude/`.
      const paths = asStringList(parseFrontmatter(source.text).data.paths);
      const scoped = paths ? underDir(owner, paths) : undefined;
      if (place === "on-path") remember(source, scoped ? "conditional" : "always", scoped);
      else remember(source, "conditional", scoped ?? [`${owner}/**`]);
    } else if (area === "skills") {
      const parts = inner.split("/");
      if (parts.length !== 2 || parts[1] !== "SKILL.md") continue;
      // Several links to one skill load it once.
      const real = await realFile(repo.root, file);
      if (skillFiles.has(real)) continue;
      skillFiles.add(real);
      const source = await read(file, "project");
      if (!source) continue;
      const scope = place === "below" ? [`${owner}/**`] : undefined;
      addSkill(sink, source, owner, parts[0] ?? "", scope);
    } else if (place === "on-path") {
      // Nested agents and commands are not documented to load.
      const source = await read(file, "project");
      if (!source) continue;
      if (area === "agents") addAgent(sink, source, owner);
      else addCommand(sink, source, qualify(owner, inner.slice(0, -".md".length)));
    }
  }

  await addImports(repo, memory, {
    nodes: sink.nodes,
    edges: sink.edges,
    diagnostics: sink.diagnostics,
    add: (source, load, paths) => addInstruction(sink, source, load, paths),
  });

  const prefix = launch === "" ? "" : `${launch}/`;
  const configured = (node: McpServerNode, raw: unknown, name = node.name): McpServerNode => {
    sink.servers.push({ node, name, raw });
    return node;
  };
  if (wants("project")) {
    for (const node of await mcpServers(repo, `${prefix}.mcp.json`))
      sink.nodes.push(configured(node, node.raw));
  }
  const settings: [string, Layer][] = [
    [`${prefix}.claude/settings.json`, "project"],
    [`${prefix}.claude/settings.local.json`, "local"],
  ];
  for (const [file, layer] of settings) {
    if (!wants(layer)) continue;
    const source = await read(file, layer);
    if (source) addSettings(sink, source);
  }

  const policy = wants("managed")
    ? await parseManagedLayer(repo, sink.nodes, {
        addInstruction: (source) => addInstruction(sink, source, "always"),
        addInlineInstruction: (source, path, text) =>
          addInlineInstruction(sink, source, path, text),
        addSkill: (source, dirName) => addSkill(sink, source, "", dirName, undefined),
        addAgent: (source) => addAgent(sink, source, ""),
        addPlugin: (source, name, value) => addPlugin(sink, source, name, value),
        mcpNode: (name, raw, source) =>
          configured(mcpNode(name, redactServer(raw), "managed", source), raw),
        rangeOf: rangeOfJson,
      })
    : undefined;

  if (wants("user")) {
    await parseUserLayer(repo, launch, sink);
    for (const { node, raw } of await claudeJsonServers(repo, launch, sink))
      sink.nodes.push(configured(node, raw));
    // Enabled plugins of every settings layer; their files are in the home directory.
    await addPluginContents(repo, sink.nodes, sink.edges, {
      addSkill: (source, owner, dirName) => addSkill(sink, source, owner, dirName, undefined),
      addAgent: (source, owner) => addAgent(sink, source, owner),
      addCommand: (source, name) => addCommand(sink, source, name),
      // Plugin files may be edited locally; server entries are redacted like `~/.claude.json`.
      mcpNode: (name, raw, source, called) =>
        configured(mcpNode(name, redactServer(raw), "plugin", source), raw, called),
    });
  }
  // A turned-off project server never starts, so its tools are never in context.
  for (const node of sink.nodes) {
    if (
      node.kind === "mcpServer" &&
      node.layer === "project" &&
      sink.disabledMcpjson.has(node.name)
    )
      node.load = "never";
  }
  if (mode === "managed-only") keepManagedOnly(sink.nodes);
  if (policy) applyManagedPolicy(policy, sink.nodes, sink.edges);
  // A server that is refused makes room for a weaker one of its name.
  const refusal = await mcpLists(repo, layers);
  for (const server of refusal ? sink.servers : []) {
    const reason = server.node.load === "never" ? undefined : refusal?.(server);
    if (reason) markNotLoaded(server.node, reason);
  }
  sink.edges.push(...overrideEdges(sink.nodes));
  // After the overrides: a component that lost to another one is not what the list means.
  sink.edges.push(...frontmatterReferences(sink.nodes));
  return sink;
}

/** `~/.claude`: the user layer. Sensitive files are refused by the `*Home*` helpers. */
async function parseUserLayer(repo: RepoRef, launch: string, sink: Sink): Promise<void> {
  const read = async (rel: string): Promise<Source | null> => {
    const text = await readHomeText(repo, rel);
    return text === null ? null : { file: `${HOME_PREFIX}${rel}`, text, layer: "user" };
  };

  const memory = await read(".claude/CLAUDE.md");
  if (memory) addInstruction(sink, memory, "always");

  // User rules: `paths` are relative to the session's working directory.
  for (const rel of await walkHome(repo, ".claude/rules", (_p, name) => name.endsWith(".md"))) {
    const source = await read(rel);
    if (!source) continue;
    const paths = asStringList(parseFrontmatter(source.text).data.paths);
    const scoped = paths ? underDir(launch, paths) : undefined;
    addInstruction(sink, source, scoped ? "conditional" : "always", scoped);
  }

  for (const entry of await listHomeDir(repo, ".claude/skills")) {
    if (!entry.isDirectory) continue;
    const source = await read(`.claude/skills/${entry.name}/SKILL.md`);
    if (source) addSkill(sink, source, "", entry.name, undefined);
  }

  for (const rel of await walkHome(repo, ".claude/agents", (_p, name) => name.endsWith(".md"))) {
    const source = await read(rel);
    if (source) addAgent(sink, source, "");
  }

  for (const rel of await walkHome(repo, ".claude/commands", (_p, name) => name.endsWith(".md"))) {
    const source = await read(rel);
    if (source) addCommand(sink, source, rel.slice(".claude/commands/".length, -".md".length));
  }

  const settings = await read(".claude/settings.json");
  if (settings) {
    const installed = await read(".claude/plugins/installed_plugins.json");
    addSettings(sink, settings, installed ? installedVersions(installed.text) : new Map());
  }
}

/** Imported data and code are context, but hold no rules. */
const NOT_PROSE = /\.(?:jsonc?|ya?ml|toml|[cm]?[jt]sx?)$/i;

function addInstruction(
  sink: Sink,
  source: Source,
  load: LoadMode,
  paths?: string[],
): InstructionNode {
  const { data, body, bodyStartLine } = parseFrontmatter(source.text);
  const instruction: InstructionNode = {
    id: nodeId(VENDOR, "instruction", source.layer, source.file),
    kind: "instruction",
    name: source.file,
    vendor: VENDOR,
    layer: source.layer,
    source: { file: source.file, range: [1, countLines(source.text)] },
    load,
    ...(paths ? { scope: { paths } } : {}),
    raw: data,
  };
  const prose = NOT_PROSE.test(source.file) ? "" : body;
  const rules = rulesOf(instruction, prose, bodyStartLine, sink.ruleOptions);
  sink.nodes.push(instruction, ...rules.nodes);
  sink.edges.push(...rules.edges);
  return instruction;
}

/** Instructions held as a string in a JSON file, e.g. `claudeMd` of managed settings. */
function addInlineInstruction(sink: Sink, source: Source, path: string[], text: string): void {
  const name = `${source.file}#${path.join(".")}`;
  const range = rangeOfJson(source.text, path);
  const instruction: InstructionNode = {
    id: nodeId(VENDOR, "instruction", source.layer, name),
    kind: "instruction",
    name,
    vendor: VENDOR,
    layer: source.layer,
    source: { file: source.file, range },
    load: "always",
    raw: {},
    ext: { textAt: path },
  };
  const rules = rulesOf(instruction, text, 1, sink.ruleOptions);
  // Line numbers inside the string say nothing about the file.
  for (const rule of rules.nodes) rule.source = instruction.source;
  sink.nodes.push(instruction, ...rules.nodes);
  sink.edges.push(...rules.edges);
}

function addSkill(
  sink: Sink,
  source: Source,
  owner: string,
  dirName: string,
  scope: string[] | undefined,
): void {
  const { data } = parseFrontmatter(source.text);
  const name = qualify(owner, asString(data.name) ?? dirName);
  const description = asString(data.description);
  sink.nodes.push({
    id: nodeId(VENDOR, "skill", source.layer, name),
    kind: "skill",
    name,
    vendor: VENDOR,
    layer: source.layer,
    source: { file: source.file, range: [1, countLines(source.text)] },
    load: scope ? "conditional" : "on-invoke",
    ...(scope ? { scope: { paths: scope } } : {}),
    raw: data,
    ...(description ? { description } : {}),
  });
}

function addAgent(sink: Sink, source: Source, owner: string): void {
  const { data } = parseFrontmatter(source.text);
  const name = qualify(owner, asString(data.name) ?? posix.basename(source.file, ".md"));
  const description = asString(data.description);
  const tools = asStringList(data.tools);
  const model = asString(data.model);
  sink.nodes.push({
    id: nodeId(VENDOR, "agent", source.layer, name),
    kind: "agent",
    name,
    vendor: VENDOR,
    layer: source.layer,
    source: { file: source.file, range: [1, countLines(source.text)] },
    load: "on-invoke",
    raw: data,
    ...(description ? { description } : {}),
    ...(tools ? { tools } : {}),
    ...(model ? { model } : {}),
  });
}

function addCommand(sink: Sink, source: Source, name: string): void {
  const { data } = parseFrontmatter(source.text);
  const description = asString(data.description);
  sink.nodes.push({
    id: nodeId(VENDOR, "command", source.layer, name),
    kind: "command",
    name,
    vendor: VENDOR,
    layer: source.layer,
    source: { file: source.file, range: [1, countLines(source.text)] },
    load: "on-invoke",
    raw: data,
    ...(description ? { description } : {}),
  });
}

const rangeOfJson = (text: string, path: (string | number)[]): [number, number] => {
  const tree = parseTree(text);
  const node = tree && findNodeAtLocation(tree, path);
  if (!node) return [1, countLines(text)];
  return [lineAt(text, node.offset), lineAt(text, node.offset + node.length)];
};

/** Hooks and enabled plugins of one settings file. */
function addSettings(sink: Sink, source: Source, versions = new Map<string, string>()): void {
  const root = parseJsonc(source.text) as
    | {
        hooks?: unknown;
        enabledPlugins?: Record<string, unknown>;
        disabledMcpjsonServers?: unknown;
      }
    | undefined;
  for (const name of asStringList(root?.disabledMcpjsonServers) ?? [])
    sink.disabledMcpjson.add(name);
  sink.nodes.push(
    ...hooksFromEventMap({
      vendor: VENDOR,
      layer: source.layer,
      file: source.file,
      events: root?.hooks,
      rangeOf: (event, group, index) =>
        rangeOfJson(source.text, ["hooks", event, group, "hooks", index]),
    }),
  );

  const plugins = root?.enabledPlugins;
  if (!plugins || typeof plugins !== "object" || Array.isArray(plugins)) return;
  for (const name of Object.keys(plugins).sort())
    addPlugin(sink, source, name, plugins[name], versions.get(name));
}

/** One entry of `enabledPlugins`. */
function addPlugin(
  sink: Sink,
  source: Source,
  name: string,
  value: unknown,
  version?: string,
): void {
  const plugin: PluginNode = {
    id: nodeId(VENDOR, "plugin", source.layer, name),
    kind: "plugin",
    name,
    vendor: VENDOR,
    layer: source.layer,
    source: { file: source.file, range: rangeOfJson(source.text, ["enabledPlugins", name]) },
    // The plugin's skills, agents and hooks carry their own load modes once
    // plugin contents are read; the bundle itself is not context.
    load: "never",
    raw: value,
    ext: { enabled: value === true },
    ...(version ? { version } : {}),
  };
  sink.nodes.push(plugin);
}

/** `name@marketplace` -> version from `~/.claude/plugins/installed_plugins.json`. */
function installedVersions(text: string): Map<string, string> {
  const versions = new Map<string, string>();
  const root = parseJsonc(text) as { plugins?: Record<string, unknown> } | undefined;
  for (const [name, installs] of Object.entries(root?.plugins ?? {})) {
    const first = Array.isArray(installs) ? installs[0] : installs;
    const version =
      first && typeof first === "object"
        ? asString((first as Record<string, unknown>).version)
        : undefined;
    if (version) versions.set(name, version);
  }
  return versions;
}

async function mcpServers(repo: RepoRef, file: string): Promise<McpServerNode[]> {
  const text = await readText(repo.root, file);
  if (text === null) return [];
  const root = parseJsonc(text) as { mcpServers?: Record<string, unknown> } | undefined;
  const servers = root?.mcpServers;
  if (!servers || typeof servers !== "object") return [];
  return Object.keys(servers)
    .sort()
    .map((name) =>
      mcpNode(name, (servers[name] ?? {}) as Record<string, unknown>, "project", {
        file,
        range: rangeOfJson(text, ["mcpServers", name]),
      }),
    );
}

function mcpNode(
  name: string,
  raw: Record<string, unknown>,
  layer: Layer,
  source: McpServerNode["source"],
): McpServerNode {
  const command = asString(raw.command);
  const url = asString(raw.url);
  const args = Array.isArray(raw.args)
    ? raw.args.filter((arg): arg is string => typeof arg === "string")
    : undefined;
  const declared = asString(raw.type);
  const transport: McpServerNode["transport"] =
    declared === "http" || declared === "sse" || declared === "stdio"
      ? declared
      : command
        ? "stdio"
        : url
          ? "http"
          : "unknown";
  return {
    id: nodeId(VENDOR, "mcpServer", layer, name),
    kind: "mcpServer",
    name,
    vendor: VENDOR,
    layer,
    source,
    // Tool schemas of a connected server sit in context unless the vendor
    // defers them; resolveContext is the place to refine this.
    load: "always",
    raw,
    transport,
    ...(command ? { command } : {}),
    ...(args && args.length > 0 ? { args } : {}),
    ...(url ? { url } : {}),
  };
}

const CLAUDE_JSON = ".claude.json";
/**
 * MCP servers of the user scope (top-level `mcpServers`) and of the local scope
 * (`projects[<launch dir>].mcpServers`) in `~/.claude.json`, plus the
 * `.mcp.json` servers turned off for the launch directory. Nothing else of the
 * file is read into the IR; `raw` is the entry with its secrets.
 */
async function claudeJsonServers(
  repo: RepoRef,
  launch: string,
  sink: Sink,
): Promise<{ node: McpServerNode; raw: unknown }[]> {
  const cwd = launch === "" ? repo.root : join(repo.root, launch);
  const part = await readHomeJsonPart(repo, CLAUDE_JSON, (root) => {
    const data = root && typeof root === "object" ? (root as Record<string, unknown>) : {};
    const servers: { layer: Layer; path: string[]; name: string; raw: unknown }[] = [];
    const take = (map: unknown, layer: Layer, path: string[]) => {
      if (!map || typeof map !== "object" || Array.isArray(map)) return;
      for (const name of Object.keys(map).sort()) {
        servers.push({
          layer,
          path: [...path, name],
          name,
          raw: (map as Record<string, unknown>)[name],
        });
      }
    };
    take(data.mcpServers, "user", ["mcpServers"]);
    const projects = data.projects;
    let disabled: string[] = [];
    if (projects && typeof projects === "object") {
      const key = Object.keys(projects).find((k) => samePath(k, cwd));
      const project = key ? (projects as Record<string, unknown>)[key] : undefined;
      if (key && project && typeof project === "object") {
        const entry = project as Record<string, unknown>;
        take(entry.mcpServers, "local", ["projects", key, "mcpServers"]);
        disabled = asStringList(entry.disabledMcpjsonServers) ?? [];
      }
    }
    return { servers, disabled };
  });
  if (!part) return [];
  for (const name of part.value.disabled) sink.disabledMcpjson.add(name);
  const file = `${HOME_PREFIX}${CLAUDE_JSON}`;
  return part.value.servers.map((s) => ({
    node: mcpNode(s.name, redactServer(s.raw), s.layer, {
      file,
      range: part.range(s.path) ?? [1, 1],
    }),
    raw: s.raw,
  }));
}

export default adapter;
