import { resolve } from "node:path";
import {
  absolute,
  type Base,
  type Detection,
  type HarnessAdapter,
  homePlace,
  inside,
  insideRepo,
  type LayerSet,
  launchDirOf,
  listDir,
  managedPlace,
  missingHookScripts,
  type OnUnread,
  placeOfDir,
  type RepoRef,
  readConfig,
  readText,
  repoPlace,
  type SourceDiagnostic,
  sortIR,
  unreadLink,
} from "@daedalyze/adapter-kit";
import { type Edge, type HarnessIR, IR_SCHEMA_VERSION, type IRNode } from "@daedalyze/ir";
import { AGENT_DIRS, agentsOf, serverReferences } from "./agents.ts";
import { join, launchPathOf, VENDOR } from "./common.ts";
import { resolveContext } from "./context.ts";
import { handsOn } from "./handoff.ts";
import { headlessOf } from "./headless.ts";
import { HOOK_RUNS, hookDirs, hooksOf, hookWords } from "./hooks.ts";
import { instructionsOf } from "./instructions.ts";
import { followTrace, liveSessions } from "./live.ts";
import { type Plugin, pluginsOf } from "./plugins.ts";
import { managedDir, POLICIES, policyOf } from "./policy.ts";
import { runs } from "./runs.ts";
import { serversOf } from "./servers.ts";
import { readSettings } from "./settings.ts";
import { COMMAND_DIR, SKILL_DIRS, type SkillPlace, skillFiles, skillsOf } from "./skills.ts";
import { importTrace, minePrompts, SHELLS, traceSources } from "./trace.ts";
import { instructionFile, ownParts, write } from "./write.ts";

export { resolveContext } from "./context.ts";
export { COPILOT_CLI_VERSION } from "./headless.ts";
export { followTrace, liveSessions } from "./live.ts";
export { importTrace, minePrompts, traceSources } from "./trace.ts";

const DEFAULT_LAYERS: LayerSet = ["project", "local"];
const USER_SKILL_DIRS = [".copilot/skills", ".agents/skills"];
const USER_AGENT_DIR = ".copilot/agents";

/**
 * GitHub Copilot CLI adapter. What only VS Code or the cloud agent reads
 * (`.github/prompts`, `.vscode/mcp.json`) is left out. The user layer is
 * `~/.copilot` and `~/.agents/skills`, with installed plugins; files with
 * accounts, keys and sessions stay closed (`isSensitiveHomePath`). The managed
 * layer is what an organization deploys, see `policy.ts`.
 *
 * How it loads files follows the docs of GitHub of December 2026 and, where
 * they are silent or contradict each other, what version 1.0.129 does (see
 * `test/reality`). The repository is taken for trusted: without trust its
 * servers and hooks do not start.
 *
 * Copilot reads the files of other tools too: AGENTS.md, CLAUDE.md, GEMINI.md,
 * `.claude/`, `.agents/skills` and `.mcp.json`. Where nothing is written for it,
 * the detection is `borrowed` and `apart`.
 */
export const adapter: HarnessAdapter = {
  id: VENDOR,
  upstream: ">=1.0.129",
  homeVariable: { name: "COPILOT_HOME", directory: ".copilot" },
  cli: { command: "copilot" },
  harnessFiles: {
    upward: [
      ".github/agents/**",
      ".github/skills/**",
      ".github/hooks/**",
      ".github/copilot/**",
      ".github/mcp.json",
      ".claude/agents/**",
      ".claude/skills/**",
      ".claude/commands/**",
      ".claude/settings.json",
      ".agents/skills/**",
      ".mcp.json",
    ],
    anywhere: [
      "**/.github/copilot-instructions.md",
      "**/.github/instructions/**",
      "**/AGENTS.md",
      "**/CLAUDE.md",
      "**/GEMINI.md",
      "**/.claude/rules/**",
    ],
  },
  kinds: ["instruction", "rule", "skill", "agent", "command", "hook", "mcpServer", "plugin"],
  capabilities: {
    instructionLoad: "computed",
    hooks: "declarative",
    traceImport: true,
    headlessRun: true,
    mcpMock: true,
    write: true,
  },
  detect,
  parse,
  diagnose,
  /**
   * `.github/copilot/settings.json` has no key for permissions, so a repository cannot
   * give one (1.0.129). Those of a person are in files this adapter leaves closed.
   */
  forbiddenGrants: async (_ir, _repo, _layers, denied) => ({
    grants: [],
    unread: [],
    unsure: denied.map((pattern) => ({
      denied: pattern,
      reason:
        "the settings of a repository cannot give copilot-cli a permission, and those a person has given it are not read",
      recommendation:
        "Nothing to change in the repository. Everyone can look in ~/.copilot/permissions-config.json themselves.",
    })),
  }),
  managedDir,
  resolveContext,
  traceSources,
  importTrace,
  minePrompts,
  liveSessions,
  followTrace,
  headless: headlessOf(parse),
  write,
  instructionFile,
  ownParts,
  handsOn,
  runs,
  readTools: ["read", "search"],
  // What 1.0.129 offers the model, and what the documentation of December 2026 lists.
  builtins: {
    tools: [
      { name: "bash", shell: true, about: "runs a shell command (powershell on Windows)" },
      { name: "view", about: "reads a file" },
      { name: "edit", about: "edits a file" },
      { name: "create", about: "creates a file" },
      { name: "apply_patch", about: "edits, adds or deletes files" },
      { name: "grep", about: "searches file contents" },
      { name: "glob", about: "finds files by pattern" },
      { name: "task", about: "starts a subagent" },
      { name: "skill", about: "invokes a skill" },
      { name: "web_fetch", about: "fetches a URL" },
      { name: "web_search", about: "searches the web" },
    ],
    toolUse: { edits: ["edit", "create", "apply_patch", "str_replace_editor"], commands: SHELLS },
    agents: [
      "code-review",
      "explore",
      "general-purpose",
      "research",
      "rubber-duck",
      "security-review",
      "task",
    ],
    skills: ["customize-cloud-agent", "github-pr-media", "pr-stack"],
    mcpServers: [
      "browser-use",
      "computer-use",
      "github-copilot-browser",
      "github-mcp-server",
      "WorkIQ",
    ],
    hookRuns: HOOK_RUNS,
  },
  // Bump when a fix changes the events of unchanged logs.
  traceVersion: 1,
};

const OWN = {
  files: [
    ".github/copilot-instructions.md",
    ".github/mcp.json",
    ".github/copilot/settings.json",
    ".github/copilot/settings.local.json",
  ],
  dirs: [".github/instructions", ".github/agents", ".github/skills", ".github/hooks"],
};
const OTHERS = {
  files: [
    "AGENTS.md",
    "CLAUDE.md",
    ".claude/CLAUDE.md",
    ".claude/settings.json",
    "GEMINI.md",
    ".mcp.json",
  ],
  dirs: [".claude/agents", ".claude/skills", ".claude/rules", ".claude/commands", ".agents/skills"],
};

async function present(repo: RepoRef, { files, dirs }: typeof OWN): Promise<string[]> {
  const found: string[] = [];
  for (const file of files) if ((await readText(repo.root, file)) !== null) found.push(file);
  for (const dir of dirs) if ((await listDir(repo.root, dir)).length > 0) found.push(dir);
  return found;
}

async function detect(repo: RepoRef): Promise<Detection | null> {
  const own = await present(repo, OWN);
  if (own.length > 0) return { vendor: VENDOR, files: own };
  const others = await present(repo, OTHERS);
  return others.length > 0 ? { vendor: VENDOR, files: others, borrowed: true, apart: true } : null;
}

interface Found {
  nodes: IRNode[];
  edges: Edge[];
  diagnostics: SourceDiagnostic[];
}

async function collect(repo: RepoRef, layers: LayerSet): Promise<Found> {
  const launch = launchDirOf(repo);
  const launchPath = launchPathOf(launch);
  const own = repoPlace(repo);
  const home = layers.includes("user") ? homePlace(repo) : null;
  const inRepo = layers.includes("project");
  const ofOrganization = (key: string) =>
    layers.includes("managed") ? managedPlace(repo, key) : null;
  const managed = ofOrganization(VENDOR);
  const settings = await readSettings({ repo: own, home, managed }, layers);
  const policy = policyOf(settings.managed);
  const { nodes: pluginNodes, plugins } = await pluginsOf(settings, own, home);

  const nodes: IRNode[] = [...pluginNodes];
  const edges: Edge[] = [];
  const diagnostics: SourceDiagnostic[] = [];
  const lost: OnUnread = (path, target) => diagnostics.push(unreadLink(VENDOR, path, target));
  /** The places of a component from the launch directory up to the root. */
  const upward = (dirs: readonly string[]): Base[] =>
    inRepo
      ? dirs.flatMap((dir) =>
          [...launchPath].reverse().map((at) => ({ place: own, dir: join(at, dir) })),
        )
      : [];
  const named = (key: "skillDirectories" | "agentDirectories" | "instructionDirectories") =>
    inRepo ? settings.repo(key).flatMap((dir) => insideRepo(dir) ?? []) : [];
  const inHome = (dirs: readonly string[]): Base[] =>
    home ? dirs.map((dir) => ({ place: home, dir })) : [];
  const from: Base = { place: own, dir: launch };

  if (inRepo || home) {
    const instructions = await instructionsOf(repo, home, inRepo ? launch : null, {
      rules: (await readConfig(repo.root)).rules,
      directories: named("instructionDirectories"),
    });
    nodes.push(...instructions.nodes);
    edges.push(...instructions.edges);
    diagnostics.push(...instructions.diagnostics);
  }

  const ignored = settings
    .user("ignoredSkillsLocations")
    .flatMap((dir) => absolute(dir, from, home) ?? []);
  const isIgnored = ({ place, dir }: Base) =>
    ignored.some((path) => inside(path, place.path(dir)) !== null);
  const skillPlaces: SkillPlace[] = [
    ...upward(SKILL_DIRS),
    ...named("skillDirectories").map((dir) => ({ place: own, dir })),
    ...inHome(USER_SKILL_DIRS),
    ...plugins.flatMap(({ name, place, skills: { dirs, nested } }) =>
      dirs.map((dir) => ({ place, dir, nested, plugin: name })),
    ),
    ...settings.user("skillDirectories").flatMap((dir) => placeOfDir(dir, from, own, home) ?? []),
  ].flatMap((base) => (isIgnored(base) ? [] : [{ ...base, kind: "skill" as const }]));
  const commandPlaces: SkillPlace[] = [
    ...upward([COMMAND_DIR]),
    ...plugins.flatMap(({ name, place, commands }) =>
      commands.map((dir) => ({ place, dir, plugin: name })),
    ),
  ].map((base) => ({ ...base, kind: "command" }));
  for (const { place, dir, plugin } of skillPlaces)
    if (!plugin)
      await skillFiles(
        { place, dir },
        { onUnread: (path, target) => lost(place.show(path), target) },
      );
  const skills = await skillsOf([...skillPlaces, ...commandPlaces], {
    disabled: settings.off("disabledSkills"),
    policy,
  });

  const agents = await agentsOf(
    [
      ...inHome([USER_AGENT_DIR]),
      ...upward(AGENT_DIRS),
      ...named("agentDirectories").map((dir) => ({ place: own, dir })),
      ...plugins.flatMap(({ name, place, agents }) =>
        agents.map((dir) => ({ place, dir, plugin: name })),
      ),
    ],
    policy,
    lost,
  );
  const servers = await serversOf({ repo: own, home }, inRepo ? launchPath : [], plugins, {
    disabled: settings.off("disabledMcpServers"),
    policy,
  });
  for (const found of [skills, agents, servers]) {
    nodes.push(...found.nodes);
    edges.push(...found.edges);
  }
  edges.push(...serverReferences(agents.nodes, servers.nodes));

  const policies = [managed, ofOrganization(POLICIES)].flatMap((place) => place ?? []);
  nodes.push(
    ...(await hooksOf({ repo: inRepo ? own : null, home, policies }, settings, plugins, policy)),
  );
  edges.push(...contents(plugins, nodes));
  return { nodes, edges, diagnostics };
}

/** Every component of a plugin, by the directory it is in. */
function contents(plugins: readonly Plugin[], nodes: readonly IRNode[]): Edge[] {
  return plugins.flatMap(({ node: plugin, place, dir }) => {
    const start = place.show(dir === "" ? "" : `${dir}/`);
    return nodes.flatMap(({ id, ...node }): Edge[] =>
      node.layer === "plugin" && node.source.file.startsWith(start) && id !== plugin.id
        ? [{ type: "contains", from: plugin.id, to: id }]
        : [],
    );
  });
}

const isOfRepo = ({ layer }: IRNode): boolean => layer === "project" || layer === "local";

async function parse(repo: RepoRef, layers: LayerSet = DEFAULT_LAYERS): Promise<HarnessIR> {
  const { nodes, edges } = await collect(repo, layers);
  return sortIR({ schemaVersion: IR_SCHEMA_VERSION, vendors: [VENDOR], nodes, edges });
}

const WHY: Record<string, [what: string, how: string]> = {
  "no-metadata": [
    "its header is missing, has no description or is not valid YAML",
    "Give it a header with a description; put a text with a colon in quotes.",
  ],
  "invalid-name": [
    "its name is longer than 64 characters or has other than letters, digits, spaces and -_.:",
    "Shorten the name, or take the other characters out.",
  ],
  "long-description": [
    "its description is longer than 1024 characters",
    "Shorten the description and move the details into the text.",
  ],
};

/** Links that are not followed, components that do not load, and hooks without their script. */
async function diagnose(
  repo: RepoRef,
  layers: LayerSet = DEFAULT_LAYERS,
): Promise<SourceDiagnostic[]> {
  const { nodes, diagnostics } = await collect(repo, layers);
  for (const node of nodes) {
    const [what, how] = WHY[String(node.ext?.notLoaded)] ?? [];
    // What is in a plugin is up to its author.
    if (!what || !how || node.layer === "plugin") continue;
    diagnostics.push({
      code: "invalid-metadata",
      vendor: VENDOR,
      nodeId: node.id,
      message: `Copilot CLI does not load ${node.kind} ${node.name}: ${what}`,
      recommendation: how,
      source: node.source,
    });
  }
  diagnostics.push(
    ...(await missingHookScripts(repo, nodes.filter(isOfRepo), {
      from: hookDirs,
      // Commands written for Claude Code start from it.
      variables: { CLAUDE_PROJECT_DIR: "" },
      words: hookWords,
    })),
  );
  return diagnostics;
}

export default adapter;
