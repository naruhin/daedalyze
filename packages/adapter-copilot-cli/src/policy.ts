import { asStringList, markNotLoaded } from "@daedalyze/adapter-kit";
import type { IRNode } from "@daedalyze/ir";
import { isRecord, type Json, VENDOR } from "./common.ts";

/**
 * What an organization deploys to a machine (compared with 1.0.129, see
 * `test/reality`):
 * - `managed-settings.json`: `strictPluginOnlyCustomization` leaves only the
 *   skills, agents or hooks of plugins, and of servers none at all; an unknown
 *   word in its list stands for all four; instructions stay;
 *   `allowManagedHooksOnly` only the hooks of the organization and of plugins it
 *   enables; `allowedMcpServers` and `deniedMcpServers` say which servers may
 *   start, those of plugins too; `enabledPlugins` beats all other settings.
 * - `policy.d/*.json`: hooks that nothing switches off, except a
 *   `disableAllHooks` in the same file.
 *
 * Only files are read, not the registry, a macOS profile or what the server sends.
 */
export const POLICIES = `${VENDOR}-policies`;

/** On Linux both are in one directory. */
export function managedDir(platform: NodeJS.Platform): string | Record<string, string> {
  if (platform === "win32")
    return {
      [VENDOR]: "C:\\Program Files\\GitHubCopilot",
      [POLICIES]: "C:\\ProgramData\\GitHub\\Copilot",
    };
  if (platform === "darwin")
    return {
      [VENDOR]: "/Library/Application Support/GitHubCopilot",
      [POLICIES]: "/etc/github-copilot",
    };
  return "/etc/github-copilot";
}

const CATEGORIES = ["skills", "agents", "hooks", "mcp"] as const;
type Category = (typeof CATEGORIES)[number];

export interface Policy {
  /** Marks a component of a category that is limited to plugins; true when it did. */
  blocks(node: IRNode, category: Category): boolean;
  /** Whether a server, with its real values, may start. */
  allows(name: string, server: Json): boolean;
  managedHooksOnly: boolean;
}

export function policyOf(managed: Json): Policy {
  const strict = managed.strictPluginOnlyCustomization;
  const listed = strict === true ? [...CATEGORIES] : (asStringList(strict) ?? []);
  const all = listed.some((word) => !CATEGORIES.some((category) => category === word));
  const only = (category: Category) => all || listed.includes(category);
  const rules = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : null);
  const allowed = rules(managed.allowedMcpServers);
  const denied = rules(managed.deniedMcpServers) ?? [];
  return {
    managedHooksOnly: managed.allowManagedHooksOnly === true,
    blocks(node, category) {
      if (!only(category) || node.layer === "managed") return false;
      if (node.layer === "plugin" && category !== "mcp") return false;
      markNotLoaded(node, "managed-plugin-only");
      return true;
    },
    allows(name, server) {
      if (denied.some((rule) => rule.serverName === name || fits(rule, server))) return false;
      if (!allowed) return true;
      // A name is good enough only where no rule says more about servers of this kind.
      const exact = typeof server.command === "string" ? "serverCommand" : "serverUrl";
      return allowed.some((rule) => exact in rule)
        ? allowed.some((rule) => fits(rule, server))
        : allowed.some((rule) => rule.serverName === name);
    },
  };
}

function fits({ serverCommand, serverUrl }: Json, server: Json): boolean {
  if (Array.isArray(serverCommand)) {
    const line = [server.command, ...(Array.isArray(server.args) ? server.args : [])];
    return (
      serverCommand.length === line.length && serverCommand.every((part, i) => part === line[i])
    );
  }
  if (typeof serverUrl !== "string" || typeof server.url !== "string") return false;
  const pattern = originInLowerCase(serverUrl)
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${pattern}$`).test(originInLowerCase(server.url));
}

/** Scheme and host are the same in any case, the path is not. */
const originInLowerCase = (url: string): string =>
  url.replace(/^[^/]*\/\/[^/]*/, (origin) => origin.toLowerCase());
