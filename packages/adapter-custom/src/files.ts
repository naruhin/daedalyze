import { posix } from "node:path";
import {
  CONFIG_FILE,
  ConfigError,
  leavesRepo,
  type RepoRef,
  walkLinked,
} from "@daedalyze/adapter-kit";
import picomatch from "picomatch";
import { type CustomSource, ENTITY_KINDS, type EntityKind, type EntitySpec } from "./config.ts";
import { entriesOf } from "./entities.ts";

export interface Claimed {
  kind: EntityKind;
  spec: EntitySpec;
  /** Repo-relative path. */
  file: string;
  /** Path relative to the source root. */
  rel: string;
}

export const rootOf = (source: CustomSource): string =>
  posix
    .normalize(source.root)
    .replace(/^\.\/?$/, "")
    .replace(/\/$/, "");

/** Template files (`{{name}}.md`, `_templates/`) describe entities, they are not entities. */
export const isTemplate = (rel: string): boolean =>
  rel.split("/").some((segment) => segment.includes("{{") || segment === "_templates");

/** Every file below the source root, as repo-relative paths. */
export async function sourceFiles(
  repo: RepoRef,
  source: CustomSource,
  onUnread?: (path: string, reason: "outside" | "missing") => void,
): Promise<string[]> {
  const root = rootOf(source);
  if (await leavesRepo(repo.root, root)) {
    throw new ConfigError(
      CONFIG_FILE,
      `root "${source.root}" of custom source "${source.id}" leads outside the repository`,
    );
  }
  return walkLinked(repo.root, root, onUnread);
}

/**
 * The files each claimed by the first kind and spec whose globs match it. Specs
 * that read different `entries` share a file: one may list agents and hooks.
 */
export function claimFiles(all: readonly string[], source: CustomSource): Claimed[] {
  const root = rootOf(source);
  const claimed = new Map<string, Claimed>();
  const taken = new Set<string>();
  for (const kind of ENTITY_KINDS) {
    for (const spec of source.entities[kind] ?? []) {
      const include = picomatch(spec.files, { dot: true });
      const exclude = spec.exclude.length > 0 ? picomatch(spec.exclude, { dot: true }) : null;
      for (const file of all) {
        const rel = root === "" ? file : file.slice(root.length + 1);
        const entries = entriesOf(kind, spec);
        const key = `${file}\u0000${entries ?? ""}`;
        // A spec for whole files takes none that another one reads already.
        if (claimed.has(key) || (entries === undefined && taken.has(file))) continue;
        if (isTemplate(rel) || !include(rel) || exclude?.(rel)) continue;
        claimed.set(key, { kind, spec, file, rel });
        taken.add(file);
      }
    }
  }
  return [...claimed.values()].sort((a, b) => a.file.localeCompare(b.file, "en"));
}

/** Files of a source with the kind and spec that claim them. */
export async function collectFiles(repo: RepoRef, source: CustomSource): Promise<Claimed[]> {
  return claimFiles(await sourceFiles(repo, source), source);
}
