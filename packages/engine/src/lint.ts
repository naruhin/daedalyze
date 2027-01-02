import {
  CONFIG_FILE,
  ConfigError,
  type DaedalyzeConfig,
  hookOutput,
  isOutsideRepo,
  SHARED_FILE,
  type SourceDiagnostic,
  sharedConfig,
} from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode, SourceRef } from "@daedalyze/ir";
import { z } from "zod";
import { wordsIn } from "./content.ts";
import { insecureHost, unpinnedPackages } from "./mcp.ts";
import {
  accepts,
  type LintException,
  type LintVendor,
  type LooserRule,
  lintExceptions,
  NO_POLICY,
  POLICY_RULES,
  type Policy,
  policyConfig,
  sourceIn,
} from "./policy.ts";
import { isSecretName, secretShape } from "./secrets.ts";

export { isSecretName, secretShape };

export type LintLevel = "error" | "warn" | "info";

export interface LintFinding {
  /** Stable code, e.g. `security/remote-script-hook`. */
  code: string;
  level: LintLevel;
  message: string;
  recommendation: string;
  source: SourceRef;
  /** Node the finding is about; absent when nothing was read, as for an empty glob. */
  nodeId?: string;
  /** Vendor concerned, for findings of an adapter. */
  vendor?: string;
  /** Other nodes involved, e.g. the duplicates of a rule. */
  related?: string[];
  /** For `references/unresolved`: the field with the names. */
  field?: string;
  /** For `sources/undeclared-directory`: the directory. */
  directory?: string;
  /**
   * What a finding of the policy is about, whatever the component is called: a
   * package, an address, a permission. An exception names it, and a change of
   * it makes another finding.
   */
  subject?: string;
}

/** A finding that an exception of the config accepts. */
export interface AcceptedFinding extends LintFinding {
  reason: string;
  /** The day it comes back. */
  until?: string;
}

/** What the rules of the policy need besides the harness. */
export interface LintContext {
  policy: Policy;
  /** Tools the repository is set up for. */
  vendors: readonly LintVendor[];
  /** Rules that the repository sets lower than the config it extends. */
  looser: readonly LooserRule[];
}

export interface LintRule {
  code: string;
  category:
    | "context"
    | "triggers"
    | "dead"
    | "references"
    | "security"
    | "sources"
    | "policy"
    | "exceptions";
  defaultLevel: LintLevel;
  description: string;
  check(
    ir: HarnessIR,
    options: Record<string, unknown>,
    diagnostics: readonly SourceDiagnostic[],
    context: LintContext,
    /** With a `level` where a case is graver or milder than the rule; the config still decides. */
  ): (Omit<LintFinding, "code" | "level"> & { level?: LintLevel })[];
}

/**
 * Directory a file speaks for: its own, or for a file in a dot directory
 * (`src/.tool/rules/x.md`) the one that holds the dot directory.
 */
export function areaOf(file: string): string[] {
  const dirs = file.split("/").slice(0, -1);
  const dot = dirs.findIndex((dir) => dir.startsWith("."));
  return dot < 0 ? dirs : dirs.slice(0, dot);
}

/** `outer` holds the directory `inner` or is the same. */
export const holds = (outer: readonly string[], inner: readonly string[]): boolean =>
  outer.every((dir, i) => inner[i] === dir);

/**
 * Two instructions can be in one context: both are loaded at every start, one
 * speaks for a directory that holds the other's, or one is of a layer that goes
 * with every repository. Files of sibling directories do not meet.
 */
function meet(a: IRNode, b: IRNode): boolean {
  if (a.source.file === b.source.file) return true;
  if (a.load === "always" && b.load === "always") return true;
  const everywhere = (node: IRNode) => node.layer === "user" || node.layer === "managed";
  if (everywhere(a) || everywhere(b)) return true;
  const [x, y] = [areaOf(a.source.file), areaOf(b.source.file)];
  return holds(x, y) || holds(y, x);
}

const at = (node: IRNode) => ({ source: node.source, nodeId: node.id });
const listed = (node: IRNode): node is Extract<IRNode, { kind: "skill" | "agent" | "command" }> =>
  node.kind === "skill" || node.kind === "agent" || node.kind === "command";
const words = (text: string): number => text.split(/\s+/).filter(Boolean).flatMap(wordsIn).length;
/** Texts that differ in case and spacing only are the same rule or description. */
export const normalize = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim();

/** Strings anywhere inside a value, with their JSON path. */
function strings(value: unknown, path = ""): [string, string][] {
  if (typeof value === "string") return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((item, i) => strings(item, `${path}[${i}]`));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, item]) =>
      strings(item, path === "" ? key : `${path}.${key}`),
    );
  }
  return [];
}

const VARIABLE =
  /^\s*(?:\$\{[^}]+\}|\{(?:env|file):[^}]+\}|\$[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_]+%)\s*$/;

/** `curl ... | sh`, `wget -O- ... | bash`, `iwr ... | iex`, `bash <(curl ...)`. */
const REMOTE_EXEC = [
  /\b(?:curl|wget)\b[^|;&\n]*\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/i,
  /\b(?:curl|wget)\b[^|;&\n]*\|\s*(?:sudo\s+)?(?:python3?|node|perl|ruby)\b/i,
  /\b(?:ba|z)?sh\s+<\(\s*(?:curl|wget)\b/i,
  /\b(?:iwr|irm|invoke-webrequest|invoke-restmethod)\b[^|;\n]*\|\s*iex\b/i,
  /\biex\s*\(\s*(?:new-object\s+net\.webclient|iwr|irm)/i,
];

/**
 * Tells whether a vendor loads an `instructed` component by itself, so nothing
 * has to point at it: the same file (an import, two sources reading one
 * directory), a skill or agent of the same name (a generated or linked copy), or
 * an instruction with the same rules. Whether copies still agree is what `drift` says.
 */
export function carriedByVendor(ir: HarnessIR): (node: IRNode) => boolean {
  const nameKey = (node: IRNode) =>
    `${node.kind === "command" ? "skill" : node.kind}\u0000${node.name
      .slice(node.name.lastIndexOf(":") + 1)
      .toLowerCase()
      .replace(/[\s_]+/g, "-")}`;
  const files = new Set<string>();
  const names = new Set<string>();
  const rules = new Set<string>();
  const byId = new Map<string, IRNode>();
  for (const node of ir.nodes) {
    byId.set(node.id, node);
    if (node.load === "instructed" || node.load === "never") continue;
    if (node.kind === "rule") rules.add(normalize(node.text));
    else files.add(node.source.file);
    if (listed(node)) names.add(nameKey(node));
  }
  return (node) => {
    if (files.has(node.source.file) || (listed(node) && names.has(nameKey(node)))) return true;
    if (node.kind !== "instruction") return false;
    const own = ir.edges.flatMap((edge) => {
      const rule = edge.type === "contains" && edge.from === node.id && byId.get(edge.to);
      return rule && rule.kind === "rule" ? [rule] : [];
    });
    return own.length > 0 && own.every((rule) => rules.has(normalize(rule.text)));
  };
}

/** A rule that passes on what the adapters found in the files. */
const sourceRule = (
  code: SourceDiagnostic["code"],
  defaultLevel: LintLevel,
  description: string,
  category: LintRule["category"] = "sources",
): LintRule => ({
  code: `${category}/${code}`,
  category,
  defaultLevel,
  description,
  check(ir, _options, diagnostics) {
    return diagnostics.flatMap((d) => {
      if (d.code !== code) return [];
      // A file with several components does not say which one is meant, and what is
      // said about the settings is about none of them.
      const nodes =
        category === "sources"
          ? ir.nodes.filter(
              (n) => n.kind !== "rule" && n.source.file === d.source.file && n.vendor === d.vendor,
            )
          : [];
      const nodeId = d.nodeId ?? (nodes.length === 1 ? nodes[0]?.id : undefined);
      return [
        {
          message: d.message,
          recommendation: d.recommendation,
          source: d.source,
          ...(d.vendor ? { vendor: d.vendor } : {}),
          ...(nodeId ? { nodeId } : {}),
          ...(d.level ? { level: d.level } : {}),
          ...(d.directory ? { directory: d.directory } : {}),
        },
      ];
    });
  },
});

/** What helps an instruction file that is not loaded, by the reason. */
const NOT_LOADED: Record<string, string> = {
  shadowed: "The override file in the same directory replaces it; merge the two or delete one.",
  setting:
    "The settings leave only managed instructions on; change the setting or delete the file.",
  empty: "Delete the empty file or write the guidance into it.",
  excluded: "Its excludeAgent leaves this agent out; take the field away if that is not meant.",
  "pattern-outside-directory":
    "Its patterns start from the root of the repository; write the directory in front of them.",
  "too-large": "OpenCode 2 leaves out files over 512 KB; keep the file short.",
  "not-in-editor":
    "The editor does not read this directory; set the rule in the app, or move it into the repository.",
};

export const LINT_RULES: readonly LintRule[] = [
  {
    code: "security/remote-script-hook",
    category: "security",
    defaultLevel: "error",
    description: "A hook downloads a script and runs it.",
    check(ir) {
      return ir.nodes.flatMap((node) =>
        node.kind === "hook" &&
        node.handler.type === "command" &&
        REMOTE_EXEC.some((re) =>
          re.test(node.handler.type === "command" ? node.handler.command : ""),
        )
          ? [
              {
                ...at(node),
                message: `hook ${node.name} downloads and executes a remote script`,
                recommendation:
                  "Vendor the script into the repository and pin it, or verify a checksum before running it.",
              },
            ]
          : [],
      );
    },
  },
  {
    code: "security/secret-in-config",
    category: "security",
    defaultLevel: "error",
    description: "An MCP server or hook config holds a literal secret.",
    check(ir) {
      return ir.nodes.flatMap((node) => {
        if (node.kind !== "mcpServer" && node.kind !== "hook") return [];
        const hits = strings(node.raw).flatMap(([path, value]) => {
          if (VARIABLE.test(value)) return [];
          const shape = secretShape(value);
          if (shape) return [`${path} (${shape})`];
          // A secret-looking key with a long literal value.
          if (isSecretName(path) && value.length >= 16 && !/\s/.test(value)) return [path];
          return [];
        });
        return hits.length === 0
          ? []
          : [
              {
                ...at(node),
                message: `${node.kind === "hook" ? "hook" : "MCP server"} ${node.name} has a literal secret at ${hits.join(", ")}`,
                // biome-ignore lint/suspicious/noTemplateCurlyInString: shell variable syntax, shown literally
                recommendation: `Read the secret from an environment variable (${node.vendor === "opencode" ? "{env:VAR}" : "${VAR}"}) and rotate the exposed one.`,
              },
            ];
      });
    },
  },
  {
    code: "security/unpinned-mcp-package",
    category: "security",
    defaultLevel: "warn",
    description: "An MCP server is downloaded and started without an exact version.",
    check(ir) {
      return ir.nodes.flatMap((node) => {
        if (node.kind !== "mcpServer" || node.ext?.notLoaded || !node.command) return [];
        const packages = unpinnedPackages(node.command, node.args);
        return packages.length === 0
          ? []
          : [
              {
                ...at(node),
                message: `MCP server ${node.name} starts ${packages.join(", ")} without an exact version`,
                recommendation:
                  "Name the version you have checked (name@1.2.3, for Python name==1.2.3); otherwise a new release runs on your machine unseen.",
              },
            ];
      });
    },
  },
  {
    code: "security/insecure-mcp-url",
    category: "security",
    defaultLevel: "warn",
    description: "An MCP server is reached over plain HTTP at another machine.",
    check(ir) {
      return ir.nodes.flatMap((node) => {
        if (node.kind !== "mcpServer" || node.ext?.notLoaded || !node.url) return [];
        const host = insecureHost(node.url);
        return host === null
          ? []
          : [
              {
                ...at(node),
                message: `MCP server ${node.name} is reached over plain HTTP at ${host}`,
                recommendation:
                  "Use https://; over plain HTTP others on the way can read the calls and tokens and change the answers.",
              },
            ];
      });
    },
  },
  sourceRule(
    "missing-hook-script",
    "warn",
    "A hook runs a script that is not in the repository.",
    "security",
  ),
  sourceRule(
    "unrestricted-shell",
    "warn",
    "The agent may run any shell command unasked or without a sandbox.",
    "security",
  ),
  {
    code: "triggers/missing-description",
    category: "triggers",
    defaultLevel: "warn",
    description: "A skill, agent or command has no description to be chosen by.",
    check(ir) {
      return ir.nodes.flatMap((node) =>
        listed(node) && !node.description && node.load !== "never"
          ? [
              {
                ...at(node),
                message: `${node.kind} ${node.name} has no description`,
                recommendation: `Add a description that says when to use this ${node.kind}; the model picks it by that text.`,
              },
            ]
          : [],
      );
    },
  },
  {
    code: "triggers/short-description",
    category: "triggers",
    defaultLevel: "info",
    description: "A description is too short to tell when to use the component.",
    check(ir, options) {
      const min = typeof options.minWords === "number" ? options.minWords : 4;
      return ir.nodes.flatMap((node) =>
        listed(node) && node.load !== "never" && node.description && words(node.description) < min
          ? [
              {
                ...at(node),
                message: `${node.kind} ${node.name} has a ${words(node.description)}-word description`,
                recommendation:
                  "Describe what it does and when to use it, with words a request would contain.",
              },
            ]
          : [],
      );
    },
  },
  {
    code: "triggers/duplicate-description",
    category: "triggers",
    defaultLevel: "warn",
    description: "Two components of one vendor and kind have the same description.",
    check(ir) {
      const groups = new Map<string, IRNode[]>();
      for (const node of ir.nodes) {
        // One that lost to another of its name is never chosen, so it cannot be mixed up.
        if (!listed(node) || node.load === "never" || !node.description) continue;
        const key = `${node.vendor}\u0000${node.kind}\u0000${normalize(node.description)}`;
        groups.set(key, [...(groups.get(key) ?? []), node]);
      }
      return [...groups.values()]
        .filter((group) => group.length > 1)
        .flatMap((group) =>
          group.map((node) => ({
            ...at(node),
            related: group.filter((other) => other !== node).map((other) => other.id),
            message: `${node.kind} ${node.name} has the same description as ${group
              .filter((other) => other !== node)
              .map((other) => other.name)
              .join(", ")}`,
            recommendation: "Make the descriptions say what sets each one apart, or merge them.",
          })),
        );
    },
  },
  {
    code: "context/duplicate-rule",
    category: "context",
    defaultLevel: "info",
    description: "The same rule text is written in several instructions.",
    check(ir) {
      const byText = new Map<string, IRNode[]>();
      for (const node of ir.nodes) {
        if (node.kind !== "rule" || node.load === "never") continue;
        const key = `${node.vendor}\u0000${normalize(node.text)}`;
        byText.set(key, [...(byText.get(key) ?? []), node]);
      }
      return [...byText.values()]
        .filter((group) => new Set(group.map((n) => n.source.file)).size > 1)
        .flatMap((group) =>
          group.flatMap((node) => {
            const copies = group.filter((other) => other !== node && meet(node, other));
            if (copies.length === 0) return [];
            return [
              {
                ...at(node),
                related: copies.map((other) => other.id),
                message: `rule "${node.name}" is also written in ${copies
                  .map((other) => other.source.file)
                  .join(", ")}`,
                recommendation:
                  "Keep it in one place; a rule loaded twice costs context twice and the copies drift apart.",
              },
            ];
          }),
        );
    },
  },
  {
    code: "context/never-loaded",
    category: "context",
    defaultLevel: "info",
    description: "An instruction file the vendor does not load from this launch directory.",
    check(ir) {
      return ir.nodes.flatMap((node) => {
        const reason = node.ext?.notLoaded;
        if (node.kind !== "instruction" || node.load !== "never" || typeof reason !== "string") {
          return [];
        }
        // The text is in the context, from the other file; or `sources/invalid-metadata` tells it.
        if (["same-text", "no-metadata", "not-mdc"].includes(reason)) return [];
        return [
          {
            ...at(node),
            message: `${node.source.file} is not loaded (${reason})`,
            recommendation:
              NOT_LOADED[reason] ??
              "It only applies when the session starts in or below its directory; move shared guidance up.",
          },
        ];
      });
    },
  },
  {
    code: "dead/unreferenced-instructed",
    category: "dead",
    defaultLevel: "warn",
    description:
      "A file that only enters the context when told to, but nothing tells the model to read it.",
    check(ir) {
      const carried = carriedByVendor(ir);
      const referenced = new Set(
        ir.edges.filter((edge) => edge.type !== "contains").map((edge) => edge.to),
      );
      // What a script prints is not known without running it, so nothing is sure to be dead.
      const unclear = ir.nodes.find(
        (node) => !isOutsideRepo(node.source.file) && hookOutput(node)?.known === false,
      );
      return ir.nodes.flatMap((node) => {
        if (
          node.load !== "instructed" ||
          node.kind === "rule" ||
          referenced.has(node.id) ||
          // A tool that is not read here may load it by itself.
          node.ext?.loadedElsewhere !== undefined ||
          node.ext?.offered === true ||
          carried(node)
        )
          return [];
        // Shared by all repositories of the user: this one need not use all of it.
        if (isOutsideRepo(node.source.file))
          return [
            {
              ...at(node),
              level: "info" as const,
              message: `no file read here points at ${node.kind} ${node.name} of the home directory`,
              recommendation:
                "If it is for other repositories, there is nothing to do. Otherwise link it from an instruction or from the agents that need it.",
            },
          ];
        const { file, range } = unclear?.source ?? {};
        return [
          unclear
            ? {
                ...at(node),
                level: "info" as const,
                related: [unclear.id],
                message: `no file points at ${node.kind} ${node.name}; whether hook ${unclear.name} (${file}:${range?.[0]}) prints it is not known`,
                recommendation:
                  "If the hook gives it to the model, there is nothing to do. Otherwise link it from an instruction or from the agents that need it.",
              }
            : {
                ...at(node),
                message: `${node.kind} ${node.name} is never pointed at, so the model has no reason to read it`,
                recommendation:
                  "Link it from an instruction (CLAUDE.md, AGENTS.md) or from the agents that need it, or delete it.",
              },
        ];
      });
    },
  },
  {
    code: "references/unresolved",
    category: "references",
    defaultLevel: "warn",
    description: "A declared link names something that does not exist.",
    check(ir) {
      return ir.nodes.flatMap((node) => {
        const unresolved = node.ext?.unresolved;
        if (!unresolved || typeof unresolved !== "object") return [];
        return Object.entries(unresolved as Record<string, unknown>).flatMap(([field, values]) =>
          Array.isArray(values) && values.length > 0
            ? [
                {
                  ...at(node),
                  field,
                  message: `${node.kind} ${node.name}: ${field} names ${values.join(", ")}, which match no component`,
                  recommendation: "Fix the name, add the missing component, or remove the entry.",
                },
              ]
            : [],
        );
      });
    },
  },
  {
    code: "references/deprecated-target",
    category: "references",
    defaultLevel: "warn",
    description: "A component invokes or delegates to a deprecated agent.",
    check(ir) {
      const byId = new Map(ir.nodes.map((node) => [node.id, node]));
      return ir.edges.flatMap((edge) => {
        if (edge.type === "contains") return [];
        const from = byId.get(edge.from);
        const to = byId.get(edge.to);
        if (!from || to?.kind !== "agent" || to.status !== "deprecated") return [];
        if (from.kind === "agent" && from.status === "deprecated") return [];
        return [
          {
            ...at(from),
            related: [to.id],
            message: `${from.kind} ${from.name} ${edge.type} deprecated agent ${to.name}`,
            recommendation: "Point it at the agent that replaced it.",
          },
        ];
      });
    },
  },
  sourceRule("nothing-matched", "warn", "The config of a source names files that are not there."),
  sourceRule("invalid-metadata", "warn", "The metadata of a file cannot be parsed."),
  sourceRule("unread-link", "warn", "A link leads outside the repository or to nothing."),
  sourceRule("links-as-text", "warn", "Links were checked out as text files that hold a path."),
  sourceRule("undeclared-directory", "info", "A directory looks like a harness, but is not read."),
  sourceRule(
    "nested-harness",
    "info",
    "A harness is in directories that the launch directory does not reach, and nothing else is found.",
  ),
  sourceRule(
    "unread-plugins",
    "info",
    "The repository offers plugins, whose files are not analysed.",
  ),
  sourceRule(
    "home-not-read",
    "info",
    "A source is in the home directory, which is read only when asked.",
  ),
  sourceRule("shared-files", "info", "A source describes files that a vendor reads itself."),
  sourceRule(
    "hook-not-approved",
    "info",
    "A hook does not run on this machine before the user has reviewed it.",
  ),
  ...POLICY_RULES,
];

const RuleSetting = z.union([
  z.enum(["off", "error", "warn", "info"]),
  z.strictObject({
    level: z.enum(["off", "error", "warn", "info"]).optional(),
    options: z.record(z.string(), z.unknown()).optional(),
  }),
]);

type RuleSetting = z.infer<typeof RuleSetting>;

/** `lint` section of `.daedalyze/config.yaml`, without its exceptions. */
export const LintConfig = z
  .looseObject({ rules: z.record(z.string(), RuleSetting).default({}) })
  .prefault({});
/** The section with what `extends` adds, and the policy. */
export interface LintConfig {
  rules: Record<string, RuleSetting>;
  exceptions?: LintException[];
  policy?: Policy;
  looser?: LooserRule[];
  /** The config that `extends` names. */
  from?: string;
}

const RANK = { off: 3, info: 2, warn: 1, error: 0 } as const;
const levelOf = (setting: RuleSetting | undefined) =>
  typeof setting === "string" ? setting : setting?.level;
const optionsOf = (setting: RuleSetting | undefined) =>
  typeof setting === "object" ? setting.options : undefined;

function rulesOf(file: string, section: unknown): Record<string, RuleSetting> {
  const result = LintConfig.safeParse(section ?? {});
  if (!result.success) {
    throw new ConfigError(
      file,
      result.error.issues.map((i) => `lint.${i.path.join(".")}: ${i.message}`).join("; "),
    );
  }
  const unknown = Object.keys(result.data.rules).filter(
    (code) => !LINT_RULES.some((rule) => rule.code === code),
  );
  if (unknown.length > 0) {
    throw new ConfigError(file, `lint.rules: unknown rule ${unknown.join(", ")}`);
  }
  return result.data.rules;
}

/**
 * The `lint` and `policy` sections, together with those of `extends`. Of a
 * rule the own setting counts; where it is lower than the shared one, `looser`
 * has it.
 */
export function lintConfig(config: DaedalyzeConfig): LintConfig {
  const own = rulesOf(CONFIG_FILE, config.lint);
  const shared = sharedConfig(config);
  const others = shared ? rulesOf(SHARED_FILE, shared.lint) : {};
  if (own["policy/looser-rule"] !== undefined)
    throw new ConfigError(
      CONFIG_FILE,
      "lint.rules: policy/looser-rule can be set only in the config that others extend",
    );

  const looser: LooserRule[] = [];
  const rules = { ...others };
  for (const [code, setting] of Object.entries(own)) {
    const other = others[code];
    const options = { ...optionsOf(other), ...optionsOf(setting) };
    const level = levelOf(setting) ?? levelOf(other);
    rules[code] = {
      ...(level ? { level } : {}),
      ...(Object.keys(options).length > 0 ? { options } : {}),
    };
    // What the shared config says nothing of is up to the repository, but for its policy.
    if (!shared || (other === undefined && !code.startsWith("policy/"))) continue;
    const byDefault = LINT_RULES.find((rule) => rule.code === code)?.defaultLevel ?? "warn";
    const [from, to] = [levelOf(other) ?? byDefault, level ?? byDefault];
    const changed = JSON.stringify(options) !== JSON.stringify(optionsOf(other) ?? {});
    if (RANK[to] > RANK[from] || changed)
      looser.push({
        code,
        what: RANK[to] > RANK[from] ? `${to} instead of ${from}` : "with other options",
        source: sourceIn(config, ["lint", "rules", code]),
      });
  }
  const exceptions = lintExceptions(config);
  const strange = exceptions.find((e) => !LINT_RULES.some((rule) => rule.code === e.rule));
  if (strange)
    throw new ConfigError(
      strange.shared ? SHARED_FILE : CONFIG_FILE,
      `lint.exceptions: unknown rule ${strange.rule}`,
    );
  return {
    rules,
    exceptions,
    policy: policyConfig(config),
    looser,
    ...(shared ? { from: shared.source } : {}),
  };
}

const ORDER: Record<LintLevel, number> = { error: 0, warn: 1, info: 2 };

const inOrder = <F extends LintFinding>(findings: F[]): F[] =>
  findings.sort(
    (a, b) =>
      ORDER[a.level] - ORDER[b.level] ||
      a.source.file.localeCompare(b.source.file, "en") ||
      a.source.range[0] - b.source.range[0] ||
      a.code.localeCompare(b.code, "en") ||
      (a.nodeId ?? "").localeCompare(b.nodeId ?? "", "en"),
  );

export interface JudgeOptions {
  vendors?: readonly LintVendor[];
  /**
   * The config of the repository itself, when it is judged by another one: its
   * exceptions accept nothing yet, but those of no use are told.
   */
  own?: LintConfig;
  /** `2026-12-26`; default: today. */
  today?: string;
}

/**
 * Runs every enabled rule and sets the findings aside that an exception
 * accepts. `diagnostics` is what the adapters could not read. Findings are
 * sorted by level, file, line and code.
 */
export function judge(
  ir: HarnessIR,
  config: LintConfig,
  diagnostics: readonly SourceDiagnostic[] = [],
  options: JudgeOptions = {},
): { findings: LintFinding[]; accepted: AcceptedFinding[] } {
  const { vendors = [], own = config, today = new Date().toISOString().slice(0, 10) } = options;
  const context = { policy: config.policy ?? NO_POLICY, vendors, looser: own.looser ?? [] };
  const all: LintFinding[] = [];
  const levelFor = (rule: LintRule, level?: LintLevel) =>
    levelOf(config.rules[rule.code]) ?? level ?? rule.defaultLevel;
  for (const rule of LINT_RULES) {
    if (levelFor(rule) === "off") continue;
    const settings = optionsOf(config.rules[rule.code]) ?? {};
    for (const finding of rule.check(ir, settings, diagnostics, context))
      all.push({
        ...finding,
        code: rule.code,
        level: levelFor(rule, finding.level) as LintLevel,
      });
  }

  const vendorOf = new Map(ir.nodes.map((node) => [node.id, node.vendor]));
  const holdsFor = (exception: LintException, finding: LintFinding) =>
    accepts(exception, finding, vendorOf.get(finding.nodeId ?? "") ?? finding.vendor);
  const inForce = (exception: LintException) =>
    exception.until === undefined || today < exception.until;

  const findings: LintFinding[] = [];
  const accepted: AcceptedFinding[] = [];
  const active = (config.exceptions ?? []).filter(inForce);
  for (const finding of all) {
    const by = active.find((exception) => holdsFor(exception, finding));
    if (by)
      accepted.push({ ...finding, reason: by.reason, ...(by.until ? { until: by.until } : {}) });
    else findings.push(finding);
  }

  for (const exception of own.exceptions ?? []) {
    if (exception.shared) continue;
    const about = `${exception.rule} for ${exception.component ?? exception.file}`;
    const note = (code: string, message: string, recommendation: string) => {
      const rule = LINT_RULES.find((r) => r.code === code) as LintRule;
      const level = levelFor(rule);
      if (level !== "off")
        findings.push({ code, level, message, recommendation, source: exception.source });
    };
    if (!inForce(exception))
      note(
        "exceptions/expired",
        `the exception from ${about} ended on ${exception.until}`,
        "Fix what it was about, or decide again and set a later date.",
      );
    // What lies outside the repository is not there for everyone.
    else if (
      !(exception.file && isOutsideRepo(exception.file)) &&
      !all.some((finding) => holdsFor(exception, finding))
    )
      note(
        "exceptions/unused",
        `the exception from ${about} matches no finding`,
        "Remove it, so that it does not excuse something new; or correct its component or file.",
      );
  }
  return { findings: inOrder(findings), accepted: inOrder(accepted) };
}

/** The findings that no exception accepts; see `judge`. */
export const lint = (
  ir: HarnessIR,
  config: LintConfig = { rules: {} },
  diagnostics: readonly SourceDiagnostic[] = [],
  options: JudgeOptions = {},
): LintFinding[] => judge(ir, config, diagnostics, options).findings;
