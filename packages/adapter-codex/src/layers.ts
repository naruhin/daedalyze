import { join, posix } from "node:path";
import {
  asString,
  asStringList,
  countLines,
  groupNodes,
  HOME_PREFIX,
  homeDiskPath,
  homeSpot,
  hooksFromEventMap,
  isClosedHomePath,
  type LayerSet,
  leavesRepo,
  lineAt,
  listDir,
  markNotLoaded,
  nodeId,
  overrideChain,
  type RepoRef,
  readHomeText,
  readText,
  redactServer,
  type SourceDiagnostic,
  samePath,
  walk,
  walkHome,
} from "@daedalyze/adapter-kit";
import type { AgentNode, Edge, HookNode, IRNode, Layer, McpServerNode } from "@daedalyze/ir";
import { findNodeAtLocation, parseTree } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import { approvalOf, eventLabel } from "./hook-review.ts";
import { type AllowsServer, type Requirements, readManaged } from "./managed.ts";

/**
 * The `.codex/` directories of one session and what they add up to (compared
 * with `codex app-server` of 0.166 and 0.180, see `test/reality`):
 * - Hooks of all directories run; none replaces another. `hooks.json` is strict
 *   JSON with the keys `hooks` and `description`; with any other key Codex
 *   drops the whole file. `[features] hooks = false` switches all of them off.
 * - MCP servers are merged key by key, tables inside them too, and the closest
 *   directory wins. `enabled = false` switches a server off.
 * - Agents: the closest directory wins, and in one directory `[agents.<name>]`
 *   of `config.toml` wins over a file of `agents/`. `config_file` is relative
 *   to the `.codex/` directory; when it is missing the agent does not load.
 *
 * With the user layer `~/.codex/` comes first, as the weakest directory, and
 * `[projects."<path>"]` of its config says which directories are trusted: by
 * the directory's own path, else by that of the root. One that is not has
 * none of the above. Its skills load all the same, and so do its instructions
 * unless the launch directory is marked as untrusted.
 */
const VENDOR = "codex";

export type Json = Record<string, unknown>;
export const isRecord = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);

/** One `.codex/` directory. */
export interface ConfigDir {
  layer: Layer;
  /** False: Codex leaves out the config, hooks and agents of the directory. */
  trusted: boolean;
  /** Directory that holds it, "" for the root: part of the ids. */
  owner: string;
  /** The directory as source files name it. */
  dir: string;
  /** Null when there is no `config.toml`. */
  config: { file: string; text: string; data: Json } | null;
  read(file: string): Promise<string | null>;
  walk(dir: string, match: (path: string, name: string) => boolean): Promise<string[]>;
  /** Whether a path is out of reach, so nothing can be said about the file. */
  outside(path: string): Promise<boolean>;
  /** The absolute path of a source file. */
  absolute(path: string): string;
}

export function safeToml(text: string): Json {
  try {
    return parseToml(text) as Json;
  } catch {
    return {};
  }
}

async function projectDir(root: string, owner: string, trusted: boolean): Promise<ConfigDir> {
  const dir = `${owner === "" ? "" : `${owner}/`}.codex`;
  const file = `${dir}/config.toml`;
  const text = await readText(root, file);
  return {
    layer: "project",
    trusted,
    owner,
    dir,
    config: text === null ? null : { file, text, data: safeToml(text) },
    read: (path) => readText(root, path),
    walk: (path, match) => walk(root, path, match),
    outside: (path) => leavesRepo(root, path),
    absolute: (path) => join(root, path),
  };
}

/** `~/.codex/`, or where `CODEX_HOME` leads. Files the kit calls sensitive, such as `auth.json`, stay closed. */
async function userDir(repo: RepoRef): Promise<ConfigDir> {
  const dir = `${HOME_PREFIX}.codex`;
  const file = `${dir}/config.toml`;
  const inHome = (path: string) => path.slice(HOME_PREFIX.length);
  const closed = (path: string) =>
    !path.startsWith(HOME_PREFIX) || isClosedHomePath(repo, inHome(path));
  const read = async (path: string) => (closed(path) ? null : readHomeText(repo, inHome(path)));
  const text = await read(file);
  return {
    layer: "user",
    trusted: true,
    owner: "",
    dir,
    config: text === null ? null : { file, text, data: safeToml(text) },
    read,
    walk: async (path, match) =>
      (await walkHome(repo, inHome(path), match)).map((found) => `${HOME_PREFIX}${found}`),
    outside: async (path) => {
      if (closed(path)) return true;
      const at = homeSpot(repo, inHome(path));
      return leavesRepo(at.root, at.rel);
    },
    absolute: (path) => homeDiskPath(repo, inHome(path)),
  };
}

/** What Codex reads for a session, weakest first. */
export interface Session {
  /** Directories whose AGENTS.md and skills count: from the project root to the launch directory. */
  path: string[];
  /**
   * The system directory, `~/.codex/`, the trusted directories of `path`, and
   * what the organization puts above them; as far as the layers are read.
   */
  dirs: ConfigDir[];
  untrusted: ConfigDir[];
  /** False when the launch directory is marked as untrusted: then no AGENTS.md of the project loads. */
  guidance: boolean;
  /** The user's config alone: a few keys count nowhere else. */
  user: ConfigDir | null;
  requirements: Requirements | null;
}

export async function sessionOf(
  repo: RepoRef,
  launchPath: readonly string[],
  layers: LayerSet,
): Promise<Session> {
  const user = layers.includes("user") ? await userDir(repo) : null;
  const managed = layers.includes("managed") ? await readManaged(repo) : null;
  const below = [...(managed ? [managed.system] : []), ...(user ? [user] : [])];
  const top = managed?.top ?? [];
  // The project cannot decide about its own trust or root.
  const outside = [...below, ...top];
  const path = await fromRoot(repo.root, launchPath, setting(outside, "project_root_markers"));
  const levels = outside.toReversed().flatMap(trustLevels);
  const levelAt = (dir: string) =>
    levels.find(([place]) => samePath(place, join(repo.root, dir)))?.[1];
  const inherited = levelAt(path[0] ?? "") ?? levelAt("");
  // Without any entry Codex asks at the first start, so nothing is left out.
  const decided = path.some((dir) => levelAt(dir)) || inherited !== undefined;
  const all: ConfigDir[] = [];
  for (const dir of path) {
    const trusted = !decided || (levelAt(dir) ?? inherited) === "trusted";
    all.push(await projectDir(repo.root, dir, trusted));
  }
  return {
    path,
    dirs: [...below, ...all.filter((dir) => dir.trusted), ...top],
    untrusted: all.filter((dir) => !dir.trusted),
    guidance: (levelAt(path.at(-1) ?? "") ?? inherited) !== "untrusted",
    user,
    requirements: managed?.requirements ?? null,
  };
}

function trustLevels({ config }: ConfigDir): [path: string, level: string][] {
  const projects = config?.data.projects;
  if (!isRecord(projects)) return [];
  return Object.entries(projects).flatMap(([path, project]) => {
    const level = isRecord(project) ? asString(project.trust_level) : undefined;
    return level ? [[path, level] as [string, string]] : [];
  });
}

/** `project_root_markers` moves the root: the closest directory with one of them. */
async function fromRoot(
  root: string,
  launchPath: readonly string[],
  value: unknown,
): Promise<string[]> {
  if (!Array.isArray(value)) return [...launchPath];
  const markers = asStringList(value);
  for (let i = launchPath.length - 1; i >= 0; i--) {
    if (markers?.length && (await listDir(root, launchPath[i] ?? "", markers)).length > 0)
      return launchPath.slice(i);
  }
  return launchPath.slice(-1);
}

/** Marks what Codex leaves out because its directory is not trusted. */
export const untrusted = <N extends IRNode>(node: N): N => {
  markNotLoaded(node, "untrusted");
  return node;
};

/** The value of a key of the merged config: the closest directory that sets it. */
export function setting(dirs: readonly ConfigDir[], ...path: string[]): unknown {
  return dirs
    .map(({ config }) =>
      path.reduce<unknown>((at, key) => (isRecord(at) ? at[key] : undefined), config?.data),
    )
    .findLast((value) => value !== undefined);
}

const qualified = (owner: string, name: string): string =>
  owner === "" ? name : `${owner}:${name}`;

// ---------- hooks ----------

/** The event map of a `hooks.json`, or why Codex does not read the file. */
function eventMap(text: string): { events: unknown } | { problem: string } {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { problem: "it is not valid JSON; comments and trailing commas are not allowed" };
  }
  if (!isRecord(data)) return { problem: "it is not an object" };
  const other = Object.keys(data).find((key) => key !== "hooks" && key !== "description");
  return other === undefined
    ? { events: data.hooks }
    : { problem: `it has the key ${other}; events belong under "hooks"` };
}

export async function hooksOf(dirs: readonly ConfigDir[]): Promise<HookNode[]> {
  const nodes: HookNode[] = [];
  const off = setting(dirs, "features", "hooks") === false;
  const states = hookStates(dirs);
  for (const { layer, owner, dir, config, read, absolute } of dirs) {
    const file = `${dir}/hooks.json`;
    const text = await read(file);
    const map = text === null ? null : eventMap(text);
    const found: HookNode[] = [];
    if (text !== null && map && "events" in map) {
      const tree = parseTree(text);
      found.push(
        ...hooksFromEventMap({
          vendor: VENDOR,
          layer,
          file,
          events: map.events,
          rangeOf: (event, group, index) => {
            const node = tree && findNodeAtLocation(tree, ["hooks", event, group, "hooks", index]);
            if (!node) return [1, countLines(text)];
            return [lineAt(text, node.offset), lineAt(text, node.offset + node.length)];
          },
        }),
      );
    }
    if (config) {
      found.push(
        ...hooksFromEventMap({
          vendor: VENDOR,
          layer,
          file: config.file,
          events: config.data.hooks,
          rangeOf: () => [1, countLines(config.text)],
        }).map((hook) => ({
          ...hook,
          // hooks.json and config.toml may both define hooks; Codex loads both.
          name: `${hook.name}@${posix.basename(config.file)}`,
          ext: IMPRECISE,
        })),
      );
    }
    for (const hook of found) {
      const name = qualified(owner, hook.name);
      const node = { ...hook, name, id: nodeId(VENDOR, "hook", layer, name) };
      const [, group, index] = /:(\d+)\.(\d+)(?:@[\w.]+)?$/.exec(hook.name) ?? [];
      const at = `${eventLabel(hook.rawEvent)}:${group}:${index}`;
      const state = states?.find(
        (s) => s.at === at && samePath(s.file, absolute(hook.source.file)),
      )?.state;
      // Those of the organization run without a review.
      if (layer !== "managed") noteApproval(node, states !== undefined, state);
      if (off || (layer !== "managed" && state?.enabled === false)) markNotLoaded(node, "disabled");
      nodes.push(node);
    }
  }
  return nodes;
}

export interface HookState {
  /** A path, or `<plugin>:<path in the plugin>`. */
  file: string;
  /** `<event>:<group>:<index>`. */
  at: string;
  state: Json;
}

/** `[hooks.state."<file>:<event>:<group>:<index>"]` of the user's config; undefined when it was not read. */
export function hookStates(dirs: readonly ConfigDir[]): HookState[] | undefined {
  const user = dirs.find((dir) => dir.layer === "user");
  if (!user) return undefined;
  const hooks = user.config?.data.hooks;
  const states = isRecord(hooks) && isRecord(hooks.state) ? hooks.state : {};
  return Object.entries(states).flatMap(([key, state]) => {
    const [, file, at] = /^(.*):([a-z_]+:\d+:\d+)$/.exec(key) ?? [];
    return file && at && isRecord(state) ? [{ file, at, state }] : [];
  });
}

/** Writes into `ext.approval` whether the user has let Codex run the hook. */
export function noteApproval(node: HookNode, known: boolean, state: unknown): void {
  const { rawEvent, matcher, raw } = node;
  const hook = { rawEvent, raw, ...(matcher === undefined ? {} : { matcher }) };
  const approval = approvalOf(hook, state);
  if (approval) node.ext = { ...node.ext, approval: known ? approval : "unknown" };
}

/** `hooks.json` files Codex drops as a whole. */
export async function unreadHooks(dirs: readonly ConfigDir[]): Promise<SourceDiagnostic[]> {
  const found: SourceDiagnostic[] = [];
  for (const { dir, read } of dirs) {
    const file = `${dir}/hooks.json`;
    const text = await read(file);
    const map = text === null ? null : eventMap(text);
    if (map && "problem" in map)
      found.push({
        code: "invalid-metadata",
        vendor: VENDOR,
        message: `Codex reads no hook of ${file}: ${map.problem}`,
        recommendation: 'Write the file as {"hooks": {"<Event>": [...]}} in plain JSON.',
        source: { file, range: [1, 1] },
      });
  }
  return found;
}

// smol-toml reports no positions, so nodes defined in TOML point at the whole
// file. `ext.rangePrecision` tells the UI not to trust the line range.
const IMPRECISE = { rangePrecision: "file" };

// ---------- MCP servers ----------

const merge = (weak: Json, strong: Json): Json => {
  const merged = { ...weak };
  for (const [key, value] of Object.entries(strong)) {
    const old = merged[key];
    merged[key] = isRecord(old) && isRecord(value) ? merge(old, value) : value;
  }
  return merged;
};

/** A server of a config outside the repository: its shape, and the switches that hold no secrets. */
function withoutSecrets(server: Json): Json {
  const rest = Object.entries(server).filter(
    ([key, value]) =>
      typeof value === "boolean" ||
      typeof value === "number" ||
      key === "enabled_tools" ||
      key === "disabled_tools",
  );
  return { ...redactServer(server), ...Object.fromEntries(rest) };
}

/**
 * One node per server with the values in force, at the closest file that
 * defines it; the other definitions follow it as overridden.
 */
export function serversOf(
  dirs: readonly ConfigDir[],
  allows: AllowsServer = () => true,
): { nodes: McpServerNode[]; edges: Edge[] } {
  const nodes: McpServerNode[] = [];
  const edges: Edge[] = [];
  /** `raw` goes into the IR, `real` only to the check against the requirements. */
  const defined = new Map<string, { dir: ConfigDir; raw: Json; real: Json }[]>();
  for (const dir of dirs) {
    const servers = dir.config?.data.mcp_servers;
    if (!isRecord(servers)) continue;
    for (const name of Object.keys(servers).sort()) {
      const own = isRecord(servers[name]) ? servers[name] : {};
      const raw = dir.layer === "project" ? own : withoutSecrets(own);
      defined.set(name, [...(defined.get(name) ?? []), { dir, raw, real: own }]);
    }
  }
  for (const [name, places] of defined) {
    const mergedFrom = places.map((place) => place.dir.config?.file);
    const chain = places.toReversed().map(({ dir, raw }, i) => {
      const values = i === 0 ? places.reduce<Json>((all, place) => merge(all, place.raw), {}) : raw;
      const node = serverNode(name, values, dir);
      // The id has the layer, so only files of one layer need telling apart.
      if (places.slice(places.length - i).some((place) => place.dir.layer === dir.layer))
        node.id = `${node.id}@${dir.config?.file}`;
      if (places.length > 1) node.ext = { ...node.ext, mergedFrom };
      return node;
    });
    edges.push(...overrideChain(chain));
    const [winner] = chain;
    if (winner?.kind === "mcpServer" && (winner.raw as Json).enabled === false)
      markNotLoaded(winner, "disabled");
    else if (
      winner &&
      !allows(
        name,
        places.reduce<Json>((all, { real }) => merge(all, real), {}),
      )
    )
      markNotLoaded(winner, "managed-mcp");
    nodes.push(...chain);
  }
  return { nodes, edges };
}

function serverNode(name: string, raw: Json, { layer, config }: ConfigDir): McpServerNode {
  const command = asString(raw.command);
  const url = asString(raw.url);
  const args = Array.isArray(raw.args)
    ? raw.args.filter((arg): arg is string => typeof arg === "string")
    : undefined;
  return {
    id: nodeId(VENDOR, "mcpServer", layer, name),
    kind: "mcpServer",
    name,
    vendor: VENDOR,
    layer,
    source: { file: config?.file ?? "", range: [1, countLines(config?.text ?? "")] },
    load: "always",
    raw,
    ext: IMPRECISE,
    transport: command ? "stdio" : url ? "http" : "unknown",
    ...(command ? { command } : {}),
    ...(args && args.length > 0 ? { args } : {}),
    ...(url ? { url } : {}),
  };
}

// ---------- agents ----------

/** Codex drops an agent file that lacks one of the three; a table needs a description only. */
export const isUsable = ({ raw, ext }: AgentNode): boolean => {
  const data = raw as Json;
  const needed = ext?.declaredIn
    ? ["description"]
    : ["name", "description", "developer_instructions"];
  return needed.every((key) => typeof data[key] === "string");
};

export async function agentsOf(
  dirs: readonly ConfigDir[],
): Promise<{ nodes: AgentNode[]; edges: Edge[] }> {
  const nodes: AgentNode[] = [];
  for (const place of dirs.toReversed()) {
    nodes.push(...(await declaredAgents(place)));
    for (const file of await place.walk(`${place.dir}/agents`, (_p, name) =>
      name.endsWith(".toml"),
    )) {
      const text = (await place.read(file)) ?? "";
      const raw = safeToml(text);
      const name = asString(raw.name) ?? posix.basename(file, ".toml");
      nodes.push(agentNode(place, name, raw, { file, range: [1, countLines(text)] }));
    }
  }
  const taken = new Map<string, number>();
  for (const node of nodes) {
    const n = (taken.get(node.id) ?? 0) + 1;
    taken.set(node.id, n);
    if (n > 1) node.id = `${node.id}#${n}`;
  }
  const rivals = nodes.filter((node) => node.load !== "never" && isUsable(node));
  return { nodes, edges: groupNodes(rivals, (node) => node.name).flatMap((g) => overrideChain(g)) };
}

/** Keys of an agent outside the repository that go into the IR; others may hold tokens. */
const AGENT_KEYS = new Set([
  "name",
  "description",
  "developer_instructions",
  "model",
  "model_reasoning_effort",
  "sandbox_mode",
  "nickname_candidates",
  "config_file",
]);

function agentNode(
  { layer, owner }: ConfigDir,
  name: string,
  raw: Json,
  source: IRNode["source"],
): AgentNode {
  const description = asString(raw.description);
  const model = asString(raw.model);
  // An agent may bring its own MCP servers.
  const kept =
    layer === "project"
      ? raw
      : Object.fromEntries(Object.entries(raw).filter(([key]) => AGENT_KEYS.has(key)));
  return {
    id: nodeId(VENDOR, "agent", layer, qualified(owner, name)),
    kind: "agent",
    name,
    vendor: VENDOR,
    layer,
    source,
    load: "on-invoke",
    raw: kept,
    ...(description ? { description } : {}),
    ...(model ? { model } : {}),
    // The rest of the file is metadata, which the instructions are not to be compared or counted with.
    ...(typeof raw.developer_instructions === "string"
      ? { ext: { textAt: ["developer_instructions"] } }
      : {}),
  };
}

/** Agents of `[agents.<name>]`; the other keys of `[agents]` are limits. */
async function declaredAgents(place: ConfigDir): Promise<AgentNode[]> {
  const { config, dir } = place;
  const tables = config?.data.agents;
  if (!config || !isRecord(tables)) return [];
  const nodes: AgentNode[] = [];
  for (const name of Object.keys(tables).sort()) {
    const table = tables[name];
    if (!isRecord(table)) continue;
    const declared = { declaredIn: config.file };
    const inConfig = { file: config.file, range: [1, countLines(config.text)] as [number, number] };
    const named = asString(table.config_file);
    const absolute = named !== undefined && /^(?:[/\\~]|[A-Za-z]:)/.test(named);
    const file = named && !absolute ? posix.normalize(posix.join(dir, named)) : undefined;
    // Without a file, or with one that is out of reach, the table is all there is.
    if (file === undefined || (await place.outside(file))) {
      const node = agentNode(place, name, table, inConfig);
      nodes.push({ ...node, ext: { ...node.ext, ...IMPRECISE, ...declared } });
      continue;
    }
    const text = await place.read(file);
    if (text === null) {
      const node = agentNode(place, name, table, inConfig);
      node.ext = { ...node.ext, ...IMPRECISE, ...declared };
      markNotLoaded(node, "missing-file", { missingFile: file });
      nodes.push(node);
      continue;
    }
    // The file's description wins over that of the table.
    const node = agentNode(
      place,
      name,
      { ...table, ...safeToml(text) },
      {
        file,
        range: [1, countLines(text)],
      },
    );
    nodes.push({ ...node, ext: { ...node.ext, ...declared } });
  }
  return nodes;
}

/** Names of fallback files for guidance, from the closest config that has them. */
export const fallbackNames = (dirs: readonly ConfigDir[]): readonly string[] =>
  asStringList(setting(dirs, "project_doc_fallback_filenames")) ?? [];
