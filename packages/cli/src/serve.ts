import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TokenCounter } from "@daedalyze/engine";
import {
  HarnessService,
  type HttpOptions,
  type HttpServer,
  isLocalOrigin,
  serveHttp,
  serveStdio,
} from "@daedalyze/server";
import { type Command, Option } from "commander";
import { compactBanner } from "./banner.ts";
import { EXIT, type IO, type Terminal } from "./common.ts";
import { loadHarness, UsageError } from "./harness.ts";
import { Page } from "./page.ts";

export interface ServeHooks {
  counter(options: { tokens: string; model?: string; cache: boolean }): TokenCounter;
  saveCounter(counter: TokenCounter): Promise<void>;
  /** Resolves when the server should stop; default: SIGINT or SIGTERM. */
  stopped?: () => Promise<void>;
  /** Opens a URL in the browser (`daedalyze ui`); default: the system handler. */
  openUrl?: (url: string) => void;
  /** Built web UI; default: `packages/ui/dist` next to this package, or `DAEDALYZE_UI_DIR`. */
  uiDir?: string;
}

export const signals = () =>
  new Promise<void>((done) => {
    process.once("SIGINT", () => done());
    process.once("SIGTERM", () => done());
    // The terminal window was closed: scenario runs must not go on without anybody.
    process.once("SIGHUP", () => done());
  });

const WATCH_MS = 1000;

/** Resolves when the process is gone: the program that started the server may be killed without a word. */
export const ended = (pid: number) =>
  new Promise<void>((done) => {
    const timer = setInterval(() => {
      try {
        process.kill(pid, 0); // signal 0 only asks whether the process is there
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EPERM") return;
        clearInterval(timer);
        done();
      }
    }, WATCH_MS);
    timer.unref();
  });

/**
 * The built UI: `DAEDALYZE_UI_DIR`, else `packages/ui/dist` of this checkout,
 * else the copy in the published package (`ui/` next to `dist/`).
 */
export function defaultUiDir(): string | undefined {
  const candidates = [
    process.env.DAEDALYZE_UI_DIR,
    fileURLToPath(new URL("../../ui/dist/", import.meta.url)),
    fileURLToPath(new URL("../ui/", import.meta.url)),
  ].filter((dir): dir is string => Boolean(dir));
  return candidates.find((dir) => existsSync(join(dir, "index.html")));
}

/** The system's handler for URLs; the URL holds only [A-Za-z0-9:/?=._~-]. */
export function openInBrowser(url: string): void {
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => {});
  child.unref();
}

/** What `dz ui` says in a terminal. The address stays on one line, for the terminal to link it. */
function uiText(url: string, terminal: Terminal, watching: boolean): string {
  const page = new Page(terminal);
  page.line();
  for (const row of compactBanner(page.width, page.paint)) page.line(row);
  page.line();
  page.beside(
    "",
    0,
    "Opening the web UI in your browser. If it does not come up, open this address:",
  );
  page.line(page.paint("info", url));
  page.note(
    watching
      ? "It refreshes when the harness files change. Ctrl+C stops the server."
      : "The harness files are not watched: press Reload after a change. Ctrl+C stops the server.",
  );
  return page.text();
}

/** Below the ports the systems hand out by themselves (from 32768 on Linux, 49152 elsewhere). */
const UI_PORTS = { from: 20_000, count: 10_000 };

/**
 * The port `dz ui` tries first: the same at every start for one repository.
 * The browser keeps the theme and the dismissed findings by address, so a new
 * port at every start would lose them.
 */
export function uiPort(root: string): number {
  const digest = createHash("sha256").update(root).digest();
  return UI_PORTS.from + (digest.readUInt32BE(0) % UI_PORTS.count);
}

/** Listens on the port of the repository, or on a free one when that is taken; `port` is no wish but a must. */
export async function listen(
  service: HarnessService,
  root: string,
  options: HttpOptions,
): Promise<HttpServer> {
  const open = (at: number) =>
    serveHttp(service, { ...options, port: at }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE" || error.code === "EACCES") {
        // Not asked for, only preferred: another one does as well.
        if (options.port === undefined && at !== 0) return undefined;
        throw new UsageError(`cannot listen on 127.0.0.1:${at}: ${error.code}`);
      }
      throw error;
    });
  const server = (await open(options.port ?? uiPort(root))) ?? (await open(0));
  if (!server) throw new UsageError("cannot listen on 127.0.0.1");
  return server;
}

/**
 * How to start the CLI from a terminal: an IDE runs the copy it brings, and
 * `npx` leaves none behind, so there `daedalyze` alone may not be found.
 */
export const cliCommand = (stdio: boolean, env: NodeJS.ProcessEnv = process.env): string =>
  stdio || env.npm_command === "exec" ? "npx @daedalyze/cli" : "daedalyze";

interface ServeOptions {
  stdio?: boolean;
  port?: string;
  launch?: string;
  user?: boolean;
  home?: string;
  store?: string;
  tokens: string;
  model?: string;
  cache: boolean;
  open?: boolean;
  watch?: boolean;
  frameAncestor?: string;
  exitWith?: string;
}

function common(command: Command): Command {
  return command
    .argument("[path]", "repository to analyse", ".")
    .option(
      "--frame-ancestor <origin>",
      "a local page that may show the web UI in a frame: http://127.0.0.1:<port>",
    )
    .option("--exit-with <pid>", "also stop when the process with this id ends")
    .option("--launch <dir>", "directory the vendor CLI is started in, relative to the repository")
    .option("--user", "also read the user layer (~/.claude) and the managed layer of this machine")
    .option("--home <dir>", "home directory for the user layer and the session logs")
    .option("--store <file>", "trace store database (default: in the user cache)")
    .addOption(
      new Option("--tokens <method>", "token counting; api sends file contents to the provider")
        .choices(["local", "api"])
        .default("local"),
    )
    .option("--model <id>", "model whose tokenizer --tokens api uses")
    .option("--no-cache", "do not use the token cache")
    .option(
      "--watch",
      "watch the harness files and refresh after a change (default, except with --stdio or --tokens api)",
    )
    .option("--no-watch", "do not watch them; Reload reads them again");
}

export function registerServeCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
  hooks: ServeHooks,
): void {
  const action = async (path: string, options: ServeOptions) => {
    const port = Number(options.port ?? 0);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      io.stderr(`daedalyze: invalid port ${options.port}\n`);
      onExit(EXIT.config);
      return;
    }
    const { frameAncestor } = options;
    if (frameAncestor !== undefined && !isLocalOrigin(frameAncestor)) {
      io.stderr(`daedalyze: --frame-ancestor must be http://127.0.0.1:<port>: ${frameAncestor}\n`);
      onExit(EXIT.config);
      return;
    }
    const owner = options.exitWith === undefined ? undefined : Number(options.exitWith);
    if (owner !== undefined && !(Number.isInteger(owner) && owner > 0)) {
      io.stderr(`daedalyze: invalid process id ${options.exitWith}\n`);
      onExit(EXIT.config);
      return;
    }
    // Fail fast on a missing directory or a broken config, before a client connects.
    await loadHarness({ path, ...(options.launch ? { launch: options.launch } : {}) });
    const counter = hooks.counter(options);
    const service = new HarnessService({
      path: resolve(path),
      ...(options.launch ? { launch: options.launch } : {}),
      ...(options.user ? { user: true } : {}),
      ...(options.home ? { home: options.home, logsHome: options.home } : {}),
      ...(options.store ? { store: options.store } : {}),
      counter,
      command: cliCommand(options.stdio === true),
    });
    // An IDE watches the files itself, and the API counter would send every saved text away.
    const watching = options.watch ?? (!options.stdio && options.tokens !== "api");
    try {
      if (watching) void service.watch();
      if (options.stdio) {
        // stdout carries the protocol: nothing else may be written there.
        const server = serveStdio(service);
        await (owner === undefined ? server.closed : Promise.race([server.closed, ended(owner)]));
        server.close();
      } else {
        const uiDir = hooks.uiDir ?? defaultUiDir();
        const server = await listen(service, resolve(path), {
          // `dz ui` without a port keeps the one of the repository.
          ...(options.open && options.port === undefined ? {} : { port }),
          ...(uiDir ? { uiDir } : {}),
          ...(frameAncestor ? { frameAncestor } : {}),
        });
        io.stdout(
          options.open && io.terminal
            ? uiText(server.url, io.terminal, watching)
            : `daedalyze server on http://127.0.0.1:${server.port}\nopen in a browser: ${server.url}\n`,
        );
        if (!uiDir) io.stderr("daedalyze: the web UI is not built; run `pnpm build`\n");
        if (options.open) (hooks.openUrl ?? openInBrowser)(server.url);
        const stopped = (hooks.stopped ?? signals)();
        await (owner === undefined ? stopped : Promise.race([stopped, ended(owner)]));
        await server.close();
      }
    } finally {
      await service.close();
      await hooks.saveCounter(counter);
    }
    onExit(EXIT.ok);
  };

  common(
    root
      .command("serve")
      .description(
        "local server for the IDE shells and the browser: JSON-RPC over stdio, or HTTP and WebSocket on 127.0.0.1",
      ),
  )
    .option("--port <n>", "HTTP port on 127.0.0.1; 0 picks a free one", "0")
    .option("--stdio", "JSON-RPC over stdin and stdout (IDE shells)")
    .action(action);

  common(root.command("ui").description("open the web UI in the browser (a local server)"))
    .option(
      "--port <n>",
      "HTTP port on 127.0.0.1; 0 picks a free one (default: the same one for a repository every time, if it is free)",
    )
    .action((path: string, options: ServeOptions) => action(path, { ...options, open: true }));
}
