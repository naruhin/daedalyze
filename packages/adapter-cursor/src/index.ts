import {
  type Base,
  type Detection,
  type HarnessAdapter,
  homePlace,
  join,
  type LayerSet,
  launchDirOf,
  launchPathOf,
  managedPlace,
  missingHookScripts,
  type OnUnread,
  type RepoRef,
  readConfig,
  repoPlace,
  type SourceDiagnostic,
  sortIR,
  unreadLink,
} from "@daedalyze/adapter-kit";
import { type Edge, type HarnessIR, IR_SCHEMA_VERSION, type IRNode } from "@daedalyze/ir";
import { AGENT_DIRS, agentsOf, handsOn } from "./agents.ts";
import { VENDOR } from "./common.ts";
import { resolveContext } from "./context.ts";
import { HOOK_FILE, hooksOf } from "./hooks.ts";
import { instructionsOf, RULE_DIR } from "./instructions.ts";
import { type Plugin, pluginsOf } from "./plugins.ts";
import { runs } from "./runs.ts";
import { SERVER_FILE, serversOf } from "./servers.ts";
import { COMMAND_DIRS, commandsOf, SKILL_DIRS, skillsOf } from "./skills.ts";

export { resolveContext } from "./context.ts";

const DEFAULT_LAYERS: LayerSet = ["project", "local"];

/**
 * Cursor adapter, for the editor (since 2026-11-30 "Grok Build"). Its own
 * files are in `.cursor/`; it also reads AGENTS.md, CLAUDE.md and the skills,
 * subagents, commands and hooks of other tools, as long as the setting "Include
 * Third-Party Plugins, Skills, and Other Configs" is on, which it is by default.
 *
 * How it loads files follows the documentation of December 2026 and, where that
 * is silent, the code of `cursor-agent` 2026.12.23. Nothing was compared with a
 * running Cursor: that needs an account. Where the editor and `cursor-agent`
 * differ, the editor counts.
 *
 * Not in files, so not known here: rules, hooks and servers of a team, rules a
 * user sets in the app, plugins from a marketplace, and what is switched off
 * in the app. `.cursorignore` is not applied.
 */
export const adapter: HarnessAdapter = {
  id: VENDOR,
  upstream: ">=2026.12.23",
  kinds: ["instruction", "rule", "skill", "agent", "command", "hook", "mcpServer", "plugin"],
  notInFiles:
    "Rules you set in the app, rules, hooks and servers of your team, and plugins from a marketplace are kept with the account, not in files, so they are not counted here.",
  capabilities: {
    instructionLoad: "computed",
    hooks: "declarative",
    traceImport: false,
    headlessRun: false,
    mcpMock: false,
    write: false,
  },
  detect,
  parse,
  diagnose,
  managedDir,
  resolveContext,
  handsOn,
  runs,
  builtins: {
    // As hooks name them.
    tools: [
      { name: "Shell", shell: true, about: "runs a shell command" },
      { name: "Read", about: "reads a file" },
      { name: "Write", about: "creates or edits a file" },
      { name: "Delete", about: "deletes a file" },
      { name: "Grep", about: "searches file contents" },
      { name: "Task", about: "starts a subagent" },
    ],
    toolUse: { edits: ["Write", "Delete"], commands: ["Shell"] },
    agents: ["browser", "explore", "generalPurpose", "shell"],
    skills: [
      "automate",
      "autopilot",
      "canvas",
      "create-hook",
      "create-rule",
      "create-skill",
      "create-subagent",
      "cursor-blame",
      "loop",
      "migrate-to-skills",
      "review",
      "review-bugbot",
      "review-security",
      "sdk",
      "shell",
      "split-to-prs",
      "update-cursor-settings",
    ],
  },
};

function managedDir(platform: NodeJS.Platform): string {
  if (platform === "win32") return "C:\\ProgramData\\Cursor";
  return platform === "darwin" ? "/Library/Application Support/Cursor" : "/etc/cursor";
}

const OWN = {
  files: [HOOK_FILE, SERVER_FILE, ".cursorrules"],
  dirs: [RULE_DIR, ".cursor/skills", ".cursor/agents", ".cursor/commands"],
};
const OTHERS = {
  files: ["AGENTS.md", "CLAUDE.md", ".claude/settings.json"],
  dirs: [...SKILL_DIRS, ...AGENT_DIRS, ...COMMAND_DIRS],
};

async function detect(repo: RepoRef): Promise<Detection | null> {
  const place = repoPlace(repo);
  const present = async ({ files, dirs }: typeof OWN): Promise<string[]> => {
    const found: string[] = [];
    for (const at of launchPathOf(launchDirOf(repo))) {
      for (const file of files)
        if ((await place.read(join(at, file))) !== null) found.push(join(at, file));
      for (const dir of dirs)
        if ((await place.list(join(at, dir))).length > 0) found.push(join(at, dir));
    }
    return found;
  };
  const own = await present(OWN);
  if (own.length > 0) return { vendor: VENDOR, files: own };
  const others = await present(OTHERS);
  return others.length > 0 ? { vendor: VENDOR, files: others, borrowed: true, apart: true } : null;
}

interface Found {
  nodes: IRNode[];
  edges: Edge[];
  diagnostics: SourceDiagnostic[];
}

async function collect(repo: RepoRef, layers: LayerSet): Promise<Found> {
  const launch = launchDirOf(repo);
  const own = repoPlace(repo);
  const home = layers.includes("user") ? homePlace(repo) : null;
  const inRepo = layers.includes("project") ? own : null;
  const managed = layers.includes("managed") ? managedPlace(repo, VENDOR) : null;
  const diagnostics: SourceDiagnostic[] = [];
  const lost: OnUnread = (path, target) => diagnostics.push(unreadLink(VENDOR, path, target));
  const places = { repo: inRepo, home };

  const { nodes: pluginNodes, plugins } = await pluginsOf({ repo: own, home }, launch, layers);
  const ofPlugins = (key: "rules" | "skills" | "agents" | "commands") =>
    plugins.flatMap(({ name, place, [key]: dirs }) =>
      dirs.map((dir) => ({ place, dir, plugin: name })),
    );
  const inHome: Base[] = home ? AGENT_DIRS.map((dir) => ({ place: home, dir })) : [];
  const here: Base[] = inRepo
    ? AGENT_DIRS.map((dir) => ({ place: inRepo, dir: join(launch, dir) }))
    : [];

  const parts: { nodes: IRNode[]; edges: Edge[] }[] = [
    { nodes: pluginNodes, edges: [] },
    await instructionsOf({ ...places, plugins: ofPlugins("rules") }, launch, {
      rules: (await readConfig(repo.root)).rules,
      layers,
      onUnread: lost,
    }),
    await skillsOf({ ...places, plugins: ofPlugins("skills") }, launch, lost),
    await commandsOf({ ...places, plugins: ofPlugins("commands") }, launch),
    await agentsOf([...here, ...inHome, ...ofPlugins("agents")], lost),
    await serversOf(places, launch, plugins),
    {
      nodes: await hooksOf({ managed, ...places }, launch, {
        local: layers.includes("local"),
        plugins,
      }),
      edges: [],
    },
  ];
  const nodes = parts.flatMap((part) => part.nodes);
  const edges = [...parts.flatMap((part) => part.edges), ...contents(plugins, nodes)];
  return { nodes, edges, diagnostics };
}

/** Every component of a plugin, by the directory it is in. */
function contents(plugins: readonly Plugin[], nodes: readonly IRNode[]): Edge[] {
  return plugins.flatMap(({ node: plugin, place, dir }) => {
    const start = place.show(`${dir}/`);
    return nodes.flatMap(({ id, kind, layer, source }): Edge[] =>
      // A rule is contained in its instruction.
      layer === "plugin" && kind !== "rule" && source.file.startsWith(start)
        ? [{ type: "contains", from: plugin.id, to: id }]
        : [],
    );
  });
}

async function parse(repo: RepoRef, layers: LayerSet = DEFAULT_LAYERS): Promise<HarnessIR> {
  const { nodes, edges } = await collect(repo, layers);
  return sortIR({ schemaVersion: IR_SCHEMA_VERSION, vendors: [VENDOR], nodes, edges });
}

/** Why Cursor leaves out a component that is written for it, and what helps. */
function whyNot(node: IRNode): [what: string, how: string] | null {
  switch (node.ext?.notLoaded) {
    case "not-mdc":
      return [
        "a rule has to end in .mdc",
        "Rename it to .mdc and give it a header with alwaysApply, globs or a description.",
      ];
    case "no-metadata":
      return node.kind === "instruction"
        ? [
            "it has no header",
            "Give it a header with alwaysApply, globs or a description between two lines of ---.",
          ]
        : [
            "its header is missing, has no description or is not valid YAML",
            "Give it a header with a description; put a text with a colon in quotes.",
          ];
    case "no-text":
      return ["there is no text below its header", "Write what the subagent is to do."];
    default:
      return null;
  }
}

/** Links that are not followed, components that do not load, and hooks without their script. */
async function diagnose(
  repo: RepoRef,
  layers: LayerSet = DEFAULT_LAYERS,
): Promise<SourceDiagnostic[]> {
  const { nodes, diagnostics } = await collect(repo, layers);
  for (const node of nodes) {
    const why = whyNot(node);
    // What is in a plugin is up to its author.
    if (!why || node.layer === "plugin") continue;
    diagnostics.push({
      code: "invalid-metadata",
      vendor: VENDOR,
      nodeId: node.id,
      message: `Cursor does not load ${node.kind === "instruction" ? "rule" : node.kind} ${node.name}: ${why[0]}`,
      recommendation: why[1],
      source: node.source,
    });
  }
  const launch = launchDirOf(repo);
  diagnostics.push(
    ...(await missingHookScripts(
      repo,
      nodes.filter(({ layer }) => layer === "project" || layer === "local"),
      {
        from: () => [launch],
        variables: { CURSOR_PROJECT_DIR: launch, CLAUDE_PROJECT_DIR: launch },
      },
    )),
  );
  return diagnostics;
}

export default adapter;
