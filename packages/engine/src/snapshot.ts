import { isOutsideRepo, type RepoRef } from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode, LoadMode } from "@daedalyze/ir";
import { z } from "zod";
import { nodeText, SourceReader } from "./content.ts";
import { digest, lf } from "./digest.ts";
import { isSecretName, secretShape } from "./secrets.ts";
import type { TokenCounter } from "./tokens.ts";

/**
 * What one machine loads in a repository, as a file for a colleague: "the agent
 * follows the rule for me, but not for you". It holds ids, sizes and digests;
 * no text, no value of a setting and no path of the machine.
 */

export const SNAPSHOT_FORMAT = "daedalyze-snapshot";
/** A file of a newer version is refused: its digests may be of something else. */
export const SNAPSHOT_VERSION = 1;

export interface SnapshotComponent {
  /** That of the IR; with a number for a name when personal names are hidden. */
  id: string;
  /** Not in the repository for everyone: of the user, of a plugin at home, or of local settings. */
  personal?: true;
  /** Its file is outside the repository, so it is read only with `--user`. */
  outside?: true;
  hidden?: true;
  load: LoadMode;
  /** Local estimate; absent when it has no text of its own. */
  tokens?: number;
  /** Digest of its text, with `\n` for every line ending. */
  text?: string;
  /** Digest of its settings, without values that are or may be secret. */
  settings: string;
  /** Of a plugin. */
  version?: string;
  /** Why it is not in the session although its file is there: `disabled`, `overridden`. */
  notLoaded?: string;
  overriddenBy?: string;
}

/** The version a vendor CLI had in the newest session that was imported here. */
export interface SeenVersion {
  version: string;
  /** Day of that session. */
  seen: string;
}

export interface ChangedFile {
  file: string;
  digest: string;
}

export interface Snapshot {
  createdAt: string;
  /** Version of Daedalyze. */
  tool: string;
  /** `process.platform`. */
  os: string;
  /** Directory the CLI is started in, relative to the repository; `""` is its root. */
  launch: string;
  /** Whether the user and managed layers were read. */
  user: boolean;
  /** `null` without git, or before the first commit. */
  commit: string | null;
  /** Files of the harness that are not as in that commit, with a digest of what is in them. */
  changed: ChangedFile[];
  /** Vendors the repository is set up for; `null`: no imported session tells the version. */
  vendors: Record<string, SeenVersion | null>;
  components: SnapshotComponent[];
}

// ---------- making one ----------

/** Of these only the names count: the values are secrets, or differ from person to person. */
const NAMES_ONLY = new Set(["env", "headers", "http_headers", "env_http_headers"]);

/** `--api-key X`, `?token=X`, `API_KEY=X` and `//user:X@` in a command or an address. */
const SECRET_IN_TEXT =
  /(-[\w-]{0,40}(?:key|token|secret|password|passwd|auth)\s+["']?|(?:key|token|secret|password|passwd|auth)["']?(?:=|:\s*)["']?|:\/\/[^\s/@]{0,200}:)[^\s&"'@]+/gi;

/** Settings in one form, whatever the order of their keys, without what is or may be secret. */
function canonical(value: unknown, clean: (text: string) => string, key = ""): unknown {
  if (typeof value === "string")
    return isSecretName(key) || secretShape(value)
      ? "***"
      : clean(lf(value).replace(SECRET_IN_TEXT, "$1***"));
  if (Array.isArray(value))
    // The value of an option is the next word: `["--api-key", "X"]`.
    return value.map((item, i) => {
      const before: unknown = value[i - 1];
      const option = typeof before === "string" && before.startsWith("-") ? before : "";
      return canonical(item, clean, option);
    });
  if (!value || typeof value !== "object") return value;
  if (NAMES_ONLY.has(key)) return Object.keys(value).sort();
  return Object.entries(value)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, item]) => [name, canonical(item, clean, name)]);
}

/** A digest of the settings of a component, without values that are or may be secret. */
export function settingsOf(node: IRNode, clean: (text: string) => string): string {
  const { raw } = node;
  const settings = node.kind === "hook" ? { event: node.rawEvent, on: node.matcher, raw } : { raw };
  return digest(JSON.stringify(canonical(settings, clean)));
}

/**
 * Writes `.` and `~` for the repository and the home directory, however they are spelled, and
 * the usual path in the home for a directory a vendor keeps elsewhere.
 */
export function withoutPlaces(
  root: string,
  home: string,
  moved: RepoRef["movedHome"] = {},
): (text: string) => string {
  const spelled = (dir: string) => {
    const parts = dir.split(/[\\/]+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return parts.join("[\\\\/]+").replace(/(?:\[\\\\\/\]\+)+$/, "");
  };
  const place = (dir: string, sign: string): ((text: string) => string) => {
    const pattern = spelled(dir);
    if (pattern === "") return (text) => text;
    const re = new RegExp(
      `(?<![\\w.~-])${pattern}(?![\\w.-])`,
      /^[A-Za-z]:/.test(dir) ? "gi" : "g",
    );
    return (text) => text.replace(re, sign);
  };
  // The repository is often below the home directory, so it goes first.
  const places = [
    place(root, "."),
    // The longest first: one of them may be in another.
    ...Object.entries(moved)
      .sort(([, a], [, b]) => b.path.length - a.path.length)
      .map(([name, { path }]) => place(path, `~/${name}`)),
    place(home, "~"),
  ];
  return (text) => places.reduce((out, clean) => clean(out), text);
}

/**
 * The components of a harness as a snapshot has them, and a digest of what is
 * in each file that everyone gets with the repository.
 */
export async function snapshotComponents(
  ir: HarnessIR,
  repo: RepoRef,
  home: string,
  counter: TokenCounter,
): Promise<{ components: SnapshotComponent[]; files: Map<string, string> }> {
  const reader = new SourceReader(repo);
  const clean = withoutPlaces(repo.root, home, repo.movedHome);
  const instructions = new Set(
    ir.nodes.filter((n) => n.kind === "instruction").map((n) => `${n.vendor}\0${n.source.file}`),
  );
  const above = new Map(
    ir.edges.flatMap((edge) => (edge.type === "overrides" ? [[edge.to, edge.from]] : [])),
  );
  const nodes = ir.nodes.filter(
    (n) =>
      n.kind !== "tool" &&
      // The pattern of one can hold a whole command with a key in it.
      n.kind !== "permission" &&
      // A rule is part of the instruction it stands in.
      !(n.kind === "rule" && instructions.has(`${n.vendor}\0${n.source.file}`)),
  );
  const components = await Promise.all(
    nodes.map(async (node): Promise<SnapshotComponent> => {
      const read = await nodeText(node, "full", reader);
      const text = read === null ? null : lf(read);
      const { notLoaded, overriddenBy = above.get(node.id) } = node.ext ?? {};
      const outside = isOutsideRepo(node.source.file);
      const personal = node.layer === "local" || (outside && node.layer !== "managed");
      return {
        id: clean(node.id),
        ...(personal ? { personal: true } : {}),
        ...(outside ? { outside: true } : {}),
        load: node.load,
        ...(text === null
          ? {}
          : { tokens: (await counter.count([text]))[0] ?? 0, text: digest(text) }),
        settings: settingsOf(node, clean),
        ...(node.kind === "plugin" && node.version ? { version: node.version } : {}),
        ...(typeof notLoaded === "string" ? { notLoaded } : {}),
        ...(typeof overriddenBy === "string" ? { overriddenBy: clean(overriddenBy) } : {}),
      };
    }),
  );
  const inFile = new Map<string, string[]>();
  components.forEach(({ id, personal, outside, text, settings }, i) => {
    const file = nodes[i]?.source.file;
    if (file === undefined || personal || outside) return;
    inFile.set(file, [...(inFile.get(file) ?? []), `${id} ${text} ${settings}`]);
  });
  return {
    components: components.sort(byId),
    files: new Map([...inFile].map(([file, parts]) => [file, digest(parts.sort().join("\n"))])),
  };
}

const byId = (a: SnapshotComponent, b: SnapshotComponent): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Parts of an id: `vendor:kind:layer:name`. */
export function idParts(id: string): { vendor: string; kind: string; layer: string; name: string } {
  const [vendor = "", kind = "", layer = "", ...name] = id.split(":");
  return { vendor, kind, layer, name: name.join(":") };
}

/** Puts numbers in place of the names of personal components. */
export function hidePersonal(components: readonly SnapshotComponent[]): SnapshotComponent[] {
  const names = new Map<string, string>();
  // In the order of the digests, since that of the names would say something of them.
  const personal = components
    .filter((c) => c.personal)
    .sort((a, b) => (`${a.settings}${a.text}` < `${b.settings}${b.text}` ? -1 : 1));
  personal.forEach(({ id }, i) => {
    const { vendor, kind, layer } = idParts(id);
    names.set(id, `${vendor}:${kind}:${layer}:#${i + 1}`);
  });
  return components
    .map((c): SnapshotComponent => {
      const by = c.overriddenBy;
      return {
        ...c,
        ...(names.has(c.id) ? { id: names.get(c.id) as string, hidden: true } : {}),
        ...(by !== undefined ? { overriddenBy: names.get(by) ?? by } : {}),
      };
    })
    .sort(byId);
}

// ---------- the file ----------

const Text = z.string().min(1).max(1000);
const Digest = z.string().regex(/^[0-9a-f]{16}$/);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const File = z.object({
  createdAt: z.iso.datetime(),
  tool: Text,
  os: Text,
  launch: z
    .string()
    .max(1000)
    .refine(
      (dir) => !/^[\\/]|^[A-Za-z]:|(^|[\\/])\.\.([\\/]|$)/.test(dir),
      "leaves the repository",
    ),
  user: z.boolean(),
  commit: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .nullable(),
  changed: z.array(z.object({ file: Text, digest: Digest })).max(20_000),
  vendors: z.record(Text, z.object({ version: Text, seen: Day }).nullable()),
  components: z
    .array(
      z.object({
        id: Text,
        personal: z.literal(true).optional(),
        outside: z.literal(true).optional(),
        hidden: z.literal(true).optional(),
        load: z.enum(["always", "conditional", "on-invoke", "instructed", "never"]),
        tokens: z.number().int().min(0).max(1e9).optional(),
        text: Digest.optional(),
        settings: Digest,
        version: Text.optional(),
        notLoaded: Text.optional(),
        overriddenBy: Text.optional(),
      }),
    )
    .max(20_000),
});

/** The message says what is wrong with the file, without its name. */
export class SnapshotFileError extends Error {}

export function parseSnapshot(text: string): Snapshot {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SnapshotFileError("it is not JSON");
  }
  const { format, version } = (data ?? {}) as { format?: unknown; version?: unknown };
  if (format !== SNAPSHOT_FORMAT) throw new SnapshotFileError("it is not a file of `dz snapshot`");
  if (typeof version === "number" && version > SNAPSHOT_VERSION)
    throw new SnapshotFileError(
      `a newer Daedalyze wrote it (format ${version}, this one reads ${SNAPSHOT_VERSION}): update Daedalyze`,
    );
  const parsed = File.safeParse(data);
  if (!parsed.success || version !== SNAPSHOT_VERSION) {
    const issue = parsed.error?.issues[0];
    throw new SnapshotFileError(
      `it is damaged${issue ? `: ${issue.path.join(".")} ${issue.message}` : ""}`,
    );
  }
  return parsed.data as Snapshot;
}

export const snapshotText = (snapshot: Snapshot): string =>
  `${JSON.stringify({ format: SNAPSHOT_FORMAT, version: SNAPSHOT_VERSION, ...snapshot }, null, 1)}\n`;

// ---------- comparing two ----------

export type Side = "here" | "there";

/** One fact in which two machines differ. That it is the cause of anything is not said. */
export type Difference =
  | { kind: "commit"; here: string | null; there: string | null }
  | { kind: "changes"; side: Side; files: string[] }
  /** What takes the place of a component, on each side; `null`: nothing does. */
  | {
      kind: "override";
      id: string;
      personal: boolean;
      here: string | null;
      there: string | null;
      /** The names of personal components are hidden on this side. */
      hidden?: true;
    }
  /** `of`: `daedalyze` or a vendor. */
  | { kind: "version"; of: string; here: string; there: string }
  /** `side` does not have it. */
  | { kind: "missing"; side: Side; component: SnapshotComponent }
  | {
      kind: "different";
      id: string;
      what: ("version" | "text" | "settings" | "load")[];
      here: SnapshotComponent;
      there: SnapshotComponent;
    };

export interface SnapshotComparison {
  /** The most telling first: commit, changes, overrides, versions, missing, different. */
  differences: Difference[];
  /** Personal and managed settings were compared: both sides read them. */
  user: boolean;
  /** Vendors whose version is not known on a side. */
  unknownVersions: { vendor: string; sides: Side[] }[];
  /** Components one side has and does not load, so that they make no difference. */
  idle: number;
  /** They have no component of the repository in common: probably two repositories. */
  strangers: boolean;
}

const contentOf = (c: SnapshotComponent): string => {
  const { vendor, kind, layer } = idParts(c.id);
  return [vendor, kind, layer, c.text ?? "", c.settings, c.version ?? ""].join("\0");
};

/** Which component of one side is which of the other. */
function pairUp(
  here: readonly SnapshotComponent[],
  there: readonly SnapshotComponent[],
): {
  pairs: [SnapshotComponent, SnapshotComponent][];
  here: SnapshotComponent[];
  there: SnapshotComponent[];
} {
  const pairs: [SnapshotComponent, SnapshotComponent][] = [];
  let [left, right] = [[...here], [...there]];
  const match = (
    keyOf: (c: SnapshotComponent) => string,
    fits: (a: SnapshotComponent, b: SnapshotComponent) => boolean = () => true,
  ) => {
    const rest = new Map<string, SnapshotComponent[]>();
    for (const c of right) rest.set(keyOf(c), [...(rest.get(keyOf(c)) ?? []), c]);
    left = left.filter((a) => {
      const found = rest.get(keyOf(a)) ?? [];
      const i = found.findIndex((b) => fits(a, b));
      if (i < 0) return true;
      pairs.push([a, found.splice(i, 1)[0] as SnapshotComponent]);
      return false;
    });
    right = [...rest.values()].flat();
  };
  match((c) => `${c.id}\0${contentOf(c)}`);
  // The id of a hook is its place in the file, which moves with every hook above it,
  // and a hidden name is only a number.
  match(contentOf, (a, b) => idParts(a.id).kind === "hook" || Boolean(a.hidden || b.hidden));
  match(
    (c) => c.id,
    (a, b) => !a.hidden && !b.hidden,
  );
  return { pairs, here: left, there: right };
}

export function compareSnapshots(here: Snapshot, there: Snapshot): SnapshotComparison {
  const user = here.user && there.user;
  const seen = (s: Snapshot) => s.components.filter((c) => user || !c.outside);
  const left = new Map(here.components.map((c) => [c.id, c]));
  const right = new Map(there.components.map((c) => [c.id, c]));
  const { pairs, here: onlyHere, there: onlyThere } = pairUp(seen(here), seen(there));

  const differences: Difference[] = [];
  if (here.commit !== there.commit)
    differences.push({ kind: "commit", here: here.commit, there: there.commit });
  const known = new Set(
    here.commit === there.commit
      ? here.changed
          .filter((a) => there.changed.some((b) => a.file === b.file && a.digest === b.digest))
          .map((c) => c.file)
      : [],
  );
  for (const [side, { changed }] of [
    ["here", here],
    ["there", there],
  ] as const) {
    const files = changed.map((c) => c.file).filter((file) => !known.has(file));
    if (files.length > 0) differences.push({ kind: "changes", side, files });
  }

  /** The id here of a component there, for names that are hidden or moved. */
  const same = new Map(pairs.map(([a, b]) => [b.id, a.id]));
  const explained = new Set<SnapshotComponent>();
  const overrides: Difference[] = [];
  const different: Difference[] = [];
  for (const [a, b] of pairs) {
    const [by, byThere] = [a.overriddenBy, b.overriddenBy];
    const [strong, strongThere] = [left.get(by ?? ""), right.get(byThere ?? "")];
    // One side did not look at the user layer, so what wins there is not known.
    const unsure = !user && (strong?.outside === true || strongThere?.outside === true);
    const moved = !unsure && by !== (byThere && (same.get(byThere) ?? byThere));
    if (moved) {
      overrides.push({
        kind: "override",
        id: a.id,
        personal: a.personal === true,
        here: by ?? null,
        there: byThere ?? null,
        ...(strongThere?.hidden ? { hidden: true } : {}),
      });
      for (const c of [strong, strongThere]) if (c) explained.add(c);
    }
    const loads = (c: SnapshotComponent) => `${c.load} ${c.notLoaded ?? ""}`;
    const what = [
      ...(a.version !== b.version ? (["version"] as const) : []),
      ...(a.text !== b.text ? (["text"] as const) : []),
      ...(a.settings !== b.settings ? (["settings"] as const) : []),
      ...(!moved && !unsure && loads(a) !== loads(b) ? (["load"] as const) : []),
    ];
    // Of one that neither side loads, nothing reaches an agent.
    if (what.length > 0 && !(a.notLoaded && b.notLoaded))
      different.push({ kind: "different", id: a.id, what, here: a, there: b });
  }
  differences.push(...overrides);

  if (here.tool !== there.tool)
    differences.push({ kind: "version", of: "daedalyze", here: here.tool, there: there.tool });
  const unknownVersions: SnapshotComparison["unknownVersions"] = [];
  for (const vendor of Object.keys(here.vendors).filter((v) => v in there.vendors)) {
    const [a, b] = [here.vendors[vendor], there.vendors[vendor]];
    if (a && b) {
      if (a.version !== b.version)
        differences.push({ kind: "version", of: vendor, here: a.version, there: b.version });
    } else
      unknownVersions.push({
        vendor,
        sides: [...(a ? [] : (["here"] as const)), ...(b ? [] : (["there"] as const))],
      });
  }

  let idle = 0;
  for (const [side, only] of [
    ["there", onlyHere],
    ["here", onlyThere],
  ] as const)
    for (const component of only) {
      if (explained.has(component)) continue;
      if (component.notLoaded) idle++;
      else differences.push({ kind: "missing", side, component });
    }
  const own = (s: Snapshot) => s.components.filter((c) => !c.personal && !c.outside);
  const strangers =
    own(here).length > 0 &&
    own(there).length > 0 &&
    !pairs.some(([a]) => !a.personal && !a.outside);
  return { differences: [...differences, ...different], user, unknownVersions, idle, strangers };
}
