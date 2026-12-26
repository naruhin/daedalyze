import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { homeDirOf, isOutsideRepo, type RepoRef, walk } from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode, NodeKind } from "@daedalyze/ir";
import { nodeText, SourceReader } from "./content.ts";
import { digest, lf } from "./digest.ts";
import { settingsOf, withoutPlaces } from "./snapshot.ts";

/**
 * Components of the same kind and name in several repositories. The same name
 * is no proof of the same origin: what is said is that copies differ, never
 * that one of them is outdated.
 */

/** Kinds with a name of their own. The name of a hook is its place in a file. */
const NAMED = new Set<NodeKind>([
  "instruction",
  "document",
  "skill",
  "agent",
  "command",
  "mcpServer",
  "plugin",
]);

/** Every repository writes its own: `CLAUDE.md` of two repositories is not one component. */
const OWN_FILE =
  /(?:^|\/)(?:(?:claude|agents|readme)(?:\.[\w-]+)*\.md|copilot-instructions\.md|\.cursorrules)$/i;

/** A file of a repository that is a component, for one vendor or several. */
export interface ComponentCopy {
  kind: NodeKind;
  name: string;
  file: string;
  /** Digest of its text; absent when it has none, as an MCP server. */
  text?: string;
  /** Digest of the files next to a `SKILL.md`; absent when there are none. */
  files?: string;
  /** Digest of its settings as each vendor reads them, without values that may be secret. */
  settings: Record<string, string>;
}

async function besideSkill(repo: RepoRef, file: string): Promise<string | undefined> {
  if (posix.basename(file) !== "SKILL.md") return undefined;
  const dir = posix.dirname(file);
  const paths = await walk(repo.root, dir, (path) => path !== file);
  if (paths.length === 0) return undefined;
  const parts = await Promise.all(
    paths.map(async (path) => {
      const data = await readFile(join(repo.root, path)).catch(() => null);
      // One repository may be checked out with other line endings; latin1 keeps every byte apart.
      const text = data === null ? "" : lf(data.toString("latin1"));
      return `${posix.relative(dir, path)} ${data === null ? "unread" : digest(text)}`;
    }),
  );
  return digest(parts.join("\n"));
}

/** What `compareCopies` needs of one repository: the components it has for everyone and loads. */
export async function componentCopies(ir: HarnessIR, repo: RepoRef): Promise<ComponentCopy[]> {
  const reader = new SourceReader(repo);
  const clean = withoutPlaces(repo.root, homeDirOf(repo), repo.movedHome);
  const wanted = (node: IRNode) =>
    NAMED.has(node.kind) &&
    node.layer !== "local" &&
    !isOutsideRepo(node.source.file) &&
    node.ext?.notLoaded === undefined &&
    !(node.kind === "instruction" && OWN_FILE.test(node.source.file));
  const copies = new Map<string, ComponentCopy>();
  for (const node of ir.nodes.filter(wanted)) {
    const { kind, name } = node;
    const { file } = node.source;
    const key = [kind, name, file].join("\0");
    let copy = copies.get(key);
    if (!copy) {
      const text = await nodeText(node, "full", reader);
      const files = kind === "skill" ? await besideSkill(repo, file) : undefined;
      copy = {
        kind,
        name,
        file,
        // A text in a TOML string ends without the line ending a file has.
        ...(text === null ? {} : { text: digest(lf(text).trim()) }),
        ...(files === undefined ? {} : { files }),
        settings: {},
      };
      copies.set(key, copy);
    }
    copy.settings[node.vendor] =
      `${settingsOf(node, clean)}${node.kind === "plugin" ? ` ${node.version ?? ""}` : ""}`;
  }
  return [...copies.values()];
}

export type CopyAspect = "text" | "files" | "settings";
const ASPECTS: readonly CopyAspect[] = ["text", "files", "settings"];

/** Copies that are the same, and where they are. */
export interface CopyVariant {
  places: { repository: number; file: string }[];
}

export interface DifferentComponent {
  kind: NodeKind;
  name: string;
  /** In what the copies differ. */
  what: CopyAspect[];
  /** The one in most places first. */
  variants: CopyVariant[];
}

export interface CopyComparison {
  /** Components that several repositories have and that could be compared. */
  shared: number;
  different: DifferentComponent[];
}

const vendorsOf = (copies: readonly ComponentCopy[]): Set<string> =>
  new Set(copies.flatMap((c) => Object.keys(c.settings)));

/** In what two copies differ. Settings only count where one vendor reads both: each has its own format. */
function aspects(a: ComponentCopy, b: ComponentCopy, vendors: Iterable<string>): CopyAspect[] {
  const settings = [...vendors].some(
    (v) => v in a.settings && v in b.settings && a.settings[v] !== b.settings[v],
  );
  return [
    ...(a.text !== b.text ? (["text"] as const) : []),
    ...(a.files !== b.files ? (["files"] as const) : []),
    ...(settings ? (["settings"] as const) : []),
  ];
}

/**
 * In what the copies of two repositories differ, and for which vendors: `""`
 * when only the texts were compared. `null` when nothing can be compared. Copies for the same vendor are compared, and without one the texts.
 * A repository may have several copies: one more on a side is no difference.
 */
function differ(left: readonly ComponentCopy[], right: readonly ComponentCopy[]) {
  const there = vendorsOf(right);
  const shared = [...vendorsOf(left)].filter((v) => there.has(v));
  const groups =
    shared.length > 0
      ? shared.map((v) => ({
          vendors: [v],
          a: left.filter((c) => v in c.settings),
          b: right.filter((c) => v in c.settings),
        }))
      : [
          {
            vendors: [],
            a: left.filter((c) => c.text !== undefined),
            b: right.filter((c) => c.text !== undefined),
          },
        ].filter(({ a, b }) => a.length > 0 && b.length > 0);
  if (groups.length === 0) return null;
  const found = { aspects: new Set<CopyAspect>(), vendors: new Set<string>() };
  for (const { vendors, a, b } of groups) {
    const without = (x: readonly ComponentCopy[], y: readonly ComponentCopy[]) =>
      x.filter((one) => !y.some((other) => aspects(one, other, vendors).length === 0));
    const restB = without(b, a);
    for (const one of without(a, b))
      for (const other of restB)
        for (const aspect of aspects(one, other, vendors)) {
          found.aspects.add(aspect);
          found.vendors.add(vendors[0] ?? "");
        }
  }
  return found;
}

function variantsOf(places: readonly (ComponentCopy & { repository: number })[]): CopyVariant[] {
  const groups: (typeof places)[number][][] = [];
  for (const place of places) {
    const group = groups.find((members) =>
      members.every((m) => aspects(m, place, Object.keys(m.settings)).length === 0),
    );
    if (group) group.push(place);
    else groups.push([place]);
  }
  return groups
    .sort((a, b) => b.length - a.length)
    .map((group) => ({ places: group.map(({ repository, file }) => ({ repository, file })) }));
}

/** Compares the copies of each repository with those of the others; `repository` is an index of the list. */
export function compareCopies(repositories: readonly (readonly ComponentCopy[])[]): CopyComparison {
  const byName = new Map<string, (ComponentCopy & { repository: number })[]>();
  repositories.forEach((copies, repository) => {
    for (const copy of copies) {
      const key = `${copy.kind}\0${copy.name}`;
      byName.set(key, [...(byName.get(key) ?? []), { ...copy, repository }]);
    }
  });
  let shared = 0;
  const different: DifferentComponent[] = [];
  for (const places of byName.values()) {
    const [first] = places;
    const sides = [...new Set(places.map((p) => p.repository))].map((repository) =>
      places.filter((p) => p.repository === repository),
    );
    if (!first || sides.length < 2) continue;
    const found = new Set<CopyAspect>();
    const vendors = new Set<string>();
    let compared = false;
    sides.forEach((left, i) => {
      for (const right of sides.slice(i + 1)) {
        const what = differ(left, right);
        if (what === null) continue;
        compared = true;
        for (const aspect of what.aspects) found.add(aspect);
        for (const vendor of what.vendors) vendors.add(vendor);
      }
    });
    if (compared) shared += 1;
    if (found.size === 0) continue;
    different.push({
      kind: first.kind,
      name: first.name,
      what: ASPECTS.filter((aspect) => found.has(aspect)),
      // A copy that was compared with none of the others is neither the same nor different.
      variants: variantsOf(
        places.filter(
          (p) =>
            (vendors.has("") && p.text !== undefined) ||
            Object.keys(p.settings).some((v) => vendors.has(v)),
        ),
      ),
    });
  }
  const order = [...NAMED];
  different.sort(
    (a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name, "en"),
  );
  return { shared, different };
}
