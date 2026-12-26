import {
  asString,
  type Base,
  countLines,
  globList,
  join,
  linkTarget,
  makeUnique,
  markNotLoaded,
  nodeId,
  type OnUnread,
  overrideChain,
  type Place,
  placeOf,
  realFile,
  underDir,
  walk,
} from "@daedalyze/adapter-kit";
import type { CommandNode, Edge, Layer, SkillNode } from "@daedalyze/ir";
import { headerOf, VENDOR } from "./common.ts";

/**
 * Skills as Cursor finds them (documentation of December 2026; where it is
 * silent, the code of `cursor-agent` 2026.12.23):
 * - Every SKILL.md below `skills/` of `.cursor`, `.claude`, `.codex`, `.grok` and
 *   `.agents`, in the opened folder, in the directories below it and in the
 *   home. Hidden and built directories are not searched.
 * - A skill is called by its directory. The same path below two of these
 *   folders side by side is one skill, the first folder of the list wins.
 *   Otherwise skills with one name stand next to each other, also one of the
 *   user and one of the project.
 * - A skill without a description does not load, unless only the user may
 *   start it (`disable-model-invocation`). Descriptions are cut after 1536 characters.
 * - With `paths` (before: `globs`) it is listed once the agent works with such a
 *   file, and so is a skill of a nested directory.
 */
export const SKILL_DIRS = [
  ".cursor/skills",
  ".claude/skills",
  ".codex/skills",
  ".grok/skills",
  ".agents/skills",
] as const;
const NESTED = /^((?:.*\/)?\.(?:cursor|claude|codex|grok|agents)\/skills)(?:\/|$)/;
export const MAX_DESCRIPTION = 1536;
const MAX_DEPTH = 10;
const NOT_SEARCHED = /^(?:\..*|node_modules|__pycache__|dist|build)$/;
/** Codex keeps these for itself, in its own folder. */
const OF_CODEX = new Set([
  "imagegen",
  "openai-docs",
  "plugin-creator",
  "skill-creator",
  "skill-installer",
]);

/**
 * Commands: the Markdown files right in `commands/` of `.cursor` and `.claude`,
 * in the opened folder and in the home. Of one name that of the user wins, and
 * `.cursor` before `.claude`, as `cursor-agent` has it; the documentation does not say. The
 * model does not see them.
 */
export const COMMAND_DIRS = [".cursor/commands", ".claude/commands"] as const;

async function skillFiles(
  { place, dir: base }: Base,
  onUnread: OnUnread = () => {},
): Promise<string[]> {
  const { root } = place;
  const files: string[] = [];
  const visit = async (dir: string, open: readonly string[]): Promise<void> => {
    for (const { name, isDirectory } of await place.list(dir)) {
      const path = join(dir, name);
      let isDir = isDirectory;
      if (!isDirectory) {
        const target = await linkTarget(root, path);
        if (typeof target === "string") onUnread(path, target);
        if (typeof target === "string") continue;
        isDir = target?.isDirectory ?? false;
      }
      if (!isDir) {
        if (name === "SKILL.md") files.push(path);
        continue;
      }
      if (NOT_SEARCHED.test(name) || open.length > MAX_DEPTH) continue;
      // A link may lead back to a directory that is being visited.
      const real = await realFile(root, path);
      if (!open.includes(real)) await visit(path, [...open, real]);
    }
  };
  await visit(base, [await realFile(root, base)]);
  return files;
}

/** Directories of skills in the opened folder and below it, with the directory each belongs to. */
async function skillBases(repo: Place, launch: string): Promise<{ dir: string; owner: string }[]> {
  const found = new Map<string, string>();
  for (const path of await walk(repo.root, launch, (p) => NESTED.test(p))) {
    const dir = NESTED.exec(path)?.[1];
    if (!dir || found.has(dir)) continue;
    const owner = dir.split("/").slice(0, -2).join("/");
    // A skill folder inside a skill, a plugin or another hidden directory.
    if (owner.split("/").some((part) => part.startsWith("."))) continue;
    if (owner === launch || placeOf(owner, launch) === "below") found.set(dir, owner);
  }
  const rank = (dir: string) => SKILL_DIRS.findIndex((name) => dir.endsWith(name));
  return [...found]
    .map(([dir, owner]) => ({ dir, owner }))
    .sort((a, b) => (a.owner === b.owner ? rank(a.dir) - rank(b.dir) : a.owner < b.owner ? -1 : 1));
}

function skillOf(file: string, text: string, layer: Layer, owner: string | null): SkillNode {
  const { data, broken, present } = headerOf(text);
  const name = file.split("/").at(-2) ?? file;
  const description = asString(data.description);
  const globs = globList(data.paths ?? data.globs).map((glob) => glob.replace(/^\.?\//, ""));
  const paths = owner === null ? globs : underDir(owner, globs.length > 0 ? globs : ["**"]);
  const node: SkillNode = {
    id: nodeId(VENDOR, "skill", layer, name),
    kind: "skill",
    name,
    vendor: VENDOR,
    layer,
    source: { file, range: [1, countLines(text)] },
    load: paths.length > 0 ? "conditional" : "on-invoke",
    ...(paths.length > 0 ? { scope: { paths } } : {}),
    raw: data,
    ...(description ? { description } : {}),
  };
  if (broken || !present || (!description && !isByUserOnly(node)))
    markNotLoaded(node, "no-metadata");
  return node;
}

/** Plugins bring files and directories; `plugin` is the one they are from. */
export type PluginBase = Base & { plugin: string };

export async function skillsOf(
  places: { repo: Place | null; home: Place | null; plugins: readonly PluginBase[] },
  launch: string,
  onUnread: OnUnread,
): Promise<{ nodes: SkillNode[]; edges: Edge[] }> {
  const nodes: SkillNode[] = [];
  const edges: Edge[] = [];
  const { repo, home } = places;
  const bases: (Base & { owner: string; layer: Layer })[] = [
    ...(repo
      ? (await skillBases(repo, launch)).map((b) => ({ place: repo, layer: repo.layer, ...b }))
      : []),
    ...(home ? SKILL_DIRS.map((dir) => ({ place: home, dir, owner: "", layer: home.layer })) : []),
  ];
  const same = new Map<string, SkillNode[]>();
  for (const { place, dir, owner, layer } of bases) {
    for (const rel of await skillFiles({ place, dir }, place === repo ? onUnread : undefined)) {
      const path = rel.slice(dir.length + 1);
      if (dir.endsWith(".codex/skills") && OF_CODEX.has(path.split("/").at(-2) ?? "")) continue;
      const text = await place.read(rel);
      if (text === null) continue;
      const nested = place === repo && owner !== launch ? owner : null;
      const node = skillOf(place.show(rel), text, layer, nested);
      nodes.push(node);
      if (node.load === "never") continue;
      const key = `${layer}\n${owner}\n${path}`;
      same.set(key, [...(same.get(key) ?? []), node]);
    }
  }
  for (const { place, dir, plugin } of places.plugins) {
    for (const rel of await skillFiles({ place, dir })) {
      const text = await place.read(rel);
      if (text === null) continue;
      const node = skillOf(place.show(rel), text, "plugin", null);
      node.id = nodeId(VENDOR, "skill", "plugin", `${plugin}:${node.name}`);
      nodes.push(node);
    }
  }
  makeUnique(nodes);
  for (const group of same.values()) edges.push(...overrideChain(group));
  return { nodes, edges };
}

/** Only the user starts it. */
const isByUserOnly = ({ raw }: SkillNode): boolean =>
  (raw as { "disable-model-invocation"?: unknown })["disable-model-invocation"] === true;

/** Whether the model gets to see it in its list, once its files are touched if it has a scope. */
export const isListed = (node: SkillNode): boolean => node.load !== "never" && !isByUserOnly(node);

export async function commandsOf(
  places: { repo: Place | null; home: Place | null; plugins: readonly PluginBase[] },
  launch: string,
): Promise<{ nodes: CommandNode[]; edges: Edge[] }> {
  const nodes: CommandNode[] = [];
  const byName = new Map<string, CommandNode[]>();
  const add = async (place: Place, rel: string, layer: Layer, plugin?: string) => {
    const text = await place.read(rel);
    if (text === null || text.trim() === "") return;
    const { data, body } = headerOf(text);
    const name = (rel.split("/").at(-1) ?? rel).replace(/\.\w+$/, "");
    const [first = ""] = body.trimStart().split("\n");
    const description = asString(data.description) ?? asString(first.replace(/^#+\s*/, ""));
    const node: CommandNode = {
      id: nodeId(VENDOR, "command", layer, plugin ? `${plugin}:${name}` : name),
      kind: "command",
      name,
      vendor: VENDOR,
      layer,
      source: { file: place.show(rel), range: [1, countLines(text)] },
      load: "on-invoke",
      raw: data,
      ...(description ? { description } : {}),
    };
    nodes.push(node);
    if (!plugin) byName.set(name, [...(byName.get(name) ?? []), node]);
  };
  const { repo, home } = places;
  const bases: Base[] = [
    ...(home ? COMMAND_DIRS.map((dir) => ({ place: home, dir })) : []),
    ...(repo ? COMMAND_DIRS.map((dir) => ({ place: repo, dir: join(launch, dir) })) : []),
  ];
  for (const { place, dir } of bases)
    for (const { name, isDirectory } of await place.list(dir))
      if (!isDirectory && name.endsWith(".md")) await add(place, join(dir, name), place.layer);
  for (const { place, dir, plugin } of places.plugins) {
    const isFile = /\.(?:mdc?|markdown|txt)$/;
    for (const rel of isFile.test(dir) ? [dir] : await place.files(dir))
      if (isFile.test(rel)) await add(place, rel, "plugin", plugin);
  }
  makeUnique(nodes);
  return { nodes, edges: [...byName.values()].flatMap((group) => overrideChain(group)) };
}
