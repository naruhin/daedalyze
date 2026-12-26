/**
 * `dz launch`: checks the harness, then starts the CLI of the vendor in this
 * terminal. It is the CLI the user has, with its own login and questions;
 * nothing is added to it. The one command that lets the hooks and MCP servers
 * of a repository run outside a sandbox, so it asks before the first start.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { constants } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { HarnessAdapter } from "@daedalyze/adapter-kit";
import { type LintFinding, lint, lintConfig, type TokenCounter } from "@daedalyze/engine";
import { budgetReports, HarnessService } from "@daedalyze/server";
import { dataDir } from "@daedalyze/store";
import { type Command, Option } from "commander";
import {
  type CommonOptions,
  EXIT,
  harnessOptions,
  hookLabel,
  type IO,
  json,
  pad,
  type Terminal,
} from "./common.ts";
import { findCommand, type Machine } from "./doctor.ts";
import { collect, readPatch } from "./edit.ts";
import { ADAPTERS, type Harness, loadHarness, UsageError } from "./harness.ts";
import { confirm } from "./model.ts";
import { count, type Level, Page, plural, program, vendorName } from "./page.ts";
import { cliCommand, defaultUiDir, listen, openInBrowser } from "./serve.ts";
import { plainText } from "./style.ts";
import { openTrial, type Trial } from "./trial.ts";

/** A program with arguments, started without a shell. */
export interface Start {
  file: string;
  args: string[];
  cwd: string;
}

/** What is asked of the machine and the user; replaced in tests. */
export interface LaunchHooks extends Pick<Machine, "env" | "platform"> {
  /** Runs the CLI in this terminal and gives its exit code. */
  start(what: Start): Promise<number>;
  confirm(question: string): Promise<boolean>;
  openUrl(url: string): void;
  /** Built web UI, for `--live`. */
  uiDir?: string;
}

export interface LaunchCheck {
  id: "lint" | "budget" | "cli";
  /** A `problem` stops the start. */
  status: "ok" | "problem";
  text: string;
  advice?: string;
  /** `lint`: the errors. */
  findings?: LintFinding[];
}

// ---------- the vendor ----------

const LAUNCHABLE = ADAPTERS.filter((a) => a.cli);

const named = (name: string) => LAUNCHABLE.find((a) => a.id === name || a.cli?.command === name);

/** The vendor named, by its id or its command; else the only one with a harness here. */
function vendorOf(name: string | undefined, harness: Harness): HarnessAdapter {
  const ids = (all: readonly HarnessAdapter[], word: string) => {
    const names = all.map((a) => a.id);
    return names.length < 2
      ? names.join("")
      : `${names.slice(0, -1).join(", ")} ${word} ${names.at(-1)}`;
  };
  if (name !== undefined) {
    const found = named(name);
    if (found) return found;
    throw new UsageError(
      `there is no CLI "${plainText(name)}" to start: name ${ids(LAUNCHABLE, "or")}, then the repository`,
    );
  }
  const here = harness.parts.filter((p) => !p.borrowed && p.adapter.cli).map((p) => p.adapter);
  const [only] = here;
  if (only && here.length === 1) return only;
  throw new UsageError(
    only
      ? `the harness here is for ${ids(here, "and")}: name the one to start, as in ${program()} launch ${only.id}`
      : `no harness found in ${harness.repo.root}: name the CLI to start (${ids(LAUNCHABLE, "or")})`,
  );
}

// ---------- the CLI on this machine ----------

type Program = { file: string; args: string[] } | { script: string };

/**
 * On Windows npm and pnpm install a `.cmd` that hands its arguments to the
 * real program. A shell would read them once more (`&`, `%`), so the program
 * it names is started directly. `script`: a script of another kind.
 */
function programOf(command: string, machine: Pick<Machine, "env" | "platform">): Program | null {
  const found = findCommand(command, machine);
  if (!found) return null;
  if (found.startable) return { file: found.file, args: [] };
  const text = readFileSync(found.file, "utf8");
  const [, before = "", target = "", ending = ""] =
    /^(.*?)"%(?:~dp0|dp0%)\\?([^"%\r\n]+\.([cm]?js|exe))"\s+%\*/im.exec(text) ?? [];
  const file = join(dirname(found.file), target);
  if (/^exe$/i.test(ending) && !/node(\.exe)?"?\s*$/i.test(before)) return { file, args: [] };
  if (/js$/i.test(ending) && /(?:%_prog%|\bnode(?:\.exe)?)"?\s*$/i.test(before)) {
    if (before.includes("%_prog%") && !/_prog=node"/i.test(text)) return { script: found.file };
    const node = findCommand("node", {
      ...machine,
      // The Node.js next to the script comes first, as in the script.
      env: { PATH: [dirname(found.file), pathOf(machine.env)].join(delimiter) },
    });
    return { file: node?.startable ? node.file : process.execPath, args: [file] };
  }
  return { script: found.file };
}

const pathOf = (env: NodeJS.ProcessEnv): string =>
  Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";

function cliCheck(adapter: HarnessAdapter, command: string, found: Program | null): LaunchCheck {
  if (found && "file" in found)
    return { id: "cli", status: "ok", text: `${command}: ${found.args[0] ?? found.file}` };
  return found
    ? {
        id: "cli",
        status: "problem",
        text: `${command} is a script that cannot be started safely: ${found.script}`,
        advice: `Start ${command} yourself, or install it with npm.`,
      }
    : {
        id: "cli",
        status: "problem",
        text: `${command} is not on PATH`,
        advice: `Install ${vendorName(adapter.id)} and log in.`,
      };
}

// ---------- the checks of the harness ----------

/** Errors that concern a session of this vendor: those of another product's files do not. */
function lintCheck(harness: Harness, vendor: string): LaunchCheck {
  const others = new Set(LAUNCHABLE.map((a) => a.id).filter((id) => id !== vendor));
  const vendors = new Map(harness.ir.nodes.map((n) => [n.id, n.vendor]));
  const findings = lint(harness.ir, lintConfig(harness.config), harness.diagnostics).filter(
    (f) => !others.has(f.vendor ?? vendors.get(f.nodeId ?? "") ?? ""),
  );
  const errors = findings.filter((f) => f.level === "error");
  const warnings = findings.filter((f) => f.level === "warn").length;
  const also = warnings > 0 ? `, ${plural(warnings, "warning")} (${program()} lint)` : "";
  return errors.length === 0
    ? { id: "lint", status: "ok", text: `lint: no errors${also}` }
    : {
        id: "lint",
        status: "problem",
        text: `lint: ${plural(errors.length, "error")}${also}`,
        findings: errors,
      };
}

async function budgetCheck(
  harness: Harness,
  vendor: string,
  counter: TokenCounter,
): Promise<LaunchCheck> {
  const reports = await budgetReports(harness, { vendor }, counter, true);
  const crossed = reports.flatMap(({ report }) => report.findings);
  const errors = crossed.filter((f) => f.level === "error");
  if (errors.length > 0)
    return {
      id: "budget",
      status: "problem",
      text: `budget: ${errors.map((f) => f.message).join("; ")}`,
      advice: `See what takes the tokens: ${program()} budget --vendor ${vendor}`,
    };
  const main = reports.find(({ report: { at } }) => at.phase === "session-start" && !at.agent);
  const total = main ? `${count(main.report.total)} tokens at session start` : "nothing to load";
  const warned = crossed.length > 0 ? `, ${plural(crossed.length, "warning")}` : "";
  return { id: "budget", status: "ok", text: `budget: ${total}${warned}` };
}

const LEVEL: Record<LaunchCheck["status"], Level> = { ok: "ok", problem: "error" };

function checksText(checks: readonly LaunchCheck[], title: string, terminal?: Terminal): string {
  if (terminal) {
    const page = new Page(terminal);
    page.heading(title);
    for (const { status, text, advice, findings = [] } of checks) {
      page.level(LEVEL[status], text);
      if (advice) page.beside(" ".repeat(9), 9, `→ ${advice}`, "dim");
      for (const { source, ...f } of findings)
        page.finding({ ...f, at: `${source.file}:${source.range[0]}` });
    }
    page.line();
    return page.text();
  }
  const under = pad("", 8);
  const lines = checks.flatMap(({ status, text, advice, findings = [] }) => [
    `${pad(status, 8)} ${plainText(text)}`,
    ...(advice ? [`${under} ${plainText(advice)}`] : []),
    ...findings.flatMap((f) => [
      `${under} ${plainText(`${f.source.file}:${f.source.range[0]}  ${f.message}`)}  [${f.code}]`,
      `${under}   ${plainText(f.recommendation)}`,
    ]),
  ]);
  return `${lines.join("\n")}\n`;
}

// ---------- consent, once for each repository ----------

const consentFile = (): string => join(dataDir(), "launched.json");

function consents(): Record<string, string> {
  try {
    const { repositories } = JSON.parse(readFileSync(consentFile(), "utf8"));
    return repositories !== null && typeof repositories === "object" ? { ...repositories } : {};
  } catch {
    // None yet, or damaged: then it is asked again.
    return {};
  }
}

function remember(root: string, io: IO): void {
  const file = consentFile();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const repositories = { ...consents(), [root]: new Date().toISOString() };
    writeFileSync(`${file}.tmp`, `${JSON.stringify({ version: 1, repositories }, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
  } catch (error) {
    io.stderr(
      `the answer could not be kept, you will be asked again: ${(error as Error).message}\n`,
    );
  }
}

const SHOWN = 5;

/** What will run on this machine, as far as the files of the repository say. */
function warning(harness: Harness, adapter: HarnessAdapter, root: string): string {
  const nodes = [...harness.parts, ...harness.apart]
    .filter((p) => p.adapter === adapter)
    .flatMap((p) => p.ir.nodes)
    // The `load` of a hook is about the context, which it never enters.
    .filter((n) => n.ext?.notLoaded === undefined);
  const list = (title: string, names: string[]) =>
    names.length === 0
      ? []
      : [
          `  ${title}: ${names.slice(0, SHOWN).map(plainText).join(", ")}${names.length > SHOWN ? `, ${names.length - SHOWN} more` : ""}`,
        ];
  const runs = [
    ...list(
      "hooks",
      nodes.filter((n) => n.kind === "hook").map((n) => hookLabel(n, n.id)),
    ),
    ...list(
      "MCP servers",
      nodes.filter((n) => n.kind === "mcpServer").map((n) => n.name),
    ),
  ];
  return [
    `First start in ${plainText(root)}`,
    `This is no sandbox: ${vendorName(adapter.id)} runs the hooks and MCP servers of the repository on your`,
    "machine, with your rights, as it does when you start it yourself.",
    ...(runs.length > 0 ? runs : ["  none are configured in the files read here"]),
    "",
  ].join("\n");
}

// ---------- the start ----------

/** The exit code of a program ended by a signal, as shells give it. */
const exitCodeOf = (code: number | null, signal: NodeJS.Signals | null): number =>
  code ?? 128 + (signal ? constants.signals[signal] : 0);

/**
 * The CLI has the terminal until it ends. Ctrl+C reaches it from the terminal
 * itself, so here it is only ignored; other requests to stop are passed on.
 */
function startHere({ file, args, cwd }: Start): Promise<number> {
  return new Promise((done, fail) => {
    const child = spawn(file, args, { cwd, stdio: "inherit" });
    const ignore = () => {};
    const pass = (signal: NodeJS.Signals) => void child.kill(signal);
    process.on("SIGINT", ignore).on("SIGTERM", pass).on("SIGHUP", pass);
    const over = () => {
      process.off("SIGINT", ignore).off("SIGTERM", pass).off("SIGHUP", pass);
    };
    child.once("error", (error) => {
      over();
      fail(new UsageError(`${file} could not be started: ${error.message}`));
    });
    child.once("exit", (code, signal) => {
      over();
      done(exitCodeOf(code, signal));
    });
  });
}

const thisMachine = (): LaunchHooks => ({
  env: process.env,
  platform: process.platform,
  start: startHere,
  confirm,
  openUrl: openInBrowser,
});

/** Opens Live in the browser, waiting for a session that starts from now on. */
async function openLive(
  path: string,
  options: CommonOptions,
  counter: TokenCounter,
  hooks: LaunchHooks,
): Promise<{ url: string; close(): Promise<void> }> {
  const uiDir = hooks.uiDir ?? defaultUiDir();
  if (!uiDir) throw new UsageError("--live needs the web UI, which is not built: run `pnpm build`");
  const service = new HarnessService({
    ...harnessOptions(path, options),
    ...(options.home ? { logsHome: options.home } : {}),
    counter,
    command: cliCommand(false),
  });
  try {
    const { repo } = await loadHarness(harnessOptions(path, options));
    const server = await listen(service, repo.root, { uiDir });
    void service.watch();
    // The browser keeps the fragment over the redirect of `/auth`.
    const url = `${server.url}#/live/new?since=${Date.now()}`;
    hooks.openUrl(url);
    return {
      url,
      close: async () => {
        await server.close();
        await service.close();
      },
    };
  } catch (error) {
    await service.close();
    throw error;
  }
}

/** After a trial: what the session did. A worktree without any work may go, if the user says so. */
async function finish(trial: Trial, io: IO, hooks: LaunchHooks): Promise<void> {
  const stays = `the worktree of the trial stays in ${plainText(trial.path)}\nWhen you no longer need it: ${plainText(trial.removal)}\n`;
  // The session is over and has its exit code: nothing here may take its place.
  try {
    const { text, empty } = await trial.report();
    io.stderr(text);
    if (!empty) return;
    if (await hooks.confirm("remove the worktree of the trial? [y/N] ")) await trial.discard();
    else io.stderr(stays);
  } catch (error) {
    io.stderr(`${plainText((error as Error).message)}\n${stays}`);
  }
}

// ---------- command ----------

interface LaunchOptions extends CommonOptions {
  check?: boolean;
  force?: boolean;
  yes?: boolean;
  live?: boolean;
  patch?: string;
  without: string[];
}

export function registerLaunchCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
  tokens: { counter(): TokenCounter; save(counter: TokenCounter): Promise<void> },
  replaced: Partial<LaunchHooks> = {},
): void {
  const hooks = { ...thisMachine(), ...replaced };
  root
    .command("launch")
    .description("check the harness, then start the vendor's own CLI in this terminal")
    .usage("[options] [vendor] [path] [-- <arguments of the CLI>]")
    .argument("[vendor]", "claude-code, codex or copilot-cli; default: the only one used here")
    .argument("[path]", "repository", ".")
    .argument("[arguments...]", "after --: passed on to the CLI as they are")
    .option("--check", "only the checks: exit code 1 when one of them would stop the start")
    .option("--force", "start although a check failed")
    .option("--live", "also open the Live screen in the browser, for this session")
    .option("--patch <file>", "try a change first: a session in a git worktree with this patch")
    .option(
      "--without <component>",
      "the same without a component, by id, name or kind:name; can be repeated",
      collect,
      [] as string[],
    )
    .option("--yes", "do not ask before the first start in a repository")
    .option("--launch <dir>", "directory the CLI is started in, relative to the repository")
    .option("--user", "let the checks count the user layer and the managed layer too")
    .option("--home <dir>", "home directory for the user layer of the checks and for Live")
    .addOption(
      new Option("--format <format>", "output format of --check")
        .choices(["text", "json"])
        .default("text"),
    )
    .action(async (_vendor, _path, _rest, options: LaunchOptions, command: Command) => {
      // Commander drops the `--`, and only it tells `-- file` from a vendor.
      const typed = (command.parent as Command & { rawArgs: string[] }).rawArgs;
      const cut = typed.indexOf("--");
      const passed = cut < 0 ? [] : typed.slice(cut + 1);
      const own = command.args.slice(0, command.args.length - passed.length);
      if (own.length > 2)
        throw new UsageError(
          `too many arguments: those for the CLI go after --, as in ${program()} launch claude-code -- --continue`,
        );
      const [first] = own;
      // `dz launch .`: the other commands take the repository first too.
      const alone = own.length === 1 && first !== undefined && !named(first) && existsSync(first);
      const [name, path = "."] = alone ? [undefined, first] : own;
      const asJson = options.format === "json";
      if (asJson && !options.check) throw new UsageError("--format json goes with --check");
      if (options.check && (options.force || options.live || options.yes || passed.length > 0))
        throw new UsageError(
          "--check starts nothing: it goes without --force, --live, --yes and --",
        );

      const tries = options.patch !== undefined || options.without.length > 0;
      if (tries && options.check)
        throw new UsageError(
          `--check looks at the repository as it is; what a change does to it shows ${program()} edit`,
        );
      if (options.patch === "-")
        throw new UsageError("--patch takes a file here: standard input belongs to the CLI");
      const patch =
        options.patch === undefined
          ? undefined
          : { file: options.patch, ops: (await readPatch(options.patch)).ops };

      const original = await loadHarness(harnessOptions(path, options));
      const adapter = vendorOf(name, original);
      const trial = tries
        ? await openTrial({
            harness: original,
            vendor: adapter.id,
            options,
            ...(patch ? { patch } : {}),
            without: options.without,
          })
        : undefined;
      let started = false;
      const session = async () => {
        const where = trial?.path ?? path;
        const harness = trial ? await loadHarness(harnessOptions(trial.path, options)) : original;
        const cwd = join(harness.repo.root, harness.repo.launchDir ?? ".");
        if (!existsSync(cwd)) throw new UsageError(`not a directory: ${cwd}`);
        const cli = adapter.cli?.command ?? adapter.id;
        const found = programOf(cli, hooks);
        const counter = tokens.counter();
        const checks = [
          lintCheck(harness, adapter.id),
          await budgetCheck(harness, adapter.id, counter),
          cliCheck(adapter, cli, found),
        ];
        await tokens.save(counter);
        const ready = checks.every((c) => c.status === "ok");
        const title = `Launch ${vendorName(adapter.id)}`;

        if (options.check) {
          io.stdout(
            asJson
              ? json({ repository: harness.repo.root, vendor: adapter.id, ready, checks })
              : checksText(checks, title, io.terminal),
          );
          onExit(ready ? EXIT.ok : EXIT.findings);
          return;
        }
        // On stderr: the output is that of the CLI, and may go into a file.
        io.stderr(checksText(checks, title, io.terminal));
        if (!found || !("file" in found)) {
          io.stderr("not started: the CLI is missing\n");
          onExit(EXIT.findings);
          return;
        }
        if (!ready && !options.force) {
          io.stderr("not started. Correct this, or start anyway with --force\n");
          onExit(EXIT.findings);
          return;
        }

        const place = realpathSync.native(original.repo.root);
        // What a trial adds to run was never agreed to.
        if (!options.yes && (consents()[place] === undefined || trial?.addsRuns)) {
          io.stderr(warning(harness, adapter, trial ? harness.repo.root : place));
          if (!(await hooks.confirm(`start ${vendorName(adapter.id)} here? [y/N] `)))
            throw new UsageError("not started: answer y, or confirm with --yes");
          remember(place, io);
        }

        const live = options.live ? await openLive(where, options, counter, hooks) : undefined;
        try {
          if (live) io.stderr(`Live: ${live.url}\n`);
          started = true;
          const code = await hooks.start({
            file: found.file,
            args: [...found.args, ...passed],
            cwd,
          });
          onExit(code);
        } finally {
          await live?.close();
          if (live) await tokens.save(counter);
        }
      };
      try {
        if (trial) io.stderr(trial.about);
        await session();
      } finally {
        // Until the start there is nothing of the user in it.
        if (started && trial) await finish(trial, io, hooks);
        else await trial?.discard();
      }
    });
}
