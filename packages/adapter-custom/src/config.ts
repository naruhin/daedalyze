import { posix } from "node:path";
import {
  CONFIG_FILE,
  ConfigError,
  type DaedalyzeConfig,
  HOME_PREFIX,
  isSensitiveHomePath,
} from "@daedalyze/adapter-kit";
import { z } from "zod";

const Field = z.string().min(1);
const Glob = z.string().min(1);

/** Edge types a custom source can declare from frontmatter lists. */
export const CustomEdgeType = z.enum(["canInvoke", "canDelegate", "canUse", "references"]);
export type CustomEdgeType = z.infer<typeof CustomEdgeType>;

/** IR fields that can be lifted from frontmatter or a data file. Each kind uses the ones it has. */
export const LiftedField = z.enum([
  "name",
  "description",
  "status",
  "triggers",
  "tools",
  "model",
  // Hooks and MCP servers.
  "event",
  "matcher",
  "command",
  "args",
  "url",
]);
export type LiftedField = z.infer<typeof LiftedField>;

/** How the text of a file is read when its extension does not say it. */
export const DataFormat = z.enum(["yaml", "json", "toml"]);
export type DataFormat = z.infer<typeof DataFormat>;

export const EntitySpec = z.strictObject({
  /** Globs relative to the source root. */
  files: z.array(Glob).min(1),
  exclude: z.array(Glob).default([]),
  /** Format of the files, whatever their extension: `servers/*.conf` may hold JSON. */
  format: DataFormat.optional(),
  /**
   * Where a file lists several entities: a field with a list or a map
   * `name -> fields`, or `.` for the top level. Without it a file is one entity;
   * hooks are read from `hooks` and MCP servers from `mcpServers`, unless it is
   * `false`: then such a file is one entity too.
   */
  entries: z.union([Field, z.literal(false)]).optional(),
  /**
   * IR field -> field of the file; `meta.role` reaches into `meta`. Unmapped IR fields read the field of the same name.
   */
  fields: z.partialRecord(LiftedField, Field).default({}),
  /** Frontmatter field with a list of strings, each one becomes a `rule` node. */
  rules: Field.optional(),
  /** Edge type -> frontmatter field(s) with names of the target nodes. */
  edges: z.partialRecord(CustomEdgeType, z.union([Field, z.array(Field).min(1)])).default({}),
  /** Subtype of `document` nodes, e.g. `context`, `reference`, `knowledge`. */
  docKind: z.string().min(1).optional(),
});
export type EntitySpec = z.infer<typeof EntitySpec>;

const OneOrMany = z
  .union([EntitySpec, z.array(EntitySpec).min(1)])
  .transform((value) => (Array.isArray(value) ? value : [value]));

/** Entity kinds a custom layout can describe, in the order files are claimed. */
export const ENTITY_KINDS = [
  "agent",
  "skill",
  "command",
  "instruction",
  "document",
  "hook",
  "mcpServer",
] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

/** Whether a repo-relative path climbs out of the repository, with either kind of slash. */
const climbsOut = (path: string): boolean =>
  /^\.\.(\/|$)/.test(posix.normalize(path.replace(/\\/g, "/")));

/** Whether a source is in the home directory: its root is written as `~/...`. */
export const isHomeRoot = (root: string): boolean => /^~(?:[/\\]|$)/.test(root);

/** Why files cannot be read from a path of the config; undefined when they can. */
function refusal(path: string): string | undefined {
  if (!isHomeRoot(path)) return climbsOut(path) ? "leads outside the repository" : undefined;
  const rel = posix.normalize(path.replace(/\\/g, "/").slice(HOME_PREFIX.length) || ".");
  if (/^\.\/?$/.test(rel)) return "names the whole home directory; name one directory in it";
  if (climbsOut(rel)) return "leads outside the home directory";
  // Names of files have no case on some systems.
  return isSensitiveHomePath(rel) || isSensitiveHomePath(rel.toLowerCase())
    ? "is a place of keys or private data, which is never read"
    : undefined;
}

export const CustomSource = z
  .strictObject({
    adapter: z.literal("custom"),
    /** Becomes the `vendor` of every node; part of node ids, so no `:`. */
    id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]*$/, "lowercase letters, digits, '.', '_' and '-' only"),
    /**
     * Directory the globs are relative to: repo-relative, or `~/...` for one in
     * the home directory, which is read with the user layer only.
     */
    root: z
      .string()
      .min(1)
      .superRefine((path, context) => {
        const message = refusal(path);
        if (message) context.addIssue({ code: "custom", message });
      })
      .default("."),
    /** Adapters whose agents work with these files, e.g. `claude-code`. Default: not known. */
    usedBy: z.array(z.string().min(1)).min(1).optional(),
    /**
     * Offered to others, as a collection of skills or a plugin is: the tool of
     * those who install it loads the files by itself, so nothing here has to
     * point at them.
     */
    offered: z.boolean().optional(),
    entities: z.strictObject({
      agent: OneOrMany.optional(),
      skill: OneOrMany.optional(),
      command: OneOrMany.optional(),
      instruction: OneOrMany.optional(),
      document: OneOrMany.optional(),
      hook: OneOrMany.optional(),
      mcpServer: OneOrMany.optional(),
    }),
    /** Optional manifest that maps short names to paths. */
    index: z
      .strictObject({
        /** Path relative to the source root. */
        file: z.string().min(1),
        /** Top-level key holding the entries: a map `name -> path | {pathField}` or a list. */
        entries: z.string().min(1),
        pathField: z.string().min(1).default("path"),
      })
      .optional(),
  })
  .superRefine(({ root, index }, context) => {
    const message = index && refusal(`${root}/${index.file}`);
    if (message) context.addIssue({ code: "custom", message, path: ["index", "file"] });
  });
export type CustomSource = z.infer<typeof CustomSource>;

/** The `custom` entries of `sources`, validated. Throws `ConfigError` on a bad entry. */
export function customSources(config: DaedalyzeConfig): CustomSource[] {
  const result: CustomSource[] = [];
  config.sources.forEach((entry, index) => {
    if (entry.adapter !== "custom") return;
    const parsed = CustomSource.safeParse(entry);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `sources.${index}.${issue.path.join(".")}: ${issue.message}`)
        .join("; ");
      throw new ConfigError(CONFIG_FILE, issues);
    }
    result.push(parsed.data);
  });
  const ids = result.map((source) => source.id);
  const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
  if (duplicate) throw new ConfigError(CONFIG_FILE, `duplicate custom source id "${duplicate}"`);
  return result;
}
