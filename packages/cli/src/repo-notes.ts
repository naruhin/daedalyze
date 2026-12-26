import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataDir } from "@daedalyze/store";

export interface RepoNotes<T> {
  file(): string;
  get(root: string): T | undefined;
  /** Throws when it cannot be kept. */
  set(root: string, note: T): void;
}

const asText = (value: unknown) => (typeof value === "string" ? value : undefined);

/** A small file in the user data directory with one note for each repository, a text at first. */
export function repoNotes(name: string): RepoNotes<string>;
/** `read` checks a note of the file; undefined when it is none, as if nothing was noted. */
export function repoNotes<T>(name: string, read: (value: unknown) => T | undefined): RepoNotes<T>;
export function repoNotes(
  name: string,
  read: (value: unknown) => unknown = asText,
): RepoNotes<unknown> {
  const file = () => join(dataDir(), name);
  const all = (): Record<string, unknown> => {
    try {
      const { repositories } = JSON.parse(readFileSync(file(), "utf8"));
      return repositories !== null && typeof repositories === "object" ? { ...repositories } : {};
    } catch {
      // None yet, or damaged: as if nothing was noted.
      return {};
    }
  };
  return {
    file,
    get(root) {
      const known = all();
      return Object.hasOwn(known, root) ? read(known[root]) : undefined;
    },
    set(root, note) {
      const target = file();
      mkdirSync(dirname(target), { recursive: true });
      const repositories = { ...all(), [root]: note };
      writeFileSync(`${target}.tmp`, `${JSON.stringify({ version: 1, repositories }, null, 2)}\n`);
      renameSync(`${target}.tmp`, target);
    },
  };
}
