import { posix } from "node:path";
import { leavesRepo, type RepoRef, readText, walk } from "@daedalyze/adapter-kit";
import picomatch from "picomatch";
import {
  type CustomEdgeType,
  CustomSource,
  type DataFormat,
  ENTITY_KINDS,
  type EntityKind,
} from "./config.ts";
import { dataFormat, dataOf, isRecord } from "./data.ts";
import { type Entity, nameOf, readEntities } from "./entities.ts";
import { claimFiles, isTemplate } from "./files.ts";
import { normalizeKey } from "./mentions.ts";
import { type Corrections, correct, type Row, rowsOf, specOf } from "./rows.ts";

/**
 * Works out what the files of a directory are, for the entry of the config that
 * describes it: by the names of the directories, and by the fields of data
 * files. Files are only read; code is known by its name alone.
 */

/** What the directories of a harness hold, by their usual names. */
export const KIND_OF_DIR: Readonly<Record<string, EntityKind>> = {
  agents: "agent",
  commands: "command",
  instructions: "instruction",
  policies: "instruction",
  prompts: "command",
  rules: "instruction",
  skills: "skill",
};

export const MARKDOWN = /\.mdc?$/i;
export const README = /(?:^|\/)readme\.mdc?$/i;
export const SKILL_FILE = /(?:^|\/)SKILL\.md$/;
const SCRIPT = /\.(?:[cm]?[jt]s|sh|py|rb|ps1)$/i;
const NOT_A_COMMAND = /(?:\.d\.[cm]?ts|[._](?:test|spec)\.\w+|(?:^|\/)(?:index|_[^/]*)\.\w+)$/i;
/** Extensions that say nothing about the format, of files that usually hold settings. */
const SETTINGS = /\.(?:conf|cfg|config|ini)$/i;
/** Files of package managers and tools: a name and a description do not make them a component. */
const OF_TOOLS =
  /(?:^|\/)(?:package(?:-lock)?|composer|deno|jsr|biome|tsconfig[^/]*|pnpm-[^/]*|(?:docker-)?compose[^/]*|[^/]*\.schema)\.\w+$/i;
/** So many directories with the same in them are a layout, not a coincidence. */
const SEVERAL = 3;
const MAX_FILES = 5000;
/** Components are written by people; a larger file is data of something else. */
const MAX_TEXT = 256 * 1024;

export interface Spec {
  files: string[];
  exclude?: string[];
  format?: DataFormat;
  entries?: string | false;
  edges?: Partial<Record<CustomEdgeType, string | string[]>>;
}
export type Entities = Partial<Record<EntityKind, Spec | Spec[]>>;

/** One line of the report: the patterns, and what is read through them. */
export interface Group extends Spec {
  kind: EntityKind;
  /** Components found with these patterns, by the parser that reads the harness later. */
  count: number;
  /** One of the files. */
  example: string;
}

/** Files of one extension that are left out for one reason. */
export interface LeftOut {
  reason: string;
  count: number;
  example: string;
}

export interface Analysis {
  /** Patterns are relative to it. */
  root: string;
  /** See `CustomSource.offered`. */
  offered?: true;
  entities: Entities;
  groups: Group[];
  /** What was found, before any correction. */
  rows: Row[];
  leftOut: LeftOut[];
}

/** The directory that holds all of these, `.` for the root of the repository. */
export function commonRoot(dirs: readonly string[]): string {
  const [first = ".", ...rest] = dirs;
  if (rest.length === 0) return first;
  const parts = first.split("/");
  let shared = parts.length;
  for (const dir of rest) {
    const other = dir.split("/");
    const differs = parts.findIndex((part, i) => part !== other[i]);
    shared = Math.min(shared, differs < 0 ? parts.length : differs);
  }
  return parts.slice(0, shared).join("/") || ".";
}

/** A file, as its place describes it; paths are relative to the root of the source. */
interface Placed {
  rel: string;
  /** The chosen directory it is in, `""` for the root of the source. */
  dir: string;
  /** The first directory on the way with a usual name, and what it says. */
  named?: { path: string; kind: EntityKind };
}

/** What a data file holds. */
interface Shape {
  kind: EntityKind;
  entries?: string | false;
}

const under = (dir: string, pattern: string): string =>
  dir === "" ? pattern : `${dir}/${pattern}`;
const isBelow = (path: string, dir: string): boolean => dir === "" || path.startsWith(`${dir}/`);

const isText = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";
const isLine = (value: unknown): boolean =>
  isText(value) || (Array.isArray(value) && value.length > 0 && value.every(isText));

/** A container of Docker Compose has a `command` as well. */
const looksLikeServer = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) &&
  !("image" in value || "build" in value || "event" in value) &&
  (isLine(value.command) || isText(value.url));

const looksLikeHook = (value: unknown): boolean =>
  isRecord(value) && isText(value.event) && isLine(value.command);

const valuesOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];

/** The entries of a list, or of a map with names as keys. */
const all = (value: unknown, fits: (item: unknown) => boolean): boolean => {
  const items = valuesOf(value);
  return items.length > 0 && items.every(fits);
};

const SERVER_LISTS = ["mcpServers", "mcp_servers", "servers", "mcp"];

/** Hooks under `hooks`: a list with events, or a map `event -> entries`. */
const hasHooks = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.some(looksLikeHook)
    : isRecord(value) &&
      Object.values(value).some((entry) =>
        (Array.isArray(entry) ? entry : [entry]).some(
          (item) =>
            isText(item) || (isRecord(item) && (isLine(item.command) || Array.isArray(item.hooks))),
        ),
      );

/** The lists and maps of components under the fields of a file, and one level deeper: `catalog.skills`. */
function listsIn(value: Record<string, unknown>): Shape[] {
  const shapes: Shape[] = [];
  const look = (name: string, held: unknown, path: string): boolean => {
    let kind: EntityKind | undefined;
    if (SERVER_LISTS.includes(name) && all(held, looksLikeServer)) kind = "mcpServer";
    else if (name === "hooks" ? hasHooks(held) : all(held, looksLikeHook)) kind = "hook";
    else if (Object.hasOwn(KIND_OF_DIR, name) && all(held, isRecord)) kind = KIND_OF_DIR[name];
    if (!kind) return false;
    const usual = path === "mcpServers" || path === "hooks";
    shapes.push({ kind, ...(usual ? {} : { entries: path }) });
    return true;
  };
  for (const [field, held] of Object.entries(value)) {
    if (look(field, held, field) || !isRecord(held)) continue;
    for (const [inner, deeper] of Object.entries(held)) look(inner, deeper, `${field}.${inner}`);
  }
  return shapes;
}

/** What the fields of a data file say it holds; nothing when they say nothing. */
function shapesOf(value: unknown, { rel, named }: Placed): Shape[] {
  const ofServers = /mcp|server/i.test(rel);
  if (looksLikeHook(value)) return [{ kind: "hook", entries: false }];
  // `command` alone is a field of many things.
  if (looksLikeServer(value) && (ofServers || Array.isArray(value.args)))
    return [{ kind: "mcpServer", entries: false }];
  if (!isRecord(value) && !Array.isArray(value)) return [];
  if (ofServers && isRecord(value) && all(value, looksLikeServer))
    return [{ kind: "mcpServer", entries: "." }];

  const shapes = isRecord(value) ? listsIn(value) : [];
  if (shapes.length > 0) return shapes;
  // One component in a file, where the name of the directory says which kind.
  const says = (item: unknown) =>
    isRecord(item) && ["name", "description", "prompt"].some((field) => isText(item[field]));
  if (named && ["agent", "skill", "command"].includes(named.kind) && says(value))
    return [{ kind: named.kind }];
  return [];
}

/** The value of a data file; `format` is set when the extension does not say it. */
function readValue(file: string, text: string): { value: unknown; format?: DataFormat } | null {
  if (dataFormat(file)) {
    const data = dataOf(file, text);
    return data && !data.problem ? { value: data.value } : null;
  }
  for (const format of ["json", "toml", "yaml"] as const) {
    const data = dataOf(file, text, format);
    if (!data || data.problem || typeof data.value !== "object" || data.value === null) continue;
    if (Object.keys(data.value).length > 0) return { value: data.value, format };
  }
  return null;
}

/** `*.md`, or with `.mdc` when there are such files. */
export const markdownPattern = (files: readonly string[]): string => {
  const mdc = files.filter((file) => /\.mdc$/i.test(file)).length;
  return mdc === 0 ? "*.md" : mdc === files.length ? "*.mdc" : "*.{md,mdc}";
};

/** The pattern that leaves out READMEs, written as the one that is there. */
const readmes = (found: string | undefined, prefix: string): string[] =>
  found ? [`${prefix}${posix.basename(found)}`] : [];

/** Specs of a kind; those that differ in their patterns only are one. */
export class Specs {
  readonly #all: { kind: EntityKind; spec: Spec }[] = [];

  add(kind: EntityKind, { files, exclude = [], ...how }: Spec): void {
    const same = this.#all.find(
      (at) => at.kind === kind && at.spec.format === how.format && at.spec.entries === how.entries,
    );
    const spec = same?.spec ?? { files: [], ...how };
    if (!same) this.#all.push({ kind, spec });
    spec.files = [...new Set([...spec.files, ...files])];
    const left = [...new Set([...(spec.exclude ?? []), ...exclude])];
    if (left.length > 0) spec.exclude = left;
  }

  /** Takes a pattern out of a spec, and the spec when nothing is left of it. */
  drop(spec: Spec, pattern: string): void {
    spec.files = spec.files.filter((files) => files !== pattern);
    if (spec.files.length === 0)
      this.#all.splice(
        this.#all.findIndex((at) => at.spec === spec),
        1,
      );
  }

  of(kind: EntityKind): Spec[] {
    return this.#all.filter((at) => at.kind === kind).map(({ spec }) => spec);
  }

  /** Shortens the patterns, once all are there. */
  collapse(everything: readonly string[]): void {
    for (const { spec } of this.#all) {
      spec.files = collapsed(spec.files, everything);
      if (spec.exclude) spec.exclude = collapsed(spec.exclude, everything);
    }
  }

  get entities(): Entities {
    const entities: Entities = {};
    for (const kind of ENTITY_KINDS) {
      const specs = this.of(kind);
      if (specs[0]) entities[kind] = specs.length === 1 ? specs[0] : specs;
    }
    return entities;
  }
}

function markdownSpecs(files: readonly Placed[], specs: Specs): void {
  const rest = new Map<string, Placed[]>();
  const groups = new Map<string, Placed[]>();
  for (const file of files) {
    const [map, key] = file.named ? [groups, file.named.path] : [rest, file.dir];
    map.set(key, [...(map.get(key) ?? []), file]);
  }
  const skillDirs: string[] = [];
  for (const [dir, placed] of groups) {
    const kind = (placed[0] as Placed & { named: { kind: EntityKind } }).named.kind;
    const inDir = placed.map(({ rel }) => rel);
    const depth = (rel: string) => (dir === "" ? rel : rel.slice(dir.length + 1)).split("/").length;
    const skills = kind === "skill" ? inDir.filter((rel) => SKILL_FILE.test(rel)) : [];
    if (kind === "skill") skillDirs.push(dir);
    if (skills.length > 0) specs.add(kind, { files: [under(dir, "**/SKILL.md")] });
    // Next to a SKILL.md are the files the skill refers to, not skills.
    const own = skills.length > 0 ? inDir.filter((rel) => depth(rel) === 1) : inDir;
    const components = own.filter((rel) => !README.test(rel) && !SKILL_FILE.test(rel));
    if (components.length === 0) continue;
    const prefix = under(dir, components.some((rel) => depth(rel) > 1) ? "**/" : "");
    const readme = own.find((rel) => README.test(rel));
    specs.add(kind, {
      files: [`${prefix}${markdownPattern(components)}`],
      exclude: readmes(readme, prefix),
    });
  }
  for (const [dir, placed] of rest) {
    const inDir = placed.map(({ rel }) => rel);
    if (inDir.some((rel) => SKILL_FILE.test(rel)))
      specs.add("skill", { files: [under(dir, "**/SKILL.md")] });
    const documents = inDir.filter((rel) => !README.test(rel) && !SKILL_FILE.test(rel));
    if (documents.length === 0) continue;
    const readme = files.find(({ rel }) => README.test(rel) && isBelow(rel, dir))?.rel;
    specs.add("document", {
      files: [under(dir, `**/${markdownPattern(documents)}`)],
      exclude: [
        ...skillDirs.filter((skills) => isBelow(skills, dir)).map((skills) => `${skills}/**`),
        ...readmes(readme, under(dir, "**/")),
      ],
    });
  }
}

/** Patterns that name these files and no other one: by extension where that is so, by name otherwise. */
function patternsOf(
  files: readonly string[],
  everything: readonly string[],
  one: boolean,
): string[] {
  const groups = new Map<string, string[]>();
  for (const file of files) {
    const dir = posix.dirname(file);
    const glob = `${dir === "." ? "" : `${dir}/`}*${posix.extname(file)}`;
    groups.set(glob, [...(groups.get(glob) ?? []), file]);
  }
  return [...groups].flatMap(([glob, inGlob]) => {
    const fits = picomatch(glob, { dot: true });
    const exact = everything.filter((file) => fits(file)).length === inGlob.length;
    // A single file with a list in it is that file; one component each means more may come.
    return exact && (one || inGlob.length > 1) ? [glob] : inGlob;
  });
}

/**
 * One pattern for the same place in several directories, such as the agents of
 * every plugin. Only where it takes no file that the patterns leave.
 */
function collapsed(patterns: readonly string[], everything: readonly string[]): string[] {
  const taken = (globs: readonly string[]) => {
    const fits = picomatch([...globs], { dot: true });
    return everything.filter((file) => fits(file)).length;
  };
  let result = [...patterns];
  const deepest = Math.max(0, ...patterns.map((pattern) => pattern.split("/").length - 1));
  for (let i = 0; i < deepest; i++) {
    const groups = new Map<string, string[]>();
    for (const pattern of result) {
      const parts = pattern.split("/");
      // The last part names files, and what is a pattern stays as it is.
      const plain = i < parts.length - 1 && !parts[i]?.includes("*");
      const wide = plain ? parts.with(i, "*").join("/") : pattern;
      groups.set(wide, [...(groups.get(wide) ?? []), pattern]);
    }
    result = [...groups].flatMap(([wide, narrow]) =>
      narrow.length >= SEVERAL && taken([wide]) === taken(narrow) ? [wide] : narrow,
    );
  }
  return result;
}

const EDGE_OF: Partial<Record<EntityKind, CustomEdgeType>> = {
  agent: "canDelegate",
  skill: "canInvoke",
  command: "canInvoke",
  mcpServer: "canUse",
  instruction: "references",
  document: "references",
};

/** Lists in the metadata that name other components, by the names that are found. */
function edgesOf(entities: readonly Entity[]): Map<EntityKind, NonNullable<Spec["edges"]>> {
  const targets = new Map<string, Set<CustomEdgeType>>();
  const byPath = new Map<string, CustomEdgeType>();
  for (const entity of entities) {
    const { kind, rel } = entity.entry;
    const edge = EDGE_OF[kind];
    if (!edge) continue;
    const keys = [
      nameOf(entity),
      ...(entity.place === undefined ? [rel, posix.basename(rel)] : []),
    ];
    for (const key of keys.map(normalizeKey))
      targets.set(key, (targets.get(key) ?? new Set()).add(edge));
    if (entity.place === undefined) byPath.set(rel, edge);
  }
  /** What a name or a path in the metadata of a file leads to. */
  const leadsTo = (name: string, from: string): Iterable<CustomEdgeType> => {
    const named = targets.get(normalizeKey(name));
    if (named) return named;
    const paths = [posix.join(posix.dirname(from), name), posix.normalize(name)];
    const edge = paths
      .flatMap((path) => [path, `${path}.md`, `${path}/SKILL.md`])
      .flatMap((path) => byPath.get(path) ?? [])[0];
    return edge ? [edge] : [];
  };
  /** kind, field -> how many names it has, and how many of them each edge could explain. */
  const fields = new Map<
    EntityKind,
    Map<string, { names: number; hits: Map<CustomEdgeType, number> }>
  >();
  for (const { entry, data } of entities) {
    if (!["agent", "skill", "command"].includes(entry.kind)) continue;
    for (const [field, value] of Object.entries(data)) {
      if (!Array.isArray(value) || field === "triggers") continue;
      const names = value.filter((item): item is string => isText(item));
      const ofKind = fields.get(entry.kind) ?? new Map();
      fields.set(entry.kind, ofKind);
      const at = ofKind.get(field) ?? { names: 0, hits: new Map() };
      ofKind.set(field, at);
      at.names += names.length;
      for (const name of names)
        for (const edge of leadsTo(name, entry.rel))
          at.hits.set(edge, (at.hits.get(edge) ?? 0) + 1);
    }
  }
  const edges = new Map<EntityKind, NonNullable<Spec["edges"]>>();
  for (const [kind, ofKind] of fields) {
    const found = new Map<CustomEdgeType, string[]>();
    for (const [field, { names, hits }] of ofKind) {
      const [best, second] = [...hits].sort((a, b) => b[1] - a[1]);
      // Half of the names have to lead somewhere, and to one kind of component only.
      if (!best || best[1] * 2 < names || second?.[1] === best[1]) continue;
      found.set(best[0], [...(found.get(best[0]) ?? []), field]);
    }
    if (found.size > 0)
      edges.set(
        kind,
        Object.fromEntries([...found].map(([edge, of]) => [edge, of.length === 1 ? of[0] : of])),
      );
  }
  return edges;
}

/**
 * Looks into directories of the repository. `dirs` are normalised, and none is
 * in another one; `only` limits the files, for the root of the repository.
 * `corrections` change the kinds of the rows, which stay as they were found.
 */
export async function analyse(
  repo: RepoRef,
  dirs: readonly string[],
  { only, corrections = {} }: { only?: readonly string[]; corrections?: Corrections } = {},
): Promise<Analysis | { cannot: string }> {
  const root = commonRoot(dirs);
  const base = root === "." ? "" : root;
  const relative = (path: string) => (base === "" ? path : path.slice(base.length + 1));
  const leftOut = new Map<string, LeftOut>();
  const leave = (rel: string, reason: string) => {
    const key = `${posix.extname(rel)}\u0000${reason}`;
    const at = leftOut.get(key);
    if (at) at.count++;
    else leftOut.set(key, { reason, count: 1, example: under(base, rel) });
  };

  const placed: Placed[] = [];
  for (const dir of dirs) {
    const inDir = only ?? (await walk(repo.root, dir === "." ? "" : dir, () => true));
    if (placed.length + inDir.length > MAX_FILES)
      return {
        cannot: `${dir} holds more than ${MAX_FILES} files; name the directories of the harness in it`,
      };
    for (const file of inDir) {
      const rel = relative(file);
      if (isTemplate(rel)) continue;
      if (await leavesRepo(repo.root, file)) {
        leave(rel, "a link out of the repository is not followed");
        continue;
      }
      const parts = file.split("/");
      // The chosen directory itself may have a usual name: `commands`.
      const start = dir === "." ? 0 : dir.split("/").length - 1;
      const at = parts.findIndex(
        (part, i) => i >= start && i < parts.length - 1 && Object.hasOwn(KIND_OF_DIR, part),
      );
      const path = parts.slice(0, at + 1).join("/");
      placed.push({
        rel,
        dir: dir === root ? "" : relative(dir),
        ...(at < 0
          ? {}
          : {
              named: {
                path: path === base ? "" : relative(path),
                kind: KIND_OF_DIR[parts[at] as string] as EntityKind,
              },
            }),
      });
    }
  }

  const specs = new Specs();
  markdownSpecs(
    placed.filter(({ rel }) => MARKDOWN.test(rel)),
    specs,
  );

  const everything = placed.map(({ rel }) => rel);
  const inside = (dirs: ReadonlySet<string>, rel: string): boolean => {
    for (let dir = posix.dirname(rel); dir !== "."; dir = posix.dirname(dir))
      if (dirs.has(dir)) return true;
    return false;
  };
  const skills = new Set(
    everything.filter((rel) => SKILL_FILE.test(rel)).map((rel) => posix.dirname(rel)),
  );
  /** Scripts next to commands in Markdown help them; they are none. */
  const written = new Set(
    everything
      .filter((rel) => MARKDOWN.test(rel) && !README.test(rel))
      .map((rel) => posix.dirname(rel)),
  );
  const texts = new Map<string, string>();
  const byShape = new Map<string, { shape: Shape; format?: DataFormat; files: string[] }>();
  const put = (rel: string, shape: Shape, format?: DataFormat) => {
    const key = `${shape.kind}\u0000${shape.entries ?? ""}\u0000${format ?? ""}`;
    const at = byShape.get(key) ?? { shape, ...(format ? { format } : {}), files: [] };
    at.files.push(rel);
    byShape.set(key, at);
  };
  for (const file of placed) {
    const { rel, named } = file;
    // What lies next to a SKILL.md belongs to the skill.
    if (MARKDOWN.test(rel) || inside(skills, rel)) continue;
    if (SCRIPT.test(rel)) {
      const direct = named?.kind === "command" && posix.dirname(rel) === (named.path || ".");
      if (direct && !NOT_A_COMMAND.test(rel) && !written.has(posix.dirname(rel)))
        put(rel, { kind: "command" });
      else leave(rel, "code is not read");
      continue;
    }
    if (!dataFormat(rel) && !SETTINGS.test(rel)) {
      leave(rel, "not a file with text or settings");
      continue;
    }
    if (OF_TOOLS.test(rel)) {
      leave(rel, "it belongs to another tool");
      continue;
    }
    if (/[\\[\](){}!*?+@]/.test(rel)) {
      leave(rel, "its name has characters of a pattern; add it by hand");
      continue;
    }
    const text = (await readText(repo.root, under(base, rel))) ?? "";
    if (text.length > MAX_TEXT) {
      leave(rel, "it is too large for a component");
      continue;
    }
    const data = readValue(rel, text.replace(/^\uFEFF/, ""));
    if (!data) {
      leave(rel, "it cannot be read as JSON, TOML or YAML");
      continue;
    }
    const shapes = shapesOf(data.value, file);
    if (shapes.length === 0) leave(rel, "its fields do not say what it is");
    texts.set(rel, text);
    for (const shape of shapes) put(rel, shape, data.format);
  }
  for (const { shape, format, files } of byShape.values())
    specs.add(shape.kind, {
      files: patternsOf(files, everything, typeof shape.entries !== "string" && !isList(shape)),
      ...(format ? { format } : {}),
      ...(shape.entries === undefined ? {} : { entries: shape.entries }),
    });

  specs.collapse(everything);

  // What is read in the end is asked of the parser, not of the guess above.
  const claim = () =>
    claimFiles(
      everything.map((rel) => under(base, rel)),
      CustomSource.parse({ adapter: "custom", id: "x", root, entities: specs.entities }),
    );
  const rows = rowsOf(specs, claim());
  const wrong = correct(specs, rows, corrections, claim);
  if (wrong) return wrong;
  const claimed = claim();
  const found: Entity[] = [];
  const groups: Group[] = [];
  for (const kind of ENTITY_KINDS)
    for (const spec of specs.of(kind)) {
      const ofSpec = claimed.filter((entry) => specOf(specs, entry) === spec);
      let count = 0;
      for (const entry of ofSpec) {
        const text = texts.get(entry.rel) ?? (await readText(repo.root, entry.file)) ?? "";
        const { entities: read } = readEntities(entry, text);
        found.push(...read);
        count += read.length;
      }
      groups.push({ kind, ...spec, count, example: ofSpec[0]?.file ?? "" });
    }
  const edges = edgesOf(found);
  for (const kind of ENTITY_KINDS) {
    const ofKind = edges.get(kind);
    if (!ofKind) continue;
    for (const spec of specs.of(kind)) spec.edges = ofKind;
    for (const group of groups) if (group.kind === kind) group.edges = ofKind;
  }
  return {
    root,
    entities: specs.entities,
    groups,
    rows: rows.map(({ spec: _spec, rels: _rels, ...row }) => row),
    leftOut: [...leftOut.values()],
  };
}

/** Hooks and MCP servers are read from a list unless `entries` says otherwise. */
const isList = ({ kind, entries }: Shape): boolean =>
  entries === undefined && (kind === "hook" || kind === "mcpServer");
