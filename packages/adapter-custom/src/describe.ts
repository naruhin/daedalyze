import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  CONFIG_FILE,
  ConfigError,
  leavesRepo,
  listDir,
  parseConfig,
  parseFrontmatter,
  type RepoRef,
  readConfig,
  readText,
  walk,
} from "@daedalyze/adapter-kit";
import { isSeq, parseDocument, stringify } from "yaml";
import {
  type Analysis,
  analyse,
  type Entities,
  KIND_OF_DIR,
  MARKDOWN,
  README,
  SKILL_FILE,
  type Spec,
} from "./analyse.ts";
import { CustomSource, customSources, isHomeRoot } from "./config.ts";
import { dataFormat } from "./data.ts";
import { collectFiles } from "./files.ts";
import type { Corrections } from "./rows.ts";

/**
 * Harnesses that no source of the config describes: where they are, and the
 * entry that describes one. The entry is worked out from the names of the
 * directories and files; people can refine it afterwards.
 */

/** Directories other tools own; their adapters, if any, read them. */
const KNOWN_DIRS = new Set([
  ".agents",
  ".claude",
  ".cline",
  ".clinerules",
  ".codex",
  ".continue",
  ".cursor",
  ".daedalyze",
  ".gemini",
  ".git",
  ".github",
  ".opencode",
  ".roo",
  ".vscode",
  ".windsurf",
]);

/** Directories without a dot that are a harness when they hold such directories, at the root only. */
const PLAIN_DIRS = new Set(["ai", "agentic", "harness"]);

/** Files of tests and examples describe no harness of the repository. */
const SAMPLES = /^(?:fixtures?|testdata|tests?|__tests__|__fixtures__|examples?|samples?)$/i;
/** How deep a directory of its own harness is looked for: `apps/team/web/.ai`. */
const MAX_DEPTH = 3;

/** `dir` is `.` for directories such as `skills/` that lie at the root of the repository itself. */
export interface Undeclared {
  dir: string;
  /** Names of the directories in it that say so. */
  holds: string[];
  /** One of its files. */
  example: string;
}

/**
 * Directories such as `.ai/` with agents or skills that no source reads, in the
 * root and in the packages of a monorepo. A plain `ai/` counts in the root only:
 * deeper it is more likely the code of an application.
 */
export async function undeclared(
  repo: RepoRef,
  roots: readonly string[],
  read: ReadonlySet<string>,
): Promise<Undeclared[]> {
  /** The likely harness directory a path is in, with the part of the path below it. */
  const place = (path: string): { dir: string; below: string[] } | undefined => {
    const parts = path.split("/");
    const i = parts.findIndex(
      (name, n) => name.startsWith(".") || (n === 0 && PLAIN_DIRS.has(name)),
    );
    return i < 0 ? undefined : { dir: parts.slice(0, i + 1).join("/"), below: parts.slice(i + 1) };
  };
  const enter = (path: string): boolean => {
    const parts = path.split("/");
    const at = place(path);
    if (!at) return parts.length <= MAX_DEPTH && !SAMPLES.test(parts.at(-1) ?? "");
    if (KNOWN_DIRS.has(posix.basename(at.dir))) return false;
    return at.below[0] === undefined || Object.hasOwn(KIND_OF_DIR, at.below[0]);
  };
  const byDir = new Map<string, string[]>();
  const files = await walk(
    repo.root,
    "",
    (path) => MARKDOWN.test(path) && (place(path)?.below.length ?? 0) > 1,
    enter,
  );
  for (const file of files) {
    const dir = place(file)?.dir;
    if (dir) byDir.set(dir, [...(byDir.get(dir) ?? []), file]);
  }
  const found = [...byDir].flatMap(([dir, inDir]): Undeclared[] => {
    const inside = (path: string) => path === dir || path.startsWith(`${dir}/`);
    if (roots.some(inside) || [...read].some(inside)) return [];
    const holds = [...new Set(inDir.map((file) => place(file)?.below[0] ?? ""))];
    return [{ dir, holds, example: inDir[0] as string }];
  });
  const atRoot = (await rootFiles(repo)).filter((file) => !read.has(file));
  const [example] = atRoot;
  if (example && !roots.includes(""))
    found.push({
      dir: ".",
      holds: [...new Set(atRoot.map((file) => file.split("/")[0] as string))],
      example,
    });
  return found;
}

/**
 * Skills and agents right at the root of the repository. The names are common in
 * applications too, so the files have to say what they are: a `SKILL.md`, or
 * an agent with a description.
 */
async function rootFiles(repo: RepoRef): Promise<string[]> {
  const skills = await walk(repo.root, "skills", (path) => SKILL_FILE.test(path));
  const agents: string[] = [];
  for (const file of await walk(
    repo.root,
    "agents",
    (path) => MARKDOWN.test(path) && !README.test(path),
    () => false,
  )) {
    const { data } = parseFrontmatter((await readText(repo.root, file)) ?? "");
    if (typeof data?.description === "string") agents.push(file);
  }
  return [...agents, ...skills];
}

type Cannot = { cannot: string };

/** An id of its own for a source: `.ai` → `ai`, `apps/web/.ai` → `apps-web-ai`. */
function idOf(dir: string, taken: ReadonlySet<string>): string {
  const plain = dir
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = plain || "own";
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** The path as it is written into the config, or why there can be no source. */
function rootFor(dir: string): string | Cannot {
  const path = dir.trim().replace(/\\/g, "/");
  if (path === "") return { cannot: "name a directory" };
  if (isHomeRoot(path))
    return {
      cannot: `${path} is in your home directory; write its entry into ${CONFIG_FILE} by hand`,
    };
  if (/^(?:\/|[a-z]:)/i.test(path)) return { cannot: "name it from the root of the repository" };
  return posix.normalize(path).replace(/\/$/, "") || ".";
}

/** The text of the entry, and what it says once it is read. */
interface Entry {
  data: { adapter: "custom"; id: string; root: string; offered?: true; entities: Entities };
  lines: string[];
}

function specLines({ files, exclude, format, entries, edges }: Spec): string[] {
  const text = (value: string) => stringify(value, { lineWidth: 0 }).trimEnd();
  const list = (values: readonly string[]) =>
    `[${values.map((v) => JSON.stringify(v)).join(", ")}]`;
  return [
    `files: ${list(files)}`,
    ...(exclude ? [`exclude: ${list(exclude)}`] : []),
    ...(format ? [`format: ${format}`] : []),
    ...(entries === undefined ? [] : [`entries: ${entries === false ? "false" : text(entries)}`]),
    ...(edges
      ? [
          "edges:",
          ...Object.entries(edges).map(
            ([edge, field]) => `  ${edge}: ${Array.isArray(field) ? list(field) : text(field)}`,
          ),
        ]
      : []),
  ];
}

function entryFor(id: string, { root, offered, entities }: Analysis): Entry {
  return {
    data: { adapter: "custom", id, root, ...(offered ? { offered } : {}), entities },
    lines: [
      "- adapter: custom",
      `  id: ${stringify(id).trimEnd()}`,
      `  root: ${stringify(root, { lineWidth: 0 }).trimEnd()}`,
      ...(offered ? ["  offered: true # others install it, and their tool loads it"] : []),
      "  entities:",
      ...Object.entries(entities).flatMap(([kind, specs]) => [
        `    ${kind}:`,
        ...(Array.isArray(specs)
          ? specs.flatMap((spec) =>
              specLines(spec).map((line, i) => `      ${i === 0 ? "- " : "  "}${line}`),
            )
          : specLines(specs).map((line) => `      ${line}`)),
      ]),
    ],
  };
}

const HEAD = `# What Daedalyze reads besides the files of the vendors:
# https://github.com/naruhin/daedalyze/blob/main/docs/custom-harness.md
`;

/** The config with one more source; the rest of its text stays as it is. */
function withSource(text: string, { data, lines }: Entry): string | Cannot {
  const byHand = {
    cannot: `${CONFIG_FILE} is written in a way that cannot be added to; do it by hand`,
  };
  const block = (indent: string) => lines.map((line) => `${indent}${line}\n`).join("");
  const doc = parseDocument(text);
  if (doc.errors.length > 0) return { cannot: `${CONFIG_FILE} is not valid YAML` };
  const before = (doc.toJS() ?? {}) as { sources?: unknown };
  const list = doc.get("sources", true);
  let after: string;
  if (before.sources === undefined) {
    const kept = text === "" ? HEAD : text.endsWith("\n") ? text : `${text}\n`;
    after = `${kept}${text.trim() === "" ? "" : "\n"}sources:\n${block("  ")}`;
  } else if (isSeq(list) && !list.flow && list.range) {
    const [start, end] = list.range;
    const indent = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
    if (indent.trim() !== "") return byHand;
    const at = text[end - 1] === "\n" ? end : text.indexOf("\n", end) + 1 || text.length;
    const head = text.slice(0, at);
    after = `${head}${head.endsWith("\n") ? "" : "\n"}${block(indent)}${text.slice(at)}`;
  } else return byHand;

  const read = parseDocument(after);
  const sources = [...(Array.isArray(before.sources) ? before.sources : []), data];
  if (read.errors.length > 0 || !isDeepStrictEqual(read.toJS(), { ...before, sources }))
    return byHand;
  return after;
}

/** Code of an application has directories of these names too. */
const OF_CODE = /^(?:src|lib|app|apps|packages|docs|website|site|dist|build|vendor)$/i;
const SAYS_SERVERS = /^(?:mcp|mcp[-_]?servers|hooks)$/i;

/** Directories to choose from for the description of a harness. */
export interface Directories {
  /** Those that look like parts of a harness and that no source reads. */
  likely: { dir: string; holds: string[] }[];
  /** The others at the top of the repository. */
  others: string[];
}

/** Where the parts of a harness may be, by the names of the directories alone. */
export async function harnessDirectories(repo: RepoRef): Promise<Directories> {
  const known = (path: string) => KNOWN_DIRS.has(posix.basename(path));
  const files = await walk(
    repo.root,
    "",
    (path) => path.includes("/"),
    (path) => path.split("/").length <= MAX_DEPTH + 1 && !known(path),
  );
  const read = new Set<string>();
  for (const source of customSources(await readConfig(repo.root)))
    if (!isHomeRoot(source.root))
      for (const { file } of await collectFiles(repo, source)) read.add(file);
  const likely = new Map<string, Set<string>>();
  const top = new Set<string>();
  for (const file of files) {
    const parts = file.split("/").slice(0, -1);
    top.add(parts[0] as string);
    if (read.has(file) || SAMPLES.test(parts[0] as string)) continue;
    const at = parts.findIndex(
      (name) => Object.hasOwn(KIND_OF_DIR, name) || SAYS_SERVERS.test(name),
    );
    if (at < 0) continue;
    const hidden = parts.slice(0, at).some((part) => part.startsWith("."));
    if (!hidden && OF_CODE.test(parts[0] as string)) continue;
    const name = parts[at] as string;
    // Code in a directory called `agents` is an application; commands may be scripts.
    const kind = KIND_OF_DIR[name];
    if (kind && kind !== "command" && !MARKDOWN.test(file) && !dataFormat(file)) continue;
    const dir = at === 0 ? name : parts.slice(0, at).join("/");
    likely.set(dir, (likely.get(dir) ?? new Set()).add(name));
  }
  const dirs = [...likely.keys()];
  return {
    likely: [...likely]
      // One in another is read with that one.
      .filter(([dir]) => !dirs.some((other) => dir.startsWith(`${other}/`)))
      .map(([dir, holds]) => ({ dir, holds: [...holds] })),
    others: [...top].filter((dir) => !likely.has(dir)),
  };
}

/** `.claude-plugin/` and the like: the directory that holds it is a plugin, or a list of them. */
const OF_PLUGIN = /^\.[a-z]+-plugin$/;

/**
 * Whether a directory is one that others install: `skills/` at the root, where
 * installers of skills look, or a part of a plugin or of a directory of plugins.
 * One with a dot is the repository's own, whatever it offers besides.
 */
async function isOffered(repo: RepoRef, dir: string): Promise<boolean> {
  const parts = dir === "." ? [] : dir.split("/");
  if (parts.some((part) => part.startsWith("."))) return false;
  const entries = (path: string) => listDir(repo.root, path);
  const isPlugin = async (path: string) =>
    (await entries(path)).some((e) => e.isDirectory && OF_PLUGIN.test(e.name));
  if (dir === "." ? (await entries("skills")).length > 0 : parts[0] === "skills") return true;
  for (let n = 0; n <= parts.length; n++)
    if (await isPlugin(parts.slice(0, n).join("/"))) return true;
  for (const { name, isDirectory } of await entries(dir))
    if (isDirectory && (await isPlugin(posix.join(dir, name)))) return true;
  return false;
}

const shown = (dirs: readonly string[]): string => dirs.map((dir) => `${dir}/`).join(", ");

/** What the files of these directories are, as one source would read them. */
export async function analyseDirectories(
  repo: RepoRef,
  dirs: readonly string[],
  corrections: Corrections = {},
): Promise<Analysis | Cannot> {
  const paths: string[] = [];
  for (const dir of dirs) {
    const path = rootFor(dir);
    if (typeof path !== "string") return path;
    if (path === ".." || path.startsWith("../") || (await leavesRepo(repo.root, path)))
      return { cannot: `${path} is outside the repository` };
    paths.push(path);
  }
  if (paths.length === 0) return { cannot: "name a directory" };
  // A directory in another one is read with that one.
  const within = (path: string, dir: string) =>
    path !== dir && (dir === "." || path.startsWith(`${dir}/`));
  const chosen = [...new Set(paths)].filter((path) => !paths.some((dir) => within(path, dir)));
  const atRoot = chosen[0] === ".";
  const analysis = await analyse(repo, chosen, {
    ...(atRoot ? { only: await rootFiles(repo) } : {}),
    corrections,
  });
  if ("cannot" in analysis) return analysis;
  if (analysis.groups.length > 0) {
    const offered = await Promise.all(chosen.map((dir) => isOffered(repo, dir)));
    return offered.every(Boolean) ? { ...analysis, offered: true } : analysis;
  }
  if (analysis.rows.length > 0) return { cannot: "nothing is left to describe" };
  return {
    cannot: atRoot
      ? "there are no skills or agents at the root of the repository"
      : `there are no files in ${shown(chosen)} that could be a harness`,
  };
}

/**
 * The config with an entry for directories, all in one source. `text` is the
 * config so far, `null` without one; `taken` are ids that already mean somebody else.
 */
export async function describeDirectories(
  repo: RepoRef,
  text: string | null,
  dirs: readonly string[],
  taken: readonly string[],
  corrections: Corrections = {},
): Promise<string | Cannot> {
  let sources: ReturnType<typeof customSources>;
  try {
    sources = text === null ? [] : customSources(parseConfig(text));
  } catch (error) {
    if (error instanceof ConfigError) return { cannot: error.message };
    throw error;
  }
  const analysis = await analyseDirectories(repo, dirs, corrections);
  if ("cannot" in analysis) return analysis;
  const id = idOf(analysis.root, new Set([...taken, ...sources.map((source) => source.id)]));
  const entry = entryFor(id, analysis);
  const own = new Set(
    (await collectFiles(repo, CustomSource.parse(entry.data))).map(({ file }) => file),
  );
  for (const source of sources) {
    if (isHomeRoot(source.root)) continue;
    const both = (await collectFiles(repo, source)).find(({ file }) => own.has(file));
    if (both) return { cannot: `source ${source.id} describes ${both.file} already` };
  }
  return withSource(text ?? "", entry);
}
