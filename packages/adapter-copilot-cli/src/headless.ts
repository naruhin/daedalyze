import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  asObject,
  editFrontmatter,
  type HarnessAdapter,
  type HeadlessCli,
  type HeadlessExit,
  type HeadlessInvocation,
  type RunOutcome,
  type RunRequest,
  readText,
  type SandboxInfo,
} from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import { importTrace, runDetails, traceSources } from "./trace.ts";

/**
 * `copilot -p` in a sandbox (checked with 1.0.129 and a stand-in for the model).
 * The home directory is empty apart from a config that trusts the working copy,
 * so its hooks and settings count and those of the user do not.
 *
 * MCP: a server of `--additional-mcp-config` takes the place of one of the same
 * name in a file or a plugin, and `--disable-mcp-server` keeps the others off.
 * One in the header of an agent is stronger than both, so `prepare` takes those
 * out of the working copy; the agent then has the servers of the session.
 *
 * Copilot has no turn limit. It counts in AI credits and premium requests, not
 * in money, so there is neither a cost nor a limit of it.
 */

/** Version the sandbox image installs; verified against this adapter. */
export const COPILOT_CLI_VERSION = "1.0.129";

const SERVERS = "mcp-servers";

/** Servers that would start in the working copy, by name. */
async function serverNames(parse: HarnessAdapter["parse"], root: string): Promise<string[]> {
  const { nodes } = await parse({ root });
  return [...new Set(nodes.flatMap((n) => (n.kind === "mcpServer" ? [n.name] : [])))].sort();
}

/** Takes the servers out of the headers of agents in the working copy. */
async function withoutOwnServers(parse: HarnessAdapter["parse"], root: string): Promise<void> {
  const { nodes } = await parse({ root });
  for (const { kind, raw, source } of nodes) {
    if (kind !== "agent" || asObject(raw)?.[SERVERS] === undefined) continue;
    const text = (await readText(root, source.file)) ?? "";
    const edited = editFrontmatter(text.replace(/\r\n/g, "\n"), { key: SERVERS, value: null });
    // Better no run than one with a real server.
    if (typeof edited !== "string")
      throw new Error(`cannot switch off the MCP servers of ${source.file}: ${edited.cannot}`);
    await writeFile(join(root, source.file), edited);
  }
}

function invocation(
  request: RunRequest,
  sandbox: SandboxInfo,
  servers: readonly string[],
): HeadlessInvocation {
  const mcpServers = Object.fromEntries(
    sandbox.mcp.map((s) => [
      s.name,
      { type: "local", command: s.command, args: s.args, tools: ["*"] },
    ]),
  );
  const off = servers.filter((name) => !Object.hasOwn(mcpServers, name));
  const { allowedTools, disallowedTools } = request;
  const argv = [
    "copilot",
    // In one word: a prompt that starts with a dash would be read as a flag.
    `--prompt=${request.prompt}`,
    "--output-format=json",
    `--session-id=${request.runId}`,
    "--no-ask-user",
    "--sync-session=off",
    "--disable-builtin-mcps",
    `--additional-mcp-config=${JSON.stringify({ mcpServers })}`,
    ...off.map((name) => `--disable-mcp-server=${name}`),
    ...(request.model ? [`--model=${request.model}`] : []),
    // With a tool list, what would ask is refused; without one, the container is the boundary.
    ...(allowedTools.length > 0
      ? allowedTools.map((tool) => `--allow-tool=${tool}`)
      : ["--allow-all"]),
    ...disallowedTools.map((tool) => `--deny-tool=${tool}`),
  ];
  return {
    argv,
    env: {
      ...request.env,
      COPILOT_AUTO_UPDATE: "false",
      COPILOT_TELEMETRY_DISABLED: "true",
      // It unpacks itself there, some 400 MB: not into the home, which is on the host.
      COPILOT_CACHE_HOME: "/tmp/copilot-cache",
    },
    // GH_TOKEN and GITHUB_TOKEN would do as well, but they often open more than Copilot.
    secrets: { COPILOT_GITHUB_TOKEN: ["COPILOT_GITHUB_TOKEN"] },
    homeFiles: {
      ".copilot/config.json": `${JSON.stringify({ trustedFolders: [sandbox.workdir] })}\n`,
    },
    egress: [
      "api.github.com",
      "api.githubcopilot.com",
      "api.individual.githubcopilot.com",
      "api.business.githubcopilot.com",
      "api.enterprise.githubcopilot.com",
    ],
  };
}

/** How the output ends, the last error in it, and its lines that stay. */
function resultOf(stdout: string): { exitCode?: unknown; error?: string; transcript: string } {
  const lasting: string[] = [];
  let exitCode: unknown;
  let error: string | undefined;
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const entry = asObject(JSON.parse(line));
      const message = asObject(entry?.data)?.message;
      // Pieces of a reply that comes whole later on, and other passing news.
      if (entry?.ephemeral !== true) lasting.push(line);
      if (entry?.type === "result") exitCode = entry.exitCode;
      if (entry?.type === "session.error" && typeof message === "string") error = message;
    } catch {
      // A partial line at a kill.
    }
  }
  return { exitCode, ...(error === undefined ? {} : { error }), transcript: lasting.join("\n") };
}

/** Without a session the reason is on the error output, followed by advice. */
const complaintOf = (stderr: string): string | undefined => {
  const lines = stderr.trim().split("\n");
  return lines.find((line) => /^error:/i.test(line)) ?? lines.at(-1);
};

async function collect(exit: HeadlessExit, request: RunRequest): Promise<RunOutcome> {
  const result = resultOf(exit.stdout);
  const dir = join(exit.home, ".copilot", "session-state");
  const sources = await traceSources({ root: exit.workdir }, { from: dir });
  const source = sources.find((s) => s.sessionId === request.runId) ?? sources[0];
  const events: TraceEvent[] = [];
  if (source)
    for await (const e of importTrace(source))
      events.push(e.type === "session.start" ? { ...e, from: "run" } : e);
  const details = source && (await runDetails(source));
  const status: RunOutcome["status"] = exit.timedOut
    ? "timeout"
    : exit.exitCode === 0 && result.exitCode === 0
      ? "completed"
      : "error";
  const error =
    status === "error"
      ? (result.error ?? (complaintOf(exit.stderr) || `exit code ${exit.exitCode}`))
      : undefined;
  return {
    status,
    events,
    transcript: result.transcript,
    workdir: exit.sandboxWorkdir,
    ...(details ? { toolInputs: details.toolInputs } : {}),
    ...(details?.lastMessage !== undefined && status !== "error"
      ? { lastMessage: details.lastMessage }
      : {}),
    ...(error ? { error: error.slice(0, 500) } : {}),
  };
}

export const headlessOf = (parse: HarnessAdapter["parse"]): HeadlessCli => ({
  install: { npm: "@github/copilot", version: COPILOT_CLI_VERSION },
  credentials: ["COPILOT_GITHUB_TOKEN"],
  credentialsHelp:
    'Create a fine-grained token with the account permission "Copilot Requests" on github.com and set it as COPILOT_GITHUB_TOKEN.',
  supports: { maxTurns: false, maxCost: false, toolLists: true, reportsCost: false },
  prepare: (workdir) => withoutOwnServers(parse, workdir),
  invocation: async (request, sandbox) =>
    invocation(request, sandbox, await serverNames(parse, request.workdir)),
  collect,
});
