import { join as joinPath } from "node:path";
import {
  asString,
  countLines,
  HOME_PREFIX,
  type HomeSpot,
  homeDiskPath,
  homeSpot,
  isClosedHomePath,
  type LinkTarget,
  linkTarget,
  listDir,
  managedDiskPath,
  managedFile,
  markNotLoaded,
  nodeId,
  parseFrontmatter,
  type RepoRef,
  readable,
  readText,
  realFile,
  samePath,
} from "@daedalyze/adapter-kit";
import type { Layer, SkillNode } from "@daedalyze/ir";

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
 *
 * Those of the user are searched the same way in `~/.agents/skills` and
 * `~/.codex/skills`; `.system` in the latter holds the ones Codex brings along.
 * `[[skills.config]]` of the user's config switches skills off, the project's too.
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

/** `skillFiles` of a directory in the home, as home-relative paths. */
export async function homeSkillFiles(
  repo: RepoRef,
  base: string,
  onUnread: (path: string, target: "outside" | "missing") => void,
): Promise<void> {
  const at = homeSpot(repo, base);
  await skillFiles(at.root, at.rel, (path, target) => onUnread(at.shown(path), target));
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

interface SkillPlace {
  /** Directory the search starts in, relative to `root`. */
  base: string;
  owner: string;
  bundled?: boolean;
}

const USER_PLACES: readonly SkillPlace[] = [
  ...SKILL_DIRS.map((base) => ({ base, owner: "" })),
  { base: ".codex/skills/.system", owner: "", bundled: true },
];

export const projectSkills = (root: string, owners: readonly string[]): Promise<SkillNode[]> =>
  skillsIn(
    under(root),
    "project",
    owners.flatMap((owner) => SKILL_DIRS.map((dir) => ({ base: join(owner, dir), owner }))),
  );

/** `bundled`: whether the skills that come with Codex are on. */
export const userSkills = (repo: RepoRef, bundled: boolean): Promise<SkillNode[]> =>
  skillsIn(
    (path) => homeSpot(repo, path),
    "user",
    USER_PLACES.filter((place) => bundled || !place.bundled),
    (path) => isClosedHomePath(repo, path),
  );

/** Skills an organization puts into the system directory. */
export async function managedSkills(repo: RepoRef): Promise<SkillNode[]> {
  const dir = repo.managedDirs?.[VENDOR];
  return dir ? readable(skillsIn(under(dir), "managed", [{ base: "skills", owner: "" }]), []) : [];
}

const PREFIX: Partial<Record<Layer, string>> = {
  user: HOME_PREFIX,
  managed: managedFile(VENDOR, ""),
};

const under =
  (root: string) =>
  (rel: string): HomeSpot => ({ root, rel, shown: (path) => path });

async function skillsIn(
  locate: (path: string) => HomeSpot,
  layer: Layer,
  places: readonly SkillPlace[],
  isClosed: (path: string) => boolean = () => false,
): Promise<SkillNode[]> {
  const prefix = PREFIX[layer] ?? "";
  const nodes: SkillNode[] = [];
  const taken = new Map<string, number>();
  for (const { base, owner, bundled } of places) {
    const { root, rel, shown } = locate(base);
    for (const path of await skillFiles(root, rel)) {
      // A link in the home directory may lead to a file that stays closed.
      if (isClosed(shown(await realFile(root, path)))) continue;
      const text = await readText(root, path);
      if (text === null) continue;
      const file = shown(path);
      const dir = path.slice(0, -"/SKILL.md".length);
      const data = metadata(text);
      const plain = asString(data.name) ?? dir.slice(dir.lastIndexOf("/") + 1);
      const name = owner === "" ? plain : `${owner}:${plain}`;
      const description = asString(data.description);
      const id = nodeId(VENDOR, "skill", layer, name);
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
        layer,
        source: { file: `${prefix}${file}`, range: [1, countLines(text)] },
        load: "on-invoke",
        raw: data,
        ...(description ? { description } : {}),
        ...(explicit || bundled
          ? {
              ext: {
                ...(explicit ? { implicitInvocation: false } : {}),
                ...(bundled ? { bundled: true } : {}),
              },
            }
          : {}),
      });
    }
  }
  return nodes;
}

/** `[[skills.config]]` of the user, by name or by path of the SKILL.md; the last entry counts. */
export function switchSkillsOff(skills: readonly SkillNode[], config: unknown, repo: RepoRef) {
  if (!Array.isArray(config)) return;
  for (const skill of skills) {
    const { file } = skill.source;
    const path = file.startsWith(HOME_PREFIX)
      ? homeDiskPath(repo, file.slice(HOME_PREFIX.length))
      : (managedDiskPath(repo, file) ?? joinPath(repo.root, file));
    const plain = plainName(skill);
    const entry = (config as { name?: unknown; path?: unknown; enabled?: unknown }[]).findLast(
      (e) =>
        typeof e?.path === "string"
          ? samePath(e.path, path)
          : typeof e?.name === "string" && e.name === plain,
    );
    if (entry?.enabled === false) markNotLoaded(skill, "disabled");
  }
}

const plainName = ({ name }: SkillNode): string => name.slice(name.lastIndexOf(":") + 1);

/** Whether the model gets to see the skill in its list. */
export const isListed = (node: SkillNode): boolean =>
  node.description !== undefined &&
  node.ext?.implicitInvocation !== false &&
  plainName(node).length <= MAX_NAME;
