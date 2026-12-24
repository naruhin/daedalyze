import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
  type IRPatch,
  isOutsideRepo,
  isSkillName,
  parseFrontmatter,
  readText,
} from "@daedalyze/adapter-kit";
import { relativeToRepo, type TokenCounter, type TraceSession } from "@daedalyze/engine";
import type { InstructionNode, IRNode, RuleNode } from "@daedalyze/ir";
import type { Harness } from "./host.ts";

/**
 * Instructions that need not be in context at every start: a file whose rules
 * are about some directories, and a long section without a standing rule. What
 * vendors can do about it is up to their adapters, which may refuse the patch.
 */

export interface Rewrite {
  action: "limit-to-paths" | "move-to-skill";
  node: InstructionNode;
  /** Tells the sections of one file apart. */
  part?: string;
  name: string;
  title: string;
  evidence: { origin: "observed" | "computed"; text: string; sessions?: number };
  risk: string;
  patch: IRPatch;
  /** Lines of the body that leave the instruction, 1-based and inclusive. */
  cut?: [number, number];
}

/** A shorter section saves next to nothing once the skill is listed in its place. */
const MIN_SECTION_TOKENS = 100;
/** Sessions before their file accesses say how often a directory is worked in. */
const MIN_SESSIONS = 20;
/** Text that more sessions than this share needs is better loaded at the start. */
const RARE = 0.25;
const OFTEN = 0.5;
const MAX_PATHS = 5;
const DESCRIPTION = 200;

export interface Section {
  heading: string;
  text: string;
  /** Lines in the body, 1-based and inclusive. */
  lines: [number, number];
}

/** The sections at the highest heading level that has several of them. Headings in code are text. */
export function sectionsOf(body: string): Section[] {
  const lines = body.split("\n");
  const headings: { level: number; text: string; line: number }[] = [];
  let fence: string | undefined;
  lines.forEach((line, i) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark) {
      if (fence === undefined) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = undefined;
      return;
    }
    const heading = fence === undefined ? /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line) : null;
    if (heading?.[1] && heading[2])
      headings.push({ level: heading[1].length, text: heading[2], line: i + 1 });
  });
  const level = [1, 2, 3, 4, 5, 6].find((l) => headings.filter((h) => h.level === l).length > 1);
  return headings
    .filter((h) => h.level === level)
    .map((h) => {
      const next = headings.find((o) => o.line > h.line && o.level <= h.level);
      const end = next ? next.line - 1 : lines.length;
      return {
        heading: h.text,
        text: lines.slice(h.line - 1, end).join("\n"),
        lines: [h.line, end],
      };
    });
}

export function withoutLines(body: string, cuts: readonly (readonly [number, number])[]): string {
  return body
    .split("\n")
    .filter((_, i) => !cuts.some(([from, to]) => from <= i + 1 && i + 1 <= to))
    .join("\n");
}

/** Repo-relative paths a text names: with a slash, no address, nothing outside the repository. */
function pathsNamed(text: string): string[] {
  const words = text.match(/(?<![\w@:/.~-])[\w.@-]+\/[\w.@/*{},-]*/g) ?? [];
  return words
    .map((word) => word.replace(/^\.\//, "").replace(/[.,]+$/, ""))
    .filter((word) => !word.split("/").includes("..") && !word.startsWith("node_modules/"));
}

/** The named paths that exist, as globs: a directory with all it holds. */
async function globsIn(root: string, text: string): Promise<string[]> {
  const found = new Set<string>();
  for (const path of pathsNamed(text)) {
    const star = path.search(/[*{]/);
    const fixed = (star < 0 ? path : path.slice(0, path.lastIndexOf("/", star))).replace(/\/$/, "");
    if (!fixed) continue;
    const info = await stat(join(root, fixed)).catch(() => undefined);
    if (info) found.add(star >= 0 ? path : info.isDirectory() ? `${fixed}/**` : fixed);
  }
  const all = [...found];
  const inside = (path: string, dir: string) =>
    dir.endsWith("/**") && path !== dir && path.startsWith(dir.slice(0, -2));
  return all.filter((path) => !all.some((dir) => inside(path, dir))).sort();
}

const baseOf = (glob: string): string => {
  const star = glob.search(/[*{]/);
  return star < 0 ? glob : glob.slice(0, glob.lastIndexOf("/", star));
};

function slugOf(heading: string, taken: ReadonlySet<string>, fallback: string): string {
  const words = (text: string) =>
    text
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 48)
      .replace(/^-+|-+$/g, "");
  // A heading in another script leaves nothing, or a stray word of it.
  const latin = /^[\p{Script=Latin}\p{M}\P{L}]*$/u.test(heading);
  const base = (latin && words(heading)) || `${words(fallback) || "project"}-notes`;
  let name = isSkillName(base) ? base : `${base}-notes`;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
  return name;
}

/** A first description from the text itself; the user may type a better one. */
function describe(section: Section): string {
  const plain = (text: string) =>
    text
      .replace(/^\s*(?:[-*+>]|\d+[.)]|#+)\s+/, "")
      .replace(/\*\*|__|`/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const lines = section.text.split("\n").slice(1).map(plain);
  const first = lines.find((line) => /\p{L}{2}/u.test(line)) ?? "";
  const text = `${plain(section.heading)} in this repository: ${first}`;
  return text.length <= DESCRIPTION
    ? text
    : `${text.slice(0, DESCRIPTION).replace(/\s+\S*$/, "")}…`;
}

/** An import or a relative link means something else in another directory. */
const boundToPlace = (text: string): boolean =>
  /(?:^|\s)@[\w.~/-]+/m.test(text) || /\]\((?!https?:|mailto:|#)[^)]+\)/.test(text);

export async function rewritesOf(
  harness: Harness,
  sessions: readonly TraceSession[],
  counter: TokenCounter,
  realFile: (file: string) => string,
): Promise<Rewrite[]> {
  const { ir } = harness;
  const { root } = harness.repo;
  const rewrites: Rewrite[] = [];

  // Per session the files its tools worked on.
  const worked = sessions.map(({ vendor, events }) => ({
    vendor,
    files: new Set(
      events.flatMap((e) =>
        e.type === "tool.call" ? (e.paths ?? []).map((p) => relativeToRepo(p, { root })) : [],
      ),
    ),
  }));
  const touched = (globs: readonly string[], vendors: ReadonlySet<string>) => {
    const pool = worked.filter((s) => vendors.has(s.vendor));
    const bases = globs.map(baseOf);
    const hits = pool.filter(({ files }) =>
      [...files].some((f) => bases.some((base) => f === base || f.startsWith(`${base}/`))),
    ).length;
    return {
      hits,
      of: pool.length,
      share: pool.length < MIN_SESSIONS ? undefined : hits / pool.length,
    };
  };

  const byFile = new Map<string, InstructionNode[]>();
  for (const node of ir.nodes) {
    if (node.kind !== "instruction" || isOutsideRepo(node.source.file)) continue;
    const file = realFile(node.source.file);
    byFile.set(file, [...(byFile.get(file) ?? []), node]);
  }
  const taken = new Set(
    ir.nodes.flatMap((n: IRNode) => (n.kind === "skill" || n.kind === "command" ? [n.name] : [])),
  );

  for (const all of byFile.values()) {
    const readers = all.filter((n) => n.load !== "never");
    const [node] = readers;
    // The local layer is private; a skill would be shared.
    if (!node || readers.some((n) => n.load !== "always" || n.layer !== "project")) continue;
    const file = node.source.file;
    const text = file.endsWith(".md") ? await readText(root, file) : null;
    if (text === null) continue;
    const { body, bodyStartLine } = parseFrontmatter(text);
    const rules = ir.nodes.filter(
      (n): n is RuleNode => n.kind === "rule" && n.vendor === node.vendor && n.source.file === file,
    );
    const vendors = new Set(readers.map((n) => n.vendor));

    // ---------- a file about some directories ----------
    if (readers.length === 1 && rules.length > 0) {
      const paths = await globsIn(root, body);
      const named = await Promise.all(
        rules.map(async (rule) => (await globsIn(root, rule.text)).length > 0),
      );
      const about = named.filter(Boolean).length;
      const { hits, of, share } = touched(paths, vendors);
      if (
        paths.length > 0 &&
        paths.length <= MAX_PATHS &&
        about * 2 >= rules.length &&
        (share ?? 0) <= OFTEN
      ) {
        rewrites.push({
          action: "limit-to-paths",
          node,
          name: node.name,
          title: `Load ${file} only for work in ${paths.join(", ")}`,
          evidence:
            share === undefined
              ? {
                  origin: "computed",
                  text: `${about} of its ${rules.length} rules name these paths`,
                }
              : {
                  origin: "observed",
                  text: `${hits} of ${of} sessions worked in these paths`,
                  sessions: of,
                },
          risk: "rules in it that hold elsewhere too are not seen until such a file is read",
          patch: { ops: [{ op: "setField", id: node.id, field: "paths", value: paths }] },
        });
      }
    }

    // ---------- a long section without a standing rule ----------
    const sections = sectionsOf(body);
    const sizes = await counter.count(sections.map((s) => s.text));
    for (const [i, section] of sections.entries()) {
      const tokens = sizes[i] ?? 0;
      if (tokens < MIN_SECTION_TOKENS || boundToPlace(section.text)) continue;
      const rest = withoutLines(body, [section.lines]);
      if (rest.replace(/^\s*#.*$/gm, "").trim() === "") continue;
      const [from, to] = section.lines.map((line) => line + bodyStartLine - 1) as [number, number];
      const inside = rules.filter((r) => r.source.range[0] >= from && r.source.range[1] <= to);
      const { hits, of, share } = touched(await globsIn(root, section.text), vendors);
      // A rule has to be in context before it is broken; only one about files hardly touched can wait.
      const waits =
        inside.length === 0 ||
        (share !== undefined &&
          share <= RARE &&
          (await Promise.all(inside.map((r) => globsIn(root, r.text)))).every((g) => g.length > 0));
      if (!waits) continue;
      const rare = inside.length > 0;
      const name = slugOf(
        section.heading,
        taken,
        file.split("/").at(-1)?.replace(/\.md$/, "") ?? "",
      );
      taken.add(name);
      const description = describe(section);
      const create = [...vendors].map((vendor) => ({
        op: "create" as const,
        vendor,
        kind: "skill" as const,
        layer: "project" as const,
        name,
        text: section.text,
        fields: { description },
      }));
      rewrites.push({
        action: "move-to-skill",
        node,
        part: section.heading,
        name: section.heading,
        title: `Move "${section.heading}" from ${file} to a new skill ${name}`,
        evidence: rare
          ? {
              origin: "observed",
              text: `${hits} of ${of} sessions worked in the paths it names`,
              sessions: of,
            }
          : {
              origin: "computed",
              text: `${tokens} tokens without a standing rule; logs do not show how often it is needed`,
            },
        risk: "the model has to pick the skill by its description; check the description",
        patch: { ops: [{ op: "setText", id: node.id, text: rest }, ...create] },
        cut: section.lines,
      });
    }
  }
  return rewrites;
}

/** The body of an instruction as it is now, to cut several sections at once. */
export async function bodyOf(harness: Harness, node: IRNode): Promise<string> {
  const text = await readText(harness.repo.root, node.source.file);
  return parseFrontmatter(text ?? "").body;
}
