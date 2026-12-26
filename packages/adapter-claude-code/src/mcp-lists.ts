import { type LayerSet, managedFile, type RepoRef, wildcard } from "@daedalyze/adapter-kit";
import type { Layer, McpServerNode } from "@daedalyze/ir";
import { parse as parseJsonc } from "jsonc-parser";
import { settingsFiles } from "./permissions.ts";

/**
 * Which MCP servers may load (managed MCP page of December 2026, compared with
 * `claude mcp list` of 2.1.358 in a container; where they differ, as the CLI does it):
 * - `allowedMcpServers` of all settings add up, unless the organization sets
 *   `allowManagedMcpServersOnly`: then only its own count. Without a list every
 *   server may load, with an empty one none.
 * - `deniedMcpServers` of all settings add up too, those of the repository
 *   included, and beat the allowlist. A URL is denied whatever its query.
 * - A refused server makes room for one of the same name in a weaker layer.
 * - An entry names a server by `serverUrl`, `serverCommand` or `serverName`. In
 *   the allowlist a name is good enough only when no entry says more about
 *   servers of that kind.
 * - The organization's own servers need no entry in the allowlist, except one
 *   of `managed-mcp.json` with a `${VAR}` outside `env`.
 * - `${VAR}` is replaced on both sides. A variable that is not set stays as it
 *   is written, so the same reference on both sides still matches.
 *
 * The servers are compared as they are configured, before secrets are taken out
 * for the IR. Neither they nor the entries leave this module: only the answer does.
 */

type Json = Record<string, unknown>;
type Env = Readonly<Record<string, string | undefined>>;
export type McpRefusal = "mcp-denied" | "mcp-not-allowed";

const isRecord = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const stringsOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];

/** A server as it is configured. */
export interface ConfiguredServer {
  node: McpServerNode;
  /** As Claude Code calls it: a server of a plugin is `plugin:<plugin>:<server>`. */
  name: string;
  raw: unknown;
}

type Entry =
  | { by: "serverName"; name: string }
  | { by: "serverCommand"; command: string[] }
  | { by: "serverUrl"; url: string };

/** One key per entry; anything else is not an entry. */
function entryOf(value: unknown): Entry | undefined {
  if (!isRecord(value) || Object.keys(value).length !== 1) return undefined;
  const { serverName, serverCommand, serverUrl } = value;
  if (typeof serverName === "string") return { by: "serverName", name: serverName };
  if (typeof serverUrl === "string") return { by: "serverUrl", url: serverUrl };
  const command = stringsOf(serverCommand);
  return command.length > 0 && command.length === (serverCommand as unknown[]).length
    ? { by: "serverCommand", command }
    : undefined;
}

/** `${VAR}` and `${VAR:-default}`; an empty variable is set. */
const expand = (text: string, ...envs: Env[]): string =>
  text.replace(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g, (as, name: string, fallback?: string) => {
    const [startup = {}, ...more] = envs;
    return startup[name] ?? fallback ?? more.find((env) => env[name] !== undefined)?.[name] ?? as;
  });

interface Address {
  scheme: string;
  host: string;
  port?: string;
  /** Undefined when nothing follows the host. */
  path?: string;
}

function addressOf(url: string): Address | undefined {
  const [, scheme, authority, path] = /^([^:/?#]+):\/\/([^/?#]*)(.*)$/s.exec(url.trim()) ?? [];
  if (scheme === undefined || authority === undefined) return undefined;
  const [, host = "", port] = /^(.*?)(?::(\d+|\*))?$/s.exec(authority.replace(/^.*@/, "")) ?? [];
  return {
    scheme: scheme.toLowerCase(),
    host: host.toLowerCase().replace(/\.$/, ""),
    ...(port === undefined ? {} : { port }),
    ...(path ? { path: resolved(path) } : {}),
  };
}

/** Without `..` and without the part after `#`, as an address is requested. */
function resolved(path: string): string {
  try {
    const { pathname, search } = new URL(path, "http://host");
    return pathname + search;
  } catch {
    return path;
  }
}

const DEFAULT_PORT: Record<string, string> = { http: "80", https: "443" };

/** Without a port a host in full means the default one, a host with `*` any. */
function urlFits(pattern: string, url: string, withoutQuery = false): boolean {
  const [want, have] = [addressOf(pattern), addressOf(url)];
  if (!want || !have) return wildcard(pattern, url);
  const usual = DEFAULT_PORT[have.scheme] ?? "";
  const port = want.port ?? (want.host.includes("*") ? "*" : usual);
  return (
    wildcard(want.scheme, have.scheme) &&
    wildcard(want.host, have.host) &&
    (port === "*" || port === (have.port ?? usual)) &&
    (want.path === undefined ||
      wildcard(want.path, have.path ?? "/") ||
      (withoutQuery && wildcard(want.path, (have.path ?? "/").replace(/[?#].*$/s, ""))))
  );
}

/**
 * An entry of the allowlist with its variables. Undefined when a value would do more than fill
 * its place: bring a wildcard, a port, another host or a step up; Claude Code skips such an entry.
 */
function filledUrl(written: string, env: Env): string | undefined {
  // A default is written by the author of the entry, so it may be anything.
  const url = written.replace(
    /\$\{([A-Za-z_]\w*):-([^}]*)\}/g,
    (as, name: string, fallback: string) => (env[name] === undefined ? fallback : `\${${name}}`),
  );
  const path = /^[^/]*:\/\/[^/]*\//.exec(url)?.[0].length ?? Number.POSITIVE_INFINITY;
  for (const { index, 1: name = "" } of url.matchAll(/\$\{([A-Za-z_]\w*)\}/g)) {
    const value = env[name];
    if (value === undefined) continue;
    const plain =
      index >= path
        ? !/[*?#\\]|(?:^|\/)\.{1,2}(?:\/|$)/.test(value)
        : value !== "" && !/[*?#\\/:@]/.test(value);
    if (!plain) return undefined;
  }
  return expand(url, env);
}

/** Marks nothing itself: says for each server why it may not load, if so. */
export async function mcpLists(
  repo: RepoRef,
  layers: LayerSet,
  env: Env = process.env,
): Promise<((server: ConfiguredServer) => McpRefusal | undefined) | undefined> {
  const files = (await settingsFiles(repo, layers)).map(({ layer, text }) => ({
    layer,
    root: parseJsonc(text) as Json,
  }));
  const from = (...of: Layer[]) => files.filter(({ layer }) => of.includes(layer));
  const managed = from("managed");
  const only =
    managed.findLast(({ root }) => root.allowManagedMcpServersOnly !== undefined)?.root
      .allowManagedMcpServersOnly === true;
  const lists = (key: string, of: typeof files) => of.map(({ root }) => root[key]);
  const allowlists = lists("allowedMcpServers", only ? managed : files).filter(Array.isArray);
  const entries = (list: unknown[]) => list.flat().flatMap((value) => entryOf(value) ?? []);
  const denied = entries(lists("deniedMcpServers", files).filter(Array.isArray));
  if (allowlists.length === 0 && denied.length === 0) return undefined;

  const envOf = (of: typeof files): Env =>
    Object.assign(
      {},
      ...of.map(({ root }) =>
        isRecord(root.env)
          ? Object.fromEntries(Object.entries(root.env).filter(([, v]) => typeof v === "string"))
          : {},
      ),
    );
  const pinned = { ...env, ...envOf(managed) };
  const own = envOf(from("user"));
  const allowed = entries(allowlists).flatMap((entry): Entry[] => {
    if (entry.by === "serverName") return /^[\w-]+$/.test(entry.name) ? [entry] : [];
    if (entry.by === "serverCommand")
      return [{ ...entry, command: entry.command.map((part) => expand(part, pinned)) }];
    // Without a URL it still counts as an entry about URLs, but nothing matches it.
    return [{ ...entry, url: filledUrl(entry.url, pinned) ?? "" }];
  });
  const forbidden = denied.map((entry): Entry => {
    if (entry.by === "serverUrl") return { ...entry, url: expand(entry.url, pinned, own) };
    if (entry.by === "serverCommand")
      return { ...entry, command: entry.command.map((part) => expand(part, pinned, own)) };
    return entry;
  });

  // The variables of the repository's settings are not there yet when servers are looked up.
  const session = { ...env, ...own, ...envOf(managed) };

  return ({ node, name, raw }) => {
    const server = isRecord(raw) ? raw : {};
    if (server.type === "sdk") return undefined;
    const url = typeof server.url === "string" ? expand(server.url, session) : undefined;
    const command =
      typeof server.command === "string"
        ? [server.command, ...stringsOf(server.args)].map((part) => expand(part, session))
        : undefined;
    const kind = command && node.transport === "stdio" ? "serverCommand" : "serverUrl";
    const fits = (entry: Entry, denies = false): boolean => {
      if (entry.by === "serverName") return entry.name === name;
      if (entry.by !== kind) return false;
      if (entry.by === "serverUrl")
        return entry.url !== "" && url !== undefined && urlFits(entry.url, url, denies);
      return (
        entry.command.length === command?.length && entry.command.every((p, i) => p === command[i])
      );
    };
    if (forbidden.some((entry) => fits(entry, true))) return "mcp-denied";
    if (allowlists.length === 0 || skipsAllowlist(node, server)) return undefined;
    const exact = allowed.some((entry) => entry.by === kind);
    return allowed.some((entry) => entry.by === (exact ? kind : "serverName") && fits(entry))
      ? undefined
      : "mcp-not-allowed";
  };
}

/** What the organization deploys itself. */
function skipsAllowlist(node: McpServerNode, server: Json): boolean {
  if (node.layer !== "managed") return false;
  if (node.source.file !== managedFile("claude-code", "managed-mcp.json")) return true;
  const { env: _, ...rest } = server;
  return !/\$\{[A-Za-z_]/.test(JSON.stringify(rest));
}
