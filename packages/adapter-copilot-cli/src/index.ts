import {
  type Detection,
  type HarnessAdapter,
  type LayerSet,
  launchDirOf,
  listDir,
  missingHookScripts,
  type RepoRef,
  readConfig,
  readText,
  type SourceDiagnostic,
  sortIR,
  unreadLink,
} from "@daedalyze/adapter-kit";
import { type Edge, type HarnessIR, IR_SCHEMA_VERSION, type IRNode } from "@daedalyze/ir";
import { agentsOf, serverReferences } from "./agents.ts";
import { join, launchPathOf, VENDOR } from "./common.ts";
import { resolveContext } from "./context.ts";
import { hookDirs, hooksOf, hookWords } from "./hooks.ts";
import { instructionsOf } from "./instructions.ts";
import { serversOf } from "./servers.ts";
import { insideRepo, readSettings } from "./settings.ts";
import { SKILL_DIRS, skillFiles, skillsOf } from "./skills.ts";

export { resolveContext } from "./context.ts";

const DEFAULT_LAYERS: LayerSet = ["project", "local"];

/**
 * GitHub Copilot CLI adapter: the project and local layers. What only VS Code or
 * the cloud agent reads (`.github/prompts`, `.vscode/mcp.json`) is left out.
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
  kinds: ["instruction", "rule", "skill", "agent", "command", "hook", "mcpServer"],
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
  resolveContext,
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
  const settings = await readSettings(repo, layers);
  const directories = (
    key: "skillDirectories" | "agentDirectories" | "instructionDirectories",
  ): string[] => settings.list(key).flatMap((dir) => insideRepo(dir) ?? []);
  const nodes: IRNode[] = [];
  const edges: Edge[] = [];
  const diagnostics: SourceDiagnostic[] = [];
  if (layers.includes("project")) {
    const instructions = await instructionsOf(repo, launch, {
      rules: (await readConfig(repo.root)).rules,
      directories: directories("instructionDirectories"),
    });
    diagnostics.push(...instructions.diagnostics);
    const lost = (path: string, target: "outside" | "missing") =>
      diagnostics.push(unreadLink(VENDOR, path, target));
    const skills = await skillsOf(repo.root, launchPath, {
      directories: directories("skillDirectories"),
      disabled: settings.list("disabledSkills"),
    });
    for (const dir of launchPath)
      for (const place of SKILL_DIRS) await skillFiles(repo.root, join(dir, place), lost);
    const agents = await agentsOf(repo.root, launchPath, directories("agentDirectories"), lost);
    const servers = await serversOf(repo.root, launchPath, settings.list("disabledMcpServers"));
    for (const found of [instructions, skills, agents, servers]) {
      nodes.push(...found.nodes);
      edges.push(...found.edges);
    }
    edges.push(...serverReferences(agents.nodes, servers.nodes));
  }
  nodes.push(...(await hooksOf(repo, layers, settings)));
  return { nodes, edges, diagnostics };
}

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
    if (!what || !how) continue;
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
    ...(await missingHookScripts(repo, nodes, {
      from: hookDirs,
      // Commands written for Claude Code start from it.
      variables: { CLAUDE_PROJECT_DIR: "" },
      words: hookWords,
    })),
  );
  return diagnostics;
}

export default adapter;
