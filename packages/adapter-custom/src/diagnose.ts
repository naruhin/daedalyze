import { posix } from "node:path";
import {
  CONFIG_FILE,
  type LayerSet,
  lineAt,
  type RepoRef,
  readConfig,
  readText,
  type SourceDiagnostic,
} from "@daedalyze/adapter-kit";
import picomatch from "picomatch";
import { type Document, isNode, parseDocument } from "yaml";
import { type CustomSource, customSources, ENTITY_KINDS } from "./config.ts";
import { dataOf, fieldAt, yamlData } from "./data.ts";
import { undeclared } from "./describe.ts";
import { readEntities } from "./entities.ts";
import {
  type Claimed,
  claimFiles,
  inHome,
  isClosed,
  isRead,
  isTemplate,
  readSource,
  rootOf,
  sourceFiles,
} from "./files.ts";

/** What the sources of the config silently leave out. */
export async function diagnose(repo: RepoRef, layers: LayerSet): Promise<SourceDiagnostic[]> {
  const sources = customSources(await readConfig(repo.root));
  const config = new ConfigLines((await readText(repo.root, CONFIG_FILE)) ?? "");
  const found: SourceDiagnostic[] = [];
  const read = new Set<string>();
  for (const [index, source] of sources.entries()) {
    const at = config.sourcePath(index);
    if (!isRead(source, layers)) {
      if (inHome(source))
        found.push({
          code: "home-not-read",
          vendor: source.id,
          message: `custom source ${source.id}: ${rootOf(source)} is in the home directory and is not read now`,
          recommendation:
            "Read it too with --user, or with the setting for personal files in the UI or the IDE.",
          source: config.at([...at, "root"]),
        });
      continue;
    }
    const unread: { path: string; reason: "outside" | "missing" }[] = [];
    const all = await sourceFiles(repo, source, (path, reason) => unread.push({ path, reason }));
    const claimed = claimFiles(all, source);
    for (const { file } of claimed) read.add(file);

    found.push(
      ...unmatched(source, all, claimed, config, at),
      ...unread.flatMap((link) => unreadLink(source, link.path, link.reason)),
      ...(await indexGaps(repo, source, config, at)),
    );
    for (const entry of claimed) {
      const { file } = entry;
      const { problems } = readEntities(entry, (await readSource(repo, file)) ?? "");
      for (const { code, reason, line, recommendation } of problems) {
        const report =
          code === "invalid-metadata"
            ? invalid(reason)
            : {
                code,
                message: `custom source ${source.id}: no ${entry.kind} is read from ${file}: ${reason}`,
                recommendation:
                  recommendation ??
                  "Set `entries` to the field that lists them, or to `false` when each file is one of them, or narrow the glob.",
              };
        found.push({ ...report, source: at1(file, line), vendor: source.id });
      }
    }
  }
  for (const { dir, holds, example } of await undeclared(repo, sources.map(rootOf), read)) {
    const root = dir === ".";
    const what = root ? holds.map((name) => `${name}/`).join(" and ") : `${dir}/`;
    found.push({
      code: "undeclared-directory",
      message: `${what} ${root && holds.length > 1 ? "look" : "looks"} like a harness${root ? "" : ` (${holds.join(", ")})`}, but nothing describes it, so it is not analysed`,
      recommendation: `Run \`${describeCommand(dir)}\`: it shows the entry for ${CONFIG_FILE} and writes it once you confirm. Fix in the UI does the same.`,
      source: at1(example),
      directory: dir,
    });
  }
  // Several entries of the config may read one broken file.
  return [...new Map(found.map((d) => [JSON.stringify(d), d])).values()];
}

/** The command that adds a directory to the config. */
export const describeCommand = (dir: string): string =>
  `dz describe --dir ${/\s/.test(dir) ? `"${dir}"` : dir}`;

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

/** Where the config says who uses each source, by the id of the source. */
export async function usedByPlaces(
  repo: RepoRef,
): Promise<ReadonlyMap<string, SourceDiagnostic["source"]>> {
  const config = new ConfigLines((await readText(repo.root, CONFIG_FILE)) ?? "");
  return new Map(
    customSources(await readConfig(repo.root)).map((source, index) => [
      source.id,
      config.at([...config.sourcePath(index), "usedBy"]),
    ]),
  );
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
  if (all.length === 0 && inHome(source)) {
    return [
      {
        ...base,
        level: "info",
        message: `custom source ${source.id}: ${rootOf(source)} has no files that can be read on this machine`,
        recommendation:
          "If this machine is not meant to have them, there is nothing to do. Otherwise fix the root.",
        source: config.at([...at, "root"]),
      },
    ];
  }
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
  const place = inHome(source) ? "home directory" : "repository";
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
  if (path !== root && (!reachable || isTemplate(rel))) return [];
  return [
    {
      code: "unread-link",
      vendor: source.id,
      message:
        reason === "outside"
          ? `link ${path} leads outside the ${place} and is not read`
          : `link ${path} leads to nothing`,
      recommendation:
        reason === "outside"
          ? `Keep the files in the ${place}, or exclude the link from the source.`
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
  if (await isClosed(repo, file)) {
    return [
      {
        ...base,
        code: "unread-link",
        message: `index ${file} is a link to a place that is not read`,
        recommendation: `Keep the index in the ${inHome(source) ? "home directory" : "repository"}.`,
        source: config.at([...at, "index", "file"]),
      },
    ];
  }
  const text = await readSource(repo, file);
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
  const { value, problem } = dataOf(file, text) ?? yamlData(text);
  if (problem) return [{ ...base, ...invalid(problem.reason), source: at1(file, problem.line) }];
  const entries = fieldAt(value, source.index.entries)?.value;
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
  message: `metadata cannot be read in full: ${reason}`,
  recommendation:
    "Fix the syntax; in YAML a value with a colon or a special character needs quotes.",
});
