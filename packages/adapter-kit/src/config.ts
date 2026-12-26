import { createHash } from "node:crypto";
import { LineCounter, parseDocument, parse as parseYaml, stringify } from "yaml";
import { z } from "zod";
import { readText } from "./fs.ts";

/** Repo-relative path of the tool's own config inside a parsed repository. */
export const CONFIG_FILE = ".daedalyze/config.yaml";
/** The copy of the config that `extends` names, written by `daedalyze policy update`. */
export const SHARED_FILE = ".daedalyze/shared.yaml";

/** What `extends` brought: the sections of the other config, and where they are from. */
export interface SharedConfig {
  /** `<url>#<commit>`, as in `extends`. */
  source: string;
  policy?: unknown;
  lint?: unknown;
}

/**
 * The parts of `.daedalyze/config.yaml` that adapters read. Other
 * top-level sections (budgets, lint, ...) belong to the engine and pass
 * through untouched. Each `sources` entry is validated by the adapter it
 * names.
 */
export const DaedalyzeConfig = z.looseObject({
  rules: z
    .object({
      mode: z.enum(["strict", "all"]).default("strict"),
      /** Extra directive markers, added to the built-in list. */
      markers: z.array(z.string().min(1)).default([]),
    })
    .prefault({}),
  sources: z.array(z.looseObject({ adapter: z.string().min(1) })).default([]),
  extends: z.string().optional(),
});
export type DaedalyzeConfig = z.infer<typeof DaedalyzeConfig>;

export class ConfigError extends Error {
  constructor(
    readonly file: string,
    message: string,
  ) {
    super(`${file}: ${message}`);
    this.name = "ConfigError";
  }
}

/** Not part of the config itself: nobody can write them into the file. */
const notes = new WeakMap<DaedalyzeConfig, { shared?: SharedConfig; text: string }>();

export const sharedConfig = (config: DaedalyzeConfig): SharedConfig | undefined =>
  notes.get(config)?.shared;

/** Line of an entry of the config file, by its path; 1 when it is not known. */
export function configLine(config: DaedalyzeConfig, path: readonly (string | number)[]): number {
  const text = notes.get(config)?.text;
  if (!text) return 1;
  const lines = new LineCounter();
  const node = parseDocument(text, { lineCounter: lines }).getIn(path, true);
  const start = (node as { range?: [number, number, number] } | undefined)?.range?.[0];
  return start === undefined ? 1 : Math.max(1, lines.linePos(start).line);
}

function yamlOf(file: string, text: string): unknown {
  try {
    return parseYaml(text) ?? {};
  } catch (error) {
    throw new ConfigError(file, `invalid YAML: ${(error as Error).message}`);
  }
}

/** The address and the commit of `extends`. A branch or a tag may change, so it is refused. */
export function parseExtends(value: string): { url: string; commit: string } {
  const [, url = "", commit = ""] = /^([^#]*)#?(.*)$/s.exec(value) ?? [];
  // `ext::` and the like would let git start a program.
  if (!/^(?:https|ssh|file):\/\/\S+$|^\w[\w.-]*@\w[\w.-]*:[^\s:]+$/.test(url))
    throw new ConfigError(
      CONFIG_FILE,
      "extends: takes the https:// or ssh:// address of a git repository, then # and a commit",
    );
  if (/^https:\/\/[^/]*@/.test(url))
    throw new ConfigError(CONFIG_FILE, "extends: leave the login out of the address; git has it");
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit))
    throw new ConfigError(
      CONFIG_FILE,
      `extends: needs a full commit after #, not ${commit ? `"${commit}"` : "nothing"}: a branch or a tag can change what it stands for`,
    );
  return { url, commit };
}

const digestOf = (sections: object): string =>
  `sha256:${createHash("sha256").update(JSON.stringify(sections)).digest("hex")}`;

/** The text of `SHARED_FILE`. */
export function sharedText({ source, ...sections }: SharedConfig): string {
  // As it will be read, so that the digest is of the same value.
  const config: object = parseYaml(stringify(sections)) ?? {};
  return `# A copy, written by \`dz policy update\`. Do not edit it: change the source, then the commit in ${CONFIG_FILE}.\n${stringify({ source, digest: digestOf(config), config })}`;
}

const SharedCopy = z.strictObject({
  source: z.string(),
  digest: z.string(),
  config: z.strictObject({ policy: z.unknown().optional(), lint: z.unknown().optional() }),
});

function parseShared(text: string | null, source: string): SharedConfig {
  const update = "run `dz policy update`";
  if (text === null)
    throw new ConfigError(CONFIG_FILE, `extends: there is no copy in ${SHARED_FILE}; ${update}`);
  const parsed = SharedCopy.safeParse(yamlOf(SHARED_FILE, text));
  if (!parsed.success) throw new ConfigError(SHARED_FILE, `it is damaged; ${update}`);
  if (parsed.data.source !== source)
    throw new ConfigError(
      SHARED_FILE,
      `it is a copy of another version than extends names; ${update}`,
    );
  if (parsed.data.digest !== digestOf(parsed.data.config))
    throw new ConfigError(SHARED_FILE, `it was edited after it was copied; ${update}`);
  return { source, ...parsed.data.config };
}

/** The config file alone, without what `extends` names. */
export function parseConfig(text: string): DaedalyzeConfig {
  const result = DaedalyzeConfig.safeParse(yamlOf(CONFIG_FILE, text));
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new ConfigError(CONFIG_FILE, issues);
  }
  notes.set(result.data, { text });
  return result.data;
}

/** The config as it will be read with this copy of what `extends` names. */
export function parseWithShared(text: string, shared: SharedConfig): DaedalyzeConfig {
  const config = parseConfig(text);
  notes.set(config, { text, shared });
  return config;
}

/**
 * Reads `.daedalyze/config.yaml` of a repository. A missing file gives
 * the defaults; invalid YAML or an invalid shape throws `ConfigError`, so a
 * typo is never silently ignored. Of `extends` the committed copy is read;
 * nothing is loaded from elsewhere.
 */
export async function readConfig(root: string): Promise<DaedalyzeConfig> {
  const text = await readText(root, CONFIG_FILE);
  if (text === null) return DaedalyzeConfig.parse({});
  const config = parseConfig(text);
  if (config.extends !== undefined) {
    parseExtends(config.extends);
    const shared = parseShared(await readText(root, SHARED_FILE), config.extends);
    return parseWithShared(text, shared);
  }
  return config;
}
