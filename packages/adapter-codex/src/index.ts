import { posix } from "node:path";
import {
  countLines,
  type Detection,
  type HarnessAdapter,
  HOME_PREFIX,
  type LayerSet,
  launchDirOf,
  listDir,
  missingHookScripts,
  nodeId,
  parseFrontmatter,
  placeOf,
  type RepoRef,
  readConfig,
  readHomeText,
  readText,
  rulesOf,
  type SourceDiagnostic,
  sortIR,
  unreadLink,
  walk,
} from "@daedalyze/adapter-kit";
import {
  type Edge,
  type HarnessIR,
  type InstructionNode,
  IR_SCHEMA_VERSION,
  type IRNode,
} from "@daedalyze/ir";
import { resolveContext } from "./context.ts";
import { headless } from "./headless.ts";
import {
  agentsOf,
  type ConfigDir,
  fallbackNames,
  hooksOf,
  projectDir,
  safeToml,
  serversOf,
  setting,
  unreadHooks,
} from "./layers.ts";
import { type CodexConfig, unrestrictedShell } from "./permissions.ts";
import { addPlugins, pluginOverrides } from "./plugins.ts";
import { projectSkills, SKILL_DIRS, skillFiles } from "./skills.ts";
import { importTrace, minePrompts, traceSources } from "./trace.ts";
import { write } from "./write.ts";

export { resolveContext } from "./context.ts";
export { CODEX_VERSION, headless } from "./headless.ts";
export {
  importTrace,
  minePrompts,
  patchPaths,
  runDetails,
  shellReadPaths,
  traceSources,
} from "./trace.ts";

const VENDOR = "codex";

/** Limits from the Codex docs and source, December 2026. Vendor semantics, kept in the adapter. */
export const CODEX_LIMITS = {
  /** Default `project_doc_max_bytes`: shared budget of the AGENTS.md chain. */
  projectDocMaxBytes: 32 * 1024,
} as const;
const DEFAULT_LAYERS: LayerSet = ["project"];

/**
 * Codex CLI adapter: the project layer, and plugins with the user layer.
 *
 * Codex loads nothing below the launch directory: AGENTS.md files and
 * `.agents/skills` come from the project root down to the launch directory.
 * AGENTS.md files off that path are kept with `load: "never"` and the reason
 * in `ext.notLoaded`.
 *
 * With the user layer, enabled plugins are opened from their installed copy
 * under `~/.codex/plugins/cache/` (see `plugins.ts`). Of `~/.codex/config.toml`
 * only the `plugins` table is used.
 *
 * Not read yet: the rest of the user layer (~/.codex, ~/.agents/skills),
 * admin skills, project trust. File locations
 * follow the Codex docs as of December 2026 and must be re-checked against
 * `upstream` before a release. Field names inside `.codex/agents/*.toml` are
 * kept in `raw` untouched; only `name`, `description` and `model` are lifted.
 */
export const adapter: HarnessAdapter = {
  id: VENDOR,
  upstream: ">=0.1.0",
  kinds: ["instruction", "rule", "skill", "agent", "hook", "mcpServer", "plugin"],
  capabilities: {
    instructionLoad: "computed",
    hooks: "declarative",
    traceImport: true,
    headlessRun: true,
    mcpMock: false,
    write: true,
  },
  detect,
  parse,
  diagnose,
  resolveContext,
  traceSources,
  importTrace,
  minePrompts,
  headless,
  write,
  // As named in tool.call events of Codex 0.166-0.175; older sessions also have shell and local_shell.
  builtins: {
    tools: [
      { name: "exec_command", shell: true, about: "runs a shell command" },
      { name: "apply_patch", about: "edits, adds or deletes files" },
      { name: "update_plan", about: "updates the task plan" },
      { name: "view_image", about: "looks at an image" },
      { name: "web_search", about: "searches the web" },
    ],
    toolUse: {
      edits: ["apply_patch"],
      commands: ["exec_command", "shell_command", "shell", "local_shell"],
    },
  },
  // Bump when a fix changes the events of unchanged logs.
  traceVersion: 2,
};

async function detect(repo: RepoRef): Promise<Detection | null> {
  const files: string[] = [];
  for (const candidate of ["AGENTS.md", ".codex/config.toml", ".codex/hooks.json"]) {
    if ((await readText(repo.root, candidate)) !== null) files.push(candidate);
  }
  for (const dir of [".codex/agents", ".agents/skills"]) {
    if ((await listDir(repo.root, dir)).length > 0) files.push(dir);
  }
  return files.length > 0 ? { vendor: VENDOR, files } : null;
}

/** The root and every directory down to the launch directory, root first. */
const launchPathOf = (launch: string): string[] => [
  "",
  ...launch
    .split("/")
    .filter(Boolean)
    .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
];

/** Links that are not followed, hooks without their script, and commands without a sandbox. */
async function diagnose(
  repo: RepoRef,
  layers: LayerSet = DEFAULT_LAYERS,
): Promise<SourceDiagnostic[]> {
  const found: SourceDiagnostic[] = [];
  for (const owner of launchPathOf(launchDirOf(repo))) {
    for (const place of SKILL_DIRS) {
      await skillFiles(repo.root, `${owner === "" ? "" : `${owner}/`}${place}`, (path, target) =>
        found.push(unreadLink(VENDOR, path, target)),
      );
    }
  }
  // Hooks run in the working directory of the session.
  const launch = launchDirOf(repo);
  const { nodes } = await parse(repo);
  found.push(...(await missingHookScripts(repo, nodes, { from: () => [launch, ""] })));

  const configs: CodexConfig[] = [];
  const user = ".codex/config.toml";
  const text = layers.includes("user") ? await readHomeText(repo, user) : null;
  if (text !== null) configs.push({ file: `${HOME_PREFIX}${user}`, text, data: safeToml(text) });
  const dirs: ConfigDir[] = [];
  for (const dir of launchPathOf(launch)) dirs.push(await projectDir(repo.root, dir));
  configs.push(...dirs.flatMap(({ config }) => config ?? []));
  found.push(...(await unreadHooks(dirs)));
  found.push(...unrestrictedShell(VENDOR, configs));
  return found;
}

async function parse(repo: RepoRef, layers: LayerSet = DEFAULT_LAYERS): Promise<HarnessIR> {
  const nodes: IRNode[] = [];
  const edges: Edge[] = [];
  if (!layers.includes("project")) {
    return { schemaVersion: IR_SCHEMA_VERSION, vendors: [VENDOR], nodes, edges };
  }

  const ruleOptions = (await readConfig(repo.root)).rules;

  const launch = launchDirOf(repo);
  const launchPath = launchPathOf(launch);

  // `.codex/` of every directory from the root to the launch directory.
  const dirs: ConfigDir[] = [];
  for (const dir of launchPath) dirs.push(await projectDir(repo.root, dir));
  const limit = setting(dirs, "project_doc_max_bytes");
  const maxBytes = typeof limit === "number" ? limit : CODEX_LIMITS.projectDocMaxBytes;
  const fallbacks = fallbackNames(dirs);

  // Codex walks from the project root down to the launch directory and takes
  // one file per directory, the first that exists: AGENTS.override.md,
  // AGENTS.md, then `project_doc_fallback_filenames`. An empty file counts too
  // and leaves the directory without guidance. Nothing below the launch
  // directory is loaded.
  const guidance = await walk(
    repo.root,
    "",
    (_path, name) => name === "AGENTS.md" || name === "AGENTS.override.md",
  );
  const chosen = new Map<string, string>();
  for (const dir of launchPath) {
    const at = (name: string) => (dir === "" ? name : `${dir}/${name}`);
    const own = [at("AGENTS.override.md"), at("AGENTS.md")].find((f) => guidance.includes(f));
    if (own) chosen.set(dir, own);
    else {
      for (const name of fallbacks) {
        if (name.includes("/") || (await readText(repo.root, at(name))) === null) continue;
        chosen.set(dir, at(name));
        guidance.push(at(name));
        break;
      }
    }
  }
  const texts = new Map<string, string>();
  for (const file of guidance) texts.set(file, (await readText(repo.root, file)) ?? "");

  // The loaded chain shares one byte budget, root first: the file that crosses
  // it is cut, the ones after it (closest to the launch directory) are dropped.
  const budget = new Map<string, { truncatedToBytes: number } | { notLoaded: "size-budget" }>();
  let remaining = maxBytes;
  for (const file of launchPath.flatMap((dir) => chosen.get(dir) ?? [])) {
    const size = Buffer.byteLength(texts.get(file) ?? "", "utf8");
    if ((texts.get(file) ?? "").trim() === "") continue;
    if (remaining <= 0) budget.set(file, { notLoaded: "size-budget" });
    else if (size > remaining) budget.set(file, { truncatedToBytes: remaining });
    remaining -= size;
  }

  for (const file of guidance) {
    const text = texts.get(file) ?? "";
    const { data, body, bodyStartLine } = parseFrontmatter(text);
    const dir = posix.dirname(file) === "." ? "" : posix.dirname(file);
    const place = placeOf(dir, launch);
    const winner = chosen.get(dir);
    const shadowed = place === "on-path" && winner !== undefined && winner !== file;
    const limited = budget.get(file);
    const dropped = limited !== undefined && "notLoaded" in limited;
    const loaded = place === "on-path" && !shadowed && text.trim() !== "" && !dropped;
    const why = limited
      ? { ...limited, maxBytes }
      : shadowed
        ? { notLoaded: "shadowed", shadowedBy: winner }
        : place === "below"
          ? { notLoaded: "below-launch-dir" }
          : place === "aside"
            ? { notLoaded: "outside-launch-path" }
            : text.trim() === ""
              ? { notLoaded: "empty" }
              : undefined;
    const instruction: InstructionNode = {
      id: nodeId(VENDOR, "instruction", "project", file),
      kind: "instruction",
      name: file,
      vendor: VENDOR,
      layer: "project",
      source: { file, range: [1, countLines(text)] },
      load: loaded ? "always" : "never",
      raw: data,
      ...(why ? { ext: why } : {}),
    };
    const rules = rulesOf(instruction, body, bodyStartLine, ruleOptions);
    nodes.push(instruction, ...rules.nodes);
    edges.push(...rules.edges);
  }

  // The merged config: how skills are listed is the same for all of them.
  const hidden = setting(dirs, "skills", "include_instructions") === false;
  const described = setting(dirs, "features", "omit_skill_descriptions") === false;
  for (const skill of await projectSkills(repo.root, launchPath)) {
    if (hidden || described) skill.ext = { ...skill.ext, listing: hidden ? "none" : "description" };
    nodes.push(skill);
  }

  nodes.push(...(await hooksOf(dirs)));
  for (const found of [await agentsOf(dirs), serversOf(dirs)]) {
    nodes.push(...found.nodes);
    edges.push(...found.edges);
  }

  const userConfig = layers.includes("user")
    ? await readHomeText(repo, ".codex/config.toml")
    : null;
  await addPlugins(repo, nodes, edges, {
    withContents: layers.includes("user"),
    configs: [
      ...(userConfig === null
        ? []
        : [
            {
              layer: "user" as const,
              file: `${HOME_PREFIX}.codex/config.toml`,
              text: userConfig,
              data: safeToml(userConfig),
            },
          ]),
      ...dirs.flatMap(({ config }) => (config ? [{ ...config, layer: "project" as const }] : [])),
    ],
  });
  edges.push(...pluginOverrides(nodes));

  return sortIR({ schemaVersion: IR_SCHEMA_VERSION, vendors: [VENDOR], nodes, edges });
}

export default adapter;
