import type { IRPatchOp, NewServerSpec } from "@daedalyze/adapter-kit";
import { isSecretName, secretShape, unpinnedPackages } from "@daedalyze/engine";
import type { HookEvent, HookNode, IRNode, McpServerNode } from "@daedalyze/ir";
import { ADAPTERS, type Harness } from "./host.ts";
import type { EditFinding, EditRun, NewServer } from "./protocol.ts";

/**
 * Hooks and MCP servers run code, so more is asked of a patch that adds one:
 * what must never be written is refused, and the preview says what will run,
 * when and with which rights. Nothing is started to find that out.
 */

type RunOp = Extract<IRPatchOp, { op: "create"; kind: "hook" | "mcpServer" }>;
type RunNode = HookNode | McpServerNode;

const isRunOp = (op: IRPatchOp): op is RunOp =>
  op.op === "create" && (op.kind === "hook" || op.kind === "mcpServer");
const isRunNode = (node: IRNode): node is RunNode =>
  node.kind === "hook" || node.kind === "mcpServer";

/** Whether a patch adds something that runs code. */
export const addsRuns = (ops: readonly IRPatchOp[]): boolean => ops.some(isRunOp);

// ---------- what is never written ----------

/** `$NAME`, `${NAME}`, `%NAME%`, also after a word such as `Bearer`. */
const IS_VARIABLE = /^(?:\w+ )?(?:\$\w+|\$\{[^}]+\}|\$\([^)]*\)|%\w+%)$/;
/** `API_TOKEN` and `--auth-token`, but not what is about one: `TOKEN_FILE`, `--token-limit`. */
const namesSecret = (name: string): boolean =>
  isSecretName(name) &&
  !/[._-](?:limit|count|max|min|budget|ttl|expiry|file|path|dir|name|url|uri|type|mode|header|host|env|var|id)$/i.test(
    name,
  );
/** A long piece without words in it: letters of both cases and digits, mixed. */
const looksRandom = (text: string): boolean =>
  /^[A-Za-z0-9+/=_-]{24,}$/.test(text) &&
  /[a-z]/.test(text) &&
  /[A-Z]/.test(text) &&
  /\d/.test(text);

const isValue = (text: string | undefined): text is string =>
  text !== undefined && text !== "" && !IS_VARIABLE.test(text);

/** The first word of a command line that holds a secret, by the name of what it is for. */
function secretInWords(words: readonly string[]): string | undefined {
  for (const [i, word] of words.entries()) {
    const shape = secretShape(word);
    if (shape) return shape;
    // `--api-key=x`, `API_KEY=x`, `--api-key x`.
    const [, name = "", value] = /^-{0,2}([\w.-]+)=(.*)$/s.exec(word) ?? [];
    if (namesSecret(name) && isValue(value)) return name;
    const next = words[i + 1];
    if (/^--?[\w.-]+$/.test(word) && namesSecret(word) && isValue(next) && !next.startsWith("-"))
      return word;
    if (looksRandom(value ?? word)) return "a long random value";
  }
  return undefined;
}

function secretInAddress(address: string): string | undefined {
  const shape = secretShape(address);
  if (shape) return shape;
  const login = /^[a-z]+:\/\/([^/?#]*)@/i.exec(address)?.[1];
  if (login !== undefined) return "a login";
  for (const [, name = "", value = ""] of address.matchAll(/[?&]([^=&#]+)=([^&#]*)/g))
    if ((namesSecret(name) || /^key$/i.test(name) || looksRandom(value)) && isValue(value))
      return name;
  return undefined;
}

const secretReason = (what: string, instead: string): string =>
  `it has what looks like a secret (${what}), and none is written into a file. ${instead}`;

/** Why a new hook or server is not written, whoever asks for it. The value itself is never repeated. */
export function refusedRun(op: IRPatchOp): string | undefined {
  if (!isRunOp(op)) return undefined;
  if (op.kind === "hook") {
    const secret =
      secretShape(op.command) ?? secretInWords(splitWords(op.command) ?? op.command.split(/\s+/));
    return (
      secret &&
      `cannot create hook ${op.event}: ${secretReason(secret, "Keep it in an environment variable, and let the command read it from there")}`
    );
  }
  const reason = refusedServer(op.server);
  return reason && `cannot create MCP server ${op.name}: ${reason}`;
}

function refusedServer(server: NewServerSpec): string | undefined {
  if ("url" in server) {
    const secret = secretInAddress(server.url);
    return (
      secret &&
      secretReason(secret, "Keep it in an environment variable, and name that as the bearer token")
    );
  }
  const { command, args = [], env = {} } = server;
  for (const [name, value] of Object.entries(env)) {
    if (!isValue(value)) continue;
    if (namesSecret(name) || secretShape(value) || looksRandom(value))
      return secretReason(
        name,
        `Name the variable without a value, ${name}: it is then taken from your environment`,
      );
  }
  const secret = secretInWords([command, ...args]);
  if (secret)
    return secretReason(
      secret,
      "Hand it on as an environment variable, by its name without a value",
    );
  const loose = unpinnedPackages(command, args);
  return loose.length === 0
    ? undefined
    : `${loose.join(", ")} has no exact version, so a new release would run on your machine unseen. Name the one you have checked, such as name@1.2.3 (for Python name==1.2.3)`;
}

// ---------- a server as a person writes it ----------

/** The words of a command line; null when a quote is not closed or it needs a shell. */
function splitWords(line: string, shell = true): string[] | null {
  const words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    // Before other characters it is a Windows path, not an escape.
    if (c === "\\" && quote !== "'" && /["\s]/.test(line[i + 1] ?? ""))
      word = (word ?? "") + line[++i];
    else if (quote !== undefined) {
      if (c === quote) quote = undefined;
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= "";
    } else if (/\s/.test(c)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else if (!shell && /[|;&<>`]/.test(c)) return null;
    else word = (word ?? "") + c;
  }
  if (word !== undefined) words.push(word);
  return quote === undefined ? words : null;
}

/** A server as given in a form or on the command line, or why it cannot be read. */
export function serverSpecOf(given: NewServer["server"]): NewServerSpec | { refused: string } {
  const { command, url, variables = [], bearer } = given;
  if ((command === undefined) === (url === undefined))
    return { refused: "a server needs a command that starts it, or an address, and not both" };
  if (url !== undefined) {
    if (variables.length > 0)
      return { refused: "a server at an address gets no variables; name the one with its token" };
    return { url: url.trim(), ...(bearer ? { bearerVar: bearer } : {}) };
  }
  if (bearer) return { refused: "only a server at an address takes a bearer token" };
  const words = splitWords(command ?? "", false);
  if (words === null)
    return {
      refused:
        "the command cannot be read: close every quote, and leave out |, ;, &, < and >, as a server is started without a shell",
    };
  const [program = "", ...args] = words;
  const env: Record<string, string> = {};
  const envVars: string[] = [];
  for (const text of variables) {
    const at = text.indexOf("=");
    if (at < 0) envVars.push(text.trim());
    else env[text.slice(0, at).trim()] = text.slice(at + 1);
  }
  return {
    command: program,
    ...(args.length > 0 ? { args } : {}),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(envVars.length > 0 ? { envVars: [...new Set(envVars)] } : {}),
  };
}

// ---------- what will run ----------

const AT: Record<HookEvent, string> = {
  "session-start": "when a session starts",
  "session-end": "when a session ends",
  "prompt-submit": "each time you send a prompt",
  "pre-tool-use": "before each call of a tool",
  "post-tool-use": "after each call of a tool",
  "subagent-start": "when a subagent starts",
  "subagent-stop": "when a subagent has finished",
  stop: "each time the agent has finished its answer",
  "pre-compact": "before the context is compacted",
  notification: "at each notification",
  other: "at each event",
};

function whenOf(node: RunNode): string {
  if (node.kind === "mcpServer")
    return node.url && !node.command
      ? "every session connects to it"
      : "at the start of every session, and it runs until the session ends";
  const at = node.event === "other" ? `${AT.other} ${node.rawEvent}` : AT[node.event];
  return node.matcher && !/^(?:\*|\.\*)$/.test(node.matcher)
    ? `${at}, only for ${node.matcher}`
    : at;
}

const quoted = (word: string): string => (/^[^\s"']+$/.test(word) ? word : JSON.stringify(word));

function whatOf(node: RunNode): string {
  if (node.kind === "hook")
    return node.handler.type === "command" ? node.handler.command : "code that cannot be shown";
  return node.command
    ? [node.command, ...(node.args ?? [])].map(quoted).join(" ")
    : (node.url ?? "");
}

function fits(matcher: string, tool: string): boolean {
  if (matcher.split(/[|,]/).some((name) => name.trim() === tool)) return true;
  try {
    return new RegExp(matcher).test(tool);
  } catch {
    return false;
  }
}

function warningsOf(node: RunNode, tools: readonly string[]): string[] {
  const warnings: string[] = [];
  if (node.ext?.notLoaded) warnings.push("the settings here switch it off, so it does not run");
  if (
    node.kind === "hook" &&
    (node.event === "pre-tool-use" || node.event === "post-tool-use") &&
    node.matcher &&
    node.matcher !== "*" &&
    !node.matcher.includes("mcp__") &&
    !tools.some((tool) => fits(node.matcher ?? "", tool))
  )
    warnings.push(
      `${node.matcher} fits none of the tools known here, so it may never run. Known are ${tools.join(", ")}`,
    );
  return warnings;
}

const contentOf = (node: RunNode): string =>
  JSON.stringify([
    node.vendor,
    node.kind,
    node.kind === "hook" ? [node.rawEvent, node.matcher] : node.name,
    node.source.file,
    node.raw,
  ]);

/**
 * What runs after a patch and did not before, for every vendor that reads the
 * file: Copilot CLI also starts what is written for Claude Code.
 */
export function newRuns(before: Harness, after: Harness, ops: readonly IRPatchOp[]): EditRun[] {
  const had = new Map<string, number>();
  for (const node of before.ir.nodes)
    if (isRunNode(node)) had.set(contentOf(node), (had.get(contentOf(node)) ?? 0) + 1);
  return after.ir.nodes.flatMap((node): EditRun[] => {
    if (!isRunNode(node)) return [];
    const left = had.get(contentOf(node)) ?? 0;
    if (left > 0) {
      had.set(contentOf(node), left - 1);
      return [];
    }
    const facts = ADAPTERS.find((a) => a.id === node.vendor)?.runs;
    const variables = ops.flatMap((op) => {
      if (!isRunOp(op) || op.kind !== "mcpServer" || op.name !== node.name) return [];
      return "url" in op.server
        ? op.server.bearerVar
          ? [op.server.bearerVar]
          : []
        : (op.server.envVars ?? []);
    });
    const kind = node.kind === "hook" ? "hook" : node.command ? "program" : "address";
    return [
      {
        nodeId: node.id,
        vendor: node.vendor,
        kind: node.kind,
        what: whatOf(node),
        ...(kind === "address" ? { remote: true as const } : {}),
        when: whenOf(node),
        rights: facts?.rights[kind] ?? "Count on all rights of your account.",
        variables: node.kind === "hook" ? [] : [...new Set(variables)],
        warnings: warningsOf(
          node,
          node.kind === "hook" ? (facts?.hookTools(node.rawEvent) ?? []) : [],
        ),
      },
    ];
  });
}

/** The findings that stop a patch until the user insists: of level `error`, about what would run. */
export const stoppedBy = (
  runs: readonly EditRun[],
  findings: readonly EditFinding[],
): EditFinding[] =>
  findings.filter((f) => f.level === "error" && runs.some((run) => run.nodeId === f.nodeId));
