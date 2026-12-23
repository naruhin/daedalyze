import { posix } from "node:path";
import {
  CONFIG_FILE,
  leavesRepo,
  lineAt,
  listDir,
  parseFrontmatter,
  type RepoRef,
  readConfig,
  readText,
  type SourceDiagnostic,
  walk,
} from "@daedalyze/adapter-kit";
import picomatch from "picomatch";
import { type Document, isNode, parseDocument } from "yaml";
import { type CustomSource, customSources, ENTITY_KINDS } from "./config.ts";
import { type Claimed, claimFiles, isTemplate, rootOf, sourceFiles } from "./files.ts";

/** What the sources of the config silently leave out. */
export async function diagnose(repo: RepoRef): Promise<SourceDiagnostic[]> {
  const sources = customSources(await readConfig(repo.root));
  const config = new ConfigLines((await readText(repo.root, CONFIG_FILE)) ?? "");
  const found: SourceDiagnostic[] = [];
  const read = new Set<string>();
  for (const [index, source] of sources.entries()) {
    const at = config.sourcePath(index);
    const unread: { path: string; reason: "outside" | "missing" }[] = [];
    const all = await sourceFiles(repo, source, (path, reason) => unread.push({ path, reason }));
    const claimed = claimFiles(all, source);
    for (const { file } of claimed) read.add(file);

    found.push(
      ...unmatched(source, all, claimed, config, at),
      ...unread.flatMap((link) => unreadLink(source, link.path, link.reason)),
      ...(await indexGaps(repo, source, config, at)),
    );
    for (const { file } of claimed) {
      const problem = metadataProblem((await readText(repo.root, file)) ?? "");
      if (problem) found.push({ ...problem, source: at1(file, problem.line), vendor: source.id });
    }
  }
  found.push(...(await undeclared(repo, sources, read)));
  return found.map(({ code, message, recommendation, source, vendor }) => ({
    code,
    message,
    recommendation,
    source,
    ...(vendor ? { vendor } : {}),
  }));
}

const at1 = (file: string, line = 1): SourceDiagnostic["source"] => ({ file, range: [line, line] });

type YamlPath = (string | number)[];

/** Finds the line a value of the config is written on. */
class ConfigLines {
  readonly #text: string;
  readonly #doc: Document;
  readonly #custom: number[] = [];

  constructor(text: string) {
    this.#text = text.replace(/^\uFEFF/, "");
    this.#doc = parseDocument(this.#text);
    const data = this.#doc.toJS() as { sources?: { adapter?: unknown }[] } | null;
    data?.sources?.forEach((entry, index) => {
      if (entry?.adapter === "custom") this.#custom.push(index);
    });
  }

  /** Path of the n-th custom source; other adapters may have entries in between. */
  sourcePath(n: number): YamlPath {
    return ["sources", this.#custom[n] ?? n];
  }

  /** Location of the first path that exists; the start of the file when none does. */
  at(...paths: YamlPath[]): SourceDiagnostic["source"] {
    for (const path of paths) {
      const node = this.#doc.getIn(path, true);
      if (isNode(node) && node.range) return at1(CONFIG_FILE, lineAt(this.#text, node.range[0]));
    }
    return at1(CONFIG_FILE);
  }
}

/** Globs without files, and entries whose files all went elsewhere. */
function unmatched(
  source: CustomSource,
  all: readonly string[],
  claimed: readonly Claimed[],
  config: ConfigLines,
  at: YamlPath,
): SourceDiagnostic[] {
  const base = { code: "nothing-matched" as const, vendor: source.id };
  if (all.length === 0) {
    return [
      {
        ...base,
        message: `custom source ${source.id}: root ${source.root} has no files`,
        recommendation: "Fix the path of the root, or remove the source.",
        source: config.at([...at, "root"], at),
      },
    ];
  }
  const root = rootOf(source);
  const rels = all
    .map((file) => (root === "" ? file : file.slice(root.length + 1)))
    .filter((rel) => !isTemplate(rel));
  return ENTITY_KINDS.flatMap((kind) =>
    (source.entities[kind] ?? []).flatMap((spec, i): SourceDiagnostic[] => {
      // An entity is written as one object or as a list of them.
      const paths = (...rest: YamlPath): YamlPath[] => [
        [...at, "entities", kind, i, ...rest],
        [...at, "entities", kind, ...rest],
      ];
      const empty = spec.files.flatMap((glob, j) => {
        const matches = picomatch(glob, { dot: true });
        return rels.some((rel) => matches(rel)) ? [] : [{ glob, j }];
      });
      if (empty.length < spec.files.length && !claimed.some((entry) => entry.spec === spec)) {
        return [
          {
            ...base,
            message: `custom source ${source.id}: every file of this ${kind} entry (${spec.files.join(", ")}) is excluded or belongs to an earlier entry`,
            recommendation: `A file goes to the first of ${ENTITY_KINDS.join(", ")} that matches it. Narrow the globs of the earlier entry, or remove this one.`,
            source: config.at(...paths("files")),
          },
        ];
      }
      return empty.map(({ glob, j }) => ({
        ...base,
        message: `custom source ${source.id}: ${kind} glob ${glob} matches no file in ${source.root}`,
        recommendation: "Fix the glob (it is relative to the root of the source), or remove it.",
        source: config.at(...paths("files", j)),
      }));
    }),
  );
}

/** A skipped link, unless no glob of the source could reach through it. */
function unreadLink(
  source: CustomSource,
  path: string,
  reason: "outside" | "missing",
): SourceDiagnostic[] {
  const root = rootOf(source);
  const rel = root === "" ? path : path.slice(root.length + 1);
  const within = (dir: string, inner: string) => inner === dir || inner.startsWith(`${dir}/`);
  const reachable = Object.values(source.entities)
    .flatMap((specs) => specs ?? [])
    .some((spec) => {
      if (spec.exclude.length > 0 && picomatch(spec.exclude, { dot: true })(rel)) return false;
      return spec.files.some((glob) => {
        const { base, glob: pattern } = picomatch.scan(glob);
        if (pattern === "") return within(rel, glob);
        // `*.md` stays in its directory, so only a link that matches it counts.
        if (!pattern.includes("/") && !pattern.includes("**")) {
          return picomatch(glob, { dot: true })(rel) || (base !== "" && within(rel, base));
        }
        return base === "" || within(base, rel) || within(rel, base);
      });
    });
  if (!reachable || isTemplate(rel)) return [];
  return [
    {
      code: "unread-link",
      vendor: source.id,
      message:
        reason === "outside"
          ? `link ${path} leads outside the repository and is not read`
          : `link ${path} leads to nothing`,
      recommendation:
        reason === "outside"
          ? "Keep the files in the repository, or exclude the link from the source."
          : "Restore the target, or remove the link.",
      source: at1(path),
    },
  ];
}

/** An index manifest that is not there or cannot be used. */
async function indexGaps(
  repo: RepoRef,
  source: CustomSource,
  config: ConfigLines,
  at: YamlPath,
): Promise<SourceDiagnostic[]> {
  if (!source.index) return [];
  const file = posix.normalize(posix.join(rootOf(source), source.index.file));
  const base = { vendor: source.id };
  if (await leavesRepo(repo.root, file)) {
    return [
      {
        ...base,
        code: "unread-link",
        message: `index ${file} is a link that leads outside the repository and is not read`,
        recommendation: "Keep the index in the repository.",
        source: config.at([...at, "index", "file"]),
      },
    ];
  }
  const text = await readText(repo.root, file);
  if (text === null) {
    return [
      {
        ...base,
        code: "nothing-matched",
        message: `custom source ${source.id}: index ${file} does not exist`,
        recommendation: "Fix the path of the index, or remove it from the source.",
        source: config.at([...at, "index", "file"]),
      },
    ];
  }
  const problem = yamlProblem(text);
  if (problem) return [{ ...base, ...invalid(problem.reason), source: at1(file, problem.line) }];
  const data = parseDocument(text).toJS() as Record<string, unknown> | null;
  const entries = data?.[source.index.entries];
  return entries && typeof entries === "object"
    ? []
    : [
        {
          ...base,
          code: "nothing-matched",
          message: `custom source ${source.id}: index ${file} has no entries under ${source.index.entries}`,
          recommendation: "Set `entries` to the key of the index that holds its names and paths.",
          source: config.at([...at, "index", "entries"]),
        },
      ];
}

const invalid = (reason: string) => ({
  code: "invalid-metadata" as const,
  message: `the YAML cannot be read, so its fields are ignored: ${reason}`,
  recommendation: "Fix the YAML; a value with a colon or a special character needs quotes.",
});

/** Why a YAML text gives no mapping, with its line in the text. */
function yamlProblem(yaml: string): { reason: string; line: number } | null {
  const doc = parseDocument(yaml);
  const error = doc.errors[0];
  if (error) {
    // The message goes on with an excerpt of the file; the first line is the reason.
    const reason = (error.message.split("\n")[0] ?? "").replace(/ at line \d+, column \d+:?$/, "");
    return { reason, line: error.linePos?.[0].line ?? 1 };
  }
  let data: unknown;
  try {
    data = doc.toJS();
  } catch (error) {
    // An alias without an anchor, or too many of them.
    return { reason: (error as Error).message, line: 1 };
  }
  if (data === null || data === undefined) return null;
  return typeof data === "object" && !Array.isArray(data)
    ? null
    : { reason: "it is not a list of `field: value` pairs", line: 1 };
}

function metadataProblem(text: string): (ReturnType<typeof invalid> & { line: number }) | null {
  const { yaml } = parseFrontmatter(text.replace(/^\uFEFF/, ""));
  const problem = yaml === "" ? null : yamlProblem(yaml);
  // The YAML text starts on line 2 of the file, after the opening fence.
  return problem && { ...invalid(problem.reason), line: problem.line + 1 };
}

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
const HARNESS_DIRS = new Set(["agents", "commands", "policies", "prompts", "rules", "skills"]);

/** Top-level directories such as `.ai/` with agents or skills that no source reads. */
async function undeclared(
  repo: RepoRef,
  sources: readonly CustomSource[],
  read: ReadonlySet<string>,
): Promise<SourceDiagnostic[]> {
  const found: SourceDiagnostic[] = [];
  for (const { name, isDirectory } of await listDir(repo.root, "")) {
    if (!isDirectory || KNOWN_DIRS.has(name) || !(name.startsWith(".") || name === "ai")) continue;
    const inside = (path: string) => path === name || path.startsWith(`${name}/`);
    if (sources.some((source) => inside(rootOf(source))) || [...read].some(inside)) continue;
    const kinds = (await listDir(repo.root, name))
      .filter((entry) => entry.isDirectory && HARNESS_DIRS.has(entry.name))
      .map((entry) => entry.name);
    const files: string[] = [];
    for (const kind of kinds) {
      files.push(...(await walk(repo.root, `${name}/${kind}`, (path) => /\.mdc?$/i.test(path))));
    }
    const first = files[0];
    if (!first) continue;
    found.push({
      code: "undeclared-directory",
      message: `${name}/ looks like a harness (${kinds.join(", ")}), but nothing describes it, so it is not analysed`,
      recommendation: `Add an entry with \`adapter: custom\` and \`root: ${name}\` to \`sources\` in ${CONFIG_FILE}.`,
      source: at1(first),
    });
  }
  return found;
}
