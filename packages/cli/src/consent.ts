/**
 * What a session of `dz launch` runs on this machine by the files of the
 * repository, and what of it the user has agreed to. The agreement holds for
 * one vendor in one repository and for exactly these commands: a digest of
 * each is kept, never its text, which may hold a token.
 */
import { readFile } from "node:fs/promises";
import { isAbsolute, join, posix, relative } from "node:path";
import {
  type HarnessAdapter,
  isOutsideRepo,
  leavesRepo,
  type RepoRef,
  toPosix,
} from "@daedalyze/adapter-kit";
import { digest, lf } from "@daedalyze/engine";
import { hookLabel } from "./common.ts";
import type { Harness } from "./harness.ts";
import { repoNotes } from "./repo-notes.ts";

type What = "hook" | "MCP server" | "command";

/** What is kept of one of them. */
interface KeptRun {
  what: What;
  /** Of a hook its event and matcher, else the name it is configured under. */
  name: string;
  /** Where it is configured. */
  file: string;
  digest: string;
  /** Digests of the files of the repository that its command names. */
  scripts: Record<string, string>;
}

export interface SessionRun extends KeptRun {
  /** For people; holds the command, so it is not kept. */
  label: string;
}

interface Consent {
  /** When the user agreed. */
  at: string;
  runs: KeptRun[];
}

// ---------- what runs ----------

/** Everything the files of the repository make the vendor run, plugins it can be seen to use included. */
export async function sessionRuns(
  harness: Harness,
  adapter: HarnessAdapter,
): Promise<SessionRun[]> {
  const parts = [...harness.parts, ...harness.apart].filter((p) => p.adapter === adapter);
  const { repo } = harness;
  const runs: Promise<SessionRun>[] = [];
  const add = (
    run: Pick<SessionRun, "what" | "name" | "file" | "label">,
    /** All of its configuration, and the part of it that is a command. */
    settings: unknown,
    command: unknown,
  ) => {
    runs.push(
      scriptsIn(repo, run.file, command).then((scripts) => ({
        ...run,
        digest: digest(JSON.stringify([run.what, run.name, settings])),
        scripts,
      })),
    );
  };
  for (const { ir } of parts) {
    for (const node of ir.nodes) {
      // The user's own come with every session, whatever the repository. The `load` of a
      // hook is about the context, which it never enters.
      if (node.ext?.notLoaded !== undefined) continue;
      if (isOutsideRepo(node.source.file) && node.layer !== "plugin") continue;
      const { file } = node.source;
      if (node.kind === "hook")
        add(
          {
            what: "hook",
            name: `${node.rawEvent}${node.matcher ? ` ${node.matcher}` : ""}`,
            file,
            label: hookLabel(node, node.id),
          },
          [node.handler, node.raw],
          node.handler,
        );
      else if (node.kind === "mcpServer")
        add(
          { what: "MCP server", name: node.name, file, label: node.name },
          [node.command, node.args, node.url, node.raw],
          [node.command, node.args],
        );
    }
    for (const { name, value, source } of (await adapter.otherRuns?.(ir, repo)) ?? [])
      add({ what: "command", name, file: source.file, label: name }, value, value);
  }
  return Promise.all(runs);
}

/** Texts that are printed or read, not run: a hook that shows one is the same hook after an edit. */
const PROSE = /\.(?:md|mdx|txt)$/i;

const stringsIn = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : value !== null && typeof value === "object"
      ? Object.values(value).flatMap(stringsIn)
      : [];

/**
 * Files of the repository that a command names, with a digest of each. Any
 * word counts that is a file from one of the directories a path may start at:
 * a question too many is better than a script changed unseen. What a script
 * loads itself, and package scripts, are not followed.
 */
async function scriptsIn(
  { root, launchDir = "" }: RepoRef,
  configuredIn: string,
  command: unknown,
): Promise<Record<string, string>> {
  const dirs = [...new Set(["", launchDir, posix.dirname(configuredIn)])];
  const found: Record<string, string> = {};
  const words = stringsIn(command).flatMap((text) => text.split(/[\s"'`;|&<>()=,]+/));
  for (const word of new Set(words)) {
    // A variable at the start stands for a directory, mostly that of the project.
    const path = toPosix(word.replace(/^\$(?:\w+|\{[^}]*\})[\\/]/, ""));
    // What is left of `"$DIR"/x.sh` looks absolute too, and is not below the root.
    const below = isAbsolute(path) ? toPosix(relative(root, path)) : "..";
    // On another drive of Windows the way there is an absolute path again.
    const inside = below.startsWith("..") || isAbsolute(below) ? path : below;
    if (inside === "" || PROSE.test(inside)) continue;
    for (const dir of dirs) {
      const file = posix.normalize(posix.join(dir, inside.replace(/^\/+/, "")));
      if (found[file] !== undefined || file.startsWith("..") || (await leavesRepo(root, file)))
        continue;
      const bytes = await readFile(join(root, file)).catch(() => null);
      if (bytes) found[file] = digest(lf(bytes.toString("latin1")));
    }
  }
  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => (a < b ? -1 : 1)));
}

// ---------- what was agreed to ----------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isKeptRun = (value: unknown): value is KeptRun =>
  isRecord(value) &&
  [value.what, value.name, value.file, value.digest].every((v) => typeof v === "string") &&
  isRecord(value.scripts);

/** By vendor. Up to 0.4.1 a date stood here, which says nothing of what was agreed to. */
const consents = repoNotes("launched.json", (value): Record<string, Consent> | undefined => {
  if (!isRecord(value)) return undefined;
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, Consent] =>
        isRecord(entry[1]) && Array.isArray(entry[1].runs) && entry[1].runs.every(isKeptRun),
    ),
  );
});

const isSame = (a: KeptRun, b: KeptRun): boolean =>
  a.digest === b.digest && JSON.stringify(a.scripts) === JSON.stringify(b.scripts);

const changedScripts = (a: KeptRun, b: KeptRun): string[] =>
  Object.keys({ ...a.scripts, ...b.scripts }).filter((file) => a.scripts[file] !== b.scripts[file]);

/** What has to be asked: `first` when nothing was agreed to yet. */
export type Question = { first: true } | { first: false; changes: string[] };

/** What a start needs an answer to; undefined when all of it was agreed to. */
export function questionFor(
  root: string,
  vendor: string,
  runs: readonly SessionRun[],
): Question | undefined {
  const known = consents.get(root)?.[vendor]?.runs;
  if (!known) return { first: true };
  const changes = runs
    .filter((run) => !known.some((k) => isSame(k, run)))
    .map((run) => {
      const before = known.find(
        (k) =>
          k.what === run.what &&
          k.name === run.name &&
          k.file === run.file &&
          !runs.some((other) => isSame(k, other)),
      );
      if (!before) return `new ${run.what}: ${run.label}`;
      const scripts = before.digest === run.digest ? changedScripts(before, run) : [];
      return `changed ${run.what}: ${run.label}${scripts.length > 0 ? ` (the file ${scripts.join(", ")})` : ""}`;
    });
  return changes.length > 0 ? { first: false, changes } : undefined;
}

/**
 * Keeps the answer. What was agreed to in other files stays: a start in
 * another directory of the repository reads other settings. Throws when it
 * cannot be kept.
 */
export function agree(root: string, vendor: string, runs: readonly SessionRun[]): void {
  const all = consents.get(root) ?? {};
  const files = new Set(runs.map((run) => run.file));
  const kept = [
    ...(all[vendor]?.runs ?? []).filter((run) => !files.has(run.file)),
    ...runs.map(({ label: _, ...run }) => run),
  ];
  consents.set(root, { ...all, [vendor]: { at: new Date().toISOString(), runs: kept } });
}
