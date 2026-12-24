import { posix } from "node:path";
import {
  asString,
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
  type McpServerNode,
} from "@daedalyze/ir";
import { findNodeAtLocation, parse as parseJsonc, parseTree } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import { resolveContext } from "./context.ts";
import { headless } from "./headless.ts";
import { type CodexConfig, unrestrictedShell } from "./permissions.ts";
import { addPlugins, pluginOverrides } from "./plugins.ts";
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
 * admin skills, `.codex/` of directories between the root and the launch
 * directory (Codex merges all of them; only the launch directory's is read),
 * project trust. File locations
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
    const base = `${owner === "" ? "" : `${owner}/`}.agents/skills`;
    for (const { name } of await listDir(repo.root, base)) {
      const target = await linkTarget(repo.root, `${base}/${name}`);
      if (typeof target === "string") found.push(unreadLink(VENDOR, `${base}/${name}`, target));
    }
  }
  // Hooks run in the working directory of the session.
  const launch = launchDirOf(repo);
  const { nodes } = await parse(repo);
  found.push(...(await missingHookScripts(repo, nodes, { from: () => [launch, ""] })));

  const configs: CodexConfig[] = [];
  const add = (file: string, text: string | null) => {
    if (text !== null) configs.push({ file, text, data: safeToml(text) });
  };
  const config = ".codex/config.toml";
  if (layers.includes("user")) add(`${HOME_PREFIX}${config}`, await readHomeText(repo, config));
  for (const dir of launchPathOf(launch)) {
    const file = `${dir === "" ? "" : `${dir}/`}${config}`;
    add(file, await readText(repo.root, file));
  }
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
  const prefix = launch === "" ? "" : `${launch}/`;
  const launchPath = launchPathOf(launch);

  // AGENTS.md: Codex walks from the project root down to the launch directory
  // and takes at most one file per directory, AGENTS.override.md first (an
  // empty file does not count). Nothing below the launch directory is loaded.
  const guidance = await walk(
    repo.root,
    "",
    (_path, name) => name === "AGENTS.md" || name === "AGENTS.override.md",
  );
  const texts = new Map<string, string>();
  for (const file of guidance) texts.set(file, (await readText(repo.root, file)) ?? "");

  // The loaded chain shares one byte budget, root first: the file that crosses
  // it is cut, the ones after it (closest to the launch directory) are dropped.
  // `.codex/config.toml` of every directory from the root to the launch
  // directory; the closest one that sets a key wins.
  const configs: { file: string; text: string; data: Record<string, unknown> }[] = [];
  let maxBytes: number = CODEX_LIMITS.projectDocMaxBytes;
  for (const dir of launchPath) {
    const file = `${dir === "" ? "" : `${dir}/`}.codex/config.toml`;
    const text = await readText(repo.root, file);
    if (text === null) continue;
    const config = safeToml(text);
    configs.push({ file, text, data: config });
    if (typeof config.project_doc_max_bytes === "number") maxBytes = config.project_doc_max_bytes;
  }
  const budget = new Map<string, { truncatedToBytes: number } | { notLoaded: "size-budget" }>();
  const dirOf = (file: string): string => (posix.dirname(file) === "." ? "" : posix.dirname(file));
  const chain = guidance
    .filter((file) => {
      const dir = dirOf(file);
      const text = texts.get(file) ?? "";
      const override = `${dir === "" ? "" : `${dir}/`}AGENTS.override.md`;
      const shadowed =
        posix.basename(file) === "AGENTS.md" && (texts.get(override) ?? "").trim() !== "";
      return placeOf(dir, launch) === "on-path" && !shadowed && text.trim() !== "";
    })
    .sort((a, b) => a.split("/").length - b.split("/").length);
  let remaining = maxBytes;
  for (const file of chain) {
    const size = Buffer.byteLength(texts.get(file) ?? "", "utf8");
    if (remaining <= 0) budget.set(file, { notLoaded: "size-budget" });
    else if (size > remaining) budget.set(file, { truncatedToBytes: remaining });
    remaining -= size;
  }

  for (const file of guidance) {
    const text = texts.get(file) ?? "";
    const { data, body, bodyStartLine } = parseFrontmatter(text);
    const dir = posix.dirname(file) === "." ? "" : posix.dirname(file);
    const override = `${dir === "" ? "" : `${dir}/`}AGENTS.override.md`;
    const shadowed =
      posix.basename(file) === "AGENTS.md" && (texts.get(override) ?? "").trim() !== "";
    const place = placeOf(dir, launch);
    const limited = budget.get(file);
    const dropped = limited !== undefined && "notLoaded" in limited;
    const loaded = place === "on-path" && !shadowed && text.trim() !== "" && !dropped;
    const why = limited
      ? { ...limited, maxBytes }
      : shadowed
        ? { notLoaded: "shadowed", shadowedBy: override }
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

  // Skills: `.agents/skills` of the launch directory and of every ancestor up to the root.
  for (const owner of launchPath) {
    const base = `${owner === "" ? "" : `${owner}/`}.agents/skills`;
    for (const entry of await listDir(repo.root, base)) {
      if (!entry.isDirectory) {
        // Links to skill folders are followed (documentation, December 2026).
        const target = await linkTarget(repo.root, `${base}/${entry.name}`);
        if (target === null || typeof target === "string" || !target.isDirectory) continue;
      }
      const file = `${base}/${entry.name}/SKILL.md`;
      const text = await readText(repo.root, file);
      if (text === null) continue;
      const { data } = parseFrontmatter(text);
      const plain = asString(data.name) ?? entry.name;
      const name = owner === "" ? plain : `${owner}:${plain}`;
      const description = asString(data.description);
      nodes.push({
        id: nodeId(VENDOR, "skill", "project", name),
        kind: "skill",
        name,
        vendor: VENDOR,
        layer: "project",
        source: { file, range: [1, countLines(text)] },
        load: "on-invoke",
        raw: data,
        ...(description ? { description } : {}),
      });
    }
  }

  for (const file of await walk(repo.root, `${prefix}.codex/agents`, (_p, name) =>
    name.endsWith(".toml"),
  )) {
    const text = (await readText(repo.root, file)) ?? "";
    const data = safeToml(text);
    const name = asString(data.name) ?? posix.basename(file, ".toml");
    const description = asString(data.description);
    const model = asString(data.model);
    nodes.push({
      id: nodeId(VENDOR, "agent", "project", name),
      kind: "agent",
      name,
      vendor: VENDOR,
      layer: "project",
      source: { file, range: [1, countLines(text)] },
      load: "on-invoke",
      raw: data,
      ...(description ? { description } : {}),
      ...(model ? { model } : {}),
    });
  }

  // Hooks: hooks.json and the inline [hooks] tables share one event structure.
  const hooksJsonFile = `${prefix}.codex/hooks.json`;
  const hooksJson = await readText(repo.root, hooksJsonFile);
  if (hooksJson !== null) {
    const tree = parseTree(hooksJson);
    const root = parseJsonc(hooksJson) as Record<string, unknown> | undefined;
    const wrapped = root && typeof root.hooks === "object" && root.hooks !== null;
    nodes.push(
      ...hooksFromEventMap({
        vendor: VENDOR,
        layer: "project",
        file: hooksJsonFile,
        events: wrapped ? root.hooks : root,
        rangeOf: (event, group, index) => {
          const path = wrapped
            ? ["hooks", event, group, "hooks", index]
            : [event, group, "hooks", index];
          const node = tree && findNodeAtLocation(tree, path);
          if (!node) return [1, countLines(hooksJson)];
          return [lineAt(hooksJson, node.offset), lineAt(hooksJson, node.offset + node.length)];
        },
      }),
    );
  }

  const configFile = `${prefix}.codex/config.toml`;
  const configToml = await readText(repo.root, configFile);
  if (configToml !== null) {
    const config = safeToml(configToml);
    const wholeFile: [number, number] = [1, countLines(configToml)];
    // smol-toml reports no positions, so TOML-defined nodes point at the whole
    // file. `ext.rangePrecision` tells the UI not to trust the line range.
    const imprecise = { rangePrecision: "file" };

    const inlineHooks = hooksFromEventMap({
      vendor: VENDOR,
      layer: "project",
      file: configFile,
      events: config.hooks,
      rangeOf: () => wholeFile,
    }).map((hook) => ({
      ...hook,
      // hooks.json and config.toml may both define hooks; Codex loads both.
      id: `${hook.id}@config.toml`,
      name: `${hook.name}@config.toml`,
      ext: imprecise,
    }));
    nodes.push(...inlineHooks);

    const servers = config.mcp_servers;
    if (servers && typeof servers === "object" && !Array.isArray(servers)) {
      for (const name of Object.keys(servers).sort()) {
        const raw = ((servers as Record<string, unknown>)[name] ?? {}) as Record<string, unknown>;
        const command = asString(raw.command);
        const url = asString(raw.url);
        const args = Array.isArray(raw.args)
          ? raw.args.filter((arg): arg is string => typeof arg === "string")
          : undefined;
        const server: McpServerNode = {
          id: nodeId(VENDOR, "mcpServer", "project", name),
          kind: "mcpServer",
          name,
          vendor: VENDOR,
          layer: "project",
          source: { file: configFile, range: wholeFile },
          load: "always",
          raw,
          ext: imprecise,
          transport: command ? "stdio" : url ? "http" : "unknown",
          ...(command ? { command } : {}),
          ...(args && args.length > 0 ? { args } : {}),
          ...(url ? { url } : {}),
        };
        nodes.push(server);
      }
    }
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
      ...configs.map((c) => ({ ...c, layer: "project" as const })),
    ],
  });
  edges.push(...pluginOverrides(nodes));

  return sortIR({ schemaVersion: IR_SCHEMA_VERSION, vendors: [VENDOR], nodes, edges });
}

function safeToml(text: string): Record<string, unknown> {
  try {
    return parseToml(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export default adapter;
