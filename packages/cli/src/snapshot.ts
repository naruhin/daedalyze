import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homeDirOf, launchDirOf } from "@daedalyze/adapter-kit";
import {
  compareSnapshots,
  type Difference,
  hidePersonal,
  idParts,
  localCounter,
  parseSnapshot,
  type SeenVersion,
  type Side,
  type Snapshot,
  type SnapshotComparison,
  type SnapshotComponent,
  SnapshotFileError,
  snapshotComponents,
  snapshotText,
} from "@daedalyze/engine";
import { gitStates, readGit } from "@daedalyze/server";
import { inspectStore, storeLocations, TraceStore } from "@daedalyze/store";
import type { Command } from "commander";
import {
  type CommonOptions,
  EXIT,
  harnessOptions,
  type IO,
  json,
  type Terminal,
  withCommon,
} from "./common.ts";
import { type Harness, type HarnessOptions, loadHarness, UsageError } from "./harness.ts";
import { confirm } from "./model.ts";
import { count, kindName, Page, plural, vendorName } from "./page.ts";
import { plainText } from "./style.ts";

/** What this machine loads, in a file (`dz snapshot`), and compared with one (`dz doctor --against`). */

// ---------- making one ----------

/** The newest version of each vendor CLI that an imported session names. No CLI is started for it. */
async function seenVersions(
  harness: Harness,
  store: string | undefined,
): Promise<Record<string, SeenVersion | null>> {
  const vendors = harness.parts
    .filter((part) => !part.borrowed && part.adapter.importTrace)
    .map((part) => part.adapter.id);
  const file = store ? resolve(store) : storeLocations().sessions;
  const usable = (await inspectStore("sessions", file)).state === "ok";
  const sessions = usable ? await TraceStore.openReadOnly(file) : null;
  try {
    return Object.fromEntries(
      vendors.map((vendor) => {
        const last = sessions
          ?.sessions({ vendor })
          .find((s) => s.startedAt && /^[\w.+-]{1,60}$/.test(s.vendorVersion ?? ""));
        return [
          vendor,
          last
            ? { version: last.vendorVersion ?? "", seen: last.startedAt?.slice(0, 10) ?? "" }
            : null,
        ];
      }),
    );
  } finally {
    sessions?.close();
  }
}

async function takeSnapshot(
  options: HarnessOptions,
  tool: string,
  store: string | undefined,
): Promise<{ snapshot: Snapshot; root: string }> {
  const harness = await loadHarness(options);
  const { repo } = harness;
  const { components, files } = await snapshotComponents(
    harness.ir,
    repo,
    homeDirOf(repo),
    localCounter(),
  );
  const texts = new Map(
    [...files.keys()].flatMap((file): [string, string][] => {
      try {
        return [[file, readFileSync(join(repo.root, file), "utf8")]];
      } catch {
        // Gone since it was parsed.
        return [];
      }
    }),
  );
  const [commit, states, vendors] = await Promise.all([
    readGit(repo.root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).then(
      (text) => text.trim(),
      () => null,
    ),
    gitStates(repo.root, texts),
    seenVersions(harness, store),
  ]);
  return {
    root: repo.root,
    snapshot: {
      createdAt: new Date().toISOString(),
      tool,
      os: process.platform,
      launch: launchDirOf(repo),
      user: options.user === true,
      commit,
      changed: [...files]
        .filter(([file]) => ["modified", "untracked"].includes(states.get(file) ?? "none"))
        .map(([file, digest]) => ({ file, digest }))
        .sort((a, b) => (a.file < b.file ? -1 : 1)),
      vendors,
      components,
    },
  };
}

// ---------- in words ----------

const short = (commit: string | null): string => commit?.slice(0, 12) ?? "no commit";

/** `Claude Code skill deploy (user)`. */
function label(id: string, hidden?: boolean): string {
  const { vendor, kind, layer, name } = idParts(id);
  const what = `${vendorName(vendor)} ${kindName(kind)}`;
  return hidden ? `${what} ${name}, name hidden (${layer})` : `${what} ${name} (${layer})`;
}

function listed(names: readonly string[], shown = 5): string {
  const rest = names.length - shown;
  return `${names.slice(0, shown).join(", ")}${rest > 0 ? `, ${count(rest)} more` : ""}`;
}

const SIDE: Record<Side, string> = { here: "here", there: "in the file" };

const loadText = (c: SnapshotComponent): string =>
  c.notLoaded
    ? `not loaded (${c.notLoaded})`
    : c.load === "never"
      ? "not part of the context"
      : `loaded ${c.load}`;

const sizeText = (c: SnapshotComponent): string =>
  c.tokens === undefined ? "" : `, ~${count(c.tokens)} tokens`;

function differenceText(d: Difference, here: Snapshot, there: Snapshot): string {
  switch (d.kind) {
    case "commit":
      return `another commit: ${short(d.here)} here, ${short(d.there)} in the file`;
    case "changes":
      return `${plural(d.files.length, "harness file")} not as committed ${SIDE[d.side]}: ${listed(d.files)}`;
    case "override": {
      const by = (id: string, side: Snapshot) =>
        label(id, side.components.find((c) => c.id === id)?.hidden);
      const what = label(d.id);
      if (d.here !== null && d.there !== null)
        return `${what} is overridden by ${by(d.here, here)} here, by ${by(d.there, there)} in the file`;
      return d.here !== null
        ? `${what} is overridden here by ${by(d.here, here)}, not in the file`
        : `${what} is overridden in the file by ${by(d.there ?? "", there)}, not here`;
    }
    case "version": {
      const seen = (s: Snapshot) => {
        const last = s.vendors[d.of];
        return last ? ` (session of ${last.seen})` : "";
      };
      const name = d.of === "daedalyze" ? "Daedalyze" : vendorName(d.of);
      return `${name} ${d.here}${seen(here)} here, ${d.there}${seen(there)} in the file`;
    }
    case "missing": {
      const { component: c, side } = d;
      const has = side === "here" ? "in the file" : "here";
      return `${label(c.id, c.hidden)} is only ${has}: ${loadText(c)}${sizeText(c)}`;
    }
    case "different": {
      const parts = d.what.map((what) => {
        if (what === "load") return `${loadText(d.here)} here, ${loadText(d.there)} in the file`;
        if (what === "settings") return "other settings or description";
        if (what === "version")
          return `version ${d.here.version ?? "unknown"} here, ${d.there.version ?? "unknown"} in the file`;
        const [a, b] = [d.here.tokens, d.there.tokens];
        return a === undefined || b === undefined || a === b
          ? "other text"
          : `other text (~${count(a)} tokens here, ~${count(b)} in the file)`;
      });
      return `${label(d.id, d.here.hidden)}: ${parts.join("; ")}`;
    }
  }
}

function notesOf(result: SnapshotComparison, here: Snapshot, there: Snapshot): string[] {
  const notes: string[] = [];
  if (result.strangers)
    notes.push("The two have no component in common: is it the same repository?");
  if (!result.user) {
    const lacks = here.user
      ? "the file was made without --user"
      : there.user
        ? "add --user here"
        : "make the file with --user, and add --user here";
    notes.push(`Personal settings were not compared: ${lacks}.`);
  }
  for (const { vendor, sides } of result.unknownVersions)
    notes.push(
      `The version of ${vendorName(vendor)} is unknown ${sides.map((s) => SIDE[s]).join(" and ")}: no imported session names it.`,
    );
  if (result.idle > 0)
    notes.push(
      `Left out: ${plural(result.idle, "component")} that only one side has and that ${result.idle === 1 ? "is" : "are"} not loaded there.`,
    );
  notes.push(
    "Permissions and the model are not compared. A difference is no proof of why an agent acted otherwise.",
  );
  return notes;
}

// ---------- dz doctor --against ----------

function readSnapshot(file: string): Snapshot {
  try {
    return parseSnapshot(readFileSync(file, "utf8"));
  } catch (error) {
    throw new UsageError(`${file}: ${(error as Error).message}`);
  }
}

/** Compares this machine with a file of `dz snapshot`; returns the exit code. */
export async function compareWithFile(
  file: string,
  options: HarnessOptions,
  { io, tool, store, asJson }: { io: IO; tool: string; store?: string; asJson: boolean },
): Promise<number> {
  const there = readSnapshot(file);
  // What is loaded depends on where the CLI is started, so it is started where it was there.
  const { snapshot: here, root } = await takeSnapshot(
    { ...options, launch: options.launch ?? there.launch },
    tool,
    store,
  );
  if (here.launch !== there.launch)
    throw new UsageError(
      `${file} is of a start in ${there.launch || "the root of the repository"}, not in ${here.launch || "the root"}: leave out --launch to compare the same`,
    );
  const result = compareSnapshots(here, there);
  const { differences } = result;
  const notes = notesOf(result, here, there);
  const about = `Compared with the snapshot of ${there.createdAt.slice(0, 10)} (${there.os}, Daedalyze ${there.tool})`;
  const lines = differences.map((d) => plainText(differenceText(d, here, there)));
  if (asJson)
    io.stdout(
      json({
        repository: root,
        against: { createdAt: there.createdAt, tool: there.tool, os: there.os, user: there.user },
        differences: differences.map((d, i) => ({ ...d, text: lines[i] })),
        notes,
      }),
    );
  else io.stdout(io.terminal ? view(about, lines, notes, io.terminal) : text(about, lines, notes));
  return differences.length > 0 ? EXIT.findings : EXIT.ok;
}

const sumText = (n: number): string =>
  n === 0 ? "No differences." : `${plural(n, "difference")}.`;

function text(about: string, lines: readonly string[], notes: readonly string[]): string {
  return `${[
    `${plainText(about)}. ${sumText(lines.length)}`,
    ...lines.map((line, i) => `${String(i + 1).padStart(3)}. ${line}`),
    "",
    ...notes.map(plainText),
  ].join("\n")}\n`;
}

function view(
  about: string,
  lines: readonly string[],
  notes: readonly string[],
  terminal: Terminal,
): string {
  const page = new Page(terminal);
  page.heading(sumText(lines.length));
  for (const line of lines) page.level("warn", line);
  page.note(`${about}.`, ...notes);
  return page.text();
}

// ---------- dz snapshot ----------

/** Nothing but a snapshot is written over. */
function checkTarget(out: string): void {
  if (!existsSync(out)) return;
  try {
    parseSnapshot(readFileSync(out, "utf8"));
  } catch (error) {
    if (!(error instanceof SnapshotFileError)) throw new UsageError((error as Error).message);
    throw new UsageError(`${out} is another file already; choose another name`);
  }
}

function snapshotView(snapshot: Snapshot): string {
  const { components, changed, vendors } = snapshot;
  const personal = components.filter((c) => c.personal);
  const hidden = personal.some((c) => c.hidden);
  const lines = [
    `${snapshot.os}, Daedalyze ${snapshot.tool}, ${snapshot.commit ? `commit ${short(snapshot.commit)}` : "no commit"}, started in ${snapshot.launch || "the root"}`,
    ...Object.entries(vendors).map(([vendor, last]) =>
      last
        ? `${vendorName(vendor)} ${last.version} (session of ${last.seen})`
        : `${vendorName(vendor)}: version unknown, no imported session names it`,
    ),
  ];
  if (changed.length > 0) lines.push(`not as committed: ${changed.map((c) => c.file).join(", ")}`);
  lines.push(
    `${plural(components.length, "component")}, ${count(components.length - personal.length)} of the repository or the managed layer`,
    "",
  );
  if (personal.length > 0) {
    lines.push(
      hidden
        ? `${plural(personal.length, "personal component")}, with numbers for names:`
        : `${plural(personal.length, "personal component")}; the file has these names (--hide-personal puts numbers there):`,
      ...personal.map((c) => `- ${label(c.id)}: ${loadText(c)}${sizeText(c)}`),
    );
  } else lines.push("No personal components.");
  if (!snapshot.user)
    lines.push(
      "Your settings outside the repository were not read, so they cannot be compared: add --user.",
    );
  lines.push(
    "",
    "The file has the ids, sizes and digests of the components, and what is above.",
    "It has no texts, no values of settings or of environment variables, and no paths of this machine.",
  );
  return `${lines.map(plainText).join("\n")}\n`;
}

export function registerSnapshotCommand(root: Command, io: IO, onExit: (code: number) => void) {
  withCommon(
    root
      .command("snapshot")
      .description(
        "show what this machine loads in the repository, and write it to a file for `doctor --against` on another machine",
      ),
    ["text", "json"],
  )
    .option("--out <file>", "write it to this file, once you confirm")
    .option("--yes", "write without asking")
    .option("--hide-personal", "numbers in place of the names of your own components")
    .option("--store <file>", "session store with the versions of the vendor CLIs")
    .action(
      async (
        path: string,
        options: CommonOptions & {
          out?: string;
          yes?: boolean;
          hidePersonal?: boolean;
          store?: string;
        },
      ) => {
        if (options.out) checkTarget(options.out);
        const taken = await takeSnapshot(
          harnessOptions(path, options),
          root.version() ?? "unknown",
          options.store,
        );
        const snapshot = options.hidePersonal
          ? { ...taken.snapshot, components: hidePersonal(taken.snapshot.components) }
          : taken.snapshot;
        if (snapshot.components.length === 0)
          throw new UsageError("no harness found here, so there is nothing to compare");
        const asJson = options.format === "json";
        io.stdout(asJson ? json({ snapshot }) : snapshotView(snapshot));
        if (!options.out) {
          io.stderr("nothing was written: --out <file> writes it\n");
          onExit(EXIT.ok);
          return;
        }
        if (!options.yes && (asJson || !(await confirm(`write ${options.out}? [y/N] `))))
          throw new UsageError("nothing was written: answer y, or confirm with --yes");
        mkdirSync(dirname(resolve(options.out)), { recursive: true });
        writeFileSync(options.out, snapshotText(snapshot));
        io.stderr(
          `written: ${options.out}; on the other machine: daedalyze doctor --against <file>${snapshot.user ? " --user" : ""}\n`,
        );
        onExit(EXIT.ok);
      },
    );
}
