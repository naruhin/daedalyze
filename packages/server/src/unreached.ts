import { posix } from "node:path";
import { describeCommand } from "@daedalyze/adapter-custom";
import {
  CONFIG_FILE,
  type HarnessAdapter,
  type LayerSet,
  launchDirOf,
  listDir,
  type RepoRef,
  readText,
  type SourceDiagnostic,
  walk,
} from "@daedalyze/adapter-kit";
import type { IRNode } from "@daedalyze/ir";

/** What is in the repository and not in the analysis, so that an empty result is not taken for a clean one. */

/** Directories named in a text; the others are counted. */
const NAMED = 3;

/** A directory in which a tool finds a harness when it is started there. */
export interface NestedHarness {
  dir: string;
  /** One of its files. */
  file: string;
}

/** `pkg/a`, `pkg/a and pkg/b`, `pkg/a, pkg/b, pkg/c and 2 more`. */
export function nestedText(nested: readonly NestedHarness[]): string {
  const dirs = nested.map(({ dir }) => dir);
  const shown = dirs.length > NAMED + 1 ? dirs.slice(0, NAMED) : dirs;
  const rest = dirs.length - shown.length;
  return new Intl.ListFormat("en-GB").format([...shown, ...(rest > 0 ? [`${rest} more`] : [])]);
}

/** The option that reaches the first of them. */
export const launchHint = ([first]: readonly NestedHarness[]): string =>
  `--launch ${first && /\s/.test(first.dir) ? `"${first.dir}"` : (first?.dir ?? "<dir>")}`;

/**
 * Of the harness roots, those in which one of the adapters finds something.
 * Meant for when it finds nothing from the launch directory. A tool that would
 * only read the files of others there does not count.
 */
export async function nestedHarnesses(
  repo: RepoRef,
  roots: readonly string[],
  adapters: readonly HarnessAdapter[],
  layers: LayerSet,
): Promise<NestedHarness[]> {
  const found: NestedHarness[] = [];
  for (const dir of roots) {
    if (dir === "." || dir === launchDirOf(repo)) continue;
    for (const adapter of adapters) {
      const detection = await adapter.detect({ ...repo, launchDir: dir }, layers);
      const [first] = detection && !detection.apart ? detection.files : [];
      if (first === undefined) continue;
      found.push({ dir, file: await fileIn(repo, first) });
      break;
    }
  }
  return found;
}

/** A detection may name a directory; a finding is about a file. */
async function fileIn(repo: RepoRef, path: string): Promise<string> {
  if ((await listDir(repo.root, path)).length === 0) return path;
  return (await walk(repo.root, path, () => true))[0] ?? path;
}

export function nestedDiagnostics(
  repo: RepoRef,
  nested: readonly NestedHarness[],
): SourceDiagnostic[] {
  const [first] = nested;
  if (!first) return [];
  const launch = launchDirOf(repo);
  const from = launch === "" ? "the root of the repository" : launch;
  return [
    {
      code: "nested-harness",
      message: `no harness is found from ${from}, so nothing is checked; there is one in ${nestedText(nested)}`,
      recommendation: `Name the directory the tool is started in, as in ${launchHint(nested)}; each of them is checked on its own.`,
      source: { file: first.file, range: [1, 1] },
    },
  ];
}

interface Offered {
  name: string;
  /** Its directory in the repository, `""` for the root. */
  dir: string;
}

/** Plugins of a marketplace file whose files are in the repository; null when it cannot be read. */
function offeredIn(text: string): Offered[] | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const { plugins, metadata } = (data ?? {}) as { plugins?: unknown; metadata?: unknown };
  if (!Array.isArray(plugins)) return null;
  const { pluginRoot } = (metadata ?? {}) as { pluginRoot?: unknown };
  return plugins.flatMap((plugin: unknown): Offered[] => {
    const { name, source } = (plugin ?? {}) as { name?: unknown; source?: unknown };
    // An object is a repository or package elsewhere.
    if (typeof source !== "string") return [];
    const base = typeof pluginRoot === "string" && !source.startsWith("./") ? pluginRoot : "";
    const dir = posix.join(base, source).replace(/\/$/, "");
    return [{ name: typeof name === "string" ? name : dir, dir: dir === "." ? "" : dir }];
  });
}

/** The one directory that holds all of these, or else the first. */
function commonDir(dirs: readonly string[]): string {
  const [first = "", ...others] = dirs;
  const parts = first.split("/");
  while (parts.length > 0) {
    const dir = parts.join("/");
    if (others.every((other) => other === dir || other.startsWith(`${dir}/`))) return dir;
    parts.pop();
  }
  return first;
}

/**
 * Plugins the repository offers to others. It does not load them itself, so
 * they are in no budget and no finding. `described` are the components of the
 * user's own sources: a plugin that one of them reads is analysed.
 */
export async function unreadPlugins(
  repo: RepoRef,
  adapters: readonly HarnessAdapter[],
  described: readonly IRNode[],
): Promise<SourceDiagnostic[]> {
  const files: string[] = [];
  /** Tools share plugins, each with a list of its own. */
  const plugins = new Map<string, Offered>();
  const found: SourceDiagnostic[] = [];
  for (const { marketplace: file } of adapters) {
    const text = file === undefined ? null : await readText(repo.root, file);
    if (file === undefined || text === null) continue;
    const offered = offeredIn(text);
    if (offered === null) {
      found.push({
        code: "unread-plugins",
        message: `the plugins of ${file} are not analysed, and how many there are is not known: it is not JSON with a list of plugins`,
        recommendation: "Fix the file, or delete it if the repository offers no plugins.",
        source: { file, range: [1, 1] },
      });
      continue;
    }
    const unread = offered.filter(
      ({ dir }) => !described.some((n) => dir === "" || n.source.file.startsWith(`${dir}/`)),
    );
    if (unread.length > 0) files.push(file);
    for (const plugin of unread) plugins.set(plugin.name, plugin);
  }
  const [file] = files;
  if (file && plugins.size > 0) {
    const dirs = [...plugins.values()].map(({ dir }) => dir);
    // One at the root holds the others.
    const dir = dirs.includes("") ? "." : commonDir(dirs);
    const one = plugins.size === 1;
    found.push({
      code: "unread-plugins",
      message: `${one ? "1 plugin" : `${plugins.size} plugins`} of this repository (${files.join(", ")}) ${one ? "is" : "are"} not analysed: the repository offers ${one ? "it" : "them"} to others and does not load ${one ? "it" : "them"} itself`,
      recommendation: `To check ${one ? "it" : "them"}, run \`${describeCommand(dir)}\`: it shows the entry for ${CONFIG_FILE} and writes it once you confirm.`,
      source: { file, range: [1, 1] },
    });
  }
  return found;
}
