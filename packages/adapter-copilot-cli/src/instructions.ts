import { posix } from "node:path";
import {
  asString,
  asStringList,
  atImports,
  countLines,
  HOME_PREFIX,
  leavesRepo,
  markNotLoaded,
  nodeId,
  placeOf,
  type RepoRef,
  type RuleOptions,
  readText,
  rulesOf,
  type SourceDiagnostic,
  underDir,
  unreadLink,
  walk,
  walkLinked,
} from "@daedalyze/adapter-kit";
import type { Edge, InstructionNode, IRNode } from "@daedalyze/ir";
import { headerOf, join, launchPathOf, VENDOR } from "./common.ts";
import type { Place } from "./places.ts";

/**
 * Instruction files as Copilot CLI finds them (compared with 1.0.129, see
 * `test/reality`):
 * - `.github/copilot-instructions.md`, AGENTS.md, CLAUDE.md, `.claude/CLAUDE.md`
 *   and GEMINI.md of every directory from the root to the launch directory load
 *   at start, all of them. Of several files with the same text one loads.
 * - Those of any other directory load when a file there or below is touched.
 * - Modular files, `.github/instructions/**\/*.instructions.md` and
 *   `.claude/rules/**\/*.md`, count at the root, in the launch directory and in
 *   directories off the way between them, but not in those between. With
 *   `applyTo` or `paths` they are listed at start and load with a matching
 *   file; the patterns start from the root, also in nested directories.
 * - `@path` in AGENTS.md, CLAUDE.md and copilot-instructions.md puts a file of
 *   the repository in, of any type, eight files deep. Each file that imports
 *   brings its own copy, also when the imported file loads by itself.
 * - `~/.copilot/copilot-instructions.md` counts as one more whole file, the
 *   first, with imports from `~/.copilot`; `~/.copilot/instructions/**\/*.instructions.md`
 *   as modular ones, with patterns from the root of the repository. The files of
 *   other tools in the home are not read.
 */
const WHOLE = [
  ".github/copilot-instructions.md",
  "AGENTS.md",
  "CLAUDE.md",
  ".claude/CLAUDE.md",
  "GEMINI.md",
] as const;
export const WHOLE_FILE = /(?:^|\/)(?:\.github\/copilot-instructions|AGENTS|CLAUDE|GEMINI)\.md$/;
const MODULAR_DIR = /^((?:.*\/)?\.(?:github\/instructions|claude\/rules))(?:\/|$)/;
export const MODULAR_FILE =
  /(?:^|\/)\.(?:github\/instructions\/.+\.instructions|claude\/rules\/.+)\.md$/;
const USER_FILE = ".copilot/copilot-instructions.md";
const USER_DIR = ".copilot/instructions";
const MAX_HOPS = 8;
/** Imported data and code are context, but hold no rules. */
const NOT_PROSE = /\.(?:jsonc?|ya?ml|toml|[cm]?[jt]sx?)$/i;

export interface Instructions {
  nodes: IRNode[];
  edges: Edge[];
  diagnostics: SourceDiagnostic[];
}

/** `a, b` and lists of globs; a comma inside braces belongs to the glob. */
function globsOf(value: unknown): string[] {
  const parts = (text: string) => text.match(/(?:\{[^}]*\}|[^,{]|\{)+/g) ?? [];
  const all = Array.isArray(value) ? value.filter((v) => typeof v === "string") : [value];
  return all
    .flatMap((v) => (typeof v === "string" ? parts(v) : []))
    .map((glob) => glob.trim())
    .filter(Boolean);
}

/** One of these stands for every file, and the instruction loads at start. */
const EVERYTHING = new Set(["**", "*", "**/*"]);

/** As globs of the IR: without a slash a pattern means the name of a file in any directory. */
const fromRoot = (glob: string): string => {
  const plain = glob.replace(/^\.\//, "");
  return plain.includes("/") ? plain : `**/${plain}`;
};

/** The part of patterns, which start from the root, that lies in `dir`. */
const within = (dir: string, globs: readonly string[]): string[] =>
  globs.flatMap((glob) => {
    if (glob.startsWith("**/")) return [`${dir}/${glob}`];
    const head = glob.split("/", 1)[0] ?? "";
    return glob.startsWith(`${dir}/`) || /[*?{[]/.test(head) ? [glob] : [];
  });

interface Scope {
  paths: string[];
  excluded: boolean;
}

/** `applyTo` or `paths`. Copilot takes them also from a header YAML refuses, such as `applyTo: **`. */
function scopeOf(text: string): Scope {
  const { data, broken } = headerOf(text);
  const field = (name: string): unknown => {
    if (!broken) return data[name];
    const line = new RegExp(`^${name}:[ \\t]+(\\S.*)$`, "m").exec(text.split(/^---\s*$/m)[1] ?? "");
    return line?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2");
  };
  const globs = globsOf(field("applyTo") ?? field("paths"));
  return {
    paths: globs.length === 1 && EVERYTHING.has(globs[0] ?? "") ? [] : globs.map(fromRoot),
    // Documented for the cloud agent, and followed by the CLI too.
    excluded: (asStringList(field("excludeAgent")) ?? []).includes("cloud-agent"),
  };
}

/** `.github/copilot-instructions.md` and `.claude/CLAUDE.md` belong to the directory around. */
export const ownerOf = (file: string): string => {
  const dir = posix.dirname(
    file.replace(
      /(?:\.github\/(?:copilot-instructions\.md|instructions)|\.claude\/(?:CLAUDE\.md|rules))$/,
      "x",
    ),
  );
  return dir === "." ? "" : dir;
};

export async function instructionsOf(
  repo: RepoRef,
  home: Place | null,
  /** Null: only the files of the user are read. */
  launchDir: string | null,
  options: { rules: RuleOptions; directories: readonly string[] },
): Promise<Instructions> {
  const nodes: IRNode[] = [];
  const edges: Edge[] = [];
  const diagnostics: SourceDiagnostic[] = [];
  const texts = new Map<string, string>();
  const read = async (file: string): Promise<string | null> => {
    const known = texts.get(file);
    if (known !== undefined) return known;
    const text = file.startsWith(HOME_PREFIX)
      ? ((await home?.read(file.slice(HOME_PREFIX.length))) ?? null)
      : await readText(repo.root, file);
    if (text !== null) texts.set(file, text);
    return text;
  };
  const add = (
    file: string,
    text: string,
    load: InstructionNode["load"],
    paths?: string[],
  ): InstructionNode => {
    const { data, body, bodyStartLine } = headerOf(text);
    const description = asString(data.description);
    const layer = file.startsWith(HOME_PREFIX) ? "user" : "project";
    const node: InstructionNode = {
      id: nodeId(VENDOR, "instruction", layer, file),
      kind: "instruction",
      name: file,
      vendor: VENDOR,
      layer,
      source: { file, range: [1, countLines(text)] },
      load,
      ...(paths ? { scope: { paths } } : {}),
      raw: data,
      ...(description ? { ext: { description } } : {}),
    };
    const prose = NOT_PROSE.test(file) ? "" : body;
    const rules = rulesOf(node, prose, bodyStartLine, options.rules);
    nodes.push(node, ...rules.nodes);
    edges.push(...rules.edges);
    return node;
  };

  const bases = new Set<string>();
  const whole: string[] = [];
  const launch = launchDir ?? "";
  const isOurs = (path: string) => WHOLE_FILE.test(path) || MODULAR_DIR.test(path);
  for (const path of launchDir === null ? [] : await walk(repo.root, "", isOurs)) {
    const base = MODULAR_DIR.exec(path)?.[1];
    if (base) bases.add(base);
    else whole.push(path);
  }

  const launchPath = launchPathOf(launch);
  const atStart = launchPath.flatMap((dir) => WHOLE.map((name) => join(dir, name)));
  const order = (file: string) => (atStart.indexOf(file) + atStart.length) % atStart.length;
  whole.sort((a, b) => order(a) - order(b) || (a < b ? -1 : 1));

  if (home) whole.unshift(home.show(USER_FILE));

  const importers: InstructionNode[] = [];
  for (const file of whole) {
    const text = await read(file);
    if (text === null) continue;
    const owner = file.startsWith(HOME_PREFIX) ? "" : ownerOf(file);
    const on = placeOf(owner, launch) === "on-path";
    const node = add(file, text, on ? "always" : "conditional", on ? undefined : [`${owner}/**`]);
    if (text.trim() === "") markNotLoaded(node, "empty");
    else if (!file.endsWith("GEMINI.md")) importers.push(node);
  }

  for (const base of [...bases].sort()) {
    const suffix = base.endsWith("rules") ? ".md" : ".instructions.md";
    const owner = ownerOf(base);
    const place = placeOf(owner, launch);
    const files = await walkLinked(repo.root, base, (path, target) =>
      diagnostics.push(unreadLink(VENDOR, path, target)),
    );
    for (const file of files) {
      const text = file.endsWith(suffix) ? await read(file) : null;
      if (text === null) continue;
      const { paths, excluded } = scopeOf(text);
      if (place === "on-path") {
        const scoped = paths.length > 0;
        const node = add(file, text, scoped ? "conditional" : "always", scoped ? paths : undefined);
        if (scoped) node.ext = { ...node.ext, listed: true };
        if (owner !== "" && owner !== launch) markNotLoaded(node, "between-root-and-launch-dir");
        else if (excluded) markNotLoaded(node, "excluded");
        continue;
      }
      const reach = paths.length > 0 ? within(owner, paths) : underDir(owner, ["**"]);
      const node = add(file, text, "conditional", reach.length > 0 ? reach : paths);
      if (reach.length === 0) markNotLoaded(node, "pattern-outside-directory");
      else if (excluded) markNotLoaded(node, "excluded");
    }
  }

  const more: string[] = [];
  for (const dir of options.directories) more.push(...(await walkLinked(repo.root, dir)));
  if (home) more.push(...(await home.files(USER_DIR)).map(home.show));
  for (const file of more) {
    if (!file.endsWith(".instructions.md") || nodes.some((n) => n.source.file === file)) continue;
    const text = await read(file);
    if (text === null) continue;
    const { paths, excluded } = scopeOf(text);
    const scoped = paths.length > 0;
    const node = add(file, text, scoped ? "conditional" : "always", scoped ? paths : undefined);
    if (scoped) node.ext = { ...node.ext, listed: true };
    if (excluded) markNotLoaded(node, "excluded");
  }

  await addImports(importers);
  dropCopies();
  // The rules of a file go with it.
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const { type, from, to } of edges) {
    const [file, rule] = [byId.get(from), byId.get(to)];
    if (type !== "contains" || !file || !rule) continue;
    rule.load = file.load;
    if (file.scope) rule.scope = file.scope;
  }
  return { nodes, edges, diagnostics };

  /** Notes in `ext.imports` what a file brings along; what is only imported loads with it. */
  async function addImports(roots: readonly InstructionNode[]): Promise<void> {
    const byFile = new Map(
      nodes.flatMap((n) => (n.kind === "instruction" ? [[n.source.file, n] as const] : [])),
    );
    const links = new Set<string>();
    const reported = new Set<string>();
    // What loads at start goes first, so a file it shares with a nested one counts as loaded.
    const sorted = [...roots].sort(
      (a, b) => Number(b.load === "always") - Number(a.load === "always"),
    );
    for (const root of sorted) {
      const seen = new Set([root.source.file]);
      const brought: string[] = [];
      const queue = [{ node: root, hops: 0 }];
      for (let item = queue.shift(); item; item = queue.shift()) {
        const { node, hops } = item;
        const { file } = node.source;
        if (hops === MAX_HOPS) continue;
        for (const { path, line } of atImports(texts.get(file) ?? "")) {
          if (/^(?:\/|~|[A-Za-z]:)/.test(path)) continue;
          const target = posix.normalize(posix.join(posix.dirname(file), path));
          const ofUser = file.startsWith(HOME_PREFIX);
          const outside = ofUser
            ? !target.startsWith(`${HOME_PREFIX}.copilot/`)
            : await leavesRepo(repo.root, target);
          const text = outside ? null : await read(target);
          if (text === null) {
            // Anything else may be a mention (`@alice`) or a package (`@types/node`).
            if (/\.md$/i.test(target) && !reported.has(`${file}:${line}:${path}`)) {
              reported.add(`${file}:${line}:${path}`);
              diagnostics.push({
                code: "unread-link",
                vendor: VENDOR,
                message: outside
                  ? `import @${path} leads outside ${ofUser ? "~/.copilot" : "the repository"} and is not read`
                  : `import @${path} leads to nothing`,
                recommendation: "Fix the path of the import, or remove it.",
                source: { file, range: [line, line] },
              });
            }
            continue;
          }
          if (target === file) continue;
          let imported = byFile.get(target);
          if (!imported) {
            imported = add(target, text, root.load, root.scope?.paths);
            imported.ext = { ...imported.ext, importedOnly: true };
            byFile.set(target, imported);
          } else if (imported.ext?.importedOnly && imported.load !== "always" && root.scope) {
            const paths = [...(imported.scope?.paths ?? []), ...root.scope.paths];
            imported.scope = { paths: [...new Set(paths)] };
          }
          const link = `${node.id}\n${imported.id}`;
          if (!links.has(link)) edges.push({ type: "references", from: node.id, to: imported.id });
          links.add(link);
          if (seen.has(target)) continue;
          seen.add(target);
          brought.push(imported.id);
          queue.push({ node: imported, hops: hops + 1 });
        }
      }
      if (brought.length > 0) root.ext = { ...root.ext, imports: brought };
    }
  }

  function dropCopies(): void {
    const first = new Map<string, InstructionNode>();
    for (const file of whole) {
      const node = nodes.find((n) => n.source.file === file && n.kind === "instruction");
      if (node?.kind !== "instruction" || node.load !== "always") continue;
      const key = JSON.stringify([texts.get(file)?.trim(), node.ext?.imports]);
      const same = first.get(key);
      if (same) markNotLoaded(node, "same-text", { sameAs: same.id });
      else first.set(key, node);
    }
  }
}
