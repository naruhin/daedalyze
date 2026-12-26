import type { Base, OnUnread } from "@daedalyze/adapter-kit";
import {
  asString,
  countLines,
  linkTarget,
  markNotLoaded,
  nodeId,
  overrideChain,
  realFile,
} from "@daedalyze/adapter-kit";
import type { CommandNode, Edge, SkillNode } from "@daedalyze/ir";
import { headerOf, join, makeUnique, type Source, VENDOR } from "./common.ts";
import type { Policy } from "./policy.ts";

/**
 * Skills as Copilot CLI finds them (compared with 1.0.129, see `test/reality`):
 * - `.github/skills` of the launch directory and of every directory above it,
 *   then `.agents/skills`, `.claude/skills` and last `.claude/commands` in the
 *   same way. The first of a name wins, so a skill of the root in
 *   `.github/skills` beats one of the launch directory in `.claude/skills`.
 *   Nothing below the launch directory is found, also not later.
 * - A directory with a SKILL.md is a skill, any other is searched further.
 *   Links are followed.
 * - A skill without a header, with one YAML refuses, with a name of other than
 *   letters, digits and `-_.: ` or of more than 64 characters, or with a
 *   description of more than 1024 does not load. Without a name it has that of
 *   its directory, without a description the start of its text.
 * - Commands are the files directly in `.claude/commands`, with or without a header.
 * - After the skills of the repository, and of the `skillDirectories` it sets,
 *   come `~/.copilot/skills`, `~/.agents/skills`, those of plugins and of the
 *   `skillDirectories` of the user, and only then the commands. Two plugins
 *   with a skill of one name keep both, as `<plugin>:<skill>`.
 */
export const SKILL_DIRS = [".github/skills", ".agents/skills", ".claude/skills"] as const;
export const COMMAND_DIR = ".claude/commands";
const MAX_NAME = 64;
export const MAX_DESCRIPTION = 1024;
const NAME = /^[A-Za-z0-9][\w\-.: ]*$/;

type Found = SkillNode | CommandNode;

/** Every SKILL.md of a directory of skills; `nested: false`: only of the directories right in it. */
export async function skillFiles(
  { place, dir: base }: Base,
  { nested = true, onUnread = () => {} }: { nested?: boolean; onUnread?: OnUnread } = {},
): Promise<string[]> {
  const { root } = place;
  const files: string[] = [];
  const visit = async (dir: string, open: readonly string[]): Promise<void> => {
    const entries = await place.list(dir);
    if (entries.some((e) => e.name === "SKILL.md" && !e.isDirectory)) {
      files.push(join(dir, "SKILL.md"));
      return;
    }
    if (!nested && open.length > 1) return;
    for (const { name, isDirectory } of entries) {
      const path = join(dir, name);
      if (!isDirectory) {
        const target = await linkTarget(root, path);
        if (typeof target === "string") onUnread(path, target);
        if (target === null || typeof target === "string" || !target.isDirectory) continue;
      }
      // A link may lead back to a directory that is being visited.
      const real = await realFile(root, path);
      if (!open.includes(real)) await visit(path, [...open, real]);
    }
  };
  await visit(base, [await realFile(root, base)]);
  return files;
}

/** The text without headings, on one line, as Copilot lists it. */
const startOf = (body: string): string =>
  body
    .replace(/^#{1,6}\s.*$/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_DESCRIPTION);

function nodeOf(kind: "skill" | "command", { file, text, layer }: Source): Found {
  const header = headerOf(text);
  const { data } = header;
  const [plain = ""] = kind === "skill" ? file.split("/").slice(-2) : file.split("/").slice(-1);
  const name = asString(data.name) ?? plain.replace(/\.md$/, "");
  const given = asString(data.description);
  const description = given ?? startOf(header.body);
  const shown = name.replaceAll(" ", "-");
  const node: Found = {
    id: nodeId(VENDOR, kind, layer, shown),
    kind,
    name: shown,
    vendor: VENDOR,
    layer,
    source: { file, range: [1, countLines(text)] },
    load: "on-invoke",
    raw: data,
    ...(description ? { description } : {}),
  };
  if (header.broken || (kind === "skill" && !header.present)) markNotLoaded(node, "no-metadata");
  else if (!NAME.test(name) || name.length > MAX_NAME) markNotLoaded(node, "invalid-name");
  else if (given && given.length > MAX_DESCRIPTION) markNotLoaded(node, "long-description");
  return node;
}

/** Places of skills or commands, the strongest first. */
export interface SkillPlace extends Base {
  kind: "skill" | "command";
  /** The plugin they are from. */
  plugin?: string;
  nested?: boolean;
}

export async function skillsOf(
  places: readonly SkillPlace[],
  options: { disabled: readonly string[]; policy: Policy },
): Promise<{ nodes: Found[]; edges: Edge[] }> {
  const nodes: Found[] = [];
  const pluginOf = new Map<Found, string>();
  const byName = new Map<string, Found[]>();
  for (const { kind, place, dir, plugin, nested } of places) {
    const files =
      kind === "skill"
        ? await skillFiles({ place, dir }, nested === undefined ? {} : { nested })
        : (await place.list(dir)).flatMap(({ name, isDirectory }) =>
            !isDirectory && name.endsWith(".md") ? [join(dir, name)] : [],
          );
    for (const rel of files) {
      const text = await place.read(rel);
      if (text === null) continue;
      const layer = plugin ? "plugin" : place.layer;
      const node = nodeOf(kind, { file: place.show(rel), text, layer });
      if (plugin) {
        pluginOf.set(node, plugin);
        node.id = nodeId(VENDOR, kind, layer, `${plugin}:${node.name}`);
      }
      nodes.push(node);
      const off = [node.name, `${plugin}:${node.name}`].some((n) => options.disabled.includes(n));
      if (node.load === "never" || options.policy.blocks(node, "skills")) continue;
      if (off) markNotLoaded(node, "disabled");
      else byName.set(node.name, [...(byName.get(node.name) ?? []), node]);
    }
  }
  makeUnique(nodes);
  const edges: Edge[] = [];
  for (const group of byName.values()) {
    // Plugins do not take a name from each other: each one gets its own in front.
    const first = group[0] && pluginOf.has(group[0]) ? group.filter((n) => pluginOf.has(n)) : [];
    const apart = first.length > 1 ? first : [];
    for (const node of apart) node.name = `${pluginOf.get(node)}:${node.name}`;
    edges.push(...overrideChain(group.filter((n) => n === group[0] || !apart.includes(n))));
  }
  return { nodes, edges };
}

/** Whether the model gets to see it in its list. */
export const isListed = (node: Found): boolean =>
  node.load === "on-invoke" &&
  (node.raw as { "disable-model-invocation"?: unknown })["disable-model-invocation"] !== true;
