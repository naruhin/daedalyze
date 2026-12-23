import { posix } from "node:path";
import {
  leavesRepo,
  parseFrontmatter,
  type RepoRef,
  readText,
  type SourceDiagnostic,
} from "@daedalyze/adapter-kit";
import type { Edge, InstructionNode, IRNode, Layer } from "@daedalyze/ir";

/** Imported files import others, at most this many hops from the first file (December 2026 docs). */
const MAX_HOPS = 4;

export interface MemoryFile {
  file: string;
  text: string;
  layer: Layer;
}

/**
 * `@path` imports of a memory file with their lines. Code spans and fenced
 * blocks do not import. A space in a path is written `\ `; a path with any
 * other backslash, or in quotes, is not imported.
 */
export function importsIn(text: string): { path: string; line: number }[] {
  const { body, bodyStartLine } = parseFrontmatter(text);
  const found: { path: string; line: number }[] = [];
  let fence: string | null = null;
  for (const [i, line] of body.split(/\r?\n/).entries()) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && (fence === null || (mark[0] === fence[0] && mark.length >= fence.length))) {
      fence = fence === null ? mark : null;
      continue;
    }
    if (fence !== null) continue;
    const prose = line.replace(/(`+)(?!`).*?[^`]\1(?!`)/g, " ");
    for (const match of prose.matchAll(/(?:^|\s)@((?:\\.|[^\s\\])+)/g)) {
      const path = (match[1] ?? "").replace(/\\ /g, " ");
      if (!/["'\\]/.test(path)) found.push({ path, line: bodyStartLine + i });
    }
  }
  return found;
}

interface ImportSink {
  readonly nodes: IRNode[];
  readonly edges: Edge[];
  readonly diagnostics: SourceDiagnostic[];
  add(source: MemoryFile, load: InstructionNode["load"], paths?: string[]): InstructionNode;
}

/**
 * Adds the files that project and local memory files import. They load
 * together with the file that imports them, so they take over its load mode.
 *
 * An import from outside the repository loads only after the user approved it,
 * which the repository does not tell: it is reported and not read.
 */
export async function addImports(
  repo: RepoRef,
  roots: readonly { source: MemoryFile; node: InstructionNode }[],
  sink: ImportSink,
): Promise<void> {
  const byFile = new Map(roots.map(({ source, node }) => [source.file, node]));
  // What loads at launch goes first, so a file it shares with a scoped rule counts as loaded.
  const queue = [...roots]
    .sort((a, b) => Number(b.node.load === "always") - Number(a.node.load === "always"))
    .map((root) => ({ ...root, hops: 0 }));
  const expanded = new Set<string>();

  for (let item = queue.shift(); item; item = queue.shift()) {
    const { source, node, hops } = item;
    if (hops >= MAX_HOPS || expanded.has(source.file)) continue;
    expanded.add(source.file);
    for (const { path, line } of importsIn(source.text)) {
      const report = (message: string, recommendation: string) =>
        sink.diagnostics.push({
          code: "unread-link",
          vendor: node.vendor,
          message,
          recommendation,
          source: { file: source.file, range: [line, line] },
        });
      const outside = () =>
        report(
          `import @${path} leads outside the repository: it loads only after an approval and is not counted`,
          "Keep shared instructions in the repository, or take their size into account yourself.",
        );
      if (path.startsWith("~/")) {
        outside();
        continue;
      }
      // `@/components` and the like are path aliases in prose, not files of the project.
      if (posix.isAbsolute(path) || /^[A-Za-z]:/.test(path)) continue;
      const target = posix.normalize(posix.join(posix.dirname(source.file), path));
      if (await leavesRepo(repo.root, target)) {
        if (/\.md$/i.test(target)) outside();
        continue;
      }
      let imported = byFile.get(target);
      const text = await readText(repo.root, target);
      if (text === null) {
        // Anything else may be a mention (`@alice`) or a package (`@types/node`).
        if (/\.md$/i.test(target)) {
          report(`import @${path} leads to nothing`, "Fix the path of the import, or remove it.");
        }
        continue;
      }
      if (target === source.file) continue;
      const scope = node.scope?.paths;
      const next = { file: target, text, layer: node.layer };
      if (!imported) {
        imported = sink.add(next, node.load, scope);
        byFile.set(target, imported);
      } else if (node.load === "always" && imported.load !== "always") {
        setLoad(sink, imported, "always");
      } else if (imported.load === "conditional" && scope) {
        const paths = [...new Set([...(imported.scope?.paths ?? []), ...scope])];
        setLoad(sink, imported, "conditional", paths);
      }
      sink.edges.push({ type: "references", from: node.id, to: imported.id });
      queue.push({ source: next, node: imported, hops: hops + 1 });
    }
  }
}

/** Changes when a file loads, together with the rules read from it. */
function setLoad(
  sink: ImportSink,
  instruction: InstructionNode,
  load: InstructionNode["load"],
  paths?: string[],
): void {
  const rules = new Set(
    sink.edges.filter((e) => e.type === "contains" && e.from === instruction.id).map((e) => e.to),
  );
  for (const node of sink.nodes) {
    if (node !== instruction && !rules.has(node.id)) continue;
    node.load = load;
    if (paths) node.scope = { paths };
    else delete node.scope;
  }
}
