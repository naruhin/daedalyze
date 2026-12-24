import { posix } from "node:path";
import {
  asStringList,
  HOME_PREFIX,
  managedDiskPath,
  managedFile,
  type RepoRef,
  readHomeText,
  readManagedText,
  walkManaged,
} from "@daedalyze/adapter-kit";
import { type ConfigDir, isRecord, type Json, safeToml } from "./layers.ts";

/**
 * What an organization deploys to a machine (compared with Codex 0.166 and
 * 0.180, see `test/reality`):
 * - The system directory (`/etc/codex`) is a `.codex/` directory weaker than
 *   the user's, with `skills/` in it. An AGENTS.md there does not load.
 * - `managed_config.toml` is a config stronger than that of the project.
 * - `requirements.toml` sets limits. `[features]` fixes features; `[hooks]` adds
 *   hooks; `allow_managed_hooks_only` leaves only the hooks of these files;
 *   `[mcp_servers]` and `[plugins.<id>.mcp_servers]` list the servers that may
 *   run; `[marketplaces]` the sources plugins may come from;
 *   `additional_developer_instructions` are added to the context.
 *
 * Only files are read. Requirements from the cloud or a macOS profile are not.
 */
const VENDOR = "codex";

export function managedDir(platform: NodeJS.Platform): string {
  return platform === "win32" ? "C:\\ProgramData\\OpenAI\\Codex" : "/etc/codex";
}

export interface Managed {
  system: ConfigDir;
  /** `managed_config.toml`, and what `requirements.toml` fixes: the strongest layers. */
  top: ConfigDir[];
  requirements: Requirements | null;
}

export interface Requirements {
  file: string;
  text: string;
  data: Json;
}

export async function readManaged(repo: RepoRef): Promise<Managed> {
  const prefix = managedFile(VENDOR, "");
  const inside = (file: string) => file.slice(prefix.length);
  const read = async (file: string) =>
    file.startsWith(prefix) ? readManagedText(repo, VENDOR, inside(file)) : null;
  const toml = async (file: string): Promise<Requirements | null> => {
    const text = await read(file);
    return text === null ? null : { file, text, data: safeToml(text) };
  };
  const base = {
    layer: "managed" as const,
    trusted: true,
    owner: "",
    dir: prefix.slice(0, -1),
    outside: async (file: string) => managedDiskPath(repo, file) === null,
    absolute: (file: string) => managedDiskPath(repo, file) ?? file,
  };
  const only = (config: ConfigDir["config"]): ConfigDir => ({
    ...base,
    config,
    read: async () => null,
    walk: async () => [],
  });

  const requirements = await toml(`${prefix}requirements.toml`);
  const top: ConfigDir[] = [];
  const config = (await toml(`${prefix}managed_config.toml`)) ?? (await onWindows(repo));
  if (config) top.push(only(config));
  if (requirements) {
    const { features, hooks } = requirements.data;
    top.push(only({ ...requirements, data: { features, hooks } }));
  }
  return {
    system: {
      ...base,
      config: await toml(`${prefix}config.toml`),
      read,
      walk: async (dir, match) =>
        (await walkManaged(repo, VENDOR, inside(dir), match)).map((path) => `${prefix}${path}`),
    },
    top,
    requirements,
  };
}

/** On Windows `managed_config.toml` is in the home directory. */
async function onWindows(repo: RepoRef): Promise<Requirements | null> {
  if (process.platform !== "win32" || !repo.managedDirs?.[VENDOR]) return null;
  const rel = posix.join(".codex", "managed_config.toml");
  const text = await readHomeText(repo, rel);
  return text === null ? null : { file: `${HOME_PREFIX}${rel}`, text, data: safeToml(text) };
}

// ---------- MCP servers ----------

/** Whether a server, with its real values, may run. `plugin`: the id of the plugin it is from. */
export type AllowsServer = (name: string, server: Json, plugin?: string) => boolean;

export function serverRule(requirements: Requirements | null): AllowsServer {
  const { mcp_servers: own, plugins } = requirements?.data ?? {};
  return (name, server, plugin) => {
    // An empty list switches off the servers of plugins too, listed or not.
    if (isRecord(own) && Object.keys(own).length === 0) return false;
    const of = plugin && isRecord(plugins) ? plugins[plugin] : undefined;
    const listed = plugin ? (isRecord(of) ? of.mcp_servers : undefined) : own;
    return !isRecord(listed) || matches(listed[name], server);
  };
}

function matches(rule: unknown, server: Json): boolean {
  const identity = isRecord(rule) ? rule.identity : undefined;
  if (!isRecord(identity)) return false;
  const { command, url } = identity;
  if (url !== undefined) return typeof server.url === "string" && fits(url, server.url);
  if (typeof command === "string") return server.command === command;
  if (!isRecord(command) || command.executable !== server.command) return false;
  const args = Array.isArray(server.args) ? server.args : [];
  const wanted = Array.isArray(command.args) ? command.args : [];
  return wanted.length === args.length && wanted.every((want, i) => fits(want, args[i]));
}

function fits(want: unknown, value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (typeof want === "string") return want === value;
  if (!isRecord(want)) return false;
  if (want.match === "regex") return regex(want.expression, value, true);
  if (typeof want.value !== "string") return false;
  return want.match === "prefix" ? value.startsWith(want.value) : want.value === value;
}

function regex(expression: unknown, value: string, whole: boolean): boolean {
  if (typeof expression !== "string") return false;
  try {
    return new RegExp(whole ? `^(?:${expression})$` : expression, "u").test(value);
  } catch {
    return false;
  }
}

// ---------- plugins ----------

/** Whether plugins of a marketplace may load; `configured` is `[marketplaces]` of the config. */
export function marketplaceRule(
  requirements: Requirements | null,
  configured: (marketplace: string) => unknown,
): (marketplace: string) => boolean {
  const rules = requirements?.data.marketplaces;
  if (!isRecord(rules) || rules.restrict_to_allowed_sources !== true) return () => true;
  const allowed = isRecord(rules.allowed_sources)
    ? Object.values(rules.allowed_sources).filter(isRecord)
    : [];
  return (marketplace) => {
    const own = configured(marketplace);
    const from: Json = marketplace.startsWith("openai-curated")
      ? CURATED
      : isRecord(own)
        ? own
        : {};
    const { source, source_type: type, ref } = from;
    if (typeof source !== "string") return false;
    return allowed.some((rule) => {
      if (type === "local")
        return (
          rule.source === "local" &&
          typeof rule.path === "string" &&
          trim(rule.path) === trim(source)
        );
      if (rule.source === "host_pattern") return regex(rule.host_pattern, hostOf(source), false);
      return (
        rule.source === "git" &&
        typeof rule.url === "string" &&
        gitUrl(rule.url) === gitUrl(source) &&
        (rule.ref === undefined || rule.ref === ref)
      );
    });
  };
}

const CURATED = { source_type: "git", source: "https://github.com/openai/plugins.git" };

const trim = (path: string): string => path.replace(/\/+$/, "");

/** Compared as text; only for GitHub `owner/name` and a missing `.git` are the same address. */
function gitUrl(source: string): string {
  const url = trim(/^[\w.-]+\/[\w.-]+$/.test(source) ? `https://github.com/${source}` : source);
  return url.startsWith("https://github.com/") && !url.endsWith(".git") ? `${url}.git` : url;
}

function hostOf(source: string): string {
  const url = gitUrl(source);
  const host =
    /^[a-z+]+:\/\/(?:[^@/]*@)?([^/:]+)/i.exec(url)?.[1] ?? /^(?:[^@/]+@)?([^/:]+):/.exec(url)?.[1];
  return (host ?? "").toLowerCase();
}

// ---------- sandbox ----------

/** What the requirements leave of full access and of running without approval. */
export function shellLimits(requirements: Requirements | null): {
  fullAccess: boolean;
  neverAsk: boolean;
} {
  const data = requirements?.data ?? {};
  const modes = asStringList(data.allowed_sandbox_modes);
  const profiles = data.allowed_permission_profiles;
  const policies = Array.isArray(data.allowed_approval_policies)
    ? data.allowed_approval_policies
    : null;
  return {
    fullAccess:
      (!modes || modes.includes("danger-full-access")) &&
      (!isRecord(profiles) || profiles[":danger-full-access"] === true),
    neverAsk: !policies || policies.includes("never"),
  };
}
