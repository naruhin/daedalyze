import { type ChildProcess, execFile, spawn } from "node:child_process";
import {
  type CancellationToken,
  createMessageConnection,
  type MessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node";
import { checkNode, type NodeCheck } from "./node.ts";
import { SERVER_UNAVAILABLE } from "./relay.ts";

/** How to start the server process. */
export interface Launch {
  command: string;
  args: string[];
  cwd: string;
}

/** Arguments of `daedalyze serve` for a workspace folder. */
export function serveArgs(script: string, folder: string, user: boolean): string[] {
  return [script, "serve", folder, "--stdio", ...(user ? ["--user"] : [])];
}

/** Runs `<command> -p process.versions.node` and judges the result. */
export function probeNode(command: string, configured: boolean): Promise<NodeCheck> {
  return new Promise((resolve) => {
    execFile(
      command,
      ["-p", "process.versions.node"],
      { timeout: 15_000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException).code;
          resolve(
            checkNode(command, configured, {
              error: code === "ENOENT" ? "not found" : (error.message.split("\n")[0] ?? "failed"),
            }),
          );
        } else {
          resolve(checkNode(command, configured, { output: String(stdout) }));
        }
      },
    );
  });
}

/** Restart delays after consecutive crashes: 0.5 s, 1 s, 2 s … up to 30 s. */
export function backoff(attempt: number): number {
  return Math.min(500 * 2 ** Math.max(0, attempt), 30_000);
}

/** Consecutive crashes before giving up until the next manual restart. */
export const MAX_CRASHES = 6;
/** A process that ran this long counts as healthy: the crash counter resets. */
const HEALTHY_MS = 60_000;
/** A non-zero exit this soon after the start is a launch failure, not a crash. */
export const EARLY_EXIT_MS = 2000;
/** `daedalyze` exits with this code on a configuration error (`EXIT.config` of the CLI). */
export const EXIT_CONFIG = 3;
/** Lines of the server's stderr kept for the message of a launch failure. */
const STDERR_LINES = 20;

/**
 * Why the server is not running:
 * - `node`: no usable Node.js (missing, too old, cannot be spawned);
 * - `launch`: the server cannot be launched for another reason (no folder);
 * - `exit`: the server exited on its own at start-up or with a configuration
 *   error; restarting will not help until a file changes;
 * - `crash`: it crashed {@link MAX_CRASHES} times in a row.
 */
export type FailureCause = "node" | "launch" | "exit" | "crash";

export type ServerState =
  | { status: "stopped" }
  | { status: "starting" }
  | { status: "running"; pid?: number }
  | { status: "failed"; message: string; cause: FailureCause };

export class ServerUnavailableError extends Error {
  readonly code = SERVER_UNAVAILABLE;
  constructor(
    message: string,
    readonly failure: FailureCause = "launch",
  ) {
    super(message);
  }
}

/** The result of `ClientOptions.launch` when the server cannot be started. */
export interface LaunchError {
  error: string;
  /** The error is about Node.js: the user can fix it by installing or pointing to one. */
  node?: boolean;
}

/**
 * Whether an exit of the server is a launch failure rather than a crash: a
 * configuration error, or a non-zero exit code soon after the start. A process
 * killed by a signal crashed.
 */
export function isLaunchFailure(
  code: number | null,
  signal: string | null,
  ranMs: number,
): boolean {
  if (signal !== null || code === null) return false;
  if (code === EXIT_CONFIG) return true;
  return code !== 0 && ranMs < EARLY_EXIT_MS;
}

/** The message of a launch failure, with what the server last wrote to stderr. */
export function exitMessage(code: number | null, stderr: readonly string[]): string {
  const lines = stderr.map((line) => line.trim()).filter((line) => line !== "");
  const reason = lines.slice(-3).join(" ").slice(-600);
  const fix =
    code === EXIT_CONFIG
      ? "Fix the configuration and save it; the server restarts by itself."
      : 'See the "Daedalyze" output, then save a harness file or run "Daedalyze: Reload".';
  return reason
    ? `The analysis server could not start: ${reason} ${fix}`
    : `The analysis server could not start (exit code ${code}). ${fix}`;
}

/** Keeps the last `max` lines of a stream that arrives in chunks. */
export class LineTail {
  private readonly lines: string[] = [];
  private partial = "";

  constructor(private readonly max = STDERR_LINES) {}

  push(chunk: string): void {
    const parts = (this.partial + chunk).split(/\r?\n/);
    this.partial = parts.pop() ?? "";
    this.lines.push(...parts);
    if (this.lines.length > this.max) this.lines.splice(0, this.lines.length - this.max);
  }

  get all(): string[] {
    return this.partial === "" ? [...this.lines] : [...this.lines, this.partial];
  }
}

export interface ClientOptions {
  /** Resolves how to start the server, or why it cannot be started. */
  launch(): Promise<Launch | LaunchError>;
  /** Output of the server (stderr) and of the client itself. */
  log(text: string): void;
  /** Overrides the restart delay (tests). */
  backoff?: (attempt: number) => number;
}

type NotificationListener = (method: string, params: unknown) => void;
type StateListener = (state: ServerState, restarted: boolean) => void;

interface Running {
  child: ChildProcess;
  connection: MessageConnection;
  started: number;
  stderr: LineTail;
}

/**
 * The `daedalyze serve --stdio` child process and its JSON-RPC connection. Starts
 * lazily, queues requests while starting, restarts after a crash with
 * backoff and stops with the `exit` notification.
 */
export class ServerClient {
  private state: ServerState = { status: "stopped" };
  private running?: Running;
  private starting?: Promise<Running>;
  private crashes = 0;
  private timer?: ReturnType<typeof setTimeout>;
  /** Bumped by every start and stop: late events of an old process are ignored. */
  private generation = 0;
  private everStarted = false;
  private readonly notificationListeners = new Set<NotificationListener>();
  private readonly stateListeners = new Set<StateListener>();

  constructor(private readonly options: ClientOptions) {}

  get current(): ServerState {
    return this.state;
  }

  /** A restart after a crash is scheduled but has not begun. */
  get restartPending(): boolean {
    return this.timer !== undefined;
  }

  /** The child process, while running (tests, diagnostics). */
  get process(): ChildProcess | undefined {
    return this.running?.child;
  }

  onNotification(listener: NotificationListener): () => void {
    this.notificationListeners.add(listener);
    return () => this.notificationListeners.delete(listener);
  }

  /** Called on every state change; `restarted` is true when a later process replaced an earlier one. */
  onState(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /** Sends a request, starting the server first if needed. */
  async request(method: string, params: unknown, token?: CancellationToken): Promise<unknown> {
    const running = await this.ensure();
    if (token?.isCancellationRequested) {
      throw Object.assign(new Error("request cancelled"), { code: -32800 });
    }
    // An `undefined` argument would be sent as a positional parameter: pass only what is set.
    const { connection } = running;
    try {
      if (params === undefined) {
        return await (token
          ? connection.sendRequest(method, token)
          : connection.sendRequest(method));
      }
      return await (token
        ? connection.sendRequest(method, params, token)
        : connection.sendRequest(method, params));
    } catch (error) {
      if (this.running === running) throw error;
      // The process went away under the request: say why instead of "connection disposed".
      if (this.state.status === "failed") {
        throw new ServerUnavailableError(this.state.message, this.state.cause);
      }
      throw new ServerUnavailableError(
        this.state.status === "stopped"
          ? "The analysis server was stopped."
          : "The analysis server stopped while answering; it is restarting.",
        "crash",
      );
    }
  }

  /** Starts the server unless it runs or is starting. */
  start(): Promise<void> {
    return this.ensure().then(
      () => {},
      () => {},
    );
  }

  /** Stops the server and starts a fresh one: settings changed, or the user asked after a failure. */
  async restart(): Promise<void> {
    await this.stop();
    this.crashes = 0;
    await this.start();
  }

  /**
   * Sends `exit`, then kills the process if it is still alive after `graceMs`: a batch of
   * scenario runs needs a moment to stop its containers.
   */
  async stop(graceMs = 5000): Promise<void> {
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const running = this.running ?? (await this.starting?.catch(() => undefined));
    this.running = undefined;
    this.starting = undefined;
    this.setState({ status: "stopped" });
    if (!running) return;
    const { child, connection } = running;
    const exited =
      child.exitCode !== null || child.signalCode !== null
        ? Promise.resolve()
        : new Promise<void>((done) => child.once("exit", () => done()));
    try {
      await connection.sendNotification("exit");
    } catch {
      // The connection is already closed.
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([exited, new Promise<void>((done) => (timer = setTimeout(done, graceMs)))]);
    if (timer) clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill();
    connection.dispose();
  }

  private setState(state: ServerState, restarted = false): void {
    this.state = state;
    for (const listener of this.stateListeners) listener(state, restarted);
  }

  private ensure(): Promise<Running> {
    if (this.running) return Promise.resolve(this.running);
    if (this.starting) return this.starting;
    if (this.state.status === "failed" && this.timer === undefined) {
      return Promise.reject(new ServerUnavailableError(this.state.message, this.state.cause));
    }
    if (this.timer) {
      // A restart is scheduled: start now instead of waiting for the timer.
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const generation = ++this.generation;
    const starting = this.launch(generation);
    this.starting = starting;
    starting.then(
      (running) => {
        if (this.starting === starting) this.starting = undefined;
        if (generation !== this.generation) return;
        this.running = running;
        const restarted = this.everStarted;
        this.everStarted = true;
        this.setState(
          { status: "running", ...(running.child.pid ? { pid: running.child.pid } : {}) },
          restarted,
        );
      },
      (error: Error) => {
        if (this.starting === starting) this.starting = undefined;
        if (generation !== this.generation) return;
        const cause = error instanceof ServerUnavailableError ? error.failure : "launch";
        this.setState({ status: "failed", message: error.message, cause });
      },
    );
    return starting;
  }

  private async launch(generation: number): Promise<Running> {
    this.setState({ status: "starting" });
    const launch = await this.options.launch();
    if ("error" in launch) {
      throw new ServerUnavailableError(launch.error, launch.node ? "node" : "launch");
    }
    if (generation !== this.generation) throw new ServerUnavailableError("server stopped");
    this.options.log(`Starting: ${launch.command} ${launch.args.join(" ")}\n`);
    const child = spawn(launch.command, launch.args, {
      cwd: launch.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", (error) =>
        reject(
          new ServerUnavailableError(`cannot start ${launch.command}: ${error.message}`, "node"),
        ),
      );
    });
    const stderr = new LineTail();
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr.push(chunk);
      this.options.log(chunk);
    });
    child.on("error", (error) => this.options.log(`Server process error: ${error.message}\n`));
    if (!child.stdout || !child.stdin) throw new ServerUnavailableError("no stdio pipes");
    const connection = createMessageConnection(
      new StreamMessageReader(child.stdout),
      new StreamMessageWriter(child.stdin),
    );
    connection.onNotification((method: string, params: unknown) => {
      for (const listener of this.notificationListeners) listener(method, params);
    });
    connection.onError(([error]) => this.options.log(`Connection error: ${error.message}\n`));
    connection.listen();
    const running: Running = { child, connection, started: Date.now(), stderr };
    // `close` rather than `exit`: by then stderr is read to the end.
    child.once("close", (code, signal) => this.exited(generation, running, code, signal));
    return running;
  }

  private exited(
    generation: number,
    running: Running,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    running.connection.dispose();
    if (generation !== this.generation) return;
    this.running = undefined;
    this.options.log(`Server exited (${signal ? `signal ${signal}` : `code ${code}`}).\n`);
    const ran = Date.now() - running.started;
    if (isLaunchFailure(code, signal, ran)) {
      // A broken config or a server that cannot start: retrying gives the same
      // result. Wait for a file change or a manual reload instead.
      this.setState({
        status: "failed",
        message: exitMessage(code, running.stderr.all),
        cause: "exit",
      });
      return;
    }
    if (ran > HEALTHY_MS) this.crashes = 0;
    this.crashes++;
    if (this.crashes >= MAX_CRASHES) {
      this.setState({
        status: "failed",
        message: `The analysis server stopped ${this.crashes} times in a row. See the "Daedalyze" output for its errors, then run "Daedalyze: Reload".`,
        cause: "crash",
      });
      return;
    }
    const delay = (this.options.backoff ?? backoff)(this.crashes - 1);
    this.options.log(`Restarting in ${delay} ms.\n`);
    this.setState({ status: "starting" });
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (generation === this.generation) void this.start();
    }, delay);
  }
}
