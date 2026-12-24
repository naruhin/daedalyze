import {
  asString,
  countLines,
  type LinkTarget,
  linkTarget,
  listDir,
  nodeId,
  parseFrontmatter,
  readText,
  realFile,
} from "@daedalyze/adapter-kit";
import type { SkillNode } from "@daedalyze/ir";

/**
 * Skills of a repository as Codex finds them (checked with `codex debug
 * prompt-input` of 0.166 and 0.180, see `test/reality`):
 * - `.agents/skills` and `.codex/skills` of every directory from the root to
 *   the launch directory, each searched six directories deep. Hidden
 *   directories are skipped, links to directories followed.
 * - A skill without frontmatter or description, or with a name of more than 64
 *   characters, does not load. Without a `name` it has that of its directory.
 *   A description with an unquoted colon is read all the same.
 * - `allow_implicit_invocation: false` in `agents/openai.yaml` keeps a skill out
 *   of the listing; the user can still name it.
 * - Skills of one name stand next to each other.
 */
const VENDOR = "codex";
export const SKILL_DIRS = [".agents/skills", ".codex/skills"] as const;
const MAX_DEPTH = 6;
const MAX_NAME = 64;

const join = (dir: string, name: string): string => (dir === "" ? name : `${dir}/${name}`);

/** The SKILL.md files below `base`; `onUnread` hears of links that are not followed. */
export async function skillFiles(
  root: string,
  base: string,
  onUnread: (path: string, target: "outside" | "missing") => void = () => {},
): Promise<string[]> {
  const files: string[] = [];
  const visit = async (dir: string, depth: number, open: readonly string[]): Promise<void> => {
    for (const { name, isDirectory } of await listDir(root, dir)) {
      const path = join(dir, name);
      if (name === "SKILL.md" && !isDirectory) files.push(path);
      if (name.startsWith(".") || depth === MAX_DEPTH) continue;
      if (!isDirectory) {
        const target: LinkTarget | null = await linkTarget(root, path);
        if (typeof target === "string") onUnread(path, target);
        if (target === null || typeof target === "string" || !target.isDirectory) continue;
      }
      // A link may lead back to a directory that is being visited.
      const real = await realFile(root, path);
      if (!open.includes(real)) await visit(path, depth + 1, [...open, real]);
    }
  };
  await visit(base, 0, [await realFile(root, base)]);
  return files;
}

/** Name and description of a SKILL.md, also where YAML stumbles over a colon. */
function metadata(text: string): Record<string, unknown> {
  const { data, yaml } = parseFrontmatter(text);
  if (Object.keys(data).length > 0) return data;
  return Object.fromEntries(
    [...yaml.matchAll(/^(name|description):[ \t]+(\S.*)$/gm)].map((m) => [
      m[1] as string,
      (m[2] as string).trim(),
    ]),
  );
}

export async function projectSkills(root: string, owners: readonly string[]): Promise<SkillNode[]> {
  const nodes: SkillNode[] = [];
  const taken = new Map<string, number>();
  for (const owner of owners) {
    for (const place of SKILL_DIRS) {
      for (const file of await skillFiles(root, join(owner, place))) {
        const text = await readText(root, file);
        if (text === null) continue;
        const dir = file.slice(0, -"/SKILL.md".length);
        const data = metadata(text);
        const plain = asString(data.name) ?? dir.slice(dir.lastIndexOf("/") + 1);
        const name = owner === "" ? plain : `${owner}:${plain}`;
        const description = asString(data.description);
        const id = nodeId(VENDOR, "skill", "project", name);
        const n = (taken.get(id) ?? 0) + 1;
        taken.set(id, n);
        const policy = await readText(root, `${dir}/agents/openai.yaml`);
        const explicit =
          policy !== null && /^\s+allow_implicit_invocation:\s*false\s*(?:#.*)?$/m.test(policy);
        nodes.push({
          id: n === 1 ? id : `${id}#${n}`,
          kind: "skill",
          name,
          vendor: VENDOR,
          layer: "project",
          source: { file, range: [1, countLines(text)] },
          load: "on-invoke",
          raw: data,
          ...(description ? { description } : {}),
          ...(explicit ? { ext: { implicitInvocation: false } } : {}),
        });
      }
    }
  }
  return nodes;
}

/** Whether the model gets to see the skill in its list. */
export const isListed = (node: SkillNode): boolean =>
  node.description !== undefined &&
  node.ext?.implicitInvocation !== false &&
  node.name.slice(node.name.lastIndexOf(":") + 1).length <= MAX_NAME;
