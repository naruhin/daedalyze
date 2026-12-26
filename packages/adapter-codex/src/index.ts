import { posix } from "node:path";
import {
  asString,
  countLines,
  type Detection,
  type HarnessAdapter,
  HOME_PREFIX,
  type LayerSet,
  launchDirOf,
  lineAt,
  listDir,
  markNotLoaded,
  missingHookScripts,
  nodeId,
  parseFrontmatter,
  placeOf,
  type RepoRef,
  readConfig,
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
import { forbiddenGrants } from "./grants.ts";
import { handsOn } from "./handoff.ts";
import { headless } from "./headless.ts";
import {
  agentsOf,
  fallbackNames,
  hookStates,
  hooksOf,
  serversOf,
  sessionOf,
  setting,
  unreadHooks,
  untrusted,
} from "./layers.ts";
import { followTrace, liveSessions } from "./live.ts";
import { managedDir, marketplaceRule, serverRule, shellLimits } from "./managed.ts";
import { type CodexConfig, unrestrictedShell } from "./permissions.ts";
import { addPlugins, pluginOverrides } from "./plugins.ts";
import { runs } from "./runs.ts";
import {
  homeSkillFiles,
  managedSkills,
  projectSkills,
  SKILL_DIRS,
  skillFiles,
  switchSkillsOff,
  userSkills,
} from "./skills.ts";
import { tomlStatements } from "./toml.ts";
import { importTrace, minePrompts, traceSources } from "./trace.ts";
import { instructionFile, ownParts, write } from "./write.ts";

export { resolveContext } from "./context.ts";
export { CODEX_VERSION, headless } from "./headless.ts";
export { followTrace, liveSessions } from "./live.ts";
export {
  importTrace,
  minePrompts,
  patchPaths,
  runDetails,
  traceSources,
} from "./trace.ts";

const VENDOR = "codex";

/** Limits from the Codex docs and source, December 2026. Vendor semantics, kept in the adapter. */
export const CODEX_LIMITS = {
  /** Default `project_doc_max_bytes`: shared budget of the AGENTS.md chain. */
  projectDocMaxBytes: 32 * 1024,
} as const;
/** Key of `requirements.toml` whose text Codex adds to the context. */
const EXTRA = "additional_developer_instructions";
const DEFAULT_LAYERS: LayerSet = ["project"];

/**
 * Codex CLI adapter: the project layer, and with `user` also `~/.codex/`,
 * `~/.agents/skills` and plugins.
 *
 * Codex loads nothing below the launch directory: AGENTS.md files and
 * `.agents/skills` come from the project root down to the launch directory.
 * AGENTS.md files off that path are kept with `load: "never"` and the reason
 * in `ext.notLoaded`.
 *
 * With the user layer, enabled plugins are opened from their installed copy
 * under `~/.codex/plugins/cache/` (see `plugins.ts`). Values of the user's
 * MCP servers that may be secrets are redacted.
 *
 * With the managed layer also the system directory, `managed_config.toml` and
 * `requirements.toml` (see `managed.ts`). File locations
 * follow the Codex docs as of December 2026 and must be re-checked against
 * `upstream` before a release. Field names inside `.codex/agents/*.toml` are
 * kept in `raw` untouched; only `name`, `description` and `model` are lifted.
 */
export const adapter: HarnessAdapter = {
  id: VENDOR,
  upstream: ">=0.1.0",
  homeVariable: { name: "CODEX_HOME", directory: ".codex" },
  cli: { command: "codex" },
  harnessFiles: {
    upward: [
      "AGENTS.md",
      "AGENTS.override.md",
      ".agents/skills/**",
      ".codex/config.toml",
      ".codex/hooks.json",
      ".codex/hooks/**",
      ".codex/agents/**",
      ".codex/rules/**",
    ],
  },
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
  forbiddenGrants: async (_ir, repo, layers, denied) =>
    forbiddenGrants(await sessionOf(repo, launchPathOf(launchDirOf(repo)), layers), denied),
  managedDir,
  resolveContext,
  traceSources,
  importTrace,
  liveSessions,
  followTrace,
  minePrompts,
  headless,
  write,
  instructionFile,
  ownParts,
  handsOn,
  runs,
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
  traceVersion: 4,
  // Seen in 0.166 and 0.180: neither the rollout nor any other file has them.
  traceGaps: { hooks: [{ missing: "all" }], waits: true },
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
  if (layers.includes("user")) {
    for (const place of SKILL_DIRS)
      await homeSkillFiles(repo, place, (path, target) =>
        found.push(unreadLink(VENDOR, `${HOME_PREFIX}${path}`, target)),
      );
  }
  // Hooks run in the working directory of the session.
  const launch = launchDirOf(repo);
  const { nodes } = await parse(repo);
  found.push(...(await missingHookScripts(repo, nodes, { from: () => [launch, ""] })));

  const { dirs, requirements } = await sessionOf(repo, launchPathOf(launch), layers);
  const configs: CodexConfig[] = dirs.flatMap(({ config }) => config ?? []);
  found.push(...(await unreadHooks(dirs)));
  if (layers.includes("user")) found.push(...waitingHooks((await parse(repo, layers)).nodes));
  found.push(...unrestrictedShell(VENDOR, configs, shellLimits(requirements)));
  return found;
}

/** Hooks Codex leaves out because the user has not reviewed them, one finding for a file. */
function waitingHooks(nodes: readonly IRNode[]): SourceDiagnostic[] {
  const found: SourceDiagnostic[] = [];
  const hooks = nodes.filter((n) => n.kind === "hook" && n.ext?.notLoaded === undefined);
  for (const approval of ["missing", "changed"] as const) {
    const waiting = hooks.filter((hook) => hook.ext?.approval === approval);
    for (const file of new Set(waiting.map((hook) => hook.source.file))) {
      const here = waiting.filter((hook) => hook.source.file === file);
      const [first] = here;
      if (!first) continue;
      const one = here.length === 1;
      const them = one ? "it" : "them";
      const count = one ? "1 hook" : `${here.length} hooks`;
      const names = here.map((hook) => hook.name).join(", ");
      found.push({
        code: "hook-not-approved",
        vendor: VENDOR,
        message: `${count} of ${file} ${approval === "missing" ? (one ? "waits for your approval" : "wait for your approval") : `changed after you approved ${them}`}, so Codex does not run ${them}: ${names}`,
        recommendation: "Start Codex in this repository and review the hooks with /hooks.",
        source: first.source,
        ...(one ? { nodeId: first.id } : {}),
      });
    }
  }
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

  const withUser = layers.includes("user");
  const session = await sessionOf(repo, launchPathOf(launch), layers);
  const { path: launchPath, dirs, user, requirements } = session;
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

  const add = (instruction: InstructionNode, body: string, bodyStartLine: number) => {
    const rules = rulesOf(instruction, body, bodyStartLine, ruleOptions);
    nodes.push(instruction, ...rules.nodes);
    edges.push(...rules.edges);
  };

  // The user's guidance comes first and is not part of the budget. Here a
  // blank override does not hide AGENTS.md, and fallback names do not count.
  if (user) {
    let winner: string | undefined;
    for (const name of ["AGENTS.override.md", "AGENTS.md"]) {
      const file = `${user.dir}/${name}`;
      const text = await user.read(file);
      if (text === null) continue;
      const { data, body, bodyStartLine } = parseFrontmatter(text);
      const why = winner
        ? { notLoaded: "shadowed", shadowedBy: winner }
        : text.trim() === ""
          ? { notLoaded: "empty" }
          : undefined;
      if (!why) winner = file;
      const instruction: InstructionNode = {
        id: nodeId(VENDOR, "instruction", "user", file),
        kind: "instruction",
        name: file,
        vendor: VENDOR,
        layer: "user",
        source: { file, range: [1, countLines(text)] },
        load: why ? "never" : "always",
        raw: data,
        ...(why ? { ext: why } : {}),
      };
      add(instruction, body, bodyStartLine);
    }
  }

  const extra = asString(requirements?.data[EXTRA]);
  if (requirements && extra?.trim()) {
    const { file, text } = requirements;
    const at = tomlStatements(text)?.find(({ path }) => path.join() === EXTRA);
    const instruction: InstructionNode = {
      id: nodeId(VENDOR, "instruction", "managed", `${file}#${EXTRA}`),
      kind: "instruction",
      name: `${file}#${EXTRA}`,
      vendor: VENDOR,
      layer: "managed",
      source: {
        file,
        range: at ? [lineAt(text, at.start), lineAt(text, at.end)] : [1, countLines(text)],
      },
      load: "always",
      raw: {},
    };
    add(instruction, extra, 1);
    // Line numbers inside the string say nothing about the file.
    for (const node of nodes)
      if (node.kind === "rule" && node.source.file === file) node.source = instruction.source;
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
    const above = place === "on-path" && !launchPath.includes(dir);
    const banned = place === "on-path" && !session.guidance;
    const loaded =
      place === "on-path" && !above && !banned && !shadowed && text.trim() !== "" && !dropped;
    const why = banned
      ? { notLoaded: "untrusted" }
      : limited
        ? { ...limited, maxBytes }
        : shadowed
          ? { notLoaded: "shadowed", shadowedBy: winner }
          : above
            ? { notLoaded: "above-project-root" }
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
    add(instruction, body, bodyStartLine);
  }

  // The merged config: how skills are listed is the same for all of them.
  const hidden = setting(dirs, "skills", "include_instructions") === false;
  const described = setting(dirs, "features", "omit_skill_descriptions") === false;
  const bundled = setting(dirs, "skills", "bundled", "enabled") !== false;
  const skills = [
    ...(await projectSkills(repo.root, launchPath)),
    ...(user ? await userSkills(repo, bundled) : []),
    ...(layers.includes("managed") ? await managedSkills(repo) : []),
  ];
  if (user) switchSkillsOff(skills, setting([user], "skills", "config"), repo);
  for (const skill of skills) {
    if (hidden || described) skill.ext = { ...skill.ext, listing: hidden ? "none" : "description" };
    nodes.push(skill);
  }

  nodes.push(...(await hooksOf(dirs)));
  const allowsServer = serverRule(requirements);
  for (const found of [await agentsOf(dirs), serversOf(dirs, allowsServer)]) {
    nodes.push(...found.nodes);
    edges.push(...found.edges);
  }

  for (const dir of session.untrusted) {
    const found = [
      ...(await hooksOf([dir])),
      ...(await agentsOf([dir])).nodes,
      ...serversOf([dir]).nodes,
    ];
    for (const node of found) {
      if (nodes.some(({ id }) => id === node.id)) node.id = `${node.id}@${node.source.file}`;
      nodes.push(untrusted(node));
    }
  }

  const marketplaces = marketplaceRule(requirements, (name) => setting(dirs, "marketplaces", name));
  await addPlugins(repo, nodes, edges, {
    withContents: withUser,
    configs: dirs.flatMap(({ config, layer }) => (config ? [{ ...config, layer }] : [])),
    blocked: (marketplace) =>
      setting(dirs, "features", "plugins") === false
        ? "features.plugins"
        : marketplaces(marketplace)
          ? undefined
          : "marketplaces",
    allowsServer,
    hookStates: hookStates(dirs),
  });
  if (requirements?.data.allow_managed_hooks_only === true)
    for (const node of nodes)
      if (node.kind === "hook" && node.layer !== "managed")
        markNotLoaded(node, "managed-hooks-only");
  edges.push(...pluginOverrides(nodes));

  return sortIR({ schemaVersion: IR_SCHEMA_VERSION, vendors: [VENDOR], nodes, edges });
}

export default adapter;
