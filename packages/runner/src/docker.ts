import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  HeadlessCli,
  HeadlessExit,
  RunOutcome,
  RunRequest,
  SandboxMcpServer,
} from "@daedalyze/adapter-kit";
import { MCP_MOCK_SCRIPT } from "./mocks.ts";
import type { Driver } from "./run.ts";
import { removeTemp } from "./temp.ts";

/**
 * Headless runs in Docker. One image holds every vendor CLI; each run gets:
 * - the working copy mounted at `/work` and an empty home at `/home/dz`, both
 *   host temp directories (the home is deleted after the outcome is read: it
 *   holds the session transcript with prompt and tool text);
 * - an internal network with no route out, shared only with a proxy container
 *   that tunnels HTTPS (CONNECT, port 443) to the hosts the CLI names and
 *   refuses everything else;
 * - credentials through the environment of the `docker` process (`-e NAME`
 *   without a value), never on a command line;
 * - MCP mocks as JSON in a read-only mount, served by the mock server of the
 *   image; the harness's real MCP servers never start.
 */

export const SANDBOX_HOME = "/home/dz";
export const SANDBOX_WORKDIR = "/work";
export const SANDBOX_MOCKS = "/opt/dz-mocks";
const MOCK_SERVER = "/opt/daedalyze/mcp-mock.mjs";
const PROXY_PORT = 3128;
const KILL_AGAIN_MS = 300;
const OUTPUT_LIMIT = 64 * 1024 * 1024;

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  /** Extra environment of the `docker` process (credentials for `-e NAME`). */
  env?: Record<string, string>;
  signal?: AbortSignal;
}

/** Runs `docker <args>`. Injected in tests. */
export type DockerExec = (args: string[], options?: ExecOptions) => Promise<ExecResult>;

export const dockerExec: DockerExec = (args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    const take = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size <= OUTPUT_LIMIT) into.push(chunk);
    };
    child.stdout.on("data", take(out));
    child.stderr.on("data", take(err));
    const abort = () => child.kill();
    options.signal?.addEventListener("abort", abort, { once: true });
    child.on("error", (error) => {
      options.signal?.removeEventListener("abort", abort);
      reject(
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? new Error("docker is not installed or not on PATH")
          : error,
      );
    });
    child.on("close", (code) => {
      options.signal?.removeEventListener("abort", abort);
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });

/** Targets in the proxy's log, unique, in order of first refusal; at most 20. */
export function blockedTargets(log: string): string[] {
  const out = new Set<string>();
  for (const line of log.split("\n")) {
    const m = /^blocked (\S+)\s*$/.exec(line.trim());
    if (m?.[1] && m[1] !== "http://") out.add(m[1].slice(0, 200));
    if (out.size >= 20) break;
  }
  return [...out];
}

// ---------- image ----------

/**
 * The egress proxy. Plain Node, no dependencies; runs in its own container on
 * the default bridge network plus the run's internal network. Blocked targets
 * go to stderr (host and port only).
 */
export const PROXY_SCRIPT = `import http from "node:http";
import net from "node:net";
const allow = new Set(process.argv.slice(2).map((h) => h.toLowerCase()));
const server = http.createServer((req, res) => {
  process.stderr.write("blocked http://" + (req.headers.host ?? "") + "\\n");
  res.writeHead(403).end("daedalyze sandbox: only HTTPS to allowed hosts\\n");
});
server.on("connect", (req, socket, head) => {
  const m = /^([A-Za-z0-9.-]+):(\\d+)$/.exec(req.url ?? "");
  const host = m?.[1]?.toLowerCase();
  if (!host || m?.[2] !== "443" || !allow.has(host)) {
    process.stderr.write("blocked " + (req.url ?? "") + "\\n");
    socket.end("HTTP/1.1 403 Forbidden\\r\\n\\r\\n");
    return;
  }
  const up = net.connect(443, host, () => {
    socket.write("HTTP/1.1 200 Connection Established\\r\\n\\r\\n");
    if (head.length > 0) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  up.on("error", () => socket.destroy());
  socket.on("error", () => up.destroy());
});
server.listen(${PROXY_PORT}, "0.0.0.0");
`;

export interface ImageSpec {
  tag: string;
  dockerfile: string;
  /** Build context files besides the Dockerfile. */
  files: Record<string, string>;
  /** `package@version` of each CLI, for the plan. */
  packages: string[];
}

/** The sandbox image for a set of CLIs; the tag is a digest of its contents. */
export function imageSpec(clis: readonly HeadlessCli[]): ImageSpec {
  const packages = [...new Set(clis.map((c) => `${c.install.npm}@${c.install.version}`))].sort();
  const dockerfile = [
    "FROM node:22-bookworm-slim",
    "RUN apt-get update \\",
    " && apt-get install -y --no-install-recommends git ripgrep ca-certificates \\",
    " && rm -rf /var/lib/apt/lists/*",
    ...(packages.length > 0
      ? [`RUN npm install -g ${packages.join(" ")} && npm cache clean --force`]
      : []),
    "COPY proxy.mjs mcp-mock.mjs /opt/daedalyze/",
    `RUN mkdir -p ${SANDBOX_HOME} ${SANDBOX_WORKDIR} && chown node:node ${SANDBOX_HOME} ${SANDBOX_WORKDIR}`,
    "USER node",
    `ENV HOME=${SANDBOX_HOME}`,
    `WORKDIR ${SANDBOX_WORKDIR}`,
    "",
  ].join("\n");
  const files = { "proxy.mjs": PROXY_SCRIPT, "mcp-mock.mjs": MCP_MOCK_SCRIPT };
  const hash = createHash("sha256").update(dockerfile);
  for (const [name, text] of Object.entries(files)) hash.update(name).update(text);
  const digest = hash.digest("hex");
  return { tag: `daedalyze-sandbox:${digest.slice(0, 12)}`, dockerfile, files, packages };
}

/** The Docker server version, or null when Docker is missing or not running. */
export async function dockerVersion(exec: DockerExec = dockerExec): Promise<string | null> {
  try {
    const result = await exec(["version", "--format", "{{.Server.Version}}"]);
    return result.code === 0 ? result.stdout.trim() || null : null;
  } catch {
    return null;
  }
}

export async function imageExists(tag: string, exec: DockerExec = dockerExec): Promise<boolean> {
  const result = await exec(["image", "inspect", "--format", "{{.Id}}", tag]);
  return result.code === 0;
}

/** Builds the image unless it exists. Returns whether a build ran. */
export async function ensureImage(
  spec: ImageSpec,
  options: { exec?: DockerExec; signal?: AbortSignal } = {},
): Promise<boolean> {
  const exec = options.exec ?? dockerExec;
  if (await imageExists(spec.tag, exec)) return false;
  const context = await mkdtemp(join(tmpdir(), "dz-image-"));
  try {
    await writeFile(join(context, "Dockerfile"), spec.dockerfile);
    for (const [name, text] of Object.entries(spec.files))
      await writeFile(join(context, name), text);
    const result = await exec(["build", "-t", spec.tag, context], {
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (result.code !== 0) {
      const tail = result.stderr.trim().split("\n").slice(-5).join("\n");
      throw new Error(`docker build failed:\n${tail}`);
    }
    return true;
  } finally {
    await removeTemp(context);
  }
}

// ---------- credentials ----------

/**
 * Values for the sandbox's credential variables, from the host environment.
 * Empty when none is set.
 */
export function resolveSecrets(
  secrets: Readonly<Record<string, readonly string[]>>,
  hostEnv: NodeJS.ProcessEnv,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, sources] of Object.entries(secrets)) {
    const from = sources.find((s) => (hostEnv[s] ?? "") !== "");
    if (from) out[name] = hostEnv[from] as string;
  }
  return out;
}

/** The host variables a CLI accepts, when none of them is set; null when one is. */
export function missingCredentials(
  cli: HeadlessCli,
  hostEnv: NodeJS.ProcessEnv = process.env,
): readonly string[] | null {
  return cli.credentials.some((name) => (hostEnv[name] ?? "") !== "") ? null : cli.credentials;
}

// ---------- driver ----------

export interface DockerDriverOptions {
  image: string;
  exec?: DockerExec;
  hostEnv?: NodeJS.ProcessEnv;
  /** Parent directory of the run's home; the OS temp directory by default. */
  tempBase?: string;
  /** `uid:gid` for the container; the host user on POSIX hosts by default. */
  user?: string;
  memory?: string;
  cpus?: number;
}

const hostUser = (): string | undefined =>
  typeof process.getuid === "function" && typeof process.getgid === "function"
    ? `${process.getuid()}:${process.getgid()}`
    : undefined;

/** Address of a container on a network, from `docker inspect`; undefined when it does not say. */
function addressOn(network: string, inspected: ExecResult): string | undefined {
  try {
    const address = JSON.parse(inspected.stdout)?.[network]?.IPAddress;
    return typeof address === "string" && isIPv4(address) ? address : undefined;
  } catch {
    return undefined;
  }
}

const safeId = (runId: string) => runId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 16) || "run";

/** A runner driver that starts a vendor CLI in the sandbox image. */
export function dockerDriver(cli: HeadlessCli, options: DockerDriverOptions): Driver {
  const exec = options.exec ?? dockerExec;
  const hostEnv = options.hostEnv ?? process.env;
  const user = options.user ?? hostUser();

  return async (request: RunRequest): Promise<RunOutcome> => {
    const mocks = Object.entries(request.mcpMocks ?? {});
    // File names by position: server names stay out of paths.
    const mcp: SandboxMcpServer[] = mocks.map(([name], i) => ({
      name,
      command: "node",
      args: [MOCK_SERVER, `${SANDBOX_MOCKS}/mock-${i}.json`, name],
    }));
    const invocation = await cli.invocation(request, {
      home: SANDBOX_HOME,
      workdir: SANDBOX_WORKDIR,
      mcp,
    });
    const secrets = resolveSecrets(invocation.secrets, hostEnv);
    if (Object.keys(secrets).length === 0)
      throw new Error(`no credentials: set one of ${cli.credentials.join(", ")}`);

    const id = safeId(request.runId);
    const network = `dz-net-${id}`;
    const proxy = `dz-proxy-${id}`;
    const agent = `dz-run-${id}`;
    const base = await mkdtemp(join(options.tempBase ?? tmpdir(), "dz-sandbox-"));
    const home = join(base, "home");
    const mockDir = join(base, "mocks");
    let networkUp = false;
    let proxyUp = false;
    try {
      await mkdir(home);
      for (const [rel, text] of Object.entries(invocation.homeFiles)) {
        const path = join(home, rel);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, text);
      }
      if (mocks.length > 0) {
        await mkdir(mockDir);
        for (const [i, [, mock]] of mocks.entries())
          await writeFile(join(mockDir, `mock-${i}.json`), JSON.stringify(mock));
      }
      if (cli.prepare) {
        await cli.prepare(request.workdir);
        await request.prepared?.();
      }

      const must = async (args: string[], what: string) => {
        const result = await exec(args);
        if (result.code !== 0)
          throw new Error(`${what} failed: ${result.stderr.trim().split("\n").at(-1) ?? ""}`);
      };
      await must(["network", "create", "--internal", network], "docker network create");
      networkUp = true;
      await must(
        [
          "run",
          "-d",
          "--rm",
          "--name",
          proxy,
          "--cap-drop",
          "ALL",
          "--security-opt",
          "no-new-privileges",
          options.image,
          "node",
          "/opt/daedalyze/proxy.mjs",
          ...invocation.egress,
        ],
        "starting the egress proxy",
      );
      proxyUp = true;
      await must(["network", "connect", network, proxy], "docker network connect");
      const address = addressOn(
        network,
        await exec(["inspect", "--format", "{{json .NetworkSettings.Networks}}", proxy]),
      );

      const proxyUrl = `http://${proxy}:${PROXY_PORT}`;
      const env: Record<string, string> = {
        // No registry is open. Behind a proxy that refuses, `npm install` tries for ever, at full CPU.
        npm_config_offline: "true",
        ...invocation.env,
        HOME: SANDBOX_HOME,
        HTTPS_PROXY: proxyUrl,
        HTTP_PROXY: proxyUrl,
        https_proxy: proxyUrl,
        http_proxy: proxyUrl,
        NO_PROXY: "",
      };
      const args = [
        "run",
        "--rm",
        "--name",
        agent,
        "--network",
        network,
        // Docker's own name service fails now and then with many containers, and the run with it.
        ...(address ? ["--add-host", `${proxy}:${address}`] : []),
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--pids-limit",
        "512",
        "--memory",
        options.memory ?? "4g",
        ...(options.cpus ? ["--cpus", String(options.cpus)] : []),
        ...(user ? ["--user", user] : []),
        "--mount",
        `type=bind,source=${request.workdir},target=${SANDBOX_WORKDIR}`,
        "--mount",
        `type=bind,source=${home},target=${SANDBOX_HOME}`,
        ...(mocks.length > 0
          ? ["--mount", `type=bind,source=${mockDir},target=${SANDBOX_MOCKS},readonly`]
          : []),
        "-w",
        SANDBOX_WORKDIR,
        ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
        // Name only: docker takes the value from its own environment.
        ...Object.keys(secrets).flatMap((k) => ["-e", k]),
        options.image,
        ...invocation.argv,
      ];

      // Stopped while the network came up: the abort event is over, nothing would end the run.
      request.signal?.throwIfAborted();
      let over = false;
      // Killing the docker client leaves the container running; kill it by name. Again while
      // the run goes on: a container that is only being created cannot be killed yet.
      const kill = async () => {
        while (!over) {
          await exec(["kill", agent]).catch(() => undefined);
          if (!over) await new Promise((next) => setTimeout(next, KILL_AGAIN_MS));
        }
      };
      const stop = () => void kill();
      request.signal?.addEventListener("abort", stop, { once: true });
      let result: ExecResult;
      try {
        result = await exec(args, { env: secrets });
      } finally {
        over = true;
        request.signal?.removeEventListener("abort", stop);
      }

      const reason = request.signal?.aborted ? request.signal.reason : undefined;
      const timedOut = (reason as Error | undefined)?.name === "TimeoutError";
      const exit: HeadlessExit = {
        exitCode: result.code,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut,
        home,
        workdir: request.workdir,
        sandboxHome: SANDBOX_HOME,
        sandboxWorkdir: SANDBOX_WORKDIR,
      };
      const collected = await cli.collect(exit, request);
      const logs = await exec(["logs", proxy]).catch(() => undefined);
      const blocked = logs ? blockedTargets(`${logs.stdout}\n${logs.stderr}`) : [];
      const outcome = blocked.length > 0 ? { ...collected, blocked } : collected;
      if (request.signal?.aborted && !timedOut)
        return { ...outcome, status: "error", error: "stopped" };
      return outcome;
    } finally {
      if (proxyUp) await exec(["rm", "-f", proxy]).catch(() => undefined);
      if (networkUp) await exec(["network", "rm", network]).catch(() => undefined);
      await removeTemp(base);
    }
  };
}
