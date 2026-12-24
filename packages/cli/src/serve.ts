import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TokenCounter } from "@daedalyze/engine";
import { HarnessService, serveHttp, serveStdio } from "@daedalyze/server";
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

interface ServeOptions {
  stdio?: boolean;
  port: string;
  launch?: string;
  user?: boolean;
  home?: string;
  store?: string;
  tokens: string;
  model?: string;
  cache: boolean;
  open?: boolean;
  watch?: boolean;
}

function common(command: Command): Command {
  return command
    .argument("[path]", "repository to analyse", ".")
    .option("--port <n>", "HTTP port on 127.0.0.1; 0 picks a free one", "0")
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
    const port = Number(options.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      io.stderr(`daedalyze: invalid port ${options.port}\n`);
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
    });
    // An IDE watches the files itself, and the API counter would send every saved text away.
    const watching = options.watch ?? (!options.stdio && options.tokens !== "api");
    try {
      if (watching) void service.watch();
      if (options.stdio) {
        // stdout carries the protocol: nothing else may be written there.
        await serveStdio(service).closed;
      } else {
        const uiDir = hooks.uiDir ?? defaultUiDir();
        const server = await serveHttp(service, { port, ...(uiDir ? { uiDir } : {}) }).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "EADDRINUSE" || error.code === "EACCES") {
              throw new UsageError(`cannot listen on 127.0.0.1:${port}: ${error.code}`);
            }
            throw error;
          },
        );
        io.stdout(
          options.open && io.terminal
            ? uiText(server.url, io.terminal, watching)
            : `daedalyze server on http://127.0.0.1:${server.port}\nopen in a browser: ${server.url}\n`,
        );
        if (!uiDir) io.stderr("daedalyze: the web UI is not built; run `pnpm build`\n");
        if (options.open) (hooks.openUrl ?? openInBrowser)(server.url);
        await (hooks.stopped ?? signals)();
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
    .option("--stdio", "JSON-RPC over stdin and stdout (IDE shells)")
    .action(action);

  common(root.command("ui").description("open the web UI in the browser (a local server)")).action(
    (path: string, options: ServeOptions) => action(path, { ...options, open: true }),
  );
}
