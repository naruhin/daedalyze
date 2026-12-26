import {
  CONFIG_FILE,
  ConfigError,
  configLine,
  type DaedalyzeConfig,
  type ForbiddenGrants,
  isOutsideRepo,
  ruleDigest,
  SHARED_FILE,
  sharedConfig,
  wildcard,
} from "@daedalyze/adapter-kit";
import type { IRNode, McpServerNode, NodeKind, SourceRef } from "@daedalyze/ir";
import { z } from "zod";
import type { LintFinding, LintRule } from "./lint.ts";
import { pypiName, serverSubjects, splitPackage } from "./mcp.ts";

/**
 * What a team allows in its harnesses: which MCP servers, which permissions,
 * which components there must be. It is checked, not enforced: only the
 * managed settings of a tool keep a user from anything.
 */

/** Kinds that can be required. */
const REQUIRED_KINDS = [
  "instruction",
  "skill",
  "agent",
  "command",
  "hook",
  "mcpServer",
  "plugin",
] as const;

const PolicySection = z.strictObject({
  mcp_servers: z.strictObject({ allow: z.array(z.string().min(1)) }).optional(),
  permissions: z.strictObject({ deny: z.array(z.string().min(1)) }).optional(),
  require: z
    .array(
      z.strictObject({
        kind: z.enum(REQUIRED_KINDS),
        name: z.string().min(1),
        vendors: z.array(z.string().min(1)).min(1).optional(),
      }),
    )
    .optional(),
});

export interface Policy {
  /** Lists of allowed servers, one per config that has one; a server must be in each. */
  servers: string[][];
  denied: { pattern: string; source: SourceRef }[];
  required: {
    kind: (typeof REQUIRED_KINDS)[number];
    name: string;
    vendors?: string[];
    source: SourceRef;
  }[];
}

export const NO_POLICY: Policy = { servers: [], denied: [], required: [] };

/** A tool the repository is set up for. */
export interface LintVendor {
  id: string;
  /** Node kinds it can express; absent when that is not known. */
  kinds?: readonly NodeKind[];
  /** Permissions the policy forbids and its settings give; absent when the adapter cannot tell. */
  permissions?: ForbiddenGrants;
}

export interface LintException {
  rule: string;
  component?: string;
  file?: string;
  reason: string;
  until?: string;
  source: SourceRef;
  /** It is from the config that `extends` names. */
  shared?: true;
}

export interface LooserRule {
  code: string;
  /** `off instead of error`. */
  what: string;
  source: SourceRef;
}

export const sourceIn = (
  config: DaedalyzeConfig,
  path: readonly (string | number)[],
): SourceRef => {
  const line = configLine(config, path);
  return { file: CONFIG_FILE, range: [line, line] };
};

/** The sections of a name: of the shared config first, then of the repository's own. */
function sections(
  config: DaedalyzeConfig,
  name: "policy" | "lint",
): { file: string; value: unknown; at: (path: (string | number)[]) => SourceRef }[] {
  const shared = sharedConfig(config);
  return [
    ...(shared
      ? [{ file: SHARED_FILE, value: shared[name], at: () => sourceIn(config, ["extends"]) }]
      : []),
    {
      file: CONFIG_FILE,
      value: config[name],
      at: (path: (string | number)[]) => sourceIn(config, [name, ...path]),
    },
  ];
}

const problems = (section: string, error: z.ZodError): string =>
  error.issues.map((i) => `${[section, ...i.path].join(".")}: ${i.message}`).join("; ");

// ---------- which server a pattern means ----------

const ADDRESS = /^([a-z][a-z0-9+.-]*:)\/\/([^/?#]*)(\/[^?#]*)?$/i;

/** Why a text names no server; undefined when it does. */
function notAServer(pattern: string): string | undefined {
  if (/^(?:npm|pypi|command):./.test(pattern) || ADDRESS.test(pattern)) return undefined;
  return `"${pattern}" is not npm:<package>, pypi:<package>, an address (https://...) or command:<command line>; the name of a server is free to choose and says nothing`;
}

/** Whether a pattern takes in a server, as `serverSubjects` describes it. */
export function meansServer(pattern: string, subject: string): boolean {
  if (/^(?:npm|pypi):/.test(pattern)) {
    if (!/^(?:npm|pypi):/.test(subject)) return false;
    const [wanted, is] = [splitPackage(pattern), splitPackage(subject)];
    const name = pattern.startsWith("pypi:")
      ? `pypi:${pypiName(wanted.name.slice(5))}`
      : wanted.name.toLowerCase();
    return (
      wildcard(name, is.name) &&
      (wanted.version === undefined || wildcard(wanted.version, is.version ?? ""))
    );
  }
  if (pattern.startsWith("command:")) return wildcard(pattern.replace(/\s+/g, " "), subject);
  const [, scheme = "", host = "", path = "/"] = ADDRESS.exec(pattern) ?? [];
  const is = ADDRESS.exec(subject);
  if (scheme === "" || !is) return false;
  // Host and path apart: `https://*.acme.example/*` is no `https://evil.example/.acme.example/`.
  if (scheme.toLowerCase() !== is[1]?.toLowerCase()) return false;
  if (!wildcard(host.toLowerCase(), is[2] ?? "")) return false;
  const at = is[3] ?? "/";
  // With a variable in it the path can lead anywhere on the host.
  return path === "/*" || (!/[$%]?(?:\{|%7B)/i.test(at) && wildcard(path, at));
}

// ---------- config ----------

export function policyConfig(config: DaedalyzeConfig): Policy {
  const policy: Policy = { servers: [], denied: [], required: [] };
  for (const { file, value, at } of sections(config, "policy")) {
    if (value === undefined || value === null) continue;
    const result = PolicySection.safeParse(value);
    if (!result.success) throw new ConfigError(file, problems("policy", result.error));
    const { mcp_servers, permissions, require } = result.data;
    if (mcp_servers) {
      const wrong = mcp_servers.allow.map(notAServer).find(Boolean);
      if (wrong) throw new ConfigError(file, `policy.mcp_servers.allow: ${wrong}`);
      policy.servers.push(mcp_servers.allow);
    }
    permissions?.deny.forEach((pattern, i) => {
      if (!policy.denied.some((d) => d.pattern === pattern))
        policy.denied.push({ pattern, source: at(["permissions", "deny", i]) });
    });
    require?.forEach((entry, i) => {
      policy.required.push({
        kind: entry.kind,
        name: entry.name,
        ...(entry.vendors ? { vendors: entry.vendors } : {}),
        source: at(["require", i]),
      });
    });
  }
  return policy;
}

const isDay = (day: string): boolean => {
  const at = /^\d{4}-\d\d-\d\d$/.test(day) ? new Date(`${day}T00:00:00Z`) : undefined;
  return at !== undefined && !Number.isNaN(+at) && at.toISOString().startsWith(day);
};

const Exceptions = z.array(
  z.strictObject({
    rule: z.string().min(1),
    component: z.string().min(1).optional(),
    file: z.string().min(1).optional(),
    reason: z
      .string({ error: "it needs a reason" })
      .refine((text) => text.trim() !== "", "it needs a reason"),
    until: z.string().refine(isDay, "takes a day, such as 2027-03-01").optional(),
  }),
);

/** `lint.exceptions`, with those of the shared config. */
export function lintExceptions(config: DaedalyzeConfig): LintException[] {
  return sections(config, "lint").flatMap(({ file, value, at }) => {
    const list = (value as { exceptions?: unknown } | null | undefined)?.exceptions;
    if (list === undefined || list === null) return [];
    const result = Exceptions.safeParse(list);
    if (!result.success) throw new ConfigError(file, problems("lint.exceptions", result.error));
    return result.data.map((entry, i): LintException => {
      const wrong = wrongException(entry);
      if (wrong) throw new ConfigError(file, `lint.exceptions.${i}: ${wrong}`);
      const { rule, reason, component, until } = entry;
      return {
        rule,
        reason,
        ...(component ? { component } : {}),
        ...(entry.file ? { file: entry.file.replace(/\\/g, "/").replace(/^\.\//, "") } : {}),
        ...(until ? { until } : {}),
        source: at(["exceptions", i]),
        ...(file === SHARED_FILE ? { shared: true as const } : {}),
      };
    });
  });
}

function wrongException(entry: z.infer<typeof Exceptions>[number]): string | undefined {
  const { rule, component, file } = entry;
  if (rule.startsWith("exceptions/") || rule === "policy/looser-rule")
    return `${rule} cannot be accepted by an exception`;
  if (!component && !file) return "it needs a component or a file";
  if (rule === "policy/mcp-server") {
    if (!component) return "for policy/mcp-server it needs the package or address as component";
    const wrong = notAServer(component);
    if (wrong) return wrong;
    if (component.includes("*")) return "component: names one server, so it takes no *";
  }
  if (rule === "policy/permission" && !component)
    return "for policy/permission it needs the rule of the settings as component";
  return undefined;
}

/** Whether an exception is about a finding; `vendor` is that of its component. */
export function accepts(
  exception: LintException,
  finding: LintFinding,
  vendor: string | undefined,
): boolean {
  const { rule, file, component } = exception;
  if (rule !== finding.code) return false;
  if (file !== undefined && file !== finding.source.file) return false;
  if (component === undefined) return true;
  const { subject, nodeId } = finding;
  if (rule === "policy/mcp-server") return subject !== undefined && meansServer(component, subject);
  if (rule === "policy/permission") return subject === ruleDigest(component);
  if (subject !== undefined)
    return component === subject || `${finding.vendor ?? vendor}:${component}` === subject;
  if (nodeId === undefined) return false;
  if (component === nodeId) return true;
  // An id is `vendor:kind:layer:name`.
  const [of, kind, , ...name] = nodeId.split(":");
  const short = `${kind}:${name.join(":")}`;
  return component === short || component === `${of}:${short}`;
}

// ---------- rules ----------

const at = (node: IRNode) => ({ source: node.source, nodeId: node.id });

const INTERPRETER =
  /^(?:node|deno|bun|python[\d.]*|py|ruby|perl|php|(?:ba|z|da|k|fi)?sh|pwsh|powershell|npx|pnpx|bunx|uvx|env|sudo)$/i;

/** Program or script that a hook starts, by its file name with and without the extension. */
function startedBy(node: Extract<IRNode, { kind: "hook" }>): string[] {
  const { handler } = node;
  if (handler.type !== "command" && handler.type !== "code") return [];
  const words =
    handler.type === "code"
      ? [handler.file]
      : (handler.command.match(/"[^"]*"[^\s"]*|'[^']*'[^\s']*|\S+/g) ?? []).map((word) =>
          word.replace(/["']/g, ""),
        );
  const isProgram = (word: string) =>
    !word.startsWith("-") &&
    !/^[A-Za-z_]\w*=/.test(word) &&
    !INTERPRETER.test((word.split(/[\\/]/).at(-1) ?? "").replace(/\.exe$/i, ""));
  const word = words.find(isProgram);
  const file = word?.split(/[\\/]/).at(-1);
  return file ? [file, file.replace(/\.\w+$/, ""), file.replace(/@[^@]*$/, "")] : [];
}

function isComponent(node: IRNode, kind: string, name: string): boolean {
  if (node.kind !== kind || node.ext?.notLoaded) return false;
  // What only one person has is not there for the others.
  if (node.layer !== "project" || isOutsideRepo(node.source.file)) return false;
  if (node.name === name) return true;
  if (node.kind === "hook") return startedBy(node).includes(name);
  return node.kind === "mcpServer" && serverSubjects(node).some((s) => meansServer(name, s));
}

const policyRule = (
  code: string,
  defaultLevel: LintRule["defaultLevel"],
  description: string,
  check: LintRule["check"],
): LintRule => ({
  code,
  category: code.slice(0, code.indexOf("/")) as LintRule["category"],
  defaultLevel,
  description,
  check,
});

const kindOf = (kind: string) => (kind === "mcpServer" ? "MCP server" : kind);

export const POLICY_RULES: readonly LintRule[] = [
  policyRule(
    "policy/mcp-server",
    "error",
    "The policy does not allow an MCP server.",
    (ir, _options, _diagnostics, { policy }) =>
      policy.servers.length === 0
        ? []
        : ir.nodes
            .filter(
              (node): node is McpServerNode =>
                // What an organization deploys is not up to the repository.
                node.kind === "mcpServer" && !node.ext?.notLoaded && node.layer !== "managed",
            )
            .flatMap((node) =>
              serverSubjects(node)
                .filter(
                  (subject) =>
                    !policy.servers.every((list) => list.some((p) => meansServer(p, subject))),
                )
                .map((subject) => {
                  const shown = subject.length > 160 ? `${subject.slice(0, 160)}...` : subject;
                  return {
                    ...at(node),
                    subject,
                    message: `MCP server ${node.name} is ${shown}, which the policy does not allow`,
                    recommendation:
                      "Use a server that policy.mcp_servers.allow has, or have this one added there. A server counts by its package, address or command line, not by its name.",
                  };
                }),
            ),
  ),
  policyRule(
    "policy/permission",
    "error",
    "The settings give a permission that the policy forbids.",
    (_ir, _options, _diagnostics, { policy, vendors }) =>
      vendors.flatMap(({ id, permissions }) =>
        (permissions?.grants ?? []).flatMap((grant) => {
          const denied = policy.denied.find((d) => d.pattern === grant.denied);
          if (!denied) return [];
          const settle = grant.settledBy
            ? `${grant.settledBy} settles it`
            : `A deny rule for ${grant.denied} in the shared settings settles it`;
          return [
            {
              source: grant.source ?? denied.source,
              vendor: id,
              ...(grant.nodeId ? { nodeId: grant.nodeId } : {}),
              subject: grant.digest,
              ...{
                rule: {
                  message: `a rule here allows without a question what the policy forbids: ${grant.denied}`,
                  recommendation: `Take the rule out or make it narrower. ${settle} as well.`,
                },
                mode: {
                  message: `the permission mode set here allows without a question what the policy forbids: ${grant.denied}`,
                  recommendation: `Set another mode. ${settle} as well.`,
                },
                default: {
                  message: `the policy forbids ${grant.denied}, which ${id} never asks for`,
                  recommendation: `${settle}.`,
                },
              }[grant.by],
            },
          ];
        }),
      ),
  ),
  policyRule(
    "policy/missing-component",
    "error",
    "A component that the policy requires is not there.",
    (ir, _options, _diagnostics, { policy, vendors }) =>
      policy.required.flatMap(({ kind, name, vendors: only, source }) => {
        const nodes = ir.nodes.filter((node) => isComponent(node, kind, name));
        const lacking = (vendor?: string) => ({
          source,
          ...(vendor ? { vendor } : {}),
          subject: `${vendor ? `${vendor}:` : ""}${kind}:${name}`,
          message: `the policy requires ${kindOf(kind)} ${name}, and ${vendor ?? "the repository"} has none`,
          recommendation:
            kind === "hook"
              ? "Add it to the configuration that everyone gets. A hook counts by the program or script it starts."
              : "Add it to the configuration that everyone gets; what is in local settings does not count.",
        });
        if (vendors.length === 0) return nodes.length > 0 ? [] : [lacking()];
        return vendors
          .filter(
            ({ id, kinds }) =>
              (!only || only.includes(id)) &&
              (kinds?.includes(kind) ?? true) &&
              !nodes.some((node) => node.vendor === id),
          )
          .map(({ id }) => lacking(id));
      }),
  ),
  policyRule(
    "policy/not-checked",
    "info",
    "A part of the policy cannot be checked for a tool.",
    (_ir, _options, _diagnostics, { policy, vendors }) =>
      vendors.flatMap(({ id, kinds, permissions }) => [
        ...policy.denied
          .filter(({ pattern }) => !permissions || permissions.unread.includes(pattern))
          .map(({ pattern, source }) => ({
            source,
            vendor: id,
            subject: `${id}:${pattern}`,
            message: `not checked: whether ${id} allows ${pattern}`,
            recommendation: permissions
              ? "This tool has no permission of that form. Name it as its settings do."
              : "The permissions of this tool are not read here. Look at its settings yourself.",
          })),
        ...(permissions?.unsure ?? []).flatMap(({ denied, reason, recommendation }) =>
          policy.denied
            .filter(({ pattern }) => pattern === denied)
            .map(({ pattern, source }) => ({
              source,
              vendor: id,
              subject: `${id}:${pattern}`,
              message: `not checked: whether ${id} allows ${pattern}; ${reason}`,
              recommendation,
            })),
        ),
        ...policy.required
          .filter(
            ({ kind, vendors: only }) =>
              kinds !== undefined && !kinds.includes(kind) && (!only || only.includes(id)),
          )
          .map(({ kind, name, source }) => ({
            source,
            vendor: id,
            subject: `${id}:${kind}:${name}`,
            message: `not checked: ${id} has no component of the kind ${kindOf(kind)}, so ${name} cannot be there`,
            recommendation: "Name the tools it is meant for under vendors.",
          })),
      ]),
  ),
  policyRule(
    "policy/looser-rule",
    "info",
    "The repository sets a rule lower than the config it extends.",
    (_ir, _options, _diagnostics, { looser }) =>
      looser.map(({ code, what, source }) => ({
        source,
        subject: code,
        message: `the rule ${code} is set looser here than in the shared config: ${what}`,
        recommendation: "If that is not meant, remove the setting; the shared one counts then.",
      })),
  ),
  // Told by `judge`, which knows what the other rules found.
  policyRule("exceptions/expired", "warn", "The date of an exception is over.", () => []),
  policyRule("exceptions/unused", "warn", "An exception matches no finding.", () => []),
];

// ---------- what a change does to it ----------

const listed = (texts: readonly string[]) => texts.join(", ") || "nothing";

/**
 * What differs between two configs in the rules, the exceptions and the policy,
 * a line each. A pull request is judged by the config before it, so these count
 * only once it is merged.
 */
export function policyChanges(
  before: { rules: object; exceptions?: LintException[]; policy?: Policy; from?: string },
  after: { rules: object; exceptions?: LintException[]; policy?: Policy; from?: string },
): string[] {
  const out: string[] = [];
  if (before.from !== after.from)
    out.push(`extends: ${after.from ?? "nothing"} instead of ${before.from ?? "nothing"}`);

  const rules = (of: object) => new Map(Object.entries(of));
  const word = (setting: unknown): string => {
    if (setting === undefined) return "the default";
    if (typeof setting === "string") return setting;
    const { level, options } = setting as { level?: string; options?: object };
    return [level ?? "the default level", ...(options ? [JSON.stringify(options)] : [])].join(" ");
  };
  const [was, is] = [rules(before.rules), rules(after.rules)];
  for (const code of [...new Set([...was.keys(), ...is.keys()])].sort())
    if (word(was.get(code)) !== word(is.get(code)))
      out.push(`rule ${code}: ${word(is.get(code))} instead of ${word(was.get(code))}`);

  const about = (e: LintException) =>
    `${e.rule} for ${[e.component, e.file].filter(Boolean).join(" in ")}`;
  const whole = (e: LintException) => `${about(e)}\0${e.reason}\0${e.until ?? ""}`;
  const [old, now] = [before.exceptions ?? [], after.exceptions ?? []];
  const same = (a: LintException[], e: LintException) => a.some((x) => whole(x) === whole(e));
  for (const e of now)
    if (!same(old, e))
      out.push(
        `exception ${old.some((x) => about(x) === about(e)) ? "changed" : "added"}: ${about(e)}${e.until ? ` until ${e.until}` : ""}: ${e.reason}`,
      );
  for (const e of old)
    if (!now.some((x) => about(x) === about(e))) out.push(`exception removed: ${about(e)}`);

  const parts = (policy: Policy = NO_POLICY): [string, string[]][] => [
    // Two lists are not one: a server has to be in both.
    ["allowed MCP servers", policy.servers.map((list) => list.join(", ") || "none")],
    ["forbidden permissions", policy.denied.map((d) => d.pattern)],
    [
      "required components",
      policy.required.map(
        (r) => `${r.kind}:${r.name}${r.vendors ? ` (${r.vendors.join(", ")})` : ""}`,
      ),
    ],
  ];
  const next = parts(after.policy);
  parts(before.policy).forEach(([name, had], i) => {
    const has = next[i]?.[1] ?? [];
    const text = (list: string[]) =>
      i === 0 ? list.map((l) => `[${l}]`).join(" and ") || "all" : listed(list);
    if (text(had) !== text(has)) out.push(`${name}: ${text(has)} instead of ${text(had)}`);
  });
  return out;
}
