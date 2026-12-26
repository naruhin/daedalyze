import {
  asString,
  type Base,
  countLines,
  inside,
  insideRepo,
  isRecord,
  type Json,
  type JsonAt,
  join,
  jsonOf,
  type LayerSet,
  makeUnique,
  nodeId,
  type Place,
  rangeOfJson,
} from "@daedalyze/adapter-kit";
import type { Layer, PluginNode } from "@daedalyze/ir";
import { VENDOR } from "./common.ts";
import { CLAUDE_SETTINGS } from "./hooks.ts";

/**
 * Plugins as Cursor finds them (documentation of December 2026; for those of
 * Claude Code the code of `cursor-agent` 2026.12.23):
 * - `~/.cursor/plugins/local/<name>`, with `.cursor-plugin/plugin.json`, or with a
 *   `plugin.json` of the Agent Plugins standard, which brings skills and servers only.
 * - Plugins of Claude Code that are installed (`installed_plugins.json`) and
 *   switched on in its settings: for the user, or for this project.
 * - A field of the manifest replaces the default place of a component.
 * - What a user or a team installed from a marketplace is kept with the account
 *   and is not known here.
 */
const LOCAL = ".cursor/plugins/local";
const INSTALLED = ".claude/plugins/installed_plugins.json";
const OWN = ".cursor-plugin/plugin.json";
const OF_CLAUDE = ".claude-plugin/plugin.json";

export interface Plugin {
  name: string;
  node: PluginNode;
  place: Place;
  dir: string;
  /** Files and directories, by the component they hold. */
  rules: string[];
  skills: string[];
  agents: string[];
  commands: string[];
  hooks: JsonAt[];
  servers: JsonAt[];
}

export async function pluginsOf(
  places: { repo: Place; home: Place | null },
  launch: string,
  layers: LayerSet,
): Promise<{ nodes: PluginNode[]; plugins: Plugin[] }> {
  const plugins: Plugin[] = [];
  const { home } = places;
  if (!home) return { nodes: [], plugins };
  for (const { name, isDirectory } of await home.list(LOCAL)) {
    if (!isDirectory) continue;
    const base = { place: home, dir: `${LOCAL}/${name}` };
    const own = await jsonAt(base, OWN);
    const manifest = own ?? (await jsonAt(base, "plugin.json"));
    if (!manifest) continue;
    const { file, text } = manifest.source;
    const node = nodeOf(asString(manifest.data.name) ?? name, "user", {
      file,
      range: [1, countLines(text)],
    });
    plugins.push(await read(node, base, manifest, own === null));
  }
  for (const { id, dir, node } of await ofClaude(places.repo, home, launch, layers)) {
    const base = { place: home, dir };
    const manifest = (await jsonAt(base, OWN)) ?? (await jsonAt(base, OF_CLAUDE));
    if ((await home.list(dir)).length === 0) continue;
    node.name = id;
    plugins.push(await read(node, base, manifest, false));
  }
  const nodes = plugins.map(({ node }) => node);
  makeUnique(nodes);
  return { nodes, plugins };
}

const nodeOf = (name: string, layer: Layer, source: PluginNode["source"]): PluginNode => ({
  id: nodeId(VENDOR, "plugin", layer, name),
  kind: "plugin",
  name,
  vendor: VENDOR,
  layer,
  source,
  load: "never",
  raw: true,
  ext: { enabled: true },
});

async function jsonAt({ place, dir }: Base, name: string): Promise<JsonAt | null> {
  const rel = join(dir, name);
  const text = await place.read(rel);
  const data = text === null ? null : jsonOf(text);
  if (text === null || !data) return null;
  return { source: { file: place.show(rel), text, layer: "plugin" }, data, path: [] };
}

async function read(
  node: PluginNode,
  base: Base,
  manifest: JsonAt | null,
  /** Of the Agent Plugins standard. */
  portable: boolean,
): Promise<Plugin> {
  const { place, dir } = base;
  const data: Json = manifest?.data ?? {};
  const version = asString(data.version);
  if (version) node.version = version;
  const own = (rel: string) => join(dir, rel);
  /** The paths the manifest names, or the default. */
  const paths = (key: string): string[] => {
    const value = portable ? undefined : data[key];
    if (typeof value !== "string" && !Array.isArray(value)) return [own(key)];
    return [value].flat().flatMap((path) => {
      const rel = typeof path === "string" ? insideRepo(path) : null;
      return rel ? [own(rel)] : [];
    });
  };
  /** Files or objects the manifest names, or the first default file that is there. */
  const json = async (key: "hooks" | "mcpServers", files: string[]): Promise<JsonAt[]> => {
    const value = portable ? undefined : data[key];
    const found: JsonAt[] = [];
    if (value === undefined) {
      for (const name of files) {
        const at = await jsonAt(base, name);
        if (at) return [at];
      }
      return found;
    }
    for (const part of [value].flat()) {
      if (isRecord(part) && manifest) {
        // Inline, as the object itself or under its key once more.
        const at = Array.isArray(value) ? [key, value.indexOf(part)] : [key];
        const nested = isRecord(part[key]);
        found.push({
          ...manifest,
          data: nested ? part : { [key]: part },
          path: nested ? at : at.slice(0, -1),
        });
      }
      const rel = typeof part === "string" ? insideRepo(part) : null;
      const at = rel ? await jsonAt(base, rel) : null;
      if (at) found.push(at);
    }
    return found;
  };
  const skills = paths("skills");
  const top = await place.list(dir);
  const isSkill =
    data.skills === undefined &&
    !top.some((e) => e.name === "skills") &&
    top.some((e) => e.name === "SKILL.md");
  const parts = portable
    ? { rules: [], agents: [], commands: [], hooks: [] }
    : {
        rules: paths("rules"),
        agents: paths("agents"),
        commands: paths("commands"),
        hooks: await json("hooks", ["hooks/hooks.json"]),
      };
  return {
    name: node.name.replace(/@.*$/, ""),
    node,
    place,
    dir,
    ...parts,
    skills: isSkill ? [dir] : skills,
    servers: await json("mcpServers", ["mcp.json", ".mcp.json"]),
  };
}

/** Plugins of Claude Code that Cursor takes too, with their directory in the home. */
async function ofClaude(
  repo: Place,
  home: Place,
  launch: string,
  layers: LayerSet,
): Promise<{ id: string; dir: string; node: PluginNode }[]> {
  const installed = await jsonAt({ place: home, dir: "" }, INSTALLED);
  if (!isRecord(installed?.data.plugins)) return [];
  const switches = async (place: Place, rel: string) => {
    const at = await jsonAt({ place, dir: "" }, rel);
    return at && isRecord(at.data.enabledPlugins) ? { at, on: at.data.enabledPlugins } : null;
  };
  const user = await switches(home, ".claude/settings.json");
  const project = [];
  for (const [file, layer] of CLAUDE_SETTINGS)
    if (layers.includes(layer)) {
      const found = await switches(repo, join(launch, file));
      if (found) project.push({ ...found, layer });
    }
  const found: { id: string; dir: string; node: PluginNode }[] = [];
  for (const [id, copies] of Object.entries(installed.data.plugins)) {
    if (!Array.isArray(copies)) continue;
    const deciding = project.find(({ on }) => typeof on[id] === "boolean");
    if (deciding?.on[id] === false) continue;
    const here = copies.find(
      (copy) =>
        isRecord(copy) &&
        copy.scope !== "user" &&
        deciding !== undefined &&
        typeof copy.projectPath === "string" &&
        inside(repo.root, copy.projectPath) === launch,
    );
    const mine = copies.find((copy) => isRecord(copy) && copy.scope === "user");
    const from = here
      ? deciding
      : user?.on[id] === true && mine
        ? { ...user, layer: "user" }
        : null;
    const path = asString((here ?? mine)?.installPath);
    const dir = from && path ? inside(home.root, path) : null;
    if (!from || !dir) continue;
    const { file, text } = from.at.source;
    const range = rangeOfJson(text, ["enabledPlugins", id]);
    found.push({ id, dir, node: nodeOf(id, from.layer as Layer, { file, range }) });
  }
  return found;
}
