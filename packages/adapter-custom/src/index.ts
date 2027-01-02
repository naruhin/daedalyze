import { posix } from "node:path";
import {
  asString,
  asStringList,
  CONFIG_FILE,
  type DaedalyzeConfig,
  type Detection,
  defaultResolveContext,
  type ExtractedRule,
  type HarnessAdapter,
  isOutsideRepo,
  type LayerSet,
  missingHookScripts,
  nodeId,
  normalizeHookEvent,
  type RepoRef,
  type RuleOptions,
  readConfig,
  readText,
  ruleNodes,
  rulesOf,
  sortIR,
} from "@daedalyze/adapter-kit";
import {
  type Edge,
  type HarnessIR,
  HookEvent,
  type HookNode,
  IR_SCHEMA_VERSION,
  type IRNode,
  type NodeKind,
} from "@daedalyze/ir";
import picomatch from "picomatch";
import {
  type CustomEdgeType,
  type CustomSource,
  customSources,
  ENTITY_KINDS,
  type LiftedField,
} from "./config.ts";
import { dataOf, fieldAt, yamlData } from "./data.ts";
import { diagnose } from "./diagnose.ts";
import { type Entity, lifted, nameOf, readEntities, skillDir } from "./entities.ts";
import {
  type Claimed,
  collectFiles,
  inHome,
  isClosed,
  isRead,
  readSource,
  rootOf,
} from "./files.ts";
import { MENTION_FIELDS, normalizeKey } from "./mentions.ts";
import { write } from "./write.ts";

export type { Analysis, Group, LeftOut } from "./analyse.ts";
export * from "./config.ts";
export { analyseDirectories, type Directories, harnessDirectories } from "./describe.ts";
export { describeCommand, usedByPlaces } from "./diagnose.ts";
export type { Corrections, Row } from "./rows.ts";

const ADAPTER_ID = "custom";

/**
 * Builds IR from a vendor-neutral layout (agents, skills, policies and
 * knowledge files in a directory such as `.ai/`) described by `custom`
 * entries of `.daedalyze/config.yaml`. Each entry becomes its own
 * vendor, named by the entry's `id`.
 *
 * Nodes are `load: "instructed"`: no harness loads these files by itself, a
 * vendor instruction tells the model to read them. Run `linkReferences` on the
 * merged IR to connect those instructions. Hooks and MCP servers are `never`:
 * they are not text to read, and only the vendor files made from them take effect.
 */
export const adapter: HarnessAdapter = {
  id: ADAPTER_ID,
  upstream: "*",
  capabilities: {
    instructionLoad: "unknown",
    hooks: "declarative",
    traceImport: false,
    headlessRun: false,
    mcpMock: false,
    // Only the description of a directory and names in references; see write.ts.
    write: true,
  },
  detect,
  parse,
  async diagnose(repo, layers = ["project"]) {
    const gaps = await diagnose(repo, layers);
    const roots = new Map(
      customSources(await readConfig(repo.root)).map((source) => [source.id, rootOf(source)]),
    );
    // A hook of the home directory runs no script of the repository.
    const nodes = (await parse(repo, layers)).nodes.filter((n) => !isOutsideRepo(n.source.file));
    // Nothing says where the hooks of an own layout run.
    const from = ({ vendor, source }: HookNode) => {
      const dir = posix.dirname(source.file);
      return ["", roots.get(vendor) ?? "", dir === "." ? "" : dir];
    };
    return [...gaps, ...(await missingHookScripts(repo, nodes, { from }))];
  },
  write,
  resolveContext: defaultResolveContext,
};

/**
 * Directories of the repository that the sources describe, `""` for all of it; not those in the home directory.
 * In all of it the IDEs watch the usual extensions only, so directories with files of another one are named too.
 */
export const sourceRoots = (config: DaedalyzeConfig): string[] => [
  ...new Set(
    customSources(config)
      .filter((source) => !inHome(source))
      .flatMap((source) => {
        const root = rootOf(source);
        return root === "" ? [root, ...formatted(source)] : [root];
      }),
  ),
];

/** The directories, or files, that hold what `format` says how to read. */
const formatted = ({ entities }: CustomSource): string[] =>
  ENTITY_KINDS.flatMap((kind) => entities[kind] ?? [])
    .filter((spec) => spec.format !== undefined)
    .flatMap((spec) => spec.files.map((glob) => posix.normalize(picomatch.scan(glob).base || ".")))
    .filter((base) => base !== ".");

async function detect(repo: RepoRef, layers: LayerSet = ["project"]): Promise<Detection | null> {
  if ((await readText(repo.root, CONFIG_FILE)) === null) return null;
  for (const source of customSources(await readConfig(repo.root))) {
    if (isRead(source, layers) && (await collectFiles(repo, source)).length > 0) {
      return { vendor: ADAPTER_ID, files: [CONFIG_FILE] };
    }
  }
  return null;
}

async function parse(repo: RepoRef, layers: LayerSet = ["project"]): Promise<HarnessIR> {
  const config = await readConfig(repo.root);
  const nodes: IRNode[] = [];
  const edges: Edge[] = [];
  const vendors: string[] = [];
  for (const source of customSources(config)) {
    if (!isRead(source, layers)) continue;
    const part = await parseSource(repo, source, config.rules);
    vendors.push(source.id);
    nodes.push(...part.nodes);
    edges.push(...part.edges);
  }
  return sortIR({ schemaVersion: IR_SCHEMA_VERSION, vendors, nodes, edges });
}

/** One entry of an edge list: how to report it, and the names or paths to look it up by. */
interface Mention {
  label: string;
  keys: string[];
}

/** Entries are strings or objects such as `{ name: x }`. Others stay visible as unresolved. */
function mentionsOf(value: unknown): Mention[] {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value)
    ? value
    : typeof value === "object"
      ? [value]
      : (asStringList(value) ?? []);
  return list.flatMap((item: unknown): Mention[] => {
    if (item === null) return [];
    if (typeof item === "string") {
      const text = item.trim();
      return text === "" ? [] : [{ label: text, keys: [text] }];
    }
    if (typeof item !== "object") return [{ label: String(item), keys: [String(item)] }];
    const record = item as Record<string, unknown>;
    const keys = MENTION_FIELDS.flatMap((field) => asString(record[field]) ?? []);
    return [{ label: keys[0] ?? JSON.stringify(item), keys }];
  });
}

/** Files a written path may mean: from the file's directory, the source root, the repository. */
function pathCandidates(written: string, fromDir: string, root: string): string[] {
  const path = written.replace(/[#?].*$/, "").replace(/\/$/, "");
  if (path === "") return [];
  return [fromDir, root, ""].flatMap((base) => {
    const full = posix.normalize(posix.join(base, path));
    return [full, `${full}.md`, `${full}/SKILL.md`];
  });
}

/** Kinds an edge type may point at. */
const TARGET_KINDS: Record<CustomEdgeType, readonly NodeKind[]> = {
  canInvoke: ["skill", "command"],
  canDelegate: ["agent"],
  canUse: ["tool", "mcpServer"],
  references: ["agent", "skill", "command", "instruction", "document"],
};

interface Parsed {
  entity: Entity;
  name: string;
  node: IRNode;
}

async function parseSource(
  repo: RepoRef,
  source: CustomSource,
  ruleOptions: RuleOptions,
): Promise<{ nodes: IRNode[]; edges: Edge[] }> {
  const vendor = source.id;
  const root = rootOf(source);
  const items: { entity: Entity; name: string }[] = [];

  for (const entry of await collectFiles(repo, source)) {
    const text = (await readSource(repo, entry.file)) ?? "";
    for (const entity of readEntities(entry, text).entities) {
      items.push({ entity, name: nameOf(entity) });
    }
  }

  // Entities of one kind with the same name are told apart by their path.
  const seen = new Map<string, number>();
  const keyOf = (item: (typeof items)[number]) => `${item.entity.entry.kind}\u0000${item.name}`;
  for (const item of items) seen.set(keyOf(item), (seen.get(keyOf(item)) ?? 0) + 1);
  const used = new Set<string>();
  for (const item of items) {
    if ((seen.get(keyOf(item)) ?? 0) > 1) {
      const path = item.entity.entry.rel.replace(/\.[^./]+$/, "");
      item.name = item.entity.place === undefined ? path : `${path}/${item.name}`;
    }
    // Still the same: twice in one file, or files that differ in the extension only.
    const wanted = item.name;
    for (let n = 2; used.has(keyOf(item)); n++) item.name = `${wanted}#${n}`;
    used.add(keyOf(item));
  }

  const nodes: IRNode[] = [];
  const edges: Edge[] = [];
  const parsed: Parsed[] = [];
  const byFile = new Map<string, IRNode[]>();

  for (const { entity, name } of items) {
    const node = buildNode(vendor, inHome(source) ? "user" : "project", entity, name);
    nodes.push(node);
    parsed.push({ entity, name, node });
    byFile.set(entity.entry.file, [...(byFile.get(entity.entry.file) ?? []), node]);

    if (node.kind === "instruction") {
      const rules = rulesOf(node, entity.body, entity.bodyStartLine, ruleOptions);
      nodes.push(...rules.nodes);
      edges.push(...rules.edges);
    }
    const rulesField = entity.entry.spec.rules;
    if (rulesField) {
      const rules = ruleNodes(node, declaredRules(entity, rulesField));
      nodes.push(...rules.nodes);
      edges.push(...rules.edges);
    }
  }

  // Name -> node lookup: node name, file name, path, and index short names.
  const lookup = new Map<string, Set<IRNode>>();
  const remember = (key: string, node: IRNode): void => {
    const k = normalizeKey(key);
    if (k === "") return;
    lookup.set(k, (lookup.get(k) ?? new Set()).add(node));
  };
  for (const { entity, name, node } of parsed) {
    remember(name, node);
    // An entry of a list or map is not what the path of its file names.
    if (entity.place !== undefined) continue;
    const { entry } = entity;
    remember(posix.basename(entry.rel), node);
    remember(entry.rel, node);
    const dir = skillDir(entry);
    if (dir) {
      remember(posix.basename(dir), node);
      remember(posix.dirname(entry.rel), node);
    }
  }
  for (const [short, path] of await indexEntries(repo, source)) {
    const rel = path.replace(/^\.\//, "");
    const found = byFile.get(root === "" ? rel : `${root}/${rel}`) ?? byFile.get(rel) ?? [];
    if (found.length === 1 && found[0]) remember(short, found[0]);
  }

  for (const { entity, node } of parsed) {
    const { entry } = entity;
    const unresolved: Record<string, string[]> = {};
    const unresolvedKinds: Record<string, NodeKind[]> = {};
    for (const [type, fieldOrFields] of Object.entries(entry.spec.edges) as [
      CustomEdgeType,
      string | string[],
    ][]) {
      const fields = Array.isArray(fieldOrFields) ? fieldOrFields : [fieldOrFields];
      for (const field of fields) {
        const fits = (target: IRNode | undefined): target is IRNode =>
          target !== undefined && TARGET_KINDS[type].includes(target.kind) && target.id !== node.id;
        const find = (key: string): IRNode | undefined => {
          const named = [...(lookup.get(normalizeKey(key)) ?? [])].filter(fits);
          if (named.length === 1) return named[0];
          return pathCandidates(key, posix.dirname(entry.file), root)
            .map((path) => (byFile.get(path) ?? []).filter(fits))
            .find((found) => found.length === 1)?.[0];
        };
        for (const { label, keys } of mentionsOf(fieldAt(entity.data, field)?.value)) {
          const target = keys.map(find).find((found) => found !== undefined);
          if (target) {
            edges.push({ type, from: node.id, to: target.id });
          } else {
            unresolved[field] = [...(unresolved[field] ?? []), label];
            unresolvedKinds[field] = [
              ...new Set([...(unresolvedKinds[field] ?? []), ...TARGET_KINDS[type]]),
            ];
          }
        }
      }
    }
    if (Object.keys(unresolved).length > 0) node.ext = { ...node.ext, unresolved, unresolvedKinds };
  }

  return { nodes, edges: dedupe(edges) };
}

/** `preToolUse`, `pre_tool_use` and `PreToolUse` are the same event. */
function hookEvent(raw: string): HookEvent {
  const kebab = raw
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .replace(/[_\s]+/g, "-")
    .toLowerCase();
  const known = HookEvent.safeParse(kebab);
  return known.success ? known.data : normalizeHookEvent(raw);
}

function buildNode(
  vendor: string,
  layer: "project" | "user",
  entity: Entity,
  name: string,
): IRNode {
  const { entry, data } = entity;
  const field = (ir: LiftedField): unknown => lifted(entity, ir);
  const base = {
    id: nodeId(vendor, entry.kind, layer, name),
    name,
    vendor,
    layer,
    source: { file: entry.file, range: entity.range },
    load: "instructed" as const,
    raw: data,
    ...(entity.precise ? {} : { ext: { rangePrecision: "file" } }),
  };
  const description = asString(field("description"));

  switch (entry.kind) {
    case "agent": {
      const tools = asStringList(field("tools"));
      const model = asString(field("model"));
      const status = asString(field("status"));
      const known = status === "active" || status === "proposed" || status === "deprecated";
      return {
        ...base,
        kind: "agent",
        ...(description ? { description } : {}),
        ...(tools ? { tools } : {}),
        ...(model ? { model } : {}),
        ...(known ? { status } : {}),
        ...(status && !known ? { ext: { ...base.ext, unknownStatus: status } } : {}),
      };
    }
    case "skill": {
      const triggers = asStringList(field("triggers"));
      return {
        ...base,
        kind: "skill",
        ...(description ? { description } : {}),
        ...(triggers ? { triggers } : {}),
      };
    }
    case "command":
      return { ...base, kind: "command", ...(description ? { description } : {}) };
    case "instruction":
      return { ...base, kind: "instruction" };
    case "document":
      return {
        ...base,
        kind: "document",
        ...(entry.spec.docKind ? { docKind: entry.spec.docKind } : {}),
      };
    case "hook": {
      const command = asString(field("command"));
      const rawEvent = entity.event ?? "unknown";
      return {
        ...base,
        kind: "hook",
        load: "never",
        event: hookEvent(rawEvent),
        rawEvent,
        ...(entity.matcher === undefined ? {} : { matcher: entity.matcher }),
        handler: command ? { type: "command", command } : { type: "opaque" },
      };
    }
    case "mcpServer": {
      // Some write the whole command line as one list.
      const line = field("command");
      const [command, ...rest] = Array.isArray(line)
        ? (asStringList(line) ?? [])
        : [asString(line)];
      const args = [...rest, ...(asStringList(field("args")) ?? [])].filter((a) => a !== undefined);
      const url = asString(field("url"));
      const remote = data.type === "sse" || data.transport === "sse" ? "sse" : "http";
      return {
        ...base,
        kind: "mcpServer",
        load: "never",
        transport: command ? "stdio" : url ? remote : "unknown",
        ...(command ? { command } : {}),
        ...(args.length > 0 ? { args } : {}),
        ...(url ? { url } : {}),
      };
    }
  }
}

/** Strings of a declared list, each with the line it is written on. */
function declaredRules(entity: Entity, field: string): ExtractedRule[] {
  const found = fieldAt(entity.data, field);
  const fallback: [number, number] =
    entity.bodyStartLine > 1 ? [1, entity.bodyStartLine - 1] : entity.range;
  return (asStringList(found?.value) ?? []).map((text, index) => ({
    text,
    range: (found && entity.locate([...found.path, index])) ?? fallback,
    confidence: "high" as const,
    signal: `declared:${field}`,
  }));
}

/** Short name -> path pairs from the optional index manifest. */
async function indexEntries(repo: RepoRef, source: CustomSource): Promise<[string, string][]> {
  if (!source.index) return [];
  const root = rootOf(source);
  const file = root === "" ? source.index.file : `${root}/${source.index.file}`;
  if (await isClosed(repo, file)) return [];
  const text = await readSource(repo, file);
  if (text === null) return [];
  const data = dataOf(file, text) ?? yamlData(text);
  const entries = fieldAt(data.value, source.index.entries)?.value;
  const pathField = source.index.pathField;
  const pathOf = (value: unknown): string | undefined =>
    typeof value === "string"
      ? value
      : value && typeof value === "object"
        ? asString((value as Record<string, unknown>)[pathField])
        : undefined;

  const pairs: [string, string][] = [];
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const short = asString(record.name) ?? asString(record.id) ?? asString(record.key);
      const path = pathOf(entry);
      if (short && path) pairs.push([short, path]);
    }
  } else if (entries && typeof entries === "object") {
    for (const [short, value] of Object.entries(entries as Record<string, unknown>)) {
      const path = pathOf(value);
      if (path) pairs.push([short, path]);
    }
  }
  return pairs;
}

function dedupe(edges: Edge[]): Edge[] {
  const seen = new Set<string>();
  return edges.filter((edge) => {
    const key = `${edge.type}\u0000${edge.from}\u0000${edge.to}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export default adapter;
