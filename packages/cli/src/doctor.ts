/**
 * `dz doctor`: whether this machine and this repository are ready, one line
 * for each check, with what to do about it. It reads only: stores are opened
 * read-only where they are, vendor CLIs are looked up and never started, and
 * of a key it says whether it is set, never its value.
 */
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { customSources } from "@daedalyze/adapter-custom";
import {
  CONFIG_FILE,
  ConfigError,
  type DaedalyzeConfig,
  type HarnessAdapter,
  type RepoRef,
  readConfig,
  type SourceDiagnostic,
} from "@daedalyze/adapter-kit";
import { budgetConfig, driftConfig, lintConfig } from "@daedalyze/engine";
import {
  type DockerExec,
  dockerExec,
  imageExists,
  imageSpec,
  missingCredentials,
} from "@daedalyze/runner";
import { hintConfig, movedHomeOf, type SandboxHooks, traceState } from "@daedalyze/server";
import { inspectStore, type StoreKind, storeLocations, TraceStore } from "@daedalyze/store";
import type { Command } from "commander";
import {
  type CommonOptions,
  EXIT,
  harnessOptions,
  type IO,
  json,
  pad,
  type Terminal,
  withCommon,
} from "./common.ts";
import { ADAPTERS, type HarnessOptions, loadHarness, UsageError } from "./harness.ts";
import { NODE_ADVICE, NODE_NEEDED, nodeIsOld } from "./node-version.ts";
import { type Level, Page, plural, program, vendorName } from "./page.ts";
import { compareWithFile } from "./snapshot.ts";
import { plainText } from "./style.ts";

export type CheckId =
  | "node"
  | "config"
  | "harness"
  | "home"
  | "store"
  | "logs"
  | "cli"
  | "docker"
  | "image"
  | "credentials";

export interface Check {
  id: CheckId;
  /** `problem`: something is broken. `warning`: a part of the tool cannot be used yet. */
  status: "ok" | "warning" | "problem";
  text: string;
  /** What to do; on every line that is not `ok`. */
  advice?: string;
  vendor?: string;
}

export interface DoctorOptions extends HarnessOptions {
  store?: string;
  runStore?: string;
}

/** What is asked of the machine; replaced in tests. */
export interface Machine {
  node: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  docker: DockerExec;
  /** How long Docker may take to answer, ms. */
  dockerTimeout: number;
}

const thisMachine = (hooks: SandboxHooks = {}): Machine => ({
  node: process.versions.node,
  env: hooks.hostEnv ?? process.env,
  platform: process.platform,
  docker: hooks.exec ?? dockerExec,
  dockerTimeout: 10_000,
});

const messageOf = (error: unknown): string =>
  // The first line has the place; a YAML error goes on with an excerpt of the file.
  ((error as Error).message.split("\n")[0] ?? "").replace(/:\s*$/, "");

// ---------- node ----------

function nodeCheck({ node }: Machine): Check {
  return nodeIsOld(node)
    ? {
        id: "node",
        status: "problem",
        text: `Node.js ${node} is too old, ${NODE_NEEDED} or later is needed`,
        advice: NODE_ADVICE,
      }
    : { id: "node", status: "ok", text: `Node.js ${node}` };
}

// ---------- config and harness ----------

/** Every error of the config, not only the first: each section is read by its own part of the tool. */
function configErrors(config: DaedalyzeConfig): string[] {
  const errors: string[] = [];
  for (const read of [budgetConfig, lintConfig, driftConfig, hintConfig, customSources]) {
    try {
      read(config);
    } catch (error) {
      errors.push(messageOf(error));
    }
  }
  config.sources.forEach(({ adapter }, i) => {
    if (!ADAPTERS.some((a) => a.id === adapter))
      errors.push(`${CONFIG_FILE}: sources.${i}.adapter: there is no adapter "${adapter}"`);
  });
  return errors;
}

interface Found {
  /** Vendors with a harness of their own here, `custom` sources aside. */
  adapters: HarnessAdapter[];
  vendors: string[];
  diagnostics: SourceDiagnostic[];
  /** The repository has a config file. */
  config: boolean;
  errors: string[];
  /** The harness could not be read for another reason than the config. */
  failure?: string;
}

/** What is in the repository. A broken config hides only what it describes. */
async function lookAt(root: string, options: HarnessOptions): Promise<Found> {
  const config = existsSync(join(root, CONFIG_FILE));
  const errors: string[] = [];
  let failure: string | undefined;
  try {
    errors.push(...configErrors(await readConfig(root)));
  } catch (error) {
    errors.push(messageOf(error));
  }
  try {
    const harness = await loadHarness(options);
    const own = harness.parts.filter((p) => !p.borrowed);
    return {
      adapters: own.map((p) => p.adapter).filter((a) => a.id !== "custom"),
      vendors: own.flatMap((p) => p.ir.vendors),
      diagnostics: harness.diagnostics,
      config,
      errors,
    };
  } catch (error) {
    if (error instanceof UsageError) throw error;
    const message = messageOf(error);
    if (error instanceof ConfigError) {
      if (!errors.includes(message)) errors.push(message);
    } else if (errors.length === 0) failure = message;
  }
  const repo: RepoRef = { root, ...(options.launch ? { launchDir: options.launch } : {}) };
  const adapters: HarnessAdapter[] = [];
  for (const adapter of ADAPTERS) {
    if (adapter.id === "custom") continue;
    const detection = await adapter.detect(repo).catch(() => null);
    if (detection && !detection.borrowed) adapters.push(adapter);
  }
  return {
    adapters,
    vendors: adapters.map((a) => a.id),
    diagnostics: [],
    config,
    errors,
    ...(failure ? { failure } : {}),
  };
}

function configChecks({ config, errors }: Found): Check[] {
  if (errors.length === 0) {
    const text = config ? `${CONFIG_FILE} is valid` : `no ${CONFIG_FILE}, the defaults apply`;
    return [{ id: "config", status: "ok", text }];
  }
  return errors.map((text) => ({
    id: "config",
    status: "problem",
    text,
    advice: `Correct it in ${CONFIG_FILE}; until then most commands stop with this error.`,
  }));
}

function harnessChecks({ vendors, diagnostics, errors, failure }: Found): Check[] {
  const checks: Check[] = [];
  if (failure)
    checks.push({
      id: "harness",
      status: "problem",
      text: `the harness cannot be read: ${failure}`,
      advice: "Check the file named there and your right to read it.",
    });
  if (vendors.length > 0)
    checks.push({
      id: "harness",
      status: "ok",
      text: `harness of ${vendors.map(vendorName).join(", ")}`,
    });
  else
    checks.push({
      id: "harness",
      status: "warning",
      text: "no harness found here",
      advice:
        errors.length > 0
          ? "Correct the config first: it may describe one."
          : "Run it in the root of a repository with a CLAUDE.md, an AGENTS.md or another harness.",
    });
  for (const d of diagnostics)
    if (d.code === "undeclared-directory")
      checks.push({
        id: "harness",
        status: "warning",
        text: d.message,
        advice: d.recommendation,
      });
  return checks;
}

/** Where the user layer of a vendor is read from, and what says so. */
function homeCheck(
  { id, homeVariable: variable }: HarnessAdapter,
  used: boolean,
  home: string | undefined,
  { env }: Machine,
): Check[] {
  if (!variable) return [];
  const moved = home ? undefined : movedHomeOf(env)[variable.directory]?.path;
  if (!used && !moved) return [];
  const line = { id: "home" as const, vendor: id };
  const isDirectory = !moved || statSync(moved, { throwIfNoEntry: false })?.isDirectory();
  if (!isDirectory)
    return [
      {
        ...line,
        status: "warning",
        text: `${variable.name} names ${moved}, which is not a directory`,
        advice: `Create it or correct ${variable.name}: until then nothing of the user is read for ${vendorName(id)}.`,
      },
    ];
  const dir = moved ?? join(resolve(home ?? homedir()), variable.directory);
  const why = moved ? variable.name : home ? "--home" : `${variable.name} is not set`;
  return [{ ...line, status: "ok", text: `user files of ${vendorName(id)}: ${dir} (${why})` }];
}

// ---------- stores and logs ----------

const STORES: Record<StoreKind, { name: string; option?: string }> = {
  sessions: { name: "session store", option: "--store" },
  runs: { name: "run store", option: "--run-store" },
  labels: { name: "store of session names" },
};

/** `named`: the user gave the file, so it may be any file of theirs and no advice may cost it. */
async function storeCheck(kind: StoreKind, file: string, named = false): Promise<Check> {
  const { name, option } = STORES[kind];
  const found = await inspectStore(kind, file);
  const line = (status: Check["status"], text: string, advice?: string): Check => ({
    id: "store",
    status,
    text: `${name}: ${text}`,
    ...(advice ? { advice } : {}),
  });
  switch (found.state) {
    case "ok":
      return line("ok", file);
    case "missing":
      return line("ok", "not there yet, it is created when it is needed");
    case "denied":
      return line(
        "problem",
        `no access to ${file} (${found.error})`,
        `Give your user the right to read and write it${option ? `, or name another file with ${option}` : ""}.`,
      );
    case "broken":
      return line(
        "problem",
        named
          ? `${file} is not a store, or a damaged one (${found.error})`
          : `${file} is damaged (${found.error})`,
        named
          ? `Check that ${option} names the right file.`
          : kind === "sessions"
            ? `It is only a cache: delete the file and run ${program()} trace import.`
            : "Move the file away, or put a backup in its place: what it holds cannot be made again.",
      );
    default:
      // The session store is rebuilt whatever the other version is; the others are only brought forward.
      if (kind === "sessions")
        return line(
          "warning",
          `${file} is of ${found.state === "older" ? "an older" : "a newer"} version, its sessions are imported again`,
          `Run ${program()} trace import.`,
        );
      return found.state === "older"
        ? line("ok", `${file}, brought to this version when it is next used`)
        : line(
            "problem",
            `${file} was written by a newer Daedalyze`,
            "Update Daedalyze to read it.",
          );
  }
}

async function logsCheck(root: string, file: string, home?: string): Promise<Check> {
  // A store of another version is rebuilt empty, so nothing in it counts.
  const usable = (await inspectStore("sessions", file)).state === "ok";
  let store: TraceStore | null = null;
  try {
    store = usable ? await TraceStore.openReadOnly(file) : null;
    const states = await traceState(root, store, home ? { home } : {});
    const logs = states.reduce((sum, s) => sum + s.logs, 0);
    const pending = states.reduce((sum, s) => sum + s.pending, 0);
    if (logs === 0)
      return {
        id: "logs",
        status: "warning",
        text: `no session logs of this repository (${states.map((s) => vendorName(s.vendor)).join(", ")})`,
        advice: `Work here with an agent first, or name logs kept elsewhere: ${program()} trace import --from <path>.`,
      };
    const by = states
      .filter((s) => s.logs > 0)
      .map((s) => `${vendorName(s.vendor)} ${s.logs}`)
      .join(", ");
    const text = `${plural(logs, "session log")} (${by})`;
    if (pending === 0) return { id: "logs", status: "ok", text: `${text}, all imported` };
    return {
      id: "logs",
      status: "warning",
      text: `${text}, ${pending} to import (new, changed, or read by an older version)`,
      advice: `Run ${program()} trace import.`,
    };
  } catch (error) {
    return {
      id: "logs",
      status: "warning",
      text: `the session logs cannot be read (${messageOf(error)})`,
      advice: "Give your user the right to read the log directory of the vendor.",
    };
  } finally {
    store?.close();
  }
}

// ---------- vendor CLIs ----------

/**
 * Where the command is, by the same rules as a start without a shell: on
 * Windows only `.com` and `.exe` count, so a `.cmd` of npm is told apart.
 * A relative directory of PATH does not count: it may lie in the repository.
 */
export function findCommand(
  name: string,
  { env, platform }: Pick<Machine, "env" | "platform">,
): { file: string; startable: boolean } | null {
  const windows = platform === "win32";
  const path = Object.entries(env).find(([key]) =>
    windows ? key.toUpperCase() === "PATH" : key === "PATH",
  )?.[1];
  const dirs = (path ?? "")
    .split(delimiter)
    .map((dir) => dir.replace(/^"(.*)"$/, "$1"))
    .filter((dir) => isAbsolute(dir));
  const search = (endings: readonly string[]) => {
    for (const dir of dirs)
      for (const ending of endings) {
        const file = join(dir, name + ending);
        try {
          if (!statSync(file).isFile()) continue;
          if (!windows) accessSync(file, constants.X_OK);
          return file;
        } catch {
          // Not here.
        }
      }
    return null;
  };
  const file = search(windows ? [".com", ".exe"] : [""]);
  if (file) return { file, startable: true };
  const script = windows ? search([".cmd", ".bat"]) : null;
  return script ? { file: script, startable: false } : null;
}

function cliCheck(adapter: HarnessAdapter, machine: Machine): Check[] {
  const spec = adapter.model;
  if (!spec) return [];
  const { command } = spec.command({ system: "", prompt: "", model: spec.defaultModel }, {});
  const found = findCommand(command, machine);
  const line = { id: "cli" as const, vendor: adapter.id };
  const use = "the judge and generated scenarios";
  const others = ADAPTERS.filter((a) => a.model && a !== adapter).map((a) => a.id);
  const instead = others.length > 0 ? `, or answer with --via ${others.join(" or ")}` : "";
  if (found?.startable)
    return [{ ...line, status: "ok", text: `${command} is installed: ${found.file}` }];
  if (found)
    return [
      {
        ...line,
        status: "warning",
        text: `${command} is installed as a script (${found.file}), which ${use} cannot start`,
        advice: `Install the ${vendorName(adapter.id)} build that has a ${command}.exe${instead}.`,
      },
    ];
  return [
    {
      ...line,
      status: "warning",
      text: `${command} is not on PATH; ${use} need it`,
      advice: `Install ${vendorName(adapter.id)} and log in${instead}.`,
    },
  ];
}

// ---------- sandbox of `dz run` ----------

async function dockerChecks({ docker, dockerTimeout }: Machine): Promise<Check[]> {
  const warning = (text: string, advice: string): Check[] => [
    { id: "docker", status: "warning", text: `${text}; ${program()} run needs it`, advice },
  ];
  const signal = AbortSignal.timeout(dockerTimeout);
  let version = "";
  try {
    const result = await docker(["version", "--format", "{{.Server.Version}}"], { signal });
    if (result.code === 0) version = result.stdout.trim();
  } catch {
    return warning(
      "Docker is not installed or not on PATH",
      "Install Docker Desktop or Docker Engine: https://docs.docker.com/get-docker/",
    );
  }
  if (signal.aborted) return warning("Docker does not answer", "Restart Docker and try again.");
  if (!version)
    return warning(
      "Docker is not running",
      "Start Docker; on Linux your user also needs the right to use it.",
    );
  const checks: Check[] = [{ id: "docker", status: "ok", text: `Docker ${version} is running` }];
  const { tag } = imageSpec(ADAPTERS.flatMap((a) => (a.headless ? [a.headless] : [])));
  checks.push(
    (await imageExists(tag, docker).catch(() => false))
      ? { id: "image", status: "ok", text: `sandbox image ${tag}` }
      : {
          id: "image",
          status: "warning",
          text: `the sandbox image ${tag} is not built`,
          advice: `Nothing to do: the first ${program()} run builds it, which takes some minutes and needs the network.`,
        },
  );
  return checks;
}

function credentialsCheck(adapter: HarnessAdapter, { env }: Machine): Check[] {
  const cli = adapter.headless;
  if (!cli) return [];
  const line = { id: "credentials" as const, vendor: adapter.id };
  const missing = missingCredentials(cli, env);
  if (!missing) {
    const set = cli.credentials.filter((name) => env[name]);
    return [
      {
        ...line,
        status: "ok",
        text: `credentials of ${vendorName(adapter.id)}: ${set.join(", ")} set, not verified`,
      },
    ];
  }
  return [
    {
      ...line,
      status: "warning",
      text: `no credentials of ${vendorName(adapter.id)} for ${program()} run: ${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not set`,
      advice: cli.credentialsHelp ?? `Set ${missing.join(" or ")}.`,
    },
  ];
}

// ---------- command ----------

export async function doctor(
  options: DoctorOptions & { path: string },
  machine: Machine = thisMachine(),
): Promise<{ root: string; checks: Check[] }> {
  const root = resolve(options.path);
  const found = await lookAt(root, options);
  const files = storeLocations();
  const sessions = options.store ? resolve(options.store) : files.sessions;
  const runs = options.runStore ? resolve(options.runStore) : files.runs;
  const [stores, logs, docker] = await Promise.all([
    Promise.all([
      storeCheck("sessions", sessions, options.store !== undefined),
      storeCheck("runs", runs, options.runStore !== undefined),
      storeCheck("labels", files.labels),
    ]),
    logsCheck(root, sessions, options.home),
    dockerChecks(machine),
  ]);
  return {
    root,
    checks: [
      nodeCheck(machine),
      ...configChecks(found),
      ...harnessChecks(found),
      ...ADAPTERS.flatMap((a) => homeCheck(a, found.adapters.includes(a), options.home, machine)),
      ...stores,
      logs,
      // Whatever the vendor of the harness is: the judge asks one CLI for all of them.
      ...ADAPTERS.flatMap((a) => cliCheck(a, machine)),
      ...docker,
      ...found.adapters.flatMap((a) => credentialsCheck(a, machine)),
    ],
  };
}

const countOf = (checks: readonly Check[], status: Check["status"]): number =>
  checks.filter((c) => c.status === status).length;

function verdict(checks: readonly Check[]): string {
  const problems = countOf(checks, "problem");
  const warnings = countOf(checks, "warning");
  if (problems + warnings === 0) return "everything is ready";
  return `${plural(problems, "problem")}, ${plural(warnings, "warning")}`;
}

function doctorText(checks: readonly Check[]): string {
  const out = checks.flatMap((c) => [
    `${pad(c.status, 8)} ${plainText(c.text)}`,
    ...(c.advice ? [`${pad("", 8)} ${plainText(c.advice)}`] : []),
  ]);
  return `${out.join("\n")}\n${verdict(checks)}\n`;
}

const LEVEL: Record<Check["status"], Level> = { ok: "ok", warning: "warn", problem: "error" };

const GROUPS: [title: string, ids: readonly CheckId[]][] = [
  ["Basics", ["node", "config", "harness", "home"]],
  ["Sessions and results", ["store", "logs"]],
  ["Runs and model calls", ["cli", "docker", "image", "credentials"]],
];

function doctorView(checks: readonly Check[], terminal: Terminal): string {
  const page = new Page(terminal);
  for (const [title, ids] of GROUPS) {
    page.heading(title);
    for (const c of checks) {
      if (!ids.includes(c.id)) continue;
      page.level(LEVEL[c.status], c.text);
      if (c.advice) page.beside(" ".repeat(9), 9, `→ ${c.advice}`, "dim");
    }
  }
  const words = verdict(checks);
  page.note(`${words[0]?.toUpperCase()}${words.slice(1)}.`);
  return page.text();
}

export function registerDoctorCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
  hooks?: SandboxHooks,
): void {
  withCommon(
    root
      .command("doctor")
      .description("whether this machine and this repository are ready, and what to do if not"),
    ["text", "json"],
  )
    .option("--store <file>", "session store to check (default: in the user cache)")
    .option("--run-store <file>", "run results to check (default: in the user data directory)")
    .option(
      "--against <file>",
      "instead compare what this machine loads with a file of `dz snapshot` from another one",
    )
    .action(
      async (
        path: string,
        options: CommonOptions & { store?: string; runStore?: string; against?: string },
      ) => {
        if (options.against !== undefined) {
          const compared = await compareWithFile(options.against, harnessOptions(path, options), {
            io,
            tool: root.version() ?? "unknown",
            asJson: options.format === "json",
            ...(options.store ? { store: options.store } : {}),
          });
          onExit(compared);
          return;
        }
        const { root: repository, checks } = await doctor(
          {
            ...harnessOptions(path, options),
            path,
            ...(options.store ? { store: options.store } : {}),
            ...(options.runStore ? { runStore: options.runStore } : {}),
          },
          thisMachine(hooks),
        );
        const problems = countOf(checks, "problem");
        if (options.format === "json")
          io.stdout(json({ repository, problems, warnings: countOf(checks, "warning"), checks }));
        else io.stdout(io.terminal ? doctorView(checks, io.terminal) : doctorText(checks));
        onExit(problems > 0 ? EXIT.findings : EXIT.ok);
      },
    );
}
