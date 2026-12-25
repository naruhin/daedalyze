import {
  asString,
  countLines,
  linkTarget,
  listDir,
  markNotLoaded,
  nodeId,
  overrideChain,
  readText,
  realFile,
} from "@daedalyze/adapter-kit";
import type { CommandNode, Edge, SkillNode } from "@daedalyze/ir";
import { headerOf, join, VENDOR } from "./common.ts";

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
 */
export const SKILL_DIRS = [".github/skills", ".agents/skills", ".claude/skills"] as const;
const COMMANDS = ".claude/commands";
const MAX_NAME = 64;
const MAX_DESCRIPTION = 1024;
const NAME = /^[A-Za-z0-9][\w\-.: ]*$/;

type Found = SkillNode | CommandNode;

export type OnUnread = (path: string, target: "outside" | "missing") => void;

export async function skillFiles(
  root: string,
  base: string,
  onUnread: OnUnread = () => {},
): Promise<string[]> {
  const files: string[] = [];
  const visit = async (dir: string, open: readonly string[]): Promise<void> => {
    const entries = await listDir(root, dir);
    if (entries.some((e) => e.name === "SKILL.md" && !e.isDirectory)) {
      files.push(join(dir, "SKILL.md"));
      return;
    }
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

function nodeOf(kind: "skill" | "command", file: string, text: string): Found {
  const header = headerOf(text);
  const { data } = header;
  const [plain = ""] = kind === "skill" ? file.split("/").slice(-2) : file.split("/").slice(-1);
  const name = asString(data.name) ?? plain.replace(/\.md$/, "");
  const given = asString(data.description);
  const description = given ?? startOf(header.body);
  const shown = name.replaceAll(" ", "-");
  const node: Found = {
    id: nodeId(VENDOR, kind, "project", shown),
    kind,
    name: shown,
    vendor: VENDOR,
    layer: "project",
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

export async function skillsOf(
  root: string,
  /** Root first. */
  launchPath: readonly string[],
  options: { directories: readonly string[]; disabled: readonly string[] },
): Promise<{ nodes: Found[]; edges: Edge[] }> {
  const upward = [...launchPath].reverse();
  const nodes: Found[] = [];
  const add = async (kind: "skill" | "command", file: string) => {
    const text = await readText(root, file);
    if (text !== null) nodes.push(nodeOf(kind, file, text));
  };
  const bases = [
    ...SKILL_DIRS.flatMap((place) => upward.map((dir) => join(dir, place))),
    ...options.directories,
  ];
  for (const base of bases)
    for (const file of await skillFiles(root, base)) await add("skill", file);
  for (const dir of upward) {
    const base = join(dir, COMMANDS);
    for (const { name, isDirectory } of await listDir(root, base))
      if (!isDirectory && name.endsWith(".md")) await add("command", join(base, name));
  }

  // By place, the strongest first.
  const byName = new Map<string, Found[]>();
  const taken = new Set<string>();
  for (const node of nodes) {
    if (taken.has(node.id)) node.id = `${node.id}@${node.source.file}`;
    taken.add(node.id);
    if (node.load === "never") continue;
    if (options.disabled.includes(node.name)) markNotLoaded(node, "disabled");
    else byName.set(node.name, [...(byName.get(node.name) ?? []), node]);
  }
  return { nodes, edges: [...byName.values()].flatMap((group) => overrideChain(group)) };
}

/** Whether the model gets to see it in its list. */
export const isListed = (node: Found): boolean =>
  node.load === "on-invoke" &&
  (node.raw as { "disable-model-invocation"?: unknown })["disable-model-invocation"] !== true;
