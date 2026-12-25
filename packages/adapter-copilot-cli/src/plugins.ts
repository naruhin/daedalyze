import { posix } from "node:path";
import { asString, countLines, nodeId } from "@daedalyze/adapter-kit";
import type { PluginNode } from "@daedalyze/ir";
import {
  isRecord,
  type JsonAt,
  join,
  jsonOf,
  opened,
  rangeOfJson,
  type Source,
  VENDOR,
} from "./common.ts";
import { type Base, inside, type Place, placeOfDir } from "./places.ts";
import { insideRepo, type Settings, type SettingsFile } from "./settings.ts";

/**
 * Plugins as Copilot CLI finds them (compared with 1.0.129, see `test/reality`):
 * - `enabledPlugins` of the settings turns `<name>@<marketplace>` on or off, the
 *   strongest file wins; without an entry an installed plugin stays off. Its
 *   copy is `~/.copilot/installed-plugins/<marketplace>/<name>`. Of a
 *   marketplace in a directory (`extraKnownMarketplaces`) nothing is copied.
 * - A plugin installed without a marketplace is in `installed-plugins/_direct`.
 *   Whether it is on stands only in `config.json`, which also holds the account
 *   and is not opened (`ext.enabledOrigin: "unknown"`).
 * - Manifest: `.plugin/plugin.json`, `plugin.json`, `.github/plugin/plugin.json`
 *   or `.claude-plugin/plugin.json`; it may be missing. Its `skills`, `agents`,
 *   `commands` and `hooks` replace the default places, its `mcpServers` count
 *   only without a file of servers.
 * - With a schema of Agent Plugins in a root `plugin.json` the places are fixed:
 *   `skills/<name>`, `mcp.json`, and `com.github.copilot/` for the rest.
 */
const INSTALLED = ".copilot/installed-plugins";
const DIRECT = "_direct";
const MANIFESTS = [
  ".plugin/plugin.json",
  "plugin.json",
  ".github/plugin/plugin.json",
  ".claude-plugin/plugin.json",
];
const MARKETPLACES = [
  "marketplace.json",
  ".plugin/marketplace.json",
  ".github/plugin/marketplace.json",
  ".claude-plugin/marketplace.json",
];
const SCHEMAS = "https://agent-plugins.org/schemas/";
const OWN = "com.github.copilot";

export interface Plugin {
  /** What its agents are named after: `<name>:<agent>`. */
  name: string;
  node: PluginNode;
  place: Place;
  /** Its directory, in `place`. */
  dir: string;
  /** Enabled by the organization. */
  managed: boolean;
  /** Directories searched for skills, at any depth or only one below. */
  skills: { dirs: string[]; nested: boolean };
  commands: string[];
  agents: string[];
  hooks: JsonAt[];
  servers: JsonAt[];
}

export async function pluginsOf(
  settings: Settings,
  repo: Place,
  home: Place | null,
): Promise<{ nodes: PluginNode[]; plugins: Plugin[] }> {
  const nodes = new Map<string, PluginNode>();
  /** The strongest entry of each plugin. */
  const deciding = new Map<string, PluginNode>();
  const markets = new Map<string, { path: string; file: SettingsFile }>();
  for (const file of settings.files) {
    const { enabledPlugins, extraKnownMarketplaces } = file.data;
    for (const [name, market] of entries(extraKnownMarketplaces)) {
      const source = isRecord(market) && isRecord(market.source) ? market.source : {};
      const path = source.source === "directory" ? asString(source.path) : undefined;
      if (path) markets.set(name, { path, file });
      else markets.delete(name);
    }
    for (const [name, on] of entries(enabledPlugins)) {
      // A plugin without a marketplace is not switched here.
      if (typeof on !== "boolean" || !/^[^@]+@[^@]+$/.test(name)) continue;
      const node = pluginNode(name, file, on, rangeOfJson(file.text, ["enabledPlugins", name]));
      // `.github/copilot` beats `.claude` in the same layer.
      nodes.set(node.id, node);
      deciding.set(name, node);
    }
  }

  const plugins: Plugin[] = [];
  const add = async (name: string, node: PluginNode, base: Base) => {
    const plugin = await readPlugin(name, node, base);
    if (plugin) plugins.push(plugin);
  };
  for (const [id, node] of deciding) {
    if (node.ext?.enabled !== true) continue;
    const at = id.indexOf("@");
    const [name, market] = [id.slice(0, at), id.slice(at + 1)];
    const known = markets.get(market);
    const live = known && (await liveIn(name, known, repo, home));
    const copy = [market, name].every(isSegment) ? `${INSTALLED}/${market}/${name}` : null;
    const base = live ?? (home && copy ? { place: home, dir: copy } : null);
    if (base) await add(name, node, base);
  }
  for (const { name, isDirectory } of home ? await home.list(`${INSTALLED}/${DIRECT}`) : []) {
    if (!home || !isDirectory) continue;
    const base = { place: home, dir: `${INSTALLED}/${DIRECT}/${name}` };
    const manifest = await manifestOf(base);
    if (!manifest) continue;
    const own = asString(manifest.data.name) ?? name;
    const { source } = manifest;
    const node = pluginNode(own, source, true, [1, countLines(source.text)]);
    node.layer = "user";
    node.ext = { ...node.ext, enabledOrigin: "unknown" };
    if (nodes.has(node.id)) node.id = `${node.id}@${source.file}`;
    nodes.set(node.id, node);
    await add(own, node, base);
  }
  return { nodes: [...nodes.values()], plugins };
}

const entries = (value: unknown): [string, unknown][] =>
  isRecord(value) ? Object.entries(value) : [];

const isSegment = (name: string): boolean => /^(?!\.{1,2}$)[\w.-]+$/.test(name);

function pluginNode(
  name: string,
  { file, layer }: Source,
  enabled: boolean,
  range: [number, number],
): PluginNode {
  return {
    id: nodeId(VENDOR, "plugin", layer, name),
    kind: "plugin",
    name,
    vendor: VENDOR,
    layer,
    source: { file, range },
    load: "never",
    raw: enabled,
    ext: { enabled },
  };
}

/** The first of the files that is there. */
async function firstJson({ place, dir }: Base, files: readonly string[]): Promise<JsonAt | null> {
  for (const name of files) {
    const rel = join(dir, name);
    const text = await place.read(rel);
    if (text === null) continue;
    const source: Source = { file: place.show(rel), text, layer: "plugin" };
    return { source, data: jsonOf(text) ?? {}, path: [] };
  }
  return null;
}

const manifestOf = (base: Base): Promise<JsonAt | null> => firstJson(base, MANIFESTS);

/** The directory of a plugin in a marketplace that is a directory itself. */
async function liveIn(
  name: string,
  { path, file }: { path: string; file: SettingsFile },
  repo: Place,
  home: Place | null,
): Promise<Base | null> {
  const market = placeOfDir(path, { place: file.place, dir: "" }, repo, home);
  const catalog = market && (await firstJson(market, MARKETPLACES));
  if (!market || !catalog || !Array.isArray(catalog.data.plugins)) return null;
  const entry = catalog.data.plugins.find((p: unknown) => isRecord(p) && p.name === name);
  const source = isRecord(entry) ? asString(entry.source) : undefined;
  if (source === undefined) return null;
  const { metadata } = catalog.data;
  const under = (isRecord(metadata) && asString(metadata.pluginRoot)) || "";
  const dir = posix.join(market.dir, under, source).replace(/\/$/, "");
  const inMarket = inside(`/${market.dir}`, `/${dir}`) !== null && !dir.startsWith("..");
  return inMarket ? { place: market.place, dir: dir === "." ? "" : dir } : null;
}

async function readPlugin(name: string, node: PluginNode, base: Base): Promise<Plugin | null> {
  const { place, dir } = base;
  const top = await place.list(dir);
  if (top.length === 0) return null;
  const root = await firstJson(base, ["plugin.json"]);
  const portable = asString(root?.data.$schema)?.startsWith(SCHEMAS) === true;
  const manifest = portable ? root : await manifestOf(base);
  const version = asString(manifest?.data.version);
  if (version) node.version = version;
  const common = { name, node, place, dir, managed: node.layer === "managed" };
  const own = (rel: string) => join(dir, rel);
  const file = async (...names: string[]) => [(await firstJson(base, names)) ?? []].flat();

  if (portable) {
    return {
      ...common,
      skills: { dirs: [own("skills")], nested: false },
      commands: [own(`${OWN}/commands`)],
      agents: [own(`${OWN}/agents`)],
      hooks: await file(`${OWN}/hooks/hooks.json`),
      servers: (await file("mcp.json")).map((at) => opened(at, "mcpServers")),
    };
  }

  const data = manifest?.data ?? {};
  /** Paths of the manifest, or the default. */
  const paths = (value: unknown, otherwise: string): string[] => {
    if (typeof value !== "string" && !Array.isArray(value)) return [own(otherwise)];
    return [value].flat().flatMap((path) => {
      if (typeof path !== "string") return [];
      if (/^\.?\/?$/.test(path)) return [dir];
      const rel = insideRepo(path);
      return rel ? [own(rel)] : [];
    });
  };
  const skills = paths(data.skills, "skills");
  const fallsBack = data.skills === undefined && !top.some((e) => e.name === "skills");
  const single = top.some((e) => e.name === "SKILL.md") ? [dir] : [];

  const inline = (key: "hooks" | "mcpServers"): JsonAt[] => {
    const value = data[key];
    return manifest && isRecord(value) ? [{ ...manifest, data: value, path: [key] }] : [];
  };
  const named = async (key: "hooks" | "mcpServers"): Promise<JsonAt[]> => {
    const path = asString(data[key]);
    const rel = path ? insideRepo(path) : null;
    return rel ? file(rel) : [];
  };
  const serverFile = await file(".mcp.json", ".github/mcp.json");
  const hooks =
    data.hooks === undefined
      ? await file("hooks.json", "hooks/hooks.json")
      : [...inline("hooks"), ...(await named("hooks"))];
  const servers =
    serverFile.length > 0 ? serverFile : [...inline("mcpServers"), ...(await named("mcpServers"))];
  return {
    ...common,
    skills: { dirs: fallsBack ? single : skills, nested: true },
    commands: paths(data.commands, "commands"),
    agents: paths(data.agents, "agents"),
    hooks,
    servers: servers.map((at) => opened(at, "mcpServers")),
  };
}
