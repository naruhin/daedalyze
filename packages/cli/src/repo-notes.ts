import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataDir } from "@daedalyze/store";

/** A small file in the user data directory with one text for each repository. */
export function repoNotes(name: string) {
  const file = () => join(dataDir(), name);
  const all = (): Record<string, string> => {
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
    get(root: string): string | undefined {
      const known = all();
      const note = Object.hasOwn(known, root) ? known[root] : undefined;
      return typeof note === "string" ? note : undefined;
    },
    /** Throws when it cannot be kept. */
    set(root: string, note: string): void {
      const target = file();
      mkdirSync(dirname(target), { recursive: true });
      const repositories = { ...all(), [root]: note };
      writeFileSync(`${target}.tmp`, `${JSON.stringify({ version: 1, repositories }, null, 2)}\n`);
      renameSync(`${target}.tmp`, target);
    },
  };
}
