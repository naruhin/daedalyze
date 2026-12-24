import { posix } from "node:path";
import type { Edge, HarnessIR, IRNode } from "@daedalyze/ir";
import picomatch from "picomatch";
import type { RepoRef } from "./adapter.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { readText } from "./fs.ts";
import { hookOutput } from "./hook-output.ts";
import { isOutsideRepo } from "./managed.ts";
import { sortIR } from "./normalize.ts";
import { AT_DIR } from "./shell.ts";

/** Inline code spans and Markdown link targets: the places a file path is written. */
const CODE_SPAN = /`([^`\n]+)`/g;
const LINK_TARGET = /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;

/** A path in plain text: with a directory, and with an extension or a slash at the end. */
const PLAIN_PATH =
  /(?<![\p{L}\p{N}_./:~@$*{}<>\\-])@?(?:\.{1,2}\/)*[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)*(?:\/[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.[A-Za-z0-9]{1,8}|\/)(?![\p{L}\p{N}_/*{<\\-])/gu;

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

/** Paths of files and directories (with a slash at the end) anywhere in a text, code included. */
export function plainPathsInText(text: string): string[] {
  return [...new Set([...text.matchAll(PLAIN_PATH)].map(([path]) => path.replace(/^@/, "")))];
}

/** Kinds whose text the model gets, so what it names is pointed at. */
const POINTS: ReadonlySet<IRNode["kind"]> = new Set(["instruction", "agent", "skill", "command"]);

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
 *
 * `instructed` nodes load only because something points at them, so for them
 * more counts: a path in plain text, a directory (`.ai/agents/`) for the files
 * below it, the text of an agent, a skill or a command, and a file that a hook
 * prints into the context (`cat .ai/policies/style.md`). Such a path has to be
 * exact; a file name alone is not enough.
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

  /** `instructed` nodes a path means exactly: those of a file, or of the files below a directory. */
  const instructedAt = (path: string, bases: readonly string[]): IRNode[] => {
    for (const base of bases) {
      const full = posix.normalize(posix.join(base, path));
      if (full.startsWith("..")) continue;
      let files: string[];
      if (/[*?]/.test(full)) {
        const match = picomatch(full, { dot: true });
        files = [...linkable.keys()].filter((file) => match(file));
      } else if (full.endsWith("/")) {
        // `.ai/` alone says where the harness is, not what to read.
        const deep = full.split("/").length > 2;
        files = deep ? [...linkable.keys()].filter((file) => file.startsWith(full)) : [];
      } else files = [full];
      const hits = files
        .flatMap((file) => linkable.get(file) ?? [])
        .filter((node) => node.load === "instructed");
      if (hits.length > 0) return hits;
    }
    return [];
  };

  const existing = new Set(ir.edges.map((e) => `${e.type}\u0000${e.from}\u0000${e.to}`));
  const added: Edge[] = [];
  const texts = new Map<string, string | null>();

  const link = (node: IRNode, targets: readonly IRNode[]): void => {
    for (const target of targets) {
      if (target.id === node.id || target.source.file === node.source.file) continue;
      const key = `references\u0000${node.id}\u0000${target.id}`;
      if (existing.has(key)) continue;
      existing.add(key);
      added.push({ type: "references", from: node.id, to: target.id });
    }
  };

  for (const node of ir.nodes) {
    // The command of a hook tells what it prints, wherever the hook is written.
    for (const written of hookOutput(node)?.files ?? []) {
      const path = written.replace(AT_DIR, "").replace(/\\/g, "/");
      if (/^(?:\/|~|[A-Za-z]:)|[$`]/.test(path)) continue;
      // A relative path starts where the session does, at or above the file of the hook.
      const bases = isOutsideRepo(node.source.file) ? [""] : ["", ...dirsAbove(node.source.file)];
      link(node, instructedAt(path, bases));
    }

    if (!POINTS.has(node.kind) || isOutsideRepo(node.source.file)) continue;
    const file = node.source.file;
    // One of several components of a file has only a part of its text.
    if (node.kind !== "instruction" && byFile.get(file)?.length !== 1) continue;
    if (!texts.has(file)) texts.set(file, await readText(repo.root, file));
    const text = texts.get(file);
    if (!text) continue;
    const { body } = parseFrontmatter(text);
    const fromDir = posix.dirname(file) === "." ? "" : posix.dirname(file);

    if (node.kind === "instruction")
      for (const candidate of pathsInText(body)) link(node, resolve(candidate, fromDir));
    for (const path of plainPathsInText(body)) link(node, instructedAt(path, [fromDir, ""]));
  }

  return sortIR({ ...ir, edges: [...ir.edges, ...added] });
}

/** The directories a file is in, from the nearest up; the root is left out. */
function dirsAbove(file: string): string[] {
  const dirs: string[] = [];
  for (let dir = posix.dirname(file); dir !== "."; dir = posix.dirname(dir)) dirs.push(dir);
  return dirs;
}
