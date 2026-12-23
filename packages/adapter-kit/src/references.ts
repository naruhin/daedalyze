import { posix } from "node:path";
import type { Edge, HarnessIR, IRNode } from "@daedalyze/ir";
import type { RepoRef } from "./adapter.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { readText } from "./fs.ts";
import { isOutsideRepo } from "./managed.ts";
import { sortIR } from "./normalize.ts";

/** Inline code spans and Markdown link targets: the places a file path is written. */
const CODE_SPAN = /`([^`\n]+)`/g;
const LINK_TARGET = /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;

/** Looks like a file path: has a directory separator or a file extension, no spaces. */
function asPathCandidate(raw: string): string | null {
  let value = raw.trim();
  if (value === "" || /\s/.test(value) || /^[a-z][a-z0-9+.-]*:/i.test(value)) return null;
  value = value.replace(/[#?].*$/, "").replace(/^@/, "");
  if (value === "" || value.endsWith("/")) return null;
  if (!value.includes("/") && !/\.[A-Za-z0-9]{1,8}$/.test(value)) return null;
  return value;
}

/** Path strings written in a Markdown text. */
export function pathsInText(text: string): string[] {
  const found = new Set<string>();
  for (const pattern of [CODE_SPAN, LINK_TARGET]) {
    for (const match of text.matchAll(pattern)) {
      const candidate = asPathCandidate(match[1] ?? "");
      if (candidate) found.add(candidate);
    }
  }
  return [...found];
}

/**
 * Adds `references` edges from instructions to the nodes whose files they
 * mention. Runs on a merged IR, so an instruction of one vendor (`CLAUDE.md`)
 * can point at a node of another (`.ai/context/overview.md` of a `custom`
 * source).
 *
 * A mention is a path in backticks or a Markdown link target. It resolves to
 * a node when the path, taken relative to the instruction's directory or to
 * the repository root, is that node's file. Failing that, the file name alone
 * is tried, and only a name that belongs to exactly one file counts.
 * Ambiguous names, files holding several nodes (settings.json with many
 * hooks) and rule nodes never get an edge. The exception is the `instructed`
 * nodes of a file: reading it brings in every one of them.
 */
export async function linkReferences(ir: HarnessIR, repo: RepoRef): Promise<HarnessIR> {
  // Files that hold exactly one linkable node, or several that are read with the file.
  const byFile = new Map<string, IRNode[]>();
  for (const node of ir.nodes) {
    if (node.kind === "rule" || isOutsideRepo(node.source.file)) continue;
    const list = byFile.get(node.source.file) ?? [];
    list.push(node);
    byFile.set(node.source.file, list);
  }
  const linkable = new Map<string, IRNode[]>();
  for (const [file, nodes] of byFile) {
    linkable.set(
      file,
      nodes.length === 1 ? nodes : nodes.filter((node) => node.load === "instructed"),
    );
  }
  const byBasename = new Map<string, string[]>();
  for (const file of byFile.keys()) {
    const name = posix.basename(file).toLowerCase();
    byBasename.set(name, [...(byBasename.get(name) ?? []), file]);
  }

  const resolve = (candidate: string, fromDir: string): IRNode[] => {
    for (const base of [fromDir, ""]) {
      const path = posix.normalize(posix.join(base, candidate));
      if (path.startsWith("..")) continue;
      const hit = linkable.get(path);
      if (hit) return hit;
    }
    const files = byBasename.get(posix.basename(candidate).toLowerCase()) ?? [];
    if (files.length !== 1 || !files[0]) return [];
    // A file name that names one file, but that file holds several nodes, stays unresolved.
    return linkable.get(files[0]) ?? [];
  };

  const existing = new Set(ir.edges.map((e) => `${e.type}\u0000${e.from}\u0000${e.to}`));
  const added: Edge[] = [];
  const texts = new Map<string, string | null>();

  for (const node of ir.nodes) {
    if (node.kind !== "instruction" || isOutsideRepo(node.source.file)) continue;
    const file = node.source.file;
    if (!texts.has(file)) texts.set(file, await readText(repo.root, file));
    const text = texts.get(file);
    if (!text) continue;
    const { body } = parseFrontmatter(text);
    const fromDir = posix.dirname(file) === "." ? "" : posix.dirname(file);

    for (const candidate of pathsInText(body)) {
      for (const target of resolve(candidate, fromDir)) {
        if (target.id === node.id || target.source.file === file) continue;
        const key = `references\u0000${node.id}\u0000${target.id}`;
        if (existing.has(key)) continue;
        existing.add(key);
        added.push({ type: "references", from: node.id, to: target.id });
      }
    }
  }

  return sortIR({ ...ir, edges: [...ir.edges, ...added] });
}
