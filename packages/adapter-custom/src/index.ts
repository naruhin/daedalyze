import { posix } from "node:path";
import {
  asString,
  asStringList,
  CONFIG_FILE,
  ConfigError,
  countLines,
  type Detection,
  defaultResolveContext,
  type ExtractedRule,
  type HarnessAdapter,
  type LayerSet,
  leavesRepo,
  lineAt,
  nodeId,
  parseFrontmatter,
  type RepoRef,
  type RuleOptions,
  readConfig,
  readText,
  ruleNodes,
  rulesOf,
  sortIR,
  walkLinked,
} from "@daedalyze/adapter-kit";
import {
  type Edge,
  type HarnessIR,
  IR_SCHEMA_VERSION,
  type IRNode,
  type NodeKind,
} from "@daedalyze/ir";
import picomatch from "picomatch";
import { isScalar, isSeq, parseDocument, parse as parseYaml } from "yaml";
import {
  type CustomEdgeType,
  type CustomSource,
  customSources,
  ENTITY_KINDS,
  type EntityKind,
  type EntitySpec,
  type LiftedField,
} from "./config.ts";

export * from "./config.ts";

const ADAPTER_ID = "custom";

/**
 * Builds IR from a vendor-neutral layout (agents, skills, policies and
 * knowledge files in a directory such as `.ai/`) described by `custom`
 * entries of `.daedalyze/config.yaml`. Each entry becomes its own
 * vendor, named by the entry's `id`.
 *
 * Every node is `load: "instructed"`: no harness loads these files by
 * itself, a vendor instruction tells the model to read them. Run
 * `linkReferences` on the merged IR to connect those instructions.
 */
export const adapter: HarnessAdapter = {
  id: ADAPTER_ID,
  upstream: "*",
  capabilities: {
    instructionLoad: "unknown",
    hooks: "none",
    traceImport: false,
    headlessRun: false,
    mcpMock: false,
    write: false,
  },
  detect,
  parse,
  resolveContext: defaultResolveContext,
};

async function detect(repo: RepoRef): Promise<Detection | null> {
  if ((await readText(repo.root, CONFIG_FILE)) === null) return null;
  for (const source of customSources(await readConfig(repo.root))) {
    if ((await collectFiles(repo, source)).length > 0) {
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
  if (layers.includes("project")) {
    for (const source of customSources(config)) {
      const part = await parseSource(repo, source, config.rules);
      vendors.push(source.id);
      nodes.push(...part.nodes);
      edges.push(...part.edges);
    }
  }
  return sortIR({ schemaVersion: IR_SCHEMA_VERSION, vendors, nodes, edges });
}

interface Claimed {
  kind: EntityKind;
  spec: EntitySpec;
  /** Repo-relative path. */
  file: string;
  /** Path relative to the source root. */
  rel: string;
}

const rootOf = (source: CustomSource): string =>
  posix
    .normalize(source.root)
    .replace(/^\.\/?$/, "")
    .replace(/\/$/, "");

/** Template files (`{{name}}.md`, `_templates/`) describe entities, they are not entities. */
const isTemplate = (rel: string): boolean =>
  rel.split("/").some((segment) => segment.includes("{{") || segment === "_templates");

/** Files of a source, each claimed by the first kind and spec whose globs match it. */
async function collectFiles(repo: RepoRef, source: CustomSource): Promise<Claimed[]> {
  const root = rootOf(source);
  if (await leavesRepo(repo.root, root)) {
    throw new ConfigError(
      CONFIG_FILE,
      `root "${source.root}" of custom source "${source.id}" leads outside the repository`,
    );
  }
  const all = await walkLinked(repo.root, root);
  const claimed = new Map<string, Claimed>();
  for (const kind of ENTITY_KINDS) {
    for (const spec of source.entities[kind] ?? []) {
      const include = picomatch(spec.files, { dot: true });
      const exclude = spec.exclude.length > 0 ? picomatch(spec.exclude, { dot: true }) : null;
      for (const file of all) {
        const rel = root === "" ? file : file.slice(root.length + 1);
        if (claimed.has(file) || isTemplate(rel)) continue;
        if (include(rel) && !exclude?.(rel)) claimed.set(file, { kind, spec, file, rel });
      }
    }
  }
  return [...claimed.values()].sort((a, b) => a.file.localeCompare(b.file, "en"));
}

/** `coding_standards`, `Coding-Standards` and `coding-standards.md` compare equal. */
const normalizeKey = (value: string): string =>
  value.trim().toLowerCase().replace(/^\.\//, "").replace(/\.md$/, "").replace(/_/g, "-");

/** A skill kept as `<name>/SKILL.md` is known by its directory. */
const skillDir = (entry: Claimed): string | undefined => {
  const dir = posix.dirname(entry.file);
  return entry.kind === "skill" && /^skill\.md$/i.test(posix.basename(entry.file)) && dir !== "."
    ? dir
    : undefined;
};

const defaultName = (entry: Claimed): string => {
  const dir = skillDir(entry);
  return dir ? posix.basename(dir) : posix.basename(entry.rel, posix.extname(entry.rel));
};

/** One entry of an edge list: how to report it, and the names or paths to look it up by. */
interface Mention {
  label: string;
  keys: string[];
}

const MENTION_FIELDS = ["name", "id", "key", "path", "file"] as const;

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
  canUse: ["tool"],
  references: ["agent", "skill", "command", "instruction", "document"],
};

interface Parsed {
  entry: Claimed;
  text: string;
  data: Record<string, unknown>;
  yaml: string;
  body: string;
  bodyStartLine: number;
  name: string;
}

async function parseSource(
  repo: RepoRef,
  source: CustomSource,
  ruleOptions: RuleOptions,
): Promise<{ nodes: IRNode[]; edges: Edge[] }> {
  const vendor = source.id;
  const root = rootOf(source);
  const parsed: Parsed[] = [];

  for (const entry of await collectFiles(repo, source)) {
    // Some editors save a byte order mark, which would hide the frontmatter fence.
    const text = ((await readText(repo.root, entry.file)) ?? "").replace(/^\uFEFF/, "");
    const { data, yaml, body, bodyStartLine } = parseFrontmatter(text);
    const name = asString(data[entry.spec.fields.name ?? "name"]) ?? defaultName(entry);
    parsed.push({ entry, text, data, yaml, body, bodyStartLine, name });
  }

  // Two files of one kind with the same name are told apart by their path.
  const seen = new Map<string, number>();
  for (const item of parsed) {
    const key = `${item.entry.kind}\u0000${item.name}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  for (const item of parsed) {
    if ((seen.get(`${item.entry.kind}\u0000${item.name}`) ?? 0) > 1) {
      item.name = item.entry.rel.replace(/\.[^./]+$/, "");
    }
  }

  const nodes: IRNode[] = [];
  const edges: Edge[] = [];
  const byFile = new Map<string, IRNode>();

  for (const item of parsed) {
    const node = buildNode(vendor, item);
    nodes.push(node);
    byFile.set(item.entry.file, node);

    if (node.kind === "instruction") {
      const rules = rulesOf(node, item.body, item.bodyStartLine, ruleOptions);
      nodes.push(...rules.nodes);
      edges.push(...rules.edges);
    }
    const rulesField = item.entry.spec.rules;
    if (rulesField) {
      const declared = declaredRules(item, rulesField);
      const rules = ruleNodes(node, declared);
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
  for (const item of parsed) {
    const node = byFile.get(item.entry.file);
    if (!node) continue;
    remember(item.name, node);
    remember(posix.basename(item.entry.rel), node);
    remember(item.entry.rel, node);
    const dir = skillDir(item.entry);
    if (dir) {
      remember(posix.basename(dir), node);
      remember(posix.dirname(item.entry.rel), node);
    }
  }
  for (const [short, path] of await indexEntries(repo, source)) {
    const rel = path.replace(/^\.\//, "");
    const node =
      byFile.get(root === "" ? rel : `${root}/${rel}`) ??
      byFile.get(rel) ??
      (root !== "" && rel.startsWith(`${root}/`) ? byFile.get(rel) : undefined);
    if (node) remember(short, node);
  }

  for (const item of parsed) {
    const node = byFile.get(item.entry.file);
    if (!node) continue;
    const unresolved: Record<string, string[]> = {};
    for (const [type, fieldOrFields] of Object.entries(item.entry.spec.edges) as [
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
          return pathCandidates(key, posix.dirname(item.entry.file), root)
            .map((path) => byFile.get(path))
            .find(fits);
        };
        for (const { label, keys } of mentionsOf(item.data[field])) {
          const target = keys.map(find).find((found) => found !== undefined);
          if (target) {
            edges.push({ type, from: node.id, to: target.id });
          } else {
            unresolved[field] = [...(unresolved[field] ?? []), label];
          }
        }
      }
    }
    if (Object.keys(unresolved).length > 0) node.ext = { ...node.ext, unresolved };
  }

  return { nodes, edges: dedupe(edges) };
}

function buildNode(vendor: string, item: Parsed): IRNode {
  const { entry, data, text, name } = item;
  const field = (ir: LiftedField): unknown => data[entry.spec.fields[ir] ?? ir];
  const base = {
    id: nodeId(vendor, entry.kind, "project", name),
    name,
    vendor,
    layer: "project" as const,
    source: { file: entry.file, range: [1, countLines(text)] as [number, number] },
    load: "instructed" as const,
    raw: data,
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
        ...(status && !known ? { ext: { unknownStatus: status } } : {}),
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
  }
}

/** Strings of a frontmatter list, each with the line it is written on. */
function declaredRules(item: Parsed, field: string): ExtractedRule[] {
  const values = asStringList(item.data[field]) ?? [];
  if (values.length === 0) return [];
  const fallback: [number, number] = [1, Math.max(1, item.bodyStartLine - 1)];
  const ranges: [number, number][] = [];
  try {
    const seq = parseDocument(item.yaml).get(field, true);
    if (isSeq(seq)) {
      for (const node of seq.items) {
        const range = isScalar(node) ? node.range : undefined;
        // The YAML text starts on line 2 of the file, after the opening fence.
        ranges.push(
          range
            ? [
                1 + lineAt(item.yaml, range[0]),
                1 + lineAt(item.yaml, Math.max(range[0], range[1] - 1)),
              ]
            : fallback,
        );
      }
    }
  } catch {
    // Positions are a nicety; the rules themselves come from the parsed data.
  }
  return values.map((text, index) => ({
    text,
    range: ranges[index] ?? fallback,
    confidence: "high" as const,
    signal: `declared:${field}`,
  }));
}

/** Short name -> path pairs from the optional index manifest. */
async function indexEntries(repo: RepoRef, source: CustomSource): Promise<[string, string][]> {
  if (!source.index) return [];
  const root = rootOf(source);
  const file = root === "" ? source.index.file : `${root}/${source.index.file}`;
  if (await leavesRepo(repo.root, file)) return [];
  const text = await readText(repo.root, file);
  if (text === null) return [];
  let data: unknown;
  try {
    data = parseYaml(text);
  } catch {
    return [];
  }
  if (!data || typeof data !== "object") return [];
  const entries = (data as Record<string, unknown>)[source.index.entries];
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
